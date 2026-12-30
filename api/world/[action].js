// Världskartan: vem som beskyddar varje världsdel, och utmaningar om titeln. En utmaning
// spelas alltid live mellan två riktiga spelare (vänmatchens rum-relä, med utmaningens id som
// rumskod) — aldrig mot AI. Samlade i EN serverlös funktion (se dispatch() i _lib.js).
//
// Redis:
//   world:leaders        hash världsdel -> { key, name, robot, since }
//   seen:<användare>     senaste gången spelarens sida frågade efter kartan (ms)
//   challenge:<id>       { id, continent, from, fromName, robot, to, toName, created, status }
//   incoming:<användare> id för utmaningen som väntar på svar från den beskyddaren
//   outgoing:<användare> id för den egna senaste utmaningen
//   online               sorterad mängd: klient-id -> senaste ping (ms), för att räkna hur många som spelar
//   mm:waiting           { cid, room } — den som väntar på en riktig motståndare just nu
//   clan:<id>            { id, name, owner, members: [{ key, name, joined }], created }
//   clanname:<namn>      klanens id (namnet med små bokstäver, så två klaner aldrig heter likadant)
//   clans:points         sorterad mängd: klan-id -> klanpoäng (se api/match finish)
//   clanwar:<vecka>      sorterad mängd: klan-id -> krigspoäng den veckan (klankriget)
//   tops:tower           sorterad mängd: spelarnamn -> högsta klarade våningen i Utmaningstornet
//   tops:weekly:<vecka>  sorterad mängd: spelarnamn -> högsta klarade våningen i veckans torn
//   tops:trophies        sorterad mängd: spelarnamn -> antal vunna turneringar
//   tops:league          sorterad mängd: spelarnamn -> ligapoäng (se LEAGUES i shared.js)
//   tops:wins:<vecka>    sorterad mängd: spelarnamn -> antal vunna matcher den veckan
//   tops:season:<id>     sorterad mängd: spelarnamn -> säsongsnivå den säsongen
//   friends:<användare>  mängd: användarnycklar man lagt till som kompisar (se Vänlistan)
//   finvite:<användare>  { from, room, at } — en kompis vill spela med en just nu (60 s)
//   wb:<vecka>:dmg       all skada som gjorts på veckans världsboss (se WORLDBOSS_HP i shared.js)
//   wb:<vecka>:hit       sorterad mängd: spelarnamn -> skada på veckans världsboss
//   wb:<vecka>:killer    vem som gav världsbossen det sista slaget
const crypto = require('crypto');
const { dispatch, requireSession, sessionOf, redis, HttpError, S, tooMany, saveUser, acctView, getUser, randomFloat } = require('../_lib.js');

const LEADERS = 'world:leaders';
const ANSWER_SECONDS = 45;          // så länge en utmaning väntar på svar
const CHALLENGE_TTL = 20 * 60;      // hur länge en utmaning finns kvar alls
const ONLINE_MS = 20 * 1000;        // "online" = sidan har frågat efter kartan nyligen
const ABANDONED_MS = 3 * 24 * 3600 * 1000; // en beskyddare som varit borta så här länge kan ersättas

const PING_ALIVE_MS = 25 * 1000;   // räknas som inne om sidan pingat så här nyligen
// Så många spelare måste vara inne samtidigt för att "Kämpa!" ska ge en riktig motståndare
// i stället för AI. Kan sättas lägre med PVP_MIN, t.ex. vid test.
const PVP_MIN = Number(process.env.PVP_MIN) || 100;
const QUEUE_SECONDS = 25;          // så länge man står i kö innan det blir en vanlig AI-match

const CLAN_MAX_MEMBERS = 20;
const CLAN_NAME_RE = /^[A-Za-zÅÄÖåäö0-9 _-]{3,20}$/;

async function readClan(id) {
  if (typeof id !== 'string' || !/^k[a-f0-9]{12}$/.test(id)) return null;
  return parse(await redis.get(`clan:${id}`));
}
const saveClan = (c) => redis.set(`clan:${c.id}`, JSON.stringify(c));

function cleanClanName(raw) {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!CLAN_NAME_RE.test(name)) throw new HttpError(400, 'Klanens namn ska vara 3–20 tecken: bokstäver, siffror, mellanslag, _ eller -.');
  return name;
}

