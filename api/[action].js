// Kontorelaterade rutter som inte hör till jokern, en match eller vänmatchen: inloggning,
// konto, dagliga lådan, utrustning och att importera en gästsamling. Samlade i EN serverlös
// funktion (se dispatch() i _lib.js) för att hålla sig inom Vercels gräns på 12 funktioner.
const crypto = require('crypto');
const {
  dispatch, acctAction, requireSession, getUser, saveUser, makePassword, checkPassword,
  validateCredentials, createSession, destroySession, cookieHeader, tooMany, acctView,
  clock, randomFloat, S, HttpError, redis,
} = require('./_lib.js');

function dummyScrypt() {
  return new Promise((resolve) => crypto.scrypt('x', Buffer.alloc(16), 64, () => resolve()));
}

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}

module.exports = dispatch({
  me: {
    method: 'GET',
    async handler(req) {
      const session = await requireSession(req);
      return { username: session.user.name, acct: acctView(session.user) };
    },
  },

  register: {
    method: 'POST',
    async handler(req, res, body) {
      const { username, password } = validateCredentials(body);
      const key = username.toLowerCase();
      // Bara lyckade registreringar räknas mot gränsen, så en felstavning låser aldrig ute
      // en ny användare. Anti-spam-skyddet mot massregistrering sitter här i stället.
      if (await tooMany(`reg:${clientIp(req)}`, 10, 3600)) throw new HttpError(429, 'För många nya konton härifrån. Vänta en stund.');
      if (await getUser(key)) throw new HttpError(409, 'Användarnamnet är upptaget.');
      const { salt, hash } = await makePassword(password);
      const user = { name: username, salt, hash, created: Date.now(), acct: S.newAccount() };
      await saveUser(key, user);
      const token = await createSession(key);
      res.setHeader('Set-Cookie', cookieHeader(req, token, 30 * 24 * 3600));
      return { username, acct: acctView(user) };
    },
  },

  login: {
    method: 'POST',
    async handler(req, res, body) {
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const key = username.toLowerCase();
      if ((await tooMany(`login:${clientIp(req)}`, 20, 600)) || (await tooMany(`login:${key}`, 8, 600))) {
        throw new HttpError(429, 'För många försök. Vänta en stund.');
      }
      const user = await getUser(key);
      // Kör alltid en hash så att svarstiden inte avslöjar om användarnamnet finns.
      const ok = user ? await checkPassword(user, password) : (await dummyScrypt(), false);
      if (!ok) throw new HttpError(401, 'Fel användarnamn eller lösenord.');
      const token = await createSession(key);
      res.setHeader('Set-Cookie', cookieHeader(req, token, 30 * 24 * 3600));
      return { username: user.name, acct: acctView(user) };
    },
  },

  logout: {
    method: 'POST',
    async handler(req, res) {
      const session = await requireSession(req).catch(() => null);
      if (session) await destroySession(session.token);
      res.setHeader('Set-Cookie', cookieHeader(req, '', 0));
      return { ok: true };
    },
  },

  select: {
    method: 'POST',
    handler: acctAction((acct, body) => {
      if (S.count(acct, body.robot) > 0) acct.selected = body.robot;
      return {};
    }),
  },

  equip: {
    method: 'POST',
    handler: acctAction((acct, body) => S.equipItem(acct, typeof body.itemId === 'string' ? body.itemId : null)),
  },

  // Robotnivåer och skins — se upgradeRobot(), buySkin() och setSkin() i shared.js.
  upgrade: {
    method: 'POST',
    handler: acctAction((acct, body) => S.upgradeRobot(acct, typeof body.robot === 'string' ? body.robot : null)),
  },
  'buy-skin': {
    method: 'POST',
    handler: acctAction((acct, body) => S.buySkin(acct, typeof body.skin === 'string' ? body.skin : null)),
  },
  'story-restart': {
    method: 'POST',
    handler: acctAction((acct) => S.restartStory(acct)),
  },
  pet: {
    method: 'POST',
    handler: acctAction((acct, body) => S.setPet(acct, typeof body.pet === 'string' ? body.pet : null)),
  },
  dance: {
    method: 'POST',
    handler: acctAction((acct, body) => S.setDance(acct, typeof body.dance === 'string' ? body.dance : '')),
  },
  drone: {
    method: 'POST',
    handler: acctAction((acct, body) => S.setDrone(acct, typeof body.drone === 'string' ? body.drone : null)),
  },
  'set-skin': {
    method: 'POST',
    handler: acctAction((acct, body) => S.setSkin(acct, typeof body.robot === 'string' ? body.robot : null, typeof body.skin === 'string' ? body.skin : null)),
  },

  // Butiken — se buyItem() i shared.js. Mynten finns bara på servern.
  buy: {
    method: 'POST',
    handler: acctAction((acct, body) => S.buyItem(acct, typeof body.itemId === 'string' ? body.itemId : null)),
  },
  // Mimik: en beskrivning med egna ord blir utseende, storlek, styrka och attack — se describeMimik() i shared.js.
  'mimik-custom': {
    method: 'POST',
    handler: acctAction((acct, body) => S.setMimikCustom(acct, body.text, body.attack)),
  },
  // Robotbygget: sätt ihop en egen robot av tre robotar man äger (se setBygge i shared.js).
  'bygge-set': {
    method: 'POST',
    handler: acctAction((acct, body) => S.setBygge(acct, body.bygge)),
  },

  // Hemmet: vilka robotar som står på piedestalerna (se setHome i shared.js).
  'home-set': {
    method: 'POST',
    handler: acctAction((acct, body) => S.setHome(acct, body.show)),
  },

  // Samlaralbumet: hämta priset för en hel sida (se claimAlbum i shared.js).
  'album-claim': {
    method: 'POST',
    handler: acctAction((acct, body) => S.claimAlbum(acct, typeof body.type === 'string' ? body.type : null)),
  },

  'buy-box': {
    method: 'POST',
    handler: acctAction((acct, body) => S.buyBox(acct, typeof body.kind === 'string' ? body.kind : null)),
  },

  // Byteshandel med Handlaren — se trade() i shared.js.
  trade: {
    method: 'POST',
    handler: acctAction((acct, body) => S.trade(acct, body.give, typeof body.want === 'string' ? body.want : null)),
  },

  // Eventen (jul, påsk, halloween...) — se HOLIDAYS, claimAdvent() och openGift() i shared.js.
  // Hamnen och skattjakten — se Fiskesjön, Försvara staden, Skattjakten och Robotkortspelet i shared.js.
  'fish-cast': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.castFish(acct, Date.now(), randomFloat, clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'fish-reel': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.reelFish(acct, Date.now(), randomFloat, clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'defense-start': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.startDefense(acct, Date.now());
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'defense-finish': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.finishDefense(acct, body.waves, Date.now());
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'treasure-dig': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.digTreasure(acct, clock().today, Math.floor(Number(body.i)));
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  // Rymdhamnen: raketen, hemliga koder, banken, zoot och olympiaden (se shared.js).
  'rocket-build': { method: 'POST', handler: acctAction((acct) => S.buildRocket(acct)) },
  'code-redeem': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.redeemCode(session.user.acct, body.code, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'bank-move': { method: 'POST', handler: acctAction((acct, body) => S.bankMove(acct, body.n, clock().today)) },
  'zoo-set': { method: 'POST', handler: acctAction((acct, body) => S.setZoo(acct, body.ids)) },
  'olympics-quit': { method: 'POST', handler: acctAction((acct) => { acct.olympics = null; return {}; }) },
  // Lyckohjulet, Robotskolan och de hemliga rummen (se shared.js).
  'wheel-spin': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.spinWheel(session.user.acct, clock().today, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'school-train': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.trainRobot(session.user.acct, typeof body.robot === 'string' ? body.robot : '', typeof body.subject === 'string' ? body.subject : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'secret-room': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.enterSecretRoom(session.user.acct, typeof body.id === 'string' ? body.id : '', clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  // Husdjur, racerbanan, vattenlandet, berättelsen och rymdinvasionen (se shared.js).
  'pet-play': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.playPet(session.user.acct, Date.now());
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'car-finish': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.finishCarRace(session.user.acct, clock().today, body.place, body.secs);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'water-finish': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.finishWaterSlide(session.user.acct, clock().today, body.score);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'saga-restart': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.sagaRestart(session.user.acct);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'invasion-claim': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.claimInvasion(session.user.acct, S.invasionAt(Date.now()).slot, Number(await redis.get(`invasion:${S.invasionAt(Date.now()).slot}`)) || 0);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  // Drakägg, cirkusen, trolldrycker, helikoptern, Skattön och Nattmarknaden (se shared.js).
  'egg-find': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.findEgg(session.user.acct, clock().today, Math.floor(Number(body.i)));
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'hatch-start': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.startHatch(session.user.acct, Date.now());
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'hatch-claim': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.claimHatch(session.user.acct, Date.now(), randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'score-game': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.finishScoreGame(session.user.acct, clock().today, typeof body.id === 'string' ? body.id : '', body.score);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'garden-plant': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.plantSeed(session.user.acct, Date.now(), Math.floor(Number(body.plot)), typeof body.seed === 'string' ? body.seed : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'garden-harvest': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.harvestPlot(session.user.acct, Date.now(), Math.floor(Number(body.plot)), randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'detective-guess': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.detectiveGuess(session.user.acct, clock().today, typeof body.id === 'string' ? body.id : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'car-part': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.buyCarPart(session.user.acct, typeof body.id === 'string' ? body.id : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'car-paint': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.paintCar(session.user.acct, typeof body.color === 'string' ? body.color : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'fossil-dig': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.digFossil(session.user.acct, clock().today, Math.floor(Number(body.i)), randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'skeleton-wake': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.wakeSkeleton(session.user.acct, typeof body.id === 'string' ? body.id : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'santa-deliver': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.santaDeliver(session.user.acct, clock().today, body.n);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'santa-open': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.santaOpen(session.user.acct, clock().today, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'escape-finish': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.escapeFinish(session.user.acct, clock().today, body.secs);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'ninja-finish': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.ninjaFinish(session.user.acct, Math.floor(Number(body.belt)), body.secs);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'fusion-fuse': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.fuseRobots(session.user.acct, String(body.a || ''), String(body.b || ''));
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'league-claim': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.claimLeagueWeek(session.user.acct, clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'ai-style': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.setAiStyle(session.user.acct, body.style);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  superform: {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.unlockSuperform(session.user.acct, typeof body.id === 'string' ? body.id : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'tw-buy': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.buyTypeWeapon(session.user.acct, (typeof body.id === 'string' ? body.id : ''));
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'tw-equip': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.equipTypeWeapon(session.user.acct, (typeof body.id === 'string' ? body.id : '') || null);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'baby-make': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.makeBaby(session.user.acct, (typeof body.a === 'string' ? body.a : ''), (typeof body.b === 'string' ? body.b : ''), (typeof body.name === 'string' ? body.name : ''), (typeof body.sp === 'string' ? body.sp : ''));
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'potion-brew': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.brewPotion(session.user.acct, typeof body.id === 'string' ? body.id : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'potion-set': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.setPotion(session.user.acct, typeof body.id === 'string' ? body.id : null);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'heli-chest': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.heliChest(session.user.acct, clock().today, Math.floor(Number(body.i)));
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'dig': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.digIsland(session.user.acct, clock().today, body.x, body.y);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'night-buy': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.nightBuy(session.user.acct, Date.now(), typeof body.id === 'string' ? body.id : '', randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'night-dice': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.nightDice(session.user.acct, Date.now(), body.bet, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  // Evolution, smedjan och labyrinten (se shared.js).
  'evolve': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.evolveRobot(session.user.acct, typeof body.robot === 'string' ? body.robot : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'forge': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.forgeItem(session.user.acct, typeof body.id === 'string' ? body.id : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'melt': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.meltRobot(session.user.acct, typeof body.robot === 'string' ? body.robot : '');
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'maze-claim': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.claimMaze(session.user.acct, clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'cards-start': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.startCards(acct, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  'cards-play': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const acct = session.user.acct;
      const r = S.playCard(acct, Math.floor(Number(body.i)), randomFloat, clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), r };
    },
  },
  // Grottäventyret och Robotquizet — se startCave/openCaveChest och newQuiz/answerQuiz i shared.js.
  'cave-start': { method: 'POST', handler: acctAction((acct) => S.startCave(acct, randomFloat)) },
  'cave-leave': { method: 'POST', handler: acctAction((acct) => S.leaveCave(acct)) },
  'cave-chest': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const r = S.openCaveChest(session.user.acct, randomFloat);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), prize: r.prize };
    },
  },
  'quiz-new': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const r = S.newQuiz(session.user.acct, randomFloat, clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), quiz: r.quiz };
    },
  },
  'quiz-answer': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const r = S.answerQuiz(session.user.acct, Math.floor(Number(body.pick)), clock().today);
      if (r.error) throw new HttpError(400, r.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), answer: r };
    },
  },
  'advent-claim': {
    method: 'POST',
    handler: acctAction((acct) => S.claimAdvent(acct, clock().today)),
  },
  'gift-open': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const gift = S.openGift(session.user.acct, randomFloat, clock().today);
      if (gift.error) throw new HttpError(400, gift.error);
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), gift };
    },
  },

  'box-open': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const prize = S.openBox(session.user.acct, randomFloat, clock().today);
      if (!prize) throw new HttpError(400, 'Du har inga lådor.');
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), prize };
    },
  },

  'daily-claim': {
    method: 'POST',
    async handler(req) {
      const session = await requireSession(req);
      const ok = S.claimDaily(session.user.acct, clock().today);
      if (ok) await saveUser(session.key, session.user);
      return { acct: acctView(session.user), ok };
    },
  },

  // Lägger en gäst-samling (sparad i klientens webbläsare) till kontot. Insatsen skickas av
  // klienten och är alltså inte pålitlig i sig — hårt begränsad här så ingen kan hitta på en
  // jättesamling åt sig själv. Additivt: kan inte ta bort robotar, bara lägga till.
  'import-guest': {
    method: 'POST',
    async handler(req, res, body) {
      const session = await requireSession(req);
      const IMPORT_MAX_PER_ROBOT = 50;
      const IMPORT_MAX_ROBOTS = 200;
      const IMPORT_MAX_BOXES = 50;
      const inv = body.inv && typeof body.inv === 'object' && !Array.isArray(body.inv) ? body.inv : {};
      const boxes = Math.min(IMPORT_MAX_BOXES, Math.max(0, Math.floor(Number(body.boxes)) || 0));
      const toAdd = {};
      let total = 0;
      for (const id of Object.keys(S.robotById)) {
        const n = Math.min(IMPORT_MAX_PER_ROBOT, Math.max(0, Math.floor(Number(inv[id])) || 0));
        if (n > 0) { toAdd[id] = n; total += n; }
      }
      if (total > IMPORT_MAX_ROBOTS) throw new HttpError(400, `Kan bara importera upp till ${IMPORT_MAX_ROBOTS} robotar åt gången.`);
      for (const [id, n] of Object.entries(toAdd)) {
        for (let i = 0; i < n; i++) S.addRobot(session.user.acct, id);
      }
      session.user.acct.boxes += boxes;
      await saveUser(session.key, session.user);
      return { acct: acctView(session.user), imported: { inv: toAdd, boxes } };
    },
  },
});
