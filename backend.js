// Två sätt att spara och styra spelarens konto, med samma anrop:
//  - LocalBackend: allt sparas i webbläsaren (spela utan konto, funkar utan server).
//  - RemoteBackend: kontot ligger på servern och alla ändringar går via API:t.
// Alla metoder returnerar { acct, ... } där acct är kontot enligt Shared.view.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./shared.js'));
  else root.Backend = factory(root.Shared);
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const STORE_KEY = 'robotbattle.v2';
  const OLD_STORE_KEY = 'robotbattle.v1';

  function todayKey() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function minutesToMidnight() {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return Math.ceil((midnight - now) / 60000);
  }

  function readJson(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch (e) {
      return null;
    }
  }

  // Läser gästsamlingen som sparats i den här webbläsaren, utan att skapa en LocalBackend.
  // Används för att erbjuda "importera till kontot" efter inloggning. Ger null om det inte
  // finns något utöver startroboten (inget värt att importera).
  function readGuestSave() {
    const v2 = readJson(STORE_KEY);
    const v1 = v2 ? null : readJson(OLD_STORE_KEY);
    let acct = null;
    if (v2) acct = S.sanitize(v2);
    else if (v1 && Array.isArray(v1.owned)) acct = S.sanitize({ inv: Object.fromEntries(v1.owned.map((id) => [id, 1])) });
    if (!acct) return null;
    const onlyDefault = acct.boxes === 0 && Object.keys(acct.inv).length === 1 && acct.inv.bolt === 1;
    return onlyDefault ? null : acct;
  }

  function clearGuestSave() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch (e) {
      // Ingen fara att låta den vara kvar om den inte går att rensa.
    }
  }

  class LocalBackend {
    constructor() {
      this.kind = 'local';
      this.username = null;
      this.acct = S.newAccount();
      this.match = null;
    }

    view() {
      return S.view(this.acct, todayKey(), minutesToMidnight());
    }

    save() {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(this.acct));
      } catch (e) {
        // Sparning är valfri, till exempel i privat läge.
      }
    }

    async load() {
      const v2 = readJson(STORE_KEY);
      const v1 = v2 ? null : readJson(OLD_STORE_KEY);
      if (v2) {
        this.acct = S.sanitize(v2);
      } else if (v1 && Array.isArray(v1.owned)) {
        this.acct = S.sanitize({ inv: Object.fromEntries(v1.owned.map((id) => [id, 1])), selected: v1.selected });
      }
      return { acct: this.view() };
    }

    async select(robot) {
      if (S.count(this.acct, robot) > 0) this.acct.selected = robot;
      this.save();
      return { acct: this.view() };
    }

    async startMatch(robot, mode, target) {
      const match = S.startMatch(this.acct, robot, mode, Math.random, target);
      if (match.error) throw new Error(match.error);
      this.match = match;
      this.save();
      return { acct: this.view(), match: { token: 'local', ...match } };
    }

    async equipItem(itemId) {
      const result = S.equipItem(this.acct, itemId);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async trade(give, want) {
      const result = S.trade(this.acct, give, want);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async buyItem(itemId) {
      const result = S.buyItem(this.acct, itemId);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async buyBox(kind) {
      const result = S.buyBox(this.acct, kind);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setBygge(bygge) {
      const result = S.setBygge(this.acct, bygge);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setHome(show) {
      const result = S.setHome(this.acct, show);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async claimAlbum(type) {
      const result = S.claimAlbum(this.acct, type);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setMimikCustom(text, attack) {
      const result = S.setMimikCustom(this.acct, text, attack);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async upgradeRobot(robot) {
      const result = S.upgradeRobot(this.acct, robot);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async restartStory() {
      const result = S.restartStory(this.acct);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setDrone(drone) {
      const result = S.setDrone(this.acct, drone);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setDance(dance) {
      const result = S.setDance(this.acct, dance);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setPet(pet) {
      const result = S.setPet(this.acct, pet);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async buySkin(skin) {
      const result = S.buySkin(this.acct, skin);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setSkin(robot, skin) {
      const result = S.setSkin(this.acct, robot, skin);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async harbor(fn) {
      const r = fn(this.acct);
      if (r && r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), r };
    }
    fishCast() { return this.harbor((a) => S.castFish(a, Date.now(), Math.random, todayKey())); }
    fishReel() { return this.harbor((a) => S.reelFish(a, Date.now(), Math.random, todayKey())); }
    defenseStart() { return this.harbor((a) => S.startDefense(a, Date.now())); }
    defenseFinish(waves) { return this.harbor((a) => S.finishDefense(a, waves, Date.now())); }
    treasureDig(i) { return this.harbor((a) => S.digTreasure(a, todayKey(), i)); }
    cardsStart() { return this.harbor((a) => S.startCards(a, Math.random)); }
    cardsPlay(i) { return this.harbor((a) => S.playCard(a, i, Math.random, todayKey())); }
    rocketBuild() { return this.harbor((a) => S.buildRocket(a)); }
    spinWheel() { return this.harbor((a) => S.spinWheel(a, todayKey(), Math.random)); }
    evolve(robot) { return this.harbor((a) => S.evolveRobot(a, robot)); }
    petPlay() { return this.harbor((a) => S.playPet(a, Date.now())); }
    eggFind(i) { return this.harbor((a) => S.findEgg(a, todayKey(), i)); }
    hatchStart() { return this.harbor((a) => S.startHatch(a, Date.now())); }
    hatchClaim() { return this.harbor((a) => S.claimHatch(a, Date.now(), Math.random)); }
    scoreGame(id, score) { return this.harbor((a) => S.finishScoreGame(a, todayKey(), id, score)); }
    potionBrew(id) { return this.harbor((a) => S.brewPotion(a, id)); }
    buyTypeWeapon(id) { return this.harbor((a) => S.buyTypeWeapon(a, id)); }
    unlockSuperform(id) { return this.harbor((a) => S.unlockSuperform(a, id)); }
    equipTypeWeapon(id) { return this.harbor((a) => S.equipTypeWeapon(a, id)); }
    makeBaby(a, b, name, sp) { return this.harbor((x) => S.makeBaby(x, a, b, name, sp)); }
    setAiStyle(style) { return this.harbor((a) => S.setAiStyle(a, style)); }
    fuseRobots(a, b) { return this.harbor((acct) => S.fuseRobots(acct, a, b)); }
    leagueClaim() { return this.harbor((a) => S.claimLeagueWeek(a, todayKey())); }
    santaDeliver(n) { return this.harbor((a) => S.santaDeliver(a, todayKey(), n)); }
    santaOpen() { return this.harbor((a) => S.santaOpen(a, todayKey(), Math.random)); }
    escapeFinish(secs) { return this.harbor((a) => S.escapeFinish(a, todayKey(), secs)); }
    ninjaFinish(belt, secs) { return this.harbor((a) => S.ninjaFinish(a, belt, secs)); }
    fossilDig(i) { return this.harbor((a) => S.digFossil(a, todayKey(), i, Math.random)); }
    skeletonWake(id) { return this.harbor((a) => S.wakeSkeleton(a, id)); }
    carPart(id) { return this.harbor((a) => S.buyCarPart(a, id)); }
    carPaint(color) { return this.harbor((a) => S.paintCar(a, color)); }
    gardenPlant(plot, seed) { return this.harbor((a) => S.plantSeed(a, Date.now(), plot, seed)); }
    gardenHarvest(plot) { return this.harbor((a) => S.harvestPlot(a, Date.now(), plot, Math.random)); }
    detectiveGuess(id) { return this.harbor((a) => S.detectiveGuess(a, todayKey(), id)); }
    potionSet(id) { return this.harbor((a) => S.setPotion(a, id)); }
    heliChest(i) { return this.harbor((a) => S.heliChest(a, todayKey(), i)); }
    dig(x, y) { return this.harbor((a) => S.digIsland(a, todayKey(), x, y)); }
    nightBuy(id) { return this.harbor((a) => S.nightBuy(a, Date.now(), id, Math.random)); }
    nightDice(bet) { return this.harbor((a) => S.nightDice(a, Date.now(), bet, Math.random)); }
    carFinish(place, secs) { return this.harbor((a) => S.finishCarRace(a, todayKey(), place, secs)); }
    waterFinish(score) { return this.harbor((a) => S.finishWaterSlide(a, todayKey(), score)); }
    sagaRestart() { return this.harbor((a) => S.sagaRestart(a)); }
    // Utan inloggning är man ensam i staden: varje UFO räknas som fem (fem UFO:n räcker för lådan).
    invasionClaim() { return this.harbor((a) => { const inv = S.invasionAt(Date.now()); return S.claimInvasion(a, inv.slot, S.ufoHits(a, inv.slot).length * Math.ceil(S.INVASION_GOAL / 6)); }); }
    async invasion() { const inv = S.invasionAt(Date.now()); return { slot: inv.slot, count: S.ufoHits(this.acct, inv.slot).length * Math.ceil(S.INVASION_GOAL / 6), goal: S.INVASION_GOAL }; }
    async champion() { const w = S.champWeekend(Date.now()); const st = S.champState(this.acct, w.key); return { active: w.active, key: w.key, top: st.played ? [{ name: 'Du', points: st.points }] : [], statue: null, local: true }; }
    forge(id) { return this.harbor((a) => S.forgeItem(a, id)); }
    melt(robot) { return this.harbor((a) => S.meltRobot(a, robot)); }
    mazeClaim() { return this.harbor((a) => S.claimMaze(a, todayKey())); }
    async raidLog() { return { log: [] }; }
    trainRobot(robot, subject) { return this.harbor((a) => S.trainRobot(a, robot, subject)); }
    secretRoom(id) { return this.harbor((a) => S.enterSecretRoom(a, id, todayKey())); }
    redeemCode(code) { return this.harbor((a) => S.redeemCode(a, code, Math.random)); }
    bankMove(n) { return this.harbor((a) => S.bankMove(a, n, todayKey())); }
    zooSet(ids) { return this.harbor((a) => S.setZoo(a, ids)); }
    olympicsQuit() { return this.harbor((a) => { a.olympics = null; return {}; }); }
    async zooVisit() { throw new Error('Logga in för att besöka andras zoo.'); }
    async shelfVisit() { throw new Error('Logga in för att besöka andras pokalhyllor.'); }
    async arenaWar() { throw new Error('Logga in och gå med i en klan för att vara med i arenakriget.'); }
    async clanBoss() { throw new Error('Logga in och gå med i en klan för att slåss mot klanbossen.'); }
    async clanBossClaim() { throw new Error('Logga in och gå med i en klan först.'); }
    async zooStar() { throw new Error('Logga in för att ge stjärnor.'); }
    async caveStart() { return this.acctDo(S.startCave(this.acct, Math.random)); }
    async caveLeave() { return this.acctDo(S.leaveCave(this.acct)); }
    async caveChest() {
      const r = S.openCaveChest(this.acct, Math.random);
      if (r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), prize: r.prize };
    }
    async quizNew() {
      const r = S.newQuiz(this.acct, Math.random, todayKey());
      if (r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), quiz: r.quiz };
    }
    async quizAnswer(pick) {
      const r = S.answerQuiz(this.acct, pick, todayKey());
      if (r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), answer: r };
    }
    async acctDo(r) {
      if (r && r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view() };
    }

    async claimAdvent() {
      const result = S.claimAdvent(this.acct, todayKey());
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async openGift() {
      const gift = S.openGift(this.acct, Math.random, todayKey());
      if (gift.error) throw new Error(gift.error);
      await this.save();
      return { acct: this.view(), gift };
    }

    async finishMatch(match, won, perfect, extra) {
      if (!this.match) throw new Error('Ingen match pågår.');
      const result = S.finishMatch(this.acct, this.match, won, Math.random, todayKey(), perfect, extra);
      this.match = null;
      this.save();
      return { acct: this.view(), result };
    }

    async openBox() {
      const prize = S.openBox(this.acct, Math.random, todayKey());
      if (!prize) throw new Error('Du har inga lådor.');
      this.save();
      return { acct: this.view(), prize };
    }

    async claimDaily() {
      const ok = S.claimDaily(this.acct, todayKey());
      this.save();
      return { acct: this.view(), ok };
    }

    async nameWildcard(name) {
      const result = S.nameWildcard(this.acct, name);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async chooseWildcardSpecial(type) {
      const result = S.chooseWildcardSpecial(this.acct, type);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setCustomWildcardAttack(type, name, desc, dmg, heal, types) {
      const result = S.setCustomWildcardSpecial(this.acct, type, name, desc, dmg, heal, types);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setWildcardColor(hex) {
      const result = S.setWildcardColor(this.acct, hex);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setWildcardHead(head) {
      const result = S.setWildcardHead(this.acct, head);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }

    async setWildcardExtra(extra) {
      const result = S.setWildcardExtra(this.acct, extra);
      if (result.error) throw new Error(result.error);
      this.save();
      return { acct: this.view() };
    }
  }

  class RemoteBackend {
    constructor() {
      this.kind = 'remote';
      this.username = null;
    }

    async api(path, body) {
      const options = { credentials: 'same-origin' };
      if (body !== undefined) {
        options.method = 'POST';
        options.headers = { 'Content-Type': 'application/json' };
        options.body = JSON.stringify(body);
      }
      const res = await fetch(path, options);
      let data = null;
      try {
        data = await res.json();
      } catch (e) {
        // Svar utan JSON hanteras nedan.
      }
      if (!res.ok) {
        const err = new Error((data && data.error) || `Serverfel (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return data;
    }

    // Returnerar { acct } om man är inloggad, annars null.
    async me() {
      try {
        const data = await this.api('/api/me');
        this.username = data.username;
        return { acct: data.acct };
      } catch (e) {
        if (e.status === 401) return null;
        throw e;
      }
    }

    async register(username, password) {
      const data = await this.api('/api/register', { username, password });
      this.username = data.username;
      return { acct: data.acct };
    }

    async login(username, password) {
      const data = await this.api('/api/login', { username, password });
      this.username = data.username;
      return { acct: data.acct };
    }

    async logout() {
      await this.api('/api/logout', {});
      this.username = null;
    }

    select(robot) { return this.api('/api/select', { robot }); }
    startMatch(robot, mode, target) { return this.api('/api/match/start', { robot, mode, target }); }
    finishMatch(match, won, perfect, extra) { return this.api('/api/match/finish', { token: match.token, won, perfect, extra }); }
    setDrone(drone) { return this.api('/api/drone', { drone }); }
    setDance(dance) { return this.api('/api/dance', { dance }); }
    setPet(pet) { return this.api('/api/pet', { pet }); }
    restartStory() { return this.api('/api/story-restart', {}); }
    openBox() { return this.api('/api/box-open', {}); }
    claimDaily() { return this.api('/api/daily-claim', {}); }
    nameWildcard(name) { return this.api('/api/wildcard/name', { name }); }
    chooseWildcardSpecial(type) { return this.api('/api/wildcard/special', { type }); }
    importGuest(inv, boxes) { return this.api('/api/import-guest', { inv, boxes }); }
    equipItem(itemId) { return this.api('/api/equip', { itemId }); }
    trade(give, want) { return this.api('/api/trade', { give, want }); }
    buyItem(itemId) { return this.api('/api/buy', { itemId }); }
    buyBox(kind) { return this.api('/api/buy-box', { kind }); }
    claimAlbum(type) { return this.api('/api/album-claim', { type }); }
    setHome(show) { return this.api('/api/home-set', { show }); }
    setBygge(bygge) { return this.api('/api/bygge-set', { bygge }); }
    setMimikCustom(text, attack) { return this.api('/api/mimik-custom', { text, attack }); }
    upgradeRobot(robot) { return this.api('/api/upgrade', { robot }); }
    buySkin(skin) { return this.api('/api/buy-skin', { skin }); }
    setSkin(robot, skin) { return this.api('/api/set-skin', { robot, skin }); }
    claimAdvent() { return this.api('/api/advent-claim', {}); }
    openGift() { return this.api('/api/gift-open', {}); }
    setCustomWildcardAttack(type, name, desc, dmg, heal, types) { return this.api('/api/wildcard/attack', { type, name, desc, dmg, heal, types }); }
    setWildcardColor(hex) { return this.api('/api/wildcard/color', { hex }); }
    setWildcardHead(head) { return this.api('/api/wildcard/head', { head }); }
    setWildcardExtra(extra) { return this.api('/api/wildcard/extra', { extra }); }

    // Världskartan (bara med konto — se api/world/[action].js).
    world() { return this.api('/api/world/state'); }
    worldClaim(continent) { return this.api('/api/world/claim', { continent }); }
    worldChallenge(continent) { return this.api('/api/world/challenge', { continent }); }
    worldAnswer(id, accept) { return this.api('/api/world/answer', { id, accept }); }
    worldCancel(id) { return this.api('/api/world/cancel', { id }); }
    worldResult(id, won) { return this.api('/api/world/result', { id, won }); }
    worldPing(cid, waiting) { return this.api(`/api/world/ping?cid=${encodeURIComponent(cid)}${waiting ? '&waiting=1' : ''}`); }
    mmQueue(cid) { return this.api('/api/world/queue', { cid }); }
    mmUnqueue(cid) { return this.api('/api/world/unqueue', { cid }); }
    clans() { return this.api('/api/world/clans'); }
    tops() { return this.api('/api/world/tops'); }
    caveStart() { return this.api('/api/cave-start', {}); }
    fishCast() { return this.api('/api/fish-cast', {}); }
    fishReel() { return this.api('/api/fish-reel', {}); }
    defenseStart() { return this.api('/api/defense-start', {}); }
    defenseFinish(waves) { return this.api('/api/defense-finish', { waves }); }
    treasureDig(i) { return this.api('/api/treasure-dig', { i }); }
    cardsStart() { return this.api('/api/cards-start', {}); }
    cardsPlay(i) { return this.api('/api/cards-play', { i }); }
    rocketBuild() { return this.api('/api/rocket-build', {}); }
    spinWheel() { return this.api('/api/wheel-spin', {}); }
    evolve(robot) { return this.api('/api/evolve', { robot }); }
    petPlay() { return this.api('/api/pet-play', {}); }
    eggFind(i) { return this.api('/api/egg-find', { i }); }
    hatchStart() { return this.api('/api/hatch-start', {}); }
    hatchClaim() { return this.api('/api/hatch-claim', {}); }
    scoreGame(id, score) { return this.api('/api/score-game', { id, score }); }
    potionBrew(id) { return this.api('/api/potion-brew', { id }); }
    buyTypeWeapon(id) { return this.api('/api/tw-buy', { id }); }
    equipTypeWeapon(id) { return this.api('/api/tw-equip', { id }); }
    makeBaby(a, b, name, sp) { return this.api('/api/baby-make', { a, b, name, sp }); }
    shelfVisit(name) { return this.api(`/api/world/shelf?name=${encodeURIComponent(name)}`); }
    clanBoss() { return this.api('/api/world/clanboss'); }
    arenaWar() { return this.api('/api/world/arenawar'); }
    unlockSuperform(id) { return this.api('/api/superform', { id }); }
    clanBossClaim() { return this.api('/api/world/clanboss-claim', {}); }
    setAiStyle(style) { return this.api('/api/ai-style', { style }); }
    fuseRobots(a, b) { return this.api('/api/fusion-fuse', { a, b }); }
    leagueClaim() { return this.api('/api/league-claim', {}); }
    santaDeliver(n) { return this.api('/api/santa-deliver', { n }); }
    santaOpen() { return this.api('/api/santa-open', {}); }
    escapeFinish(secs) { return this.api('/api/escape-finish', { secs }); }
    ninjaFinish(belt, secs) { return this.api('/api/ninja-finish', { belt, secs }); }
    fossilDig(i) { return this.api('/api/fossil-dig', { i }); }
    skeletonWake(id) { return this.api('/api/skeleton-wake', { id }); }
    carPart(id) { return this.api('/api/car-part', { id }); }
    carPaint(color) { return this.api('/api/car-paint', { color }); }
    gardenPlant(plot, seed) { return this.api('/api/garden-plant', { plot, seed }); }
    gardenHarvest(plot) { return this.api('/api/garden-harvest', { plot }); }
    detectiveGuess(id) { return this.api('/api/detective-guess', { id }); }
    potionSet(id) { return this.api('/api/potion-set', { id }); }
    heliChest(i) { return this.api('/api/heli-chest', { i }); }
    dig(x, y) { return this.api('/api/dig', { x, y }); }
    nightBuy(id) { return this.api('/api/night-buy', { id }); }
    nightDice(bet) { return this.api('/api/night-dice', { bet }); }
    carFinish(place, secs) { return this.api('/api/car-finish', { place, secs }); }
    waterFinish(score) { return this.api('/api/water-finish', { score }); }
    sagaRestart() { return this.api('/api/saga-restart', {}); }
    invasionClaim() { return this.api('/api/invasion-claim', {}); }
    invasion() { return this.api('/api/world/invasion'); }
    champion() { return this.api('/api/world/champion'); }
    forge(id) { return this.api('/api/forge', { id }); }
    melt(robot) { return this.api('/api/melt', { robot }); }
    mazeClaim() { return this.api('/api/maze-claim', {}); }
    raidLog() { return this.api('/api/world/raidlog'); }
    trainRobot(robot, subject) { return this.api('/api/school-train', { robot, subject }); }
    secretRoom(id) { return this.api('/api/secret-room', { id }); }
    redeemCode(code) { return this.api('/api/code-redeem', { code }); }
    bankMove(n) { return this.api('/api/bank-move', { n }); }
    zooSet(ids) { return this.api('/api/zoo-set', { ids }); }
    olympicsQuit() { return this.api('/api/olympics-quit', {}); }
    zooVisit(name) { return this.api(`/api/world/zoo?name=${encodeURIComponent(name)}`); }
    zooStar(name) { return this.api('/api/world/zoo-star', { name }); }
    caveLeave() { return this.api('/api/cave-leave', {}); }
    caveChest() { return this.api('/api/cave-chest', {}); }
    quizNew() { return this.api('/api/quiz-new', {}); }
    quizAnswer(pick) { return this.api('/api/quiz-answer', { pick }); }
    friends() { return this.api('/api/world/friends'); }
    friendAdd(name) { return this.api('/api/world/friend-add', { name }); }
    friendRemove(name) { return this.api('/api/world/friend-remove', { name }); }
    friendInvite(name, room) { return this.api('/api/world/friend-invite', { name, room }); }
    worldBoss() { return this.api('/api/world/worldboss'); }
    worldBossClaim() { return this.api('/api/world/worldboss-claim', {}); }
    clanCreate(name) { return this.api('/api/world/clan-create', { name }); }
    clanJoin(name) { return this.api('/api/world/clan-join', { name }); }
    clanLeave() { return this.api('/api/world/clan-leave', {}); }
    clanWarClaim() { return this.api('/api/world/clanwar-claim', {}); }
  }

  // Används bara av Claude-artefaktversionen (ingen egen server där): sparar kontot i
  // artefaktens egen delade databas, under den här tittarens privata data/users/<id>/-gren
  // (ingen annan — inte ens artefaktens ägare — kan läsa den grenen). Samma anropsmönster
  // som LocalBackend, bara att save() skriver till db i stället för localStorage.
  class ArtifactBackend {
    constructor() {
      this.kind = 'artifact';
      this.username = null;
      this.acct = S.newAccount();
      this.match = null;
      this.ref = null;
    }

    view() {
      return S.view(this.acct, todayKey(), minutesToMidnight());
    }

    async save() {
      if (!this.ref) return;
      try {
        await this.ref.set(this.acct);
      } catch (e) {
        // Spar-fel (t.ex. tillfälligt frånkopplad) — spelet funkar ändå vidare under
        // sessionen, bara att det senaste draget inte hann sparas.
      }
    }

    // Letar upp claude.use('db')/('user') och antingen den här tittarens sparfil eller
    // skapar en ny. Kastar om artefakt-körtiden saknas helt, eller tittaren saknar en
    // egen identitet här — game.js fångar det och faller tillbaka på LocalBackend (gäst,
    // sparas bara i den här webbläsaren).
    async load() {
      if (!window.claude || typeof window.claude.use !== 'function') throw new Error('Artefakt-körtiden saknas.');
      const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
      if (!db || !user) throw new Error('db-funktionen är inte tillgänglig här.');
      const id = await user.id();
      if (!id) throw new Error('Ingen egen identitet att spara mot här.');
      this.ref = db.doc(`data/users/${id}/save`);
      const snap = await this.ref.get();
      if (snap.exists) {
        this.acct = S.sanitize(snap.data());
      } else {
        this.acct = S.newAccount();
        await this.ref.set(this.acct);
      }
      return { acct: this.view() };
    }

    async select(robot) {
      if (S.count(this.acct, robot) > 0) this.acct.selected = robot;
      await this.save();
      return { acct: this.view() };
    }

    async startMatch(robot, mode, target) {
      const match = S.startMatch(this.acct, robot, mode, Math.random, target);
      if (match.error) throw new Error(match.error);
      this.match = match;
      await this.save();
      return { acct: this.view(), match: { token: 'artifact', ...match } };
    }

    async equipItem(itemId) {
      const result = S.equipItem(this.acct, itemId);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async trade(give, want) {
      const result = S.trade(this.acct, give, want);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async buyItem(itemId) {
      const result = S.buyItem(this.acct, itemId);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async buyBox(kind) {
      const result = S.buyBox(this.acct, kind);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setBygge(bygge) {
      const result = S.setBygge(this.acct, bygge);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setHome(show) {
      const result = S.setHome(this.acct, show);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async claimAlbum(type) {
      const result = S.claimAlbum(this.acct, type);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setMimikCustom(text, attack) {
      const result = S.setMimikCustom(this.acct, text, attack);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async upgradeRobot(robot) {
      const result = S.upgradeRobot(this.acct, robot);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async restartStory() {
      const result = S.restartStory(this.acct);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setDrone(drone) {
      const result = S.setDrone(this.acct, drone);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setDance(dance) {
      const result = S.setDance(this.acct, dance);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setPet(pet) {
      const result = S.setPet(this.acct, pet);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async buySkin(skin) {
      const result = S.buySkin(this.acct, skin);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setSkin(robot, skin) {
      const result = S.setSkin(this.acct, robot, skin);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async harbor(fn) {
      const r = fn(this.acct);
      if (r && r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), r };
    }
    fishCast() { return this.harbor((a) => S.castFish(a, Date.now(), Math.random, todayKey())); }
    fishReel() { return this.harbor((a) => S.reelFish(a, Date.now(), Math.random, todayKey())); }
    defenseStart() { return this.harbor((a) => S.startDefense(a, Date.now())); }
    defenseFinish(waves) { return this.harbor((a) => S.finishDefense(a, waves, Date.now())); }
    treasureDig(i) { return this.harbor((a) => S.digTreasure(a, todayKey(), i)); }
    cardsStart() { return this.harbor((a) => S.startCards(a, Math.random)); }
    cardsPlay(i) { return this.harbor((a) => S.playCard(a, i, Math.random, todayKey())); }
    rocketBuild() { return this.harbor((a) => S.buildRocket(a)); }
    spinWheel() { return this.harbor((a) => S.spinWheel(a, todayKey(), Math.random)); }
    evolve(robot) { return this.harbor((a) => S.evolveRobot(a, robot)); }
    petPlay() { return this.harbor((a) => S.playPet(a, Date.now())); }
    eggFind(i) { return this.harbor((a) => S.findEgg(a, todayKey(), i)); }
    hatchStart() { return this.harbor((a) => S.startHatch(a, Date.now())); }
    hatchClaim() { return this.harbor((a) => S.claimHatch(a, Date.now(), Math.random)); }
    scoreGame(id, score) { return this.harbor((a) => S.finishScoreGame(a, todayKey(), id, score)); }
    potionBrew(id) { return this.harbor((a) => S.brewPotion(a, id)); }
    buyTypeWeapon(id) { return this.harbor((a) => S.buyTypeWeapon(a, id)); }
    unlockSuperform(id) { return this.harbor((a) => S.unlockSuperform(a, id)); }
    equipTypeWeapon(id) { return this.harbor((a) => S.equipTypeWeapon(a, id)); }
    makeBaby(a, b, name, sp) { return this.harbor((x) => S.makeBaby(x, a, b, name, sp)); }
    setAiStyle(style) { return this.harbor((a) => S.setAiStyle(a, style)); }
    fuseRobots(a, b) { return this.harbor((acct) => S.fuseRobots(acct, a, b)); }
    leagueClaim() { return this.harbor((a) => S.claimLeagueWeek(a, todayKey())); }
    santaDeliver(n) { return this.harbor((a) => S.santaDeliver(a, todayKey(), n)); }
    santaOpen() { return this.harbor((a) => S.santaOpen(a, todayKey(), Math.random)); }
    escapeFinish(secs) { return this.harbor((a) => S.escapeFinish(a, todayKey(), secs)); }
    ninjaFinish(belt, secs) { return this.harbor((a) => S.ninjaFinish(a, belt, secs)); }
    fossilDig(i) { return this.harbor((a) => S.digFossil(a, todayKey(), i, Math.random)); }
    skeletonWake(id) { return this.harbor((a) => S.wakeSkeleton(a, id)); }
    carPart(id) { return this.harbor((a) => S.buyCarPart(a, id)); }
    carPaint(color) { return this.harbor((a) => S.paintCar(a, color)); }
    gardenPlant(plot, seed) { return this.harbor((a) => S.plantSeed(a, Date.now(), plot, seed)); }
    gardenHarvest(plot) { return this.harbor((a) => S.harvestPlot(a, Date.now(), plot, Math.random)); }
    detectiveGuess(id) { return this.harbor((a) => S.detectiveGuess(a, todayKey(), id)); }
    potionSet(id) { return this.harbor((a) => S.setPotion(a, id)); }
    heliChest(i) { return this.harbor((a) => S.heliChest(a, todayKey(), i)); }
    dig(x, y) { return this.harbor((a) => S.digIsland(a, todayKey(), x, y)); }
    nightBuy(id) { return this.harbor((a) => S.nightBuy(a, Date.now(), id, Math.random)); }
    nightDice(bet) { return this.harbor((a) => S.nightDice(a, Date.now(), bet, Math.random)); }
    carFinish(place, secs) { return this.harbor((a) => S.finishCarRace(a, todayKey(), place, secs)); }
    waterFinish(score) { return this.harbor((a) => S.finishWaterSlide(a, todayKey(), score)); }
    sagaRestart() { return this.harbor((a) => S.sagaRestart(a)); }
    // Utan inloggning är man ensam i staden: varje UFO räknas som fem (fem UFO:n räcker för lådan).
    invasionClaim() { return this.harbor((a) => { const inv = S.invasionAt(Date.now()); return S.claimInvasion(a, inv.slot, S.ufoHits(a, inv.slot).length * Math.ceil(S.INVASION_GOAL / 6)); }); }
    async invasion() { const inv = S.invasionAt(Date.now()); return { slot: inv.slot, count: S.ufoHits(this.acct, inv.slot).length * Math.ceil(S.INVASION_GOAL / 6), goal: S.INVASION_GOAL }; }
    async champion() { const w = S.champWeekend(Date.now()); const st = S.champState(this.acct, w.key); return { active: w.active, key: w.key, top: st.played ? [{ name: 'Du', points: st.points }] : [], statue: null, local: true }; }
    forge(id) { return this.harbor((a) => S.forgeItem(a, id)); }
    melt(robot) { return this.harbor((a) => S.meltRobot(a, robot)); }
    mazeClaim() { return this.harbor((a) => S.claimMaze(a, todayKey())); }
    async raidLog() { return { log: [] }; }
    trainRobot(robot, subject) { return this.harbor((a) => S.trainRobot(a, robot, subject)); }
    secretRoom(id) { return this.harbor((a) => S.enterSecretRoom(a, id, todayKey())); }
    redeemCode(code) { return this.harbor((a) => S.redeemCode(a, code, Math.random)); }
    bankMove(n) { return this.harbor((a) => S.bankMove(a, n, todayKey())); }
    zooSet(ids) { return this.harbor((a) => S.setZoo(a, ids)); }
    olympicsQuit() { return this.harbor((a) => { a.olympics = null; return {}; }); }
    async zooVisit() { throw new Error('Logga in för att besöka andras zoo.'); }
    async shelfVisit() { throw new Error('Logga in för att besöka andras pokalhyllor.'); }
    async arenaWar() { throw new Error('Logga in och gå med i en klan för att vara med i arenakriget.'); }
    async clanBoss() { throw new Error('Logga in och gå med i en klan för att slåss mot klanbossen.'); }
    async clanBossClaim() { throw new Error('Logga in och gå med i en klan först.'); }
    async zooStar() { throw new Error('Logga in för att ge stjärnor.'); }
    async caveStart() { return this.acctDo(S.startCave(this.acct, Math.random)); }
    async caveLeave() { return this.acctDo(S.leaveCave(this.acct)); }
    async caveChest() {
      const r = S.openCaveChest(this.acct, Math.random);
      if (r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), prize: r.prize };
    }
    async quizNew() {
      const r = S.newQuiz(this.acct, Math.random, todayKey());
      if (r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), quiz: r.quiz };
    }
    async quizAnswer(pick) {
      const r = S.answerQuiz(this.acct, pick, todayKey());
      if (r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view(), answer: r };
    }
    async acctDo(r) {
      if (r && r.error) throw new Error(r.error);
      await this.save();
      return { acct: this.view() };
    }

    async claimAdvent() {
      const result = S.claimAdvent(this.acct, todayKey());
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async openGift() {
      const gift = S.openGift(this.acct, Math.random, todayKey());
      if (gift.error) throw new Error(gift.error);
      await this.save();
      return { acct: this.view(), gift };
    }

    async finishMatch(match, won, perfect, extra) {
      if (!this.match) throw new Error('Ingen match pågår.');
      const result = S.finishMatch(this.acct, this.match, won, Math.random, todayKey(), perfect, extra);
      this.match = null;
      await this.save();
      return { acct: this.view(), result };
    }

    async openBox() {
      const prize = S.openBox(this.acct, Math.random, todayKey());
      if (!prize) throw new Error('Du har inga lådor.');
      await this.save();
      return { acct: this.view(), prize };
    }

    async claimDaily() {
      const ok = S.claimDaily(this.acct, todayKey());
      await this.save();
      return { acct: this.view(), ok };
    }

    async nameWildcard(name) {
      const result = S.nameWildcard(this.acct, name);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async chooseWildcardSpecial(type) {
      const result = S.chooseWildcardSpecial(this.acct, type);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setCustomWildcardAttack(type, name, desc, dmg, heal, types) {
      const result = S.setCustomWildcardSpecial(this.acct, type, name, desc, dmg, heal, types);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setWildcardColor(hex) {
      const result = S.setWildcardColor(this.acct, hex);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setWildcardHead(head) {
      const result = S.setWildcardHead(this.acct, head);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }

    async setWildcardExtra(extra) {
      const result = S.setWildcardExtra(this.acct, extra);
      if (result.error) throw new Error(result.error);
      await this.save();
      return { acct: this.view() };
    }
  }

  // ---------- Vänmatch utan Claude-sidan: samma "room"-form, men genom FRÅGNING ----------
  // Claude-sidans vänmatchskod (game.js) pratar bara med ett objekt format som
  // claude.use('room') ger: join(namn) -> {emit, on, presence, peers, onPeers, leave,
  // connected}. Den här funktionen ger exakt samma form, men genom att regelbundet FRÅGA
  // den här sidans egna /api/room/*-rutter i stället för en ständigt öppen uppkoppling —
  // en serverlös funktion (se api/room/*.js) kan inte hålla en websocket vid liv mellan
  // anrop, så rummet ligger i en delad databas och klienten pollar efter nytt. Något
  // långsammare än en riktig websocket, men samma "room"-form, så game.js:s
  // vänmatchskod används oförändrad oavsett källa.
  const POLL_MS = 200;

  function normalizePollPeer(p) {
    return {
      peer: String(p.id), by: null, isMe: !!p.isMe, sameTab: !!p.isMe, kind: 'viewer', guest: false,
      presence: (p.presence && typeof p.presence === 'object') ? p.presence : {}, updatedAt: Date.now(),
    };
  }

  async function roomApi(path, body) {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let data = null;
    try { data = await res.json(); } catch (e) { /* inget JSON-svar */ }
    if (!res.ok) throw new Error((data && data.error) || `Serverfel (${res.status})`);
    return data;
  }

  function makePollNamedRoom(name, peerId, initialPeers, initialCursor) {
    let cursor = initialCursor;
    let lastPeers = initialPeers.map(normalizePollPeer);
    let connected = true;
    let stopped = false;
    const topicFns = new Map();
    const peerFns = new Set();
    const connFns = new Set();

    function setConnected(next) {
      if (connected === next) return;
      connected = next;
      for (const fn of connFns) fn(connected);
    }

    async function pollOnce() {
      if (stopped) return;
      try {
        const url = `/api/room/poll?room=${encodeURIComponent(name)}&peerId=${encodeURIComponent(peerId)}&cursor=${cursor}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('poll_failed');
        const data = await res.json();
        cursor = data.cursor;
        lastPeers = (data.peers || []).map(normalizePollPeer);
        for (const fn of peerFns) fn({ peers: lastPeers });
        for (const ev of data.events || []) {
          const fns = topicFns.get(ev.topic);
          if (!fns) continue;
          const isMe = ev.peerId === peerId;
          for (const fn of fns) fn({ topic: ev.topic, data: ev.data, isMe, sameTab: isMe, peer: null, by: null, kind: 'viewer', guest: false });
        }
        setConnected(true);
      } catch (e) {
        setConnected(false);
      }
      if (!stopped) setTimeout(pollOnce, POLL_MS);
    }
    setTimeout(pollOnce, POLL_MS);

    return {
      name,
      async emit(topic, data) { await roomApi('/api/room/emit', { room: name, peerId, topic, data }); },
      on(topic, fn) {
        if (!topicFns.has(topic)) topicFns.set(topic, new Set());
        topicFns.get(topic).add(fn);
        return () => { const s = topicFns.get(topic); if (s) s.delete(fn); };
      },
      async presence(patch) { await roomApi('/api/room/presence', { room: name, peerId, patch }); },
      peers() { return lastPeers; },
      onPeers(fn) { peerFns.add(fn); fn({ peers: lastPeers }); return () => peerFns.delete(fn); },
      connected() { return connected; },
      onConnection(fn) { connFns.add(fn); fn(connected); return () => connFns.delete(fn); },
      async leave() { stopped = true; await roomApi('/api/room/leave', { room: name, peerId }); },
    };
  }

  // Löser till ett "room"-likt objekt om den här sidan faktiskt har egna /api/room/*-rutter
  // att fråga (t.ex. på en riktig driftsatt adress), annars kastar den (t.ex. på GitHub
  // Pages, som bara kan visa sidor) — samma avslag som claude.use('room') ger null, bara
  // att boot() i game.js hanterar båda på samma sätt.
  async function connectPollRoom() {
    if (typeof fetch === 'undefined') throw new Error('no_fetch');
    return {
      async join(name) {
        const data = await roomApi('/api/room/join', { room: name });
        return makePollNamedRoom(name, data.peerId, data.peers || [], data.cursor || 0);
      },
    };
  }

  return { LocalBackend, RemoteBackend, ArtifactBackend, readGuestSave, clearGuestSave, connectPollRoom };
});