async function clanView(clan) {
  const [points, rank] = await Promise.all([redis.zscore('clans:points', clan.id), redis.zrevrank('clans:points', clan.id)]);
  return { name: clan.name, owner: clan.members.find((m) => m.key === clan.owner)?.name || '', members: clan.members.map((m) => ({ name: m.name, owner: m.key === clan.owner })), points: Number(points) || 0, rank: rank === null ? null : rank + 1 };
}

// ---------- Klankriget ----------
const DAY_MS = 24 * 3600 * 1000;
// Måndag 00:00 (UTC) den här veckan — samma veckor som S.weekOf.
function weekStartMs(now) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
}
// Veckans krig: topplistan, den egna klanens plats, förra veckans vinnare och om man får
// hämta vinnarpriset (medlem i vinnarklanen sedan före veckans slut, inte redan hämtat).
async function clanWar(session, now = Date.now()) {
  const week = S.weekOf(now);
  const lastWeek = S.weekOf(now - 7 * DAY_MS);
  const raw = await redis.zrange(`clanwar:${week}`, 0, 9, { rev: true, withScores: true });
  const top = [];
  for (let i = 0; i < raw.length; i += 2) {
    const clan = await readClan(raw[i]);
    if (clan) top.push({ name: clan.name, points: Number(raw[i + 1]) || 0 });
  }
  const myId = session && session.user.clan;
  let mine = null;
  if (myId) {
    const [points, rank] = await Promise.all([redis.zscore(`clanwar:${week}`, myId), redis.zrevrank(`clanwar:${week}`, myId)]);
    mine = { points: Number(points) || 0, rank: rank === null ? null : rank + 1 };
  }
  const lastRaw = await redis.zrange(`clanwar:${lastWeek}`, 0, 0, { rev: true, withScores: true });
  const winner = lastRaw.length ? await readClan(lastRaw[0]) : null;
  let canClaim = false;
  let claimNote = '';
  if (winner && session && myId === winner.id) {
    const me = winner.members.find((m) => m.key === session.key);
    if (session.user.acct.clanWarClaimed === lastWeek) claimNote = 'Du har redan hämtat priset.';
    else if (!me || me.joined >= weekStartMs(now)) claimNote = 'Du gick med i klanen efter förra veckans krig, så priset är inte ditt.';
    else canClaim = true;
  }
  const daysLeft = Math.max(1, Math.ceil((weekStartMs(now) + 7 * DAY_MS - now) / DAY_MS));
  return {
    week, daysLeft, top, mine,
    last: winner ? { week: lastWeek, name: winner.name, points: Number(lastRaw[1]) || 0 } : null,
    canClaim, claimNote,
  };
}

async function topClans() {
  const raw = await redis.zrange('clans:points', 0, 9, { rev: true, withScores: true });
  const out = [];
  for (let i = 0; i < raw.length; i += 2) {
    const clan = await readClan(raw[i]);
    if (clan) out.push({ name: clan.name, points: Number(raw[i + 1]) || 0, members: clan.members.length });
  }
  return out;
}

// ---------- Världsbossen ----------
// Veckans och förra veckans boss: hur mycket liv som är kvar, de som slagit hårdast, och om man
// får hämta priset (bossen har fallit, man har hjälpt till och inte redan hämtat).
// Klanbossen: varje klan har sitt eget liv på veckans boss (se api/match).
async function clanBossState(session, now = Date.now()) {
  const clan = session.user.clan || null;
  const me = session.user.name;
  const one = async (week) => {
    if (!clan) return null;
    const k = `cb:${clan}:${week}`;
    const [dmg, mine, raw] = await Promise.all([redis.get(`${k}:dmg`), redis.zscore(`${k}:hit`, me), redis.zrange(`${k}:hit`, 0, 9, { rev: true, withScores: true })]);
    const top = [];
    for (let i = 0; i < raw.length; i += 2) top.push({ name: raw[i], dmg: Number(raw[i + 1]) || 0 });
    const total = Math.min(S.CLANBOSS_HP, Number(dmg) || 0);
    const myDmg = Number(mine) || 0;
    const dead = total >= S.CLANBOSS_HP;
    return { week, boss: S.clanBossOf(week), hp: S.CLANBOSS_HP - total, maxHp: S.CLANBOSS_HP, top, myDmg, dead, canClaim: dead && myDmg > 0 && session.user.acct.cbClaimed !== week };
  };
  const [cur, last] = await Promise.all([one(S.weekOf(now)), one(S.weekOf(now - 7 * DAY_MS))]);
  return { clan, cur, last };
}

