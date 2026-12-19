// Matcher mot AI: start och avslut, samlade i EN serverlös funktion (se dispatch() i
// _lib.js) för att hålla sig inom Vercels gräns på 12 funktioner.
const crypto = require('crypto');
const { dispatch, requireSession, saveUser, acctView, randomFloat, redis, S, HttpError, clock } = require('../_lib.js');

const MATCH_TTL_SECONDS = 30 * 60; // en övergiven match glöms bort efter 30 minuter
const MIN_MATCH_MS = 5000;
const CLAN_BONUS_COINS = 3;       // extra mynt per vinst för den som är med i en klan         // en match som "tog" kortare än så kan inte ha spelats på riktigt

module.exports = dispatch({
  start: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const { robot, mode } = body;
      const acct = session.user.acct;
      const wantMode = ['stake', 'boss', 'monster', 'street', 'tower', 'weekly', 'team', 'tourney', 'event', 'daily', 'wchallenge', 'story', 'survival', 'mini', 'master', 'bossrush', 'xmas', 'holiday', 'worldboss', 'cave', 'olympics'].includes(mode) ? mode : 'normal';
      // Dagens utmaning: dagen bestäms av servern, aldrig av klienten.
      const target = wantMode === 'daily' ? clock().today
        : typeof body.target === 'string' ? body.target : typeof body.monsterId === 'string' ? body.monsterId : null;
      const match = S.startMatch(acct, robot, wantMode, randomFloat, target);
      if (match.error) throw new HttpError(400, match.error);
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
        // Världsbossen: man hinner inte göra mer skada än tiden räcker till.
        wbDmg: Math.min(Math.floor(((Date.now() - entry.startedAt) / 1000) * S.WORLDBOSS_DPS_MAX), Math.floor(Number(rawExtra.wbDmg)) || 0),
      };
      const result = S.finishMatch(session.user.acct, entry.match, won === true, randomFloat, clock().today, perfect === true, extra);
      // Klan: varje vinst ger klanpoäng (mer för svårare motståndare) och lite extra mynt.
      if (result.won && session.user.clan) {
        const opp = S.robotById[entry.match.opp];
        const points = opp && opp.royal ? 10 : entry.match.boss ? 3 : entry.match.monster ? 2 : 1;
        await redis.zincrby('clans:points', points, session.user.clan).catch(() => {});
        // Klankriget: samma poäng i veckans krig (sparas i två månader).
        const warKey = `clanwar:${S.weekOf(Date.now())}`;
        await redis.zincrby(warKey, points, session.user.clan).catch(() => {});
        await redis.expire(warKey, 60 * 24 * 3600).catch(() => {});
        session.user.acct.coins = (session.user.acct.coins || 0) + CLAN_BONUS_COINS;
        result.coins = (result.coins || 0) + CLAN_BONUS_COINS;
        result.clanPoints = points;
      }
      const name = session.user.name;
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
