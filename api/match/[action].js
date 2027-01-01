// Matcher mot AI: start och avslut, samlade i EN serverlös funktion (se dispatch() i
// _lib.js) för att hålla sig inom Vercels gräns på 12 funktioner.
const crypto = require('crypto');
const { dispatch, requireSession, saveUser, acctView, randomFloat, redis, S, HttpError, clock, getUser } = require('../_lib.js');

const MATCH_TTL_SECONDS = 30 * 60; // en övergiven match glöms bort efter 30 minuter
const MIN_MATCH_MS = 5000;
const CLAN_BONUS_COINS = 3;       // extra mynt per vinst för den som är med i en klan         // en match som "tog" kortare än så kan inte ha spelats på riktigt

// Raid: en match mot en kompis försvarare (kompisens valda robot, med nivå, evolution och
// skola). Bara mot någon på ens vänlista, en gång per kompis och dag, högst S.RAID_MAX per dag.
const raidDay = () => clock().today;
async function raidMatch(session, robot, target) {
  const key = typeof target === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(target) ? target.toLowerCase() : null;
  if (!key || !(await redis.sismember(`friends:${session.key}`, key))) return { error: 'Du kan bara raida någon på din vänlista.' };
  const friend = await getUser(key);
  if (!friend || !friend.acct) return { error: 'Det finns ingen spelare som heter så.' };
  const day = raidDay();
  if (await redis.get(`raid:${session.key}:${key}:${day}`)) return { error: `Du har redan raidat ${friend.name} i dag. Försök igen i morgon!` };
  if ((Number(await redis.get(`raids:${session.key}:${day}`)) || 0) >= S.RAID_MAX) return { error: `Du har raidat ${S.RAID_MAX} gånger i dag — det räcker för i dag!` };
  const acct = session.user.acct;
  if (!acct.inv || !acct.inv[robot]) return { error: 'Du har inte den roboten.' };
  const fa = friend.acct;
  const opp = fa.selected && S.robotById[fa.selected] && !S.robotById[fa.selected].monster ? fa.selected : Object.keys(fa.inv || { bolt: 1 })[0];
  acct.selected = robot;
  const oppMods = { lv: (fa.robotLv && fa.robotLv[opp]) || 1, evo: (fa.evo && fa.evo[opp]) || 0, school: (fa.school && fa.school[opp]) || null };
  return { robot, stake: false, opp, raid: key, raidName: friend.name, oppMods, oppStyle: fa.aiStyle || null };
}