async function worldBossState(session, now = Date.now()) {
  const me = session ? session.user.name : null;
  const claimed = (session && session.user.acct.wbClaimed) || [];
  const one = async (week) => {
    const [dmg, mine, killer, raw] = await Promise.all([
      redis.get(`wb:${week}:dmg`), me ? redis.zscore(`wb:${week}:hit`, me) : null, redis.get(`wb:${week}:killer`),
      redis.zrange(`wb:${week}:hit`, 0, 9, { rev: true, withScores: true }),
    ]);
    const top = [];
    for (let i = 0; i < raw.length; i += 2) top.push({ name: raw[i], dmg: Number(raw[i + 1]) || 0 });
    const total = Math.min(S.WORLDBOSS_HP, Number(dmg) || 0);
    const myDmg = Number(mine) || 0;
    const dead = total >= S.WORLDBOSS_HP;
    return { week, boss: S.worldBossOf(week), hp: S.WORLDBOSS_HP - total, maxHp: S.WORLDBOSS_HP, top, myDmg, killer: killer || null, dead, canClaim: dead && myDmg > 0 && !claimed.includes(week) };
  };
  const [cur, last] = await Promise.all([one(S.weekOf(now)), one(S.weekOf(now - 7 * DAY_MS))]);
  const daysLeft = Math.max(1, Math.ceil((weekStartMs(now) + 7 * DAY_MS - now) / DAY_MS));
  return { loggedIn: !!session, daysLeft, cur, last };
}

// ---------- Vänlistan ----------
// Man lägger till kompisar med deras användarnamn (bara åt ena hållet, som att följa någon), ser
// vilka som är inne just nu (sidan har pingat nyligen, se ping) och kan skicka en inbjudan till
// en vänmatch: kompisens sida får en ruta med "Gå med" (rumskoden finns i inbjudan).
const FRIEND_MAX = 50;
const FRIEND_INVITE_SECONDS = 60;
const FRIEND_ONLINE_MS = 30 * 1000;
async function friendList(session) {
  const keys = (await redis.smembers(`friends:${session.key}`)) || [];
  const now = Date.now();
  const list = await Promise.all(keys.map(async (key) => {
    const [user, seen] = await Promise.all([getUser(key), redis.get(`seen:${key}`)]);
    if (!user) return null;
    const last = Number(seen) || 0;
    return { name: user.name, online: now - last < FRIEND_ONLINE_MS, lastSeen: last || null, level: (user.acct && user.acct.level) || 1 };
  }));
  return list.filter(Boolean).sort((a, b) => b.online - a.online || (b.lastSeen || 0) - (a.lastSeen || 0) || a.name.localeCompare(b.name));
}
const friendKey = (raw) => (typeof raw === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(raw.trim()) ? raw.trim().toLowerCase() : null);

const validCid = (cid) => (typeof cid === 'string' && /^[a-z0-9]{8,32}$/.test(cid) ? cid : null);

const parse = (raw) => (raw == null ? null : typeof raw === 'string' ? JSON.parse(raw) : raw);

function continentFor(user, id) {
  const c = S.continentById[id];
  if (!c) throw new HttpError(400, 'Den världsdelen finns inte.');
  if ((user.acct.level || 1) < c.level) throw new HttpError(403, `Du måste vara nivå ${c.level} för att nå ${c.name}.`);
  return c;
}

async function readLeaders() {
  const raw = (await redis.hgetall(LEADERS)) || {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = parse(v);
  return out;
}

// Man kan bara beskydda EN världsdel: tar man en ny lämnar man den gamla, som blir ledig.
async function releaseOthers(userKey, keepId) {
  const leaders = await readLeaders();
  for (const [id, l] of Object.entries(leaders)) {
    if (id !== keepId && l.key === userKey) await redis.hdel(LEADERS, id);
  }
}

async function seenAt(keys) {
  if (keys.length === 0) return {};
  const vals = await redis.mget(...keys.map((k) => `seen:${k}`));
  return Object.fromEntries(keys.map((k, i) => [k, Number(vals[i]) || 0]));
}

async function readChallenge(id) {
  if (typeof id !== 'string' || !/^[a-z0-9]{8,24}$/.test(id)) return null;
  return parse(await redis.get(`challenge:${id}`));
}

const saveChallenge = (c) => redis.set(`challenge:${c.id}`, JSON.stringify(c), { ex: CHALLENGE_TTL });

// En utmaning som ingen svarat på i tid räknas som obesvarad.
function statusOf(c) {
  if (c.status === 'pending' && Date.now() - c.created > ANSWER_SECONDS * 1000) return 'expired';
  return c.status;
}

const challengeView = (c) => ({
  id: c.id, continent: c.continent, fromName: c.fromName, robot: c.robot, toName: c.toName, status: statusOf(c),
});

// Topp 10 i en sorterad mängd (spelarnamn -> våning), plus var spelaren själv står.
async function topList(key, me) {
  const raw = await redis.zrange(key, 0, 9, { rev: true, withScores: true });
  const top = [];
  for (let i = 0; i < raw.length; i += 2) top.push({ name: raw[i], floor: Number(raw[i + 1]) || 0 });
  if (!me) return { top, mine: null };
  const [score, rank] = await Promise.all([redis.zscore(key, me), redis.zrevrank(key, me)]);
  return { top, mine: rank === null ? null : { rank: rank + 1, floor: Number(score) || 0 } };
}

module.exports = dispatch({
  // ---------- Topplistor: Utmaningstornet och veckans torn (se api/match finish) ----------
  tops: {
    method: 'GET',
    async handler(req) {
      const session = await sessionOf(req);
      const me = session ? session.user.name : null;
      const week = S.weekOf(Date.now());
      const season = S.seasonOf(Date.now());
      const [tower, weekly, trophies, wins, seasonTop, league] = await Promise.all([
        topList('tops:tower', me), topList(`tops:weekly:${week}`, me), topList('tops:trophies', me), topList(`tops:wins:${week}`, me),
        topList(`tops:season:${season.id}`, me), topList('tops:league', me),
      ]);
      return { loggedIn: !!session, week, tower, weekly, trophies, wins, season: seasonTop, seasonName: season.name, league };
    },
  },

  // ---------- Vänlistan ----------
  friends: {
    method: 'GET',
    async handler(req) {
      const session = await requireSession(req);
      return { friends: await friendList(session) };
    },
  },
  // Robotzoot: titta på någons zoo (?name=) och ge en stjärna — en per besökare och dag.
  zoo: {
    method: 'GET',
    async handler(req) {
      const key = friendKey((req.query || {}).name);
      const user = key && (await getUser(key));
      if (!user) throw new HttpError(404, 'Det finns ingen spelare som heter så.');
      const stars = Number(await redis.get(`zoostars:${key}`)) || 0;
      return { name: user.name, zoo: (user.acct && user.acct.zoo) || [], stars };
    },
  },
  'zoo-star': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const key = friendKey(body.name);
      if (!key || !(await getUser(key))) throw new HttpError(404, 'Det finns ingen spelare som heter så.');
      if (key === session.key) throw new HttpError(400, 'Du kan inte ge stjärnor till ditt eget zoo!');
      const day = new Date().toISOString().slice(0, 10);
      const added = await redis.sadd(`zoostar:${key}:${day}`, session.key);
      if (!added) throw new HttpError(409, 'Du har redan gett en stjärna i dag. Kom tillbaka i morgon!');
      await redis.expire(`zoostar:${key}:${day}`, 2 * 24 * 3600);
      const stars = await redis.incr(`zoostars:${key}`);
      return { stars };
    },
  },
  // Rymdinvasionen: hur många UFO:n hela staden har jagat bort under den pågående invasionen.
  invasion: {
    method: 'GET',
    async handler() {
      const inv = S.invasionAt(Date.now());
      return { slot: inv.slot, count: Number(await redis.get(`invasion:${inv.slot}`)) || 0, goal: S.INVASION_GOAL };
    },
  },
  // Helgmästerskapet: helgens topplista och förra helgens mästare (statyn på Torget).
  champion: {
    method: 'GET',
    async handler(req) {
      const w = S.champWeekend(Date.now());
      const raw = (await redis.zrange(`champ:${w.key}`, 0, 9, { rev: true, withScores: true })) || [];
      const top = [];
      for (let i = 0; i < raw.length; i += 2) top.push({ name: raw[i], points: Number(raw[i + 1]) || 0 });
      const last = (await redis.zrange(`champ:${w.prev}`, 0, 0, { rev: true, withScores: true })) || [];
      // Pågår ingen helg är "förra helgen" den som just var (w.key), annars helgen innan.
      const statueKey = w.active ? w.prev : w.key;
      const sRaw = statueKey === w.prev ? last : raw.slice(0, 2);
      let statue = null;
      if (sRaw.length) {
        const robot = await redis.get(`champbot:${statueKey}:${String(sRaw[0]).toLowerCase()}`);
        statue = { name: sRaw[0], points: Number(sRaw[1]) || 0, robot: S.robotById[robot] ? robot : 'bolt' };
      }
      return { active: w.active, key: w.key, top, statue };
    },
  },
  // Raidloggen: vem som raidat ens försvarare den senaste tiden (se api/match).
  raidlog: {
    method: 'GET',
    async handler(req) {
      const session = await requireSession(req);
      const raw = (await redis.lrange(`raidlog:${session.key}`, 0, 9)) || [];
      return { log: raw.map((x) => (typeof x === 'string' ? JSON.parse(x) : x)) };
    },
  },
  'friend-add': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const key = friendKey(body.name);
      if (!key) throw new HttpError(400, 'Skriv kompisens användarnamn (3–16 tecken).');
      if (key === session.key) throw new HttpError(400, 'Du kan inte lägga till dig själv!');
      if (!(await getUser(key))) throw new HttpError(404, 'Det finns ingen spelare som heter så.');
      if ((await redis.scard(`friends:${session.key}`)) >= FRIEND_MAX) throw new HttpError(409, `Du kan ha högst ${FRIEND_MAX} kompisar.`);
      await redis.sadd(`friends:${session.key}`, key);
      return { friends: await friendList(session) };
    },
  },
  'friend-remove': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const key = friendKey(body.name);
      if (key) await redis.srem(`friends:${session.key}`, key);
      return { friends: await friendList(session) };
    },
  },
  'friend-invite': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const key = friendKey(body.name);
      const room = typeof body.room === 'string' && /^[a-z0-9]{4}$/.test(body.room) ? body.room : null;
      if (!key || !room) throw new HttpError(400, 'Fel inbjudan.');
      if (!(await redis.sismember(`friends:${session.key}`, key))) throw new HttpError(400, 'Den spelaren finns inte i din vänlista.');
      if (await tooMany(`finvite:${session.key}`, 20, 600)) throw new HttpError(429, 'Du har bjudit in för många gånger. Vänta en stund.');
      await redis.set(`finvite:${key}`, JSON.stringify({ from: session.user.name, room, at: Date.now() }), { ex: FRIEND_INVITE_SECONDS });
      return { ok: true };
    },
  },

  // ---------- Världsbossen ----------
  worldboss: {
    method: 'GET',
    async handler(req) {
      return worldBossState(await sessionOf(req));
    },
  },
  'worldboss-claim': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const st = await worldBossState(session);
      const w = [st.cur, st.last].find((x) => x.canClaim);
      if (!w) throw new HttpError(400, 'Inget pris att hämta: världsbossen måste ha fallit, och du måste ha hjälpt till.');
      const r = S.claimWorldBoss(session.user.acct, w.week);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), medals: r.medals };
    },
  },

  // ---------- Arenakriget ----------
  arenawar: {
    method: 'GET',
    async handler(req) {
      const session = await sessionOf(req);
      const week = S.weekOf(Date.now());
      const arenas = await Promise.all(S.ARENAS.filter((a) => !a.monster).map(async (a) => {
        const raw = (await redis.zrange(`arenawar:${week}:${a.id}`, 0, 0, { rev: true, withScores: true })) || [];
        return { id: a.id, name: a.name, owner: raw[0] || null, wins: Number(raw[1]) || 0 };
      }));
      return { week, clan: (session && session.user.clan) || null, arenas };
    },
  },

  // ---------- Klanbossen ----------
  clanboss: {
    method: 'GET',
    async handler(req) {
      return clanBossState(await requireSession(req));
    },
  },
  'clanboss-claim': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const st = await clanBossState(session);
      const w = [st.cur, st.last].find((x) => x && x.canClaim);
      if (!w) throw new HttpError(400, 'Inget pris att hämta: klanbossen måste ha fallit, och du måste ha hjälpt till.');
      const r = S.claimClanBoss(session.user.acct, w.week, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  // Pokalhyllan: titta på någons pokaler, medaljer och bästa robotar (?name=).
  shelf: {
    method: 'GET',
    async handler(req) {
      const key = friendKey((req.query || {}).name);
      const user = key && (await getUser(key));
      if (!user) throw new HttpError(404, 'Det finns ingen spelare som heter så.');
      const a = user.acct || {};
      return { name: user.name, shelf: S.shelfOf(a) };
    },
  },

  // ---------- Klaner ----------
  clans: {
    method: 'GET',
    async handler(req) {
      const session = await sessionOf(req);
      const mine = session && session.user.clan ? await readClan(session.user.clan) : null;
      return { loggedIn: !!session, clan: mine ? await clanView(mine) : null, top: await topClans(), war: await clanWar(session) };
    },
  },

  // Vinnarpriset i klankriget (förra veckans vinnarklan, en gång per medlem och vecka).
  'clanwar-claim': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const war = await clanWar(session);
      if (!war.canClaim) throw new HttpError(400, war.claimNote || 'Din klan vann inte förra veckans krig.');
      const acct = session.user.acct;
      acct.clanWarClaimed = war.last.week;
      acct.coins = Math.min(1e9, (acct.coins || 0) + S.CLANWAR_COINS);
      acct.boxes = (acct.boxes || 0) + S.CLANWAR_BOXES;
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user) };
    },
  },

  'clan-create': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      if (session.user.clan && (await readClan(session.user.clan))) throw new HttpError(409, 'Du är redan med i en klan. Lämna den först.');
      if (await tooMany(`clan:${session.key}`, 10, 3600)) throw new HttpError(429, 'För många klaner på kort tid. Vänta en stund.');
      const name = cleanClanName(body.name);
      const id = `k${crypto.randomBytes(6).toString('hex')}`;
      if (!(await redis.set(`clanname:${name.toLowerCase()}`, id, { nx: true }))) throw new HttpError(409, 'Det finns redan en klan som heter så.');
      const clan = { id, name, owner: session.key, members: [{ key: session.key, name: session.user.name, joined: Date.now() }], created: Date.now() };
      await saveClan(clan);
      await redis.zadd('clans:points', { score: 0, member: id });
      session.user.clan = id;
      await saveUser(session.key, session.user);
      return { clan: await clanView(clan) };
    },
  },

  'clan-join': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      if (session.user.clan && (await readClan(session.user.clan))) throw new HttpError(409, 'Du är redan med i en klan. Lämna den först.');
      const name = cleanClanName(body.name);
      const clan = await readClan(await redis.get(`clanname:${name.toLowerCase()}`));
      if (!clan) throw new HttpError(404, 'Det finns ingen klan som heter så.');
      if (clan.members.length >= CLAN_MAX_MEMBERS) throw new HttpError(409, `Klanen är full (högst ${CLAN_MAX_MEMBERS} medlemmar).`);
      if (!clan.members.some((m) => m.key === session.key)) clan.members.push({ key: session.key, name: session.user.name, joined: Date.now() });
      await saveClan(clan);
      session.user.clan = clan.id;
      await saveUser(session.key, session.user);
      return { clan: await clanView(clan) };
    },
  },

  'clan-leave': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const clan = await readClan(session.user.clan);
      session.user.clan = null;
      await saveUser(session.key, session.user);
      if (!clan) return { ok: true };
      clan.members = clan.members.filter((m) => m.key !== session.key);
      if (clan.members.length === 0) {
        // Sista medlemmen gick: klanen finns inte längre.
        await Promise.all([redis.del(`clan:${clan.id}`), redis.del(`clanname:${clan.name.toLowerCase()}`), redis.zrem('clans:points', clan.id)]);
        return { ok: true };
      }
      if (clan.owner === session.key) clan.owner = clan.members[0].key; // den som varit med längst tar över
      await saveClan(clan);
      return { ok: true };
    },
  },

  // Sidan pingar med jämna mellanrum: räknar hur många som spelar, håller en beskyddare
  // "online" på kartan och berättar om en utmaning väntar. Gjord så billig som möjligt —
  // varje ping är några få databasanrop, och alla spelare pingar hela tiden.
  ping: {
    method: 'GET',
    async handler(req) {
      const q = req.query || {};
      const cid = validCid(q.cid);
      const now = Date.now();
      if (cid) await redis.zadd('online', { score: now, member: cid });
      if (Math.random() < 0.1) await redis.zremrangebyscore('online', 0, now - PING_ALIVE_MS);
      const online = await redis.zcount('online', now - PING_ALIVE_MS, '+inf');
      const out = { online, pvp: online >= PVP_MIN, pvpMin: PVP_MIN, incoming: null, outgoing: null };
      const session = await sessionOf(req);
      if (session) {
        await redis.set(`seen:${session.key}`, now, { ex: 30 * 24 * 3600 });
        const inv = parse(await redis.get(`finvite:${session.key}`));
        if (inv && now - inv.at < FRIEND_INVITE_SECONDS * 1000) out.invite = inv;
        const incId = await redis.get(`incoming:${session.key}`);
        if (incId) {
          const inc = await readChallenge(incId);
          if (inc && statusOf(inc) === 'pending') out.incoming = challengeView(inc);
        }
        if (q.waiting) {
          const o = await readChallenge(await redis.get(`outgoing:${session.key}`));
          if (o) out.outgoing = challengeView(o);
        }
      }
      return out;
    },
  },

  // Ställ dig i kö för en riktig motståndare. Väntar redan någon annan blir ni ihop direkt
  // (du går med i dennes rum); annars blir du den som väntar, med ett nytt rum.
  queue: {
    method: 'POST',
    async handler(req, res, body) {
      const cid = validCid(body.cid);
      if (!cid) throw new HttpError(400, 'Ogiltig klient.');
      const now = Date.now();
      const online = await redis.zcount('online', now - PING_ALIVE_MS, '+inf');
      if (online < PVP_MIN) return { room: null };
      const waiting = parse(await redis.getdel('mm:waiting'));
      if (waiting && waiting.cid !== cid && now - waiting.created < QUEUE_SECONDS * 1000) {
        return { room: waiting.room, role: 'guest' };
      }
      const room = `m${crypto.randomBytes(6).toString('hex')}`;
      // NX: hann någon annan ställa sig först precis nu, försök bli ihop med den i stället.
      const ok = await redis.set('mm:waiting', JSON.stringify({ cid, room, created: now }), { nx: true, ex: QUEUE_SECONDS });
      if (!ok) {
        const other = parse(await redis.getdel('mm:waiting'));
        if (other && other.cid !== cid) return { room: other.room, role: 'guest' };
        await redis.set('mm:waiting', JSON.stringify({ cid, room, created: now }), { ex: QUEUE_SECONDS });
      }
      return { room, role: 'host', seconds: QUEUE_SECONDS };
    },
  },

  // Lämna kön (t.ex. Tillbaka, eller ingen kom i tid).
  unqueue: {
    method: 'POST',
    async handler(req, res, body) {
      const cid = validCid(body.cid);
      const waiting = parse(await redis.get('mm:waiting'));
      if (cid && waiting && waiting.cid === cid) await redis.del('mm:waiting');
      return { ok: true };
    },
  },

  state: {
    method: 'GET',
    async handler(req) {
      const session = await sessionOf(req);
      const now = Date.now();
      const level = session ? session.user.acct.level || 1 : 1;
      if (session) await redis.set(`seen:${session.key}`, now, { ex: 30 * 24 * 3600 });
      const leaders = await readLeaders();
      const seen = await seenAt([...new Set(Object.values(leaders).map((l) => l.key))]);
      // Världsdelar man inte nått än får man inte veta något om — inte ens vem som beskyddar dem.
      const continents = S.CONTINENTS.map((c) => {
        if (level < c.level) return { id: c.id, locked: true, level: c.level };
        const l = leaders[c.id];
        if (!l) return { id: c.id, leader: null };
        const last = seen[l.key] || 0;
        return {
          id: c.id,
          leader: { name: l.name, robot: l.robot, since: l.since, me: !!session && l.key === session.key },
          online: now - last < ONLINE_MS,
          abandoned: now - last > ABANDONED_MS,
        };
      });
      let incoming = null;
      let outgoing = null;
      if (session) {
        const inc = await readChallenge(await redis.get(`incoming:${session.key}`));
        if (inc && statusOf(inc) === 'pending') incoming = challengeView(inc);
        const out = await readChallenge(await redis.get(`outgoing:${session.key}`));
        if (out) outgoing = challengeView(out);
      }
      return { level, continents, incoming, outgoing, loggedIn: !!session };
    },
  },

  // Bli beskyddare av en världsdel som ingen har — eller som någon lämnat i flera dagar.
  claim: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const c = continentFor(session.user, body.continent);
      const entry = JSON.stringify({ key: session.key, name: session.user.name, robot: session.user.acct.selected, since: Date.now() });
      const current = parse(await redis.hget(LEADERS, c.id));
      if (!current) {
        if (!(await redis.hsetnx(LEADERS, c.id, entry))) throw new HttpError(409, 'Någon hann före dig!');
      } else if (current.key === session.key) {
        await redis.hset(LEADERS, { [c.id]: entry }); // byter bara roboten som syns på kartan
      } else {
        const last = (await seenAt([current.key]))[current.key];
        if (Date.now() - last <= ABANDONED_MS) throw new HttpError(409, `${current.name} beskyddar redan ${c.name}. Utmana dem!`);
        await redis.hset(LEADERS, { [c.id]: entry });
      }
      await releaseOthers(session.key, c.id);
      return { ok: true };
    },
  },

  challenge: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const c = continentFor(session.user, body.continent);
      if (await tooMany(`challenge:${session.key}`, 15, 600)) throw new HttpError(429, 'Du har utmanat för många gånger. Vänta en stund.');
      const leader = parse(await redis.hget(LEADERS, c.id));
      if (!leader) throw new HttpError(409, `${c.name} har ingen beskyddare. Bli beskyddare direkt!`);
      if (leader.key === session.key) throw new HttpError(409, `Du beskyddar redan ${c.name}.`);
      const last = (await seenAt([leader.key]))[leader.key];
      if (Date.now() - last > ONLINE_MS) throw new HttpError(409, `${leader.name} är inte online just nu. Försök igen senare!`);
      const busy = await readChallenge(await redis.get(`incoming:${leader.key}`));
      if (busy && statusOf(busy) === 'pending' && busy.from !== session.key) {
        throw new HttpError(409, `${leader.name} har redan en utmaning. Försök igen om en stund.`);
      }
      const ch = {
        id: `c${crypto.randomBytes(6).toString('hex')}`, // bokstaven först: ett id med bara siffror skulle Upstash läsa tillbaka som ett tal
        continent: c.id,
        from: session.key,
        fromName: session.user.name,
        robot: session.user.acct.selected,
        to: leader.key,
        toName: leader.name,
        created: Date.now(),
        status: 'pending',
      };
      await saveChallenge(ch);
      await redis.set(`incoming:${leader.key}`, ch.id, { ex: ANSWER_SECONDS });
      await redis.set(`outgoing:${session.key}`, ch.id, { ex: CHALLENGE_TTL });
      return { challenge: challengeView(ch) };
    },
  },

  // Beskyddaren antar eller nekar.
  answer: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const ch = await readChallenge(body.id);
      if (!ch || ch.to !== session.key) throw new HttpError(404, 'Utmaningen finns inte längre.');
      if (statusOf(ch) !== 'pending') throw new HttpError(409, 'Utmaningen gäller inte längre.');
      const leader = parse(await redis.hget(LEADERS, ch.continent));
      if (!leader || leader.key !== session.key) throw new HttpError(409, 'Du är inte längre beskyddare där.');
      ch.status = body.accept ? 'accepted' : 'declined';
      await saveChallenge(ch);
      await redis.del(`incoming:${session.key}`);
      return { challenge: challengeView(ch) };
    },
  },

  // Utmanaren ångrar sig innan beskyddaren hunnit svara.
  cancel: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const ch = await readChallenge(body.id);
      if (!ch || ch.from !== session.key) return { ok: true };
      if (ch.status === 'pending') {
        ch.status = 'cancelled';
        await saveChallenge(ch);
        if ((await redis.get(`incoming:${ch.to}`)) === ch.id) await redis.del(`incoming:${ch.to}`);
      }
      return { ok: true };
    },
  },

  // Matchen är slut. Bara BESKYDDARENS egen sida kan lämna över titeln (genom att rapportera
  // att den förlorade) — ingen kan alltså ta en världsdel genom att bara påstå att den vann.
  result: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const ch = await readChallenge(body.id);
      if (!ch || ch.status !== 'accepted') return { ok: true, changed: false };
      if (ch.to !== session.key) return { ok: true, changed: false };
      ch.status = 'done';
      ch.winner = body.won ? 'leader' : 'challenger';
      await saveChallenge(ch);
      if (body.won) return { ok: true, changed: false };
      const leader = parse(await redis.hget(LEADERS, ch.continent));
      if (!leader || leader.key !== session.key) return { ok: true, changed: false };
      await redis.hset(LEADERS, {
        [ch.continent]: JSON.stringify({ key: ch.from, name: ch.fromName, robot: ch.robot, since: Date.now() }),
      });
      await releaseOthers(ch.from, ch.continent);
      return { ok: true, changed: true };
    },
  },
});