module.exports = dispatch({
  start: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const { robot, mode } = body;
      const acct = session.user.acct;
      const wantMode = ['stake', 'boss', 'monster', 'street', 'tower', 'weekly', 'team', 'tourney', 'event', 'daily', 'wchallenge', 'story', 'survival', 'mini', 'master', 'bossrush', 'xmas', 'holiday', 'worldboss', 'cave', 'olympics', 'saga', 'ufo', 'champ', 'final', 'clanboss', 'chaos', 'newyear', 'chain', 'month', 'hill', 'floor', 'revenge', 'tornado', 'freeze', 'crystal', 'flood', 'ghost', 'vote', 'zombie', 'mirror', 'dice', 'balls', 'castle', 'daynight', 'scrap', 'prank', 'masters'].includes(mode) ? mode : 'normal';
      // Dagens utmaning: dagen bestäms av servern, aldrig av klienten.
      const target = wantMode === 'daily' ? clock().today
        : typeof body.target === 'string' || Number.isInteger(body.target) ? body.target : typeof body.monsterId === 'string' ? body.monsterId : null;
      const match = mode === 'raid' ? await raidMatch(session, robot, body.target) : S.startMatch(acct, robot, wantMode, randomFloat, target);
      if (match.error) throw new HttpError(400, match.error);
      if (match.clanboss) {
        // Klanbossen: bara för den som är med i en klan, och bara så länge klanens boss lever.
        if (!session.user.clan) throw new HttpError(400, 'Gå med i en klan först — klanbossen slåss man mot tillsammans med sin klan.');
        match.clan = session.user.clan;
        if ((Number(await redis.get(`cb:${match.clan}:${match.clanboss}:dmg`)) || 0) >= S.CLANBOSS_HP) throw new HttpError(400, 'Din klan har redan fällt veckans klanboss! Hämta priset i klanbossens rum.');
      }
      if (match.worldboss && (Number(await redis.get(`wb:${match.worldboss}:dmg`)) || 0) >= S.WORLDBOSS_HP) {
        throw new HttpError(400, 'Veckans världsboss har redan fallit! En ny kommer på måndag.');
      }
      const token = crypto.randomBytes(16).toString('hex');
      await redis.set(`match:${token}`, JSON.stringify({ key: session.key, match, startedAt: Date.now() }), { ex: MATCH_TTL_SECONDS });
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), match: { token, ...match } };
    },
  },

  finish: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const { token, won, perfect } = body;
      const rawExtra = body.extra && typeof body.extra === 'object' ? body.extra : {};
      const raw = typeof token === 'string' ? await redis.get(`match:${token}`) : null;
      const entry = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      if (!entry || entry.key !== session.key) throw new HttpError(400, 'Ingen match pågår.');
      if (Date.now() - entry.startedAt < MIN_MATCH_MS) throw new HttpError(400, 'Matchen var för kort.');
      await redis.del(`match:${token}`);
      // Överlevnad: man hinner inte klara fler vågor än tiden räcker till.
      const maxWaves = Math.floor((Date.now() - entry.startedAt) / S.SURVIVAL_WAVE_MS);
      const extra = {
        waves: Math.min(maxWaves, Math.floor(Number(rawExtra.waves)) || 0),
        // Bossrush: man hinner inte besegra fler bossar än tiden räcker till.
        rush: Math.min(Math.floor((Date.now() - entry.startedAt) / S.BOSSRUSH_MS), Math.floor(Number(rawExtra.rush)) || 0),
        jumps: Math.floor(Number(rawExtra.jumps)) || 0,
        noPunch: rawExtra.noPunch === true,
        lowHp: rawExtra.lowHp === true,
        hpLeft: Number(rawExtra.hpLeft) || 0,
        // Kungen av kullen: man kan inte ha stått på kullen längre än matchen pågått.
        hill: Math.min(Math.floor((Date.now() - entry.startedAt) / 1000), Math.floor(Number(rawExtra.hill)) || 0),
        // Världsbossen: man hinner inte göra mer skada än tiden räcker till.
        // Under invasionen i staden räknas skadan dubbelt (se S.bossInvasionAt).
        wbDmg: Math.min(Math.floor(((Date.now() - entry.startedAt) / 1000) * S.WORLDBOSS_DPS_MAX), Math.floor(Number(rawExtra.wbDmg)) || 0) * (entry.match.invasion ? 2 : 1),
      };
      const result = S.finishMatch(session.user.acct, entry.match, won === true, randomFloat, clock().today, perfect === true, extra);
      // Klan: varje vinst ger klanpoäng (mer för svårare motståndare) och lite extra mynt.
      if (result.won && session.user.clan) {
        const opp = S.robotById[entry.match.opp];
        const points = opp && opp.royal ? 10 : entry.match.boss ? 3 : entry.match.monster ? 2 : 1;
        await redis.zincrby('clans:points', points, session.user.clan).catch(() => {});
        // Klankriget: samma poäng i veckans krig (sparas i två månader).
        const warKey = `clanwar:${S.weekOf(Date.now())}`;
        // Helgkrig (fredag–söndag): dubbla krigspoäng.
        await redis.zincrby(warKey, S.isWarWeekend(Date.now()) ? points * 2 : points, session.user.clan).catch(() => {});
        await redis.expire(warKey, 60 * 24 * 3600).catch(() => {});
        session.user.acct.coins = (session.user.acct.coins || 0) + CLAN_BONUS_COINS;
        result.coins = (result.coins || 0) + CLAN_BONUS_COINS;
        result.clanPoints = points;
      }
      const name = session.user.name;
      // Rymdinvasionen: varje besegrat UFO räknas för hela staden.
      if (result.ufo) {
        await redis.incr(`invasion:${result.ufo.slot}`);
        await redis.expire(`invasion:${result.ufo.slot}`, 3 * 3600);
      }
      // Helgmästerskapet: poängen till helgens topplista, och vilken robot man spelade med (statyn).
      if (result.champ && entry.match.champ) {
        const ck = entry.match.champ.key;
        await redis.zadd(`champ:${ck}`, { score: result.champ.points, member: name });
        await redis.set(`champbot:${ck}:${name.toLowerCase()}`, entry.match.robot, { ex: 30 * 24 * 3600 });
        await redis.expire(`champ:${ck}`, 30 * 24 * 3600);
      }
      // Raid: vinst ger mynt; kompisen får se vem som raidade (raidlog), men förlorar ingenting.
      if (entry.match.raid) {
        const day = raidDay();
        const fk = entry.match.raid;
        await redis.set(`raid:${session.key}:${fk}:${day}`, 1, { ex: 2 * 24 * 3600 });
        await redis.incr(`raids:${session.key}:${day}`);
        await redis.expire(`raids:${session.key}:${day}`, 2 * 24 * 3600);
        if (result.won) {
          session.user.acct.coins = (session.user.acct.coins || 0) + S.RAID_COINS;
          result.coins = (result.coins || 0) + S.RAID_COINS;
          session.user.acct.stats = session.user.acct.stats || {};
          session.user.acct.stats.raids = (session.user.acct.stats.raids || 0) + 1;
          if (!session.user.acct.medals.includes('raider') && session.user.acct.stats.raids >= 10) { session.user.acct.medals.push('raider'); result.medals = [...(result.medals || []), 'raider']; }
        }
        result.raid = { name: entry.match.raidName, won: result.won, coins: result.won ? S.RAID_COINS : 0 };
        await redis.lpush(`raidlog:${fk}`, JSON.stringify({ by: name, won: result.won, robot: entry.match.robot, at: Date.now() }));
        await redis.ltrim(`raidlog:${fk}`, 0, 9);
        await redis.expire(`raidlog:${fk}`, 14 * 24 * 3600);
      }
      // Arenakriget: klanens vinster på banan. Äger klanen redan banan blir det bonusmynt.
      const arena = rawExtra.arena;
      if (result.won && session.user.clan && S.warArena(arena) && !entry.match.mini) {
        const k = `arenawar:${S.weekOf(Date.now())}:${arena}`;
        const lead = (await redis.zrange(k, 0, 0, { rev: true })) || [];
        if (lead[0] === session.user.clan) {
          const acct = session.user.acct;
          acct.coins = Math.min(1e9, (acct.coins || 0) + S.ARENA_OWNER_COINS);
          result.coins = (result.coins || 0) + S.ARENA_OWNER_COINS;
          result.arenaBonus = S.ARENA_OWNER_COINS;
        }
        await redis.zincrby(k, 1, session.user.clan);
        await redis.expire(k, 21 * 24 * 3600);
      }
      // Klanbossen: skadan dras från klanens gemensamma liv, och den som hjälpt till får hämta priset.
      if (entry.match.clanboss && entry.match.clan && result.wbDmg > 0) {
        const k = `cb:${entry.match.clan}:${entry.match.clanboss}`;
        const total = await redis.incrby(`${k}:dmg`, result.wbDmg);
        if (total - result.wbDmg < S.CLANBOSS_HP) {
          await redis.zincrby(`${k}:hit`, result.wbDmg, name);
          if (total >= S.CLANBOSS_HP) result.cbKilled = true;
        } else result.wbDmg = 0;
        await redis.expire(`${k}:dmg`, 21 * 24 * 3600);
        await redis.expire(`${k}:hit`, 21 * 24 * 3600);
      }
      // Världsbossen: skadan dras från det gemensamma livet (bara så länge den lever).
      if (entry.match.worldboss && result.wbDmg > 0) {
        const wk = entry.match.worldboss;
        const total = await redis.incrby(`wb:${wk}:dmg`, result.wbDmg);
        if (total - result.wbDmg < S.WORLDBOSS_HP) {
          await redis.zincrby(`wb:${wk}:hit`, result.wbDmg, name);
          if (total >= S.WORLDBOSS_HP) { result.wbKilled = true; await redis.set(`wb:${wk}:killer`, name, { ex: 21 * 24 * 3600 }); }
        } else result.wbDmg = 0;
        await redis.expire(`wb:${wk}:dmg`, 21 * 24 * 3600);
        await redis.expire(`wb:${wk}:hit`, 21 * 24 * 3600);
      }
      // Topplistorna: högsta klarade våningen i tornet, och i veckans torn (en lista per vecka).
      if (result.tower) await redis.zadd('tops:tower', { gt: true }, { score: result.tower, member: name }).catch(() => {});
      if (result.tourneyWon) await redis.zincrby('tops:trophies', 1, name).catch(() => {});
      if (result.lp) await redis.zadd('tops:league', { score: session.user.acct.lp || 0, member: name }).catch(() => {});
      if (result.seasonUps && result.seasonUps.length) {
        const season = session.user.acct.season;
        const seasonKey = `tops:season:${season.id}`;
        await redis.zadd(seasonKey, { gt: true }, { score: season.level, member: name }).catch(() => {});
        await redis.expire(seasonKey, 120 * 24 * 3600).catch(() => {});
      }
      if (result.won) {
        const winsKey = `tops:wins:${S.weekOf(Date.now())}`;
        await redis.zincrby(winsKey, 1, name).catch(() => {});
        await redis.expire(winsKey, 21 * 24 * 3600).catch(() => {});
      }
      if (result.weekly) {
        const key = `tops:weekly:${entry.match.weekly.week}`;
        await redis.zadd(key, { gt: true }, { score: result.weekly, member: name }).catch(() => {});
        await redis.expire(key, 21 * 24 * 3600).catch(() => {});
      }
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), result };
    },
  },
});
