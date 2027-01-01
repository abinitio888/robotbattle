'use strict';

// ---------- Konstanter ----------
const W = 960;
const H = 540;
const FLOOR = 450;
const GRAVITY = 2200;
const JUMP_V = 820;
const MAX_ENERGY = 100;
const MAX_GUARD = 100;     // blocket: tål ungefär 3–4 vanliga slag innan det går sönder
const GUARD_REGEN = 22;    // så mycket block som kommer tillbaka per sekund när man inte blockerar
const BLOCK_DMG = 0.25;    // ett blockerat slag gör en fjärdedel av skadan
const GUARD_BREAK_SECONDS = 1.1;
const SPECIAL_COST = 50;
// Turbomotorn (butiksvara) gör specialattacken billigare.
const specialCost = (f) => f.def.specialCost || SPECIAL_COST;
const STEP = 1 / 60;
const BODY_W = 46;
const BODY_H = 120;
const PUNCH_REACH = 62;
// Djupled: robotarna kan också gå in mot och ut från skärmen (z), inte bara åt sidorna. Slag
// och skott träffar bara om man står i ungefär samma "fil" — man kan alltså kliva undan.
const DEPTH = 230;        // banan sträcker sig från -DEPTH (långt bort) till +DEPTH (nära kameran)
const BODY_D = 40;        // robotens tjocklek i djupled, för träffar
const DEPTH_SPEED = 0.9;  // hur snabbt man går i djupled jämfört med åt sidorna
// Robotdata (namn, statistik, specialattacker) och odds delas med servern via shared.js,
// så att klienten aldrig kan visa något annat än vad servern faktiskt räknar med.
const { RARITY, ROBOTS, rankOf, ARENAS } = Shared;
const robotById = Shared.robotById;
const arenaById = Shared.arenaById;

// ---------- Hjälpfunktioner ----------
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const lerp = (a, b, t) => a + (b - a) * t;

// ---------- Effekter ----------
function sparks(x, y, color, n, z = 0) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, Math.PI * 2);
    const s = rand(80, 320);
    const life = rand(0.2, 0.55);
    game.particles.push({ x, y, z, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 80, vz: rand(-1, 1) * s * 0.6, life, max: life, color });
  }
}

// ---------- Strid ----------
const COMBO_WINDOW = 1.1; // sekunder mellan slagen i en kombination
// Dash (C eller O): en snabb rusning åt hållet man går (annars framåt). Man är osårbar medan
// den pågår. Slår man under dashen blir det ett dashslag.
const DODGE_TIME = 0.18;
const DODGE_SPEED = 1500;
const DODGE_CD = 3; // sekunder innan man kan dasha igen
// De olika slagen (act.move). Alla är kind 'punch', så att allt som förstärker vanliga slag
// (jätteform, drakvrede, livsstöld, turchip...) gäller dem också. cd = sekunder innan just det
// slaget går att göra igen (f.moveCd[move]), så att man inte kan använda dem hela tiden.
const MOVES = {
  jab:       { dur: 0.32, fires: [0.1],  dmg: 1,   reach: 0,  knock: 240 },
  dashpunch: { dur: 0.3,  fires: [0.06], dmg: 1.6, reach: 20, knock: 620, cd: 5, label: '💨 DASHSLAG!' },
  shot:      { dur: 0.22, fires: [0.05], dmg: 0,   reach: 0,  knock: 0, ranged: true },
};
// Skottet (G eller H): alla robotar kan skjuta på långt håll. Skottet har robotens typfärg och
// siktar mot motståndaren även snett i djupled.
const BLASTER_CD = 0.7;
const BLASTER_SPEED = 950;
const CHARGE_MAX = 1.2; // håll G så länge för ett fullt laddat skott
// Typskotten: varje typ gör något extra när skottet träffar (hit) eller när det skjuts (fire).
const TYPE_SHOTS = {
  eld: { hit: (o, t) => burn(t, 2.5, 3, '#ff6b3d') },
  gift: { hit: (o, t) => burn(t, 4, 2, '#a040d0') },
  is: { hit: (o, t) => { t.slowT = Math.max(t.slowT, 0.7); } },
  kryp: { hit: (o, t) => { t.slowT = Math.max(t.slowT, 0.35); } },
  elektrisk: { hit: (o, t) => { t.energy = Math.max(0, t.energy - 15); } },
  mörk: { hit: (o, t) => { const e = Math.min(10, t.energy); t.energy -= e; o.energy = Math.min(MAX_ENERGY, o.energy + e); } },
  gräs: { hit: (o) => { o.hp = Math.min(o.maxHp, o.hp + 3); } },
  fe: { hit: (o) => { o.hp = Math.min(o.maxHp, o.hp + 3); } },
  vatten: { hit: (o, t, p) => { t.kx += Math.sign(p.vx) * 320; } },
  spöke: { hit: (o, t) => { t.vulnT = Math.max(t.vulnT, 1.2); } },
  psykisk: { fire: (p) => { p.homing = true; } },
  flygande: { fire: (p) => { p.vx *= 1.4; p.vz *= 1.4; } },
  strid: { fire: (p) => { p.knock += 220; } },
  drake: { fire: (p) => { p.dmg *= 1.3; p.r += 4; } },
  sten: { fire: (p) => { p.dmg *= 1.25; p.vx *= 0.8; } },
  mark: { fire: (p) => { p.dmg *= 1.25; p.vx *= 0.8; } },
  stål: { fire: (p) => { p.dmg *= 1.2; p.knock += 120; } },
};
// Eld och gift: skadar en stund efter träffen (men tar aldrig det sista livet).
function burn(t, secs, dps, color) {
  t.burnT = Math.max(t.burnT || 0, secs);
  t.burnDps = dps;
  t.burnColor = color;
}
function fireBlaster(f, opp) {
  const color = (Shared.TYPES[f.def.types[0]] || {}).color || f.def.eye;
  const c = clamp(f.shotCharge || 0, 0, 1); // laddat skott: 0 = vanligt, 1 = fullt laddat
  f.shotCharge = 0;
  shoot(f, Math.max(3, f.def.punch * 0.55) * (1 + 2 * c), BLASTER_SPEED, 9 + 13 * c);
  const p = game.projectiles[game.projectiles.length - 1];
  p.color = color;
  p.knock = 110 + 400 * c;
  p.blaster = true;
  if (opp) {
    // Siktar mot motståndaren, även snett i djupled och uppifrån/nedifrån (plattformarna).
    const dx = Math.max(60, Math.abs(opp.x - p.x));
    p.vz = clamp(((opp.z || 0) - p.z) * BLASTER_SPEED / dx, -450, 450);
    const dy = (opp.y - opp.h * 0.55) - p.y;
    if (Math.abs(dy) > 25) p.vy = clamp(dy * BLASTER_SPEED / dx, -500, 500);
  }
  // Robotar med två typer får båda typernas effekter.
  for (const type of f.def.types || []) { const ts = TYPE_SHOTS[type]; if (ts && ts.fire) ts.fire(p); }
  sparks(p.x, p.y, color, 6 + Math.round(14 * c), p.z);
  if (c >= 0.99) {
    game.shake = Math.max(game.shake, 0.2);
    if (f === game.player) game.superBanner = { name: '⚡ LADDAT SKOTT!', t: 0.8, mine: true };
  }
  if (f === game.player) Sound.blaster();
}

// Visar en kombination: guldgnistor, och en skylt om det är du (eller din motståndare) som gör den.
function comboBanner(f, target, text) {
  sparks(f.x + f.facing * 26, f.y - f.h * 0.6, '#ffd93d', 20, f.z);
  game.shake = Math.max(game.shake, 0.3);
  if (f === game.player || f === game.ai) game.superBanner = { name: text, t: 1.1, mine: f === game.player };
  if (f === game.player) Sound.special();
}
// Står o i samma fil som z (djupled)? extra = hur bred attacken själv är i djupled.
const inLane = (o, z, extra = 0) => Math.abs(o.z - z) < o.d / 2 + extra;

function overlaps(o, x0, x1, top, bottom) {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  return !(right < o.x - o.w / 2 || left > o.x + o.w / 2 || bottom < o.y - o.h || top > o.y);
}

function hurt(target, dmg, dirX, knock, source) {
  if (target.dead || target.invuln > 0) return false;
  // Spökdrycken: 40 % av träffarna på en nästan osynlig spelare missar.
  if (game.potion === 'osynlig' && target === game.player && source !== target && Math.random() < 0.4) {
    sparks(target.x, target.y - target.h * 0.6, '#b388ff', 6, target.z);
    return false;
  }
  if (target.passive === 'shadow' && target.shadowCd <= 0 && source !== target) {
    // Skuggform: träffen glider rakt igenom, sedan laddas den om.
    target.shadowCd = 8;
    target.invuln = 0.3;
    sparks(target.x, target.y - target.h * 0.6, '#7a3aff', 16, target.z);
    return false;
  }
  // Blockerat: bara en fjärdedel av skadan, nästan ingen knuff och ingen stöt (man står kvar i
  // blocket), men blocket tar slut och går sönder om man tar för mycket.
  const blocked = target.blocking && source !== target;
  if (blocked) {
    target.guard -= dmg * 2.6;
    dmg *= BLOCK_DMG;
    knock *= 0.2;
    sparks(target.x + target.facing * 20, target.y - target.h * 0.6, '#7fd8ff', 10, target.z);
    if (target.guard <= 0) {
      target.guard = 0;
      target.blocking = false;
      target.guardBreakT = GUARD_BREAK_SECONDS;
      sparks(target.x, target.y - target.h * 0.8, '#ffffff', 22, target.z);
      Sound.guardBreak();
    } else {
      Sound.block();
    }
  }
  if (target.passive === 'steadfast') { dmg *= 0.85; knock = 0; } // Orubblig
  if (target.giantT > 0) { dmg *= 0.7; knock = 0; } // Bastions jätteform
  if (target.miniT > 0) knock *= 1.3; // liten och lätt
  if (source.giantT > 0 && source.act && source.act.kind === 'punch') dmg *= 1.6;
  if (source.powerT > 0) dmg *= 2; // kraftlådan
  if (source !== target && dmg > 0) { addUlt(source, dmg * 1.2); addUlt(target, dmg * 0.8); } // ultimata mätaren
  if (source === game.player && target !== source && dmg > 0 && game.tw && !game.tw.used) game.tw.charge = Math.min(TW_CHARGE, game.tw.charge + dmg); // typvapnet laddas
  if (source === game.player && target !== source && dmg >= 12) cheer(dmg * 0.5); // publiken gillar hårda slag
  if (target.passive === 'shell' && target.shellCd <= 0 && source !== target) { // Pansarskal
    dmg *= 0.25;
    target.shellCd = 4;
    sparks(target.x, target.y - target.h * 0.6, '#ffd93d', 12, target.z);
  }
  if (target.def.noKnock) knock = 0; // Magnetstövlarna
  if (target.passive === 'rooted' && target.stillT >= 1) { dmg *= 0.6; knock = 0; } // Rotad
  if (source.passive === 'execute' && target.hp < target.maxHp * 0.3) dmg *= 1.5; // Själsfångst
  const punching = source.act && source.act.kind === 'punch';
  if (punching && target.passive === 'frostskin' && source !== target) source.slowT = Math.max(source.slowT || 0, 0.8); // Snöängelns Frostpansar
  // Kombinationer: tre slag i rad som träffar (inom COMBO_WINDOW) → det tredje gör dubbel skada
  // och knuffar långt. Två slag och sedan specialen → specialen gör 50 % mer (comboBoostT, se
  // startAct). Den som blir träffad tappar sin egen kedja.
  if (source !== target && source.def) {
    if (punching) {
      source.comboHits = source.time - (source.comboLastT ?? -9) < COMBO_WINDOW ? (source.comboHits || 0) + 1 : 1;
      source.comboLastT = source.time;
      if (source.comboHits >= 3) {
        dmg *= 2;
        knock *= 2.2;
        source.comboHits = 0;
        comboBanner(source, target, '💥 KOMBO x3! Dubbel skada');
      }
    } else if (source.comboBoostT > 0) {
      dmg *= 1.5;
    }
    target.comboHits = 0;
  }
  if (target.passive === 'dragonscale' && !punching && source !== target) dmg *= 0.7; // Drakfjäll
  if (punching && source.passive === 'bloodrage' && source.hp < source.maxHp * 0.5) dmg *= 1.5; // Vargblod
  if (punching && source.def.crit && Math.random() < source.def.crit) {
    // Turchippet: en kritisk träff.
    dmg *= 3;
    game.shake = Math.max(game.shake, 0.35);
    sparks(target.x, target.y - target.h * 0.6, '#ffd93d', 22, target.z);
  }
  dmg *= source.enrage || 1; // bossens boostrade skada, se updateBossEnrage()
  dmg *= game.arena.dmgMul; // banans fysik, lika för båda sidorna
  dmg *= Shared.typeMultiplier(source.def.types, target.def.types); // typernas styrkor/svagheter
  dmg *= target.vulnT > 0 ? 1.4 : 1; // bara jokerns "Hån"
  if (source.dragonT > 0 && source.act && source.act.kind === 'punch') dmg *= 2; // Drakhjärtats Drakvrede
  if (target.dragonT > 0) knock = 0; // ...och då kan ingenting knuffa en
  dmg *= weatherMul(source.def && source.def.types); // vädret, se WEATHERS
  // Kärnväktarens Kärnsköld och Sköldrönaren: en laddad sköld tar hela träffen.
  if (source !== target && ((target.passive === 'coreshield' && target.coreReady) || target.droneShield)) {
    if (target.passive === 'coreshield' && target.coreReady) { target.coreReady = false; target.coreT = 8; } else target.droneShield = false;
    sparks(target.x, target.y - target.h * 0.6, '#3ee8ff', 18, target.z);
    target.invuln = 0.3;
    return false;
  }
  // Minispelen: i sumo gör träffar ingen skada, men ju fler träffar man tagit desto längre flyger
  // man (sumoPct). I fotboll gör träffar ingen skada alls, de knuffar bara.
  if (game.mini === 'sumo') {
    target.sumoPct = (target.sumoPct || 0) + dmg;
    knock = (knock + 180) * (1 + target.sumoPct / 45);
    dmg = 0;
  } else if (game.mini === 'soccer' && target === game.ballF) dmg = 0;
  else if (game.mini === 'flag' && dmg > 0) hitFlagCarrier(target);
  else if (isRaceMini()) dmg = 0; // racet och hinderbanan: slag knuffar bara
  if (game.training && target === game.ai) trainingHit(dmg);
  if (game.training && target === game.player) game.training.taken += dmg;
  if (game.freezeFight && dmg > 0) dmg *= freezeHit(target, source); // frysstriden
  if (game.dayNight && dmg > 0) dmg *= dayNightMul(source); // dag och natt
  if (source && source.scrap) dmg *= 1 + 0.06 * source.scrap; // metallregnet: tyngre slag
  target.hp = Math.max(0, target.hp - dmg);
  // Taggrustningen: den som slår tar en del av skadan själv.
  if (target.def.thorns && punching && source !== target && !source.dead) {
    source.hp = Math.max(0, source.hp - dmg * target.def.thorns);
    if (source.hp <= 0) source.dead = true;
  }
  // Tordöns Åskhud: den som slår med vanliga slag får en stöt tillbaka.
  if (target.passive === 'storm' && punching && source !== target && !source.dead && source.def) {
    source.hp = Math.max(0, source.hp - dmg * 0.35);
    source.energy = Math.max(0, source.energy - 10);
    source.flash = 0.1;
    sparks(source.x, source.y - source.h * 0.6, '#fff36b', 12, source.z);
    if (source.hp <= 0) source.dead = true;
  }
  // Vampyrtanden: vanliga slag läker den som slår.
  if (source.def.lifesteal && source.act && source.act.kind === 'punch') {
    source.hp = Math.min(source.maxHp, source.hp + dmg * source.def.lifesteal);
  }
  // Spegelsköldens Spegelvärn: samma skada studsar tillbaka på den som slog.
  if (target.mirrorT > 0 && source !== target && !source.dead) {
    source.hp = Math.max(0, source.hp - dmg);
    source.flash = 0.1;
    sparks(source.x, source.y - source.h * 0.6, '#dff6ff', 12, source.z);
    if (source.hp <= 0) source.dead = true;
  }
  target.act = null;
  target.dashT = 0;
  target.hurt = blocked ? 0 : 0.22; // blockerat: man står kvar i blocket
  target.invuln = 0.28;
  target.flash = 0.1;
  target.kx = dirX * knock * (game.voteRule === 'bouncy' ? 2 : 1) * (target.scrap ? 1 - 0.07 * target.scrap : 1);
  target.energy = Math.min(MAX_ENERGY, target.energy + 8);
  source.energy = Math.min(MAX_ENERGY, source.energy + 10);
  sparks(target.x, target.y - target.h * 0.6, target.def.color, dmg >= 15 ? 18 : 10, target.z);
  game.shake = Math.max(game.shake, dmg >= 15 ? 0.25 : 0.1);
  if (target.passive === 'rewind' && !target.rewound && target.hp < target.maxHp * 0.25 && target.hpLog.length && target.hpLog[0] > target.hp) {
    // Återspolning: tiden spolas tillbaka till hur det var för fyra sekunder sedan — räddar
    // till och med från en träff som annars hade slagit ut.
    target.rewound = true;
    target.hp = Math.max(target.hp, target.hpLog[0]);
    target.reviveT = 1.4;
    sparks(target.x, target.y - target.h * 0.6, '#ffe28a', 24, target.z);
    game.superBanner = { name: 'Återspolning', t: 1.4, mine: target === game.player };
  }
  if (target.passive === 'shapeshift' && !target.revived && target.hp <= 0) {
    // Livsgnistan: en gång per match vaknar den till liv igen.
    target.revived = true;
    target.hp = target.maxHp * 0.35;
    target.reviveT = 1.4;
    sparks(target.x, target.y - target.h * 0.6, '#ffe28a', 30, target.z);
    game.superBanner = { name: 'Livsgnistan!', t: 1.4, mine: target === game.player };
  }
  if (target.hp <= 0) target.dead = true;
  if (target === game.player) game.hitTaken = true; // inte längre Felfri
  if (!blocked) Sound.hit(dmg);
  if (target.dead) Sound.ko();
  popDamage(target, dmg, dmg >= 30);
  if (dmg >= 15) game.hitStop = Math.max(game.hitStop || 0, dmg >= 30 ? 0.09 : 0.05); // tunga träffar fryser bilden ett ögonblick
  return true;
}

// Skadesiffror som flyger upp ur den som träffas.
function popDamage(f, dmg, big) {
  if (!(dmg >= 1)) return;
  (game.dmgNums || (game.dmgNums = [])).push({
    x: f.x + rand(-14, 14), y: f.y - f.h - 6, z: f.z, v: Math.round(dmg), t: 0, big,
    color: f === game.player ? '#ff6b6b' : big ? '#ffd93d' : '#ffffff',
  });
}

function drawDamageNumbers(project) {
  for (const n of game.dmgNums || []) {
    const k = n.t / 0.9;
    const at = project(n.x, n.y - k * 50, n.z);
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - k * k);
    ctx.font = `bold ${n.big ? 30 : 20}px ui-monospace, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.fillStyle = n.color;
    const scale = 1 + Math.max(0, 0.3 - n.t) * 2; // poppar till lite i början
    ctx.translate(at.x, at.y);
    ctx.scale(scale, scale);
    ctx.strokeText(String(n.v), 0, 0);
    ctx.fillText(String(n.v), 0, 0);
    ctx.restore();
  }
}

// Dashslag som träffar: en liten skylt och gnistor.
function moveHit(f, o, m) {
  sparks(o.x, o.y - o.h * 0.6, '#ffd93d', 14, o.z);
  game.shake = Math.max(game.shake, 0.25);
  if (m.launch && !o.blocking && !o.def.noKnock && !o.dead && o !== game.ballF) { o.vy = m.launch; o.onGround = false; }
  if (f === game.player || o === game.player) game.superBanner = { name: m.label, t: 0.8, mine: f === game.player };
}

function meleeHit(f, o, dmg, reach, knock) {
  const x0 = f.x + f.facing * (f.w / 2 - 10);
  const x1 = f.x + f.facing * (f.w / 2 + reach);
  if (!inLane(o, f.z, f.d / 2 + 14)) return false;
  if (!overlaps(o, x0, x1, f.y - f.h * 0.85, f.y - f.h * 0.15)) return false;
  return hurt(o, dmg, f.facing, knock, f);
}

function shoot(f, dmg, speed, r) {
  game.projectiles.push({
    owner: f, x: f.x + f.facing * (f.w / 2 + 8), y: f.y - f.h * 0.6, z: f.z,
    vx: f.facing * speed, dmg, r, color: f.def.eye === '#ffffff' ? f.def.color : f.def.eye,
  });
}

function wave(f, dir, dmg) {
  game.waves.push({ owner: f, x: f.x, z: f.z, vx: dir * 380, dir, dmg, travelled: 0 });
}

// Bastions miniform: lägre och smalare kropp, så att vanliga skott flyger rakt över.
function setMini(f, on) {
  const k = on ? 0.55 : 1;
  f.w = BODY_W * f.def.scale * k;
  f.h = BODY_H * f.def.scale * k;
  if (!on) f.miniT = 0;
}

// Bastions klon: en liten kopia som springer mot motståndaren och skjuter i sex sekunder. Den
// är bara en fantom — den kan inte bli träffad, och försvinner av sig själv.
function spawnClone(owner, target, dmg) {
  const def = { ...owner.def, id: `${owner.def.id}-klon`, scale: owner.def.scale * 0.55, passive: null };
  const c = new Fighter(def, clamp(owner.x - owner.facing * 50, 30, AW() - 30), owner.facing);
  c.z = owner.z;
  c.target = target;
  game.clones = game.clones || [];
  game.clones.push({ f: c, owner, target, life: 6, shotT: 0.5, dmg });
  sparks(c.x, c.y - c.h / 2, owner.def.color, 20, c.z);
}

function updateClones(dt) {
  if (!game.clones) return;
  for (const c of game.clones) {
    const f = c.f;
    c.life -= dt;
    f.time += dt;
    if (c.owner.dead || c.target.dead) c.life = 0;
    const dx = c.target.x - f.x;
    f.facing = Math.sign(dx) || f.facing;
    f.moving = Math.abs(dx) > 170;
    if (f.moving) {
      f.x = clamp(f.x + f.facing * 260 * dt, 20, AW() - 20);
      f.walkT += dt;
    }
    f.z += clamp(c.target.z - f.z, -120 * dt, 120 * dt);
    c.shotT -= dt;
    if (c.shotT <= 0 && c.life > 0) {
      c.shotT = 1.1;
      f.act = { kind: 'special', t: 0, dur: 0.3 };
      game.projectiles.push({
        owner: f, x: f.x + f.facing * (f.w / 2 + 6), y: f.y - f.h * 0.6, z: f.z,
        vx: f.facing * 620, dmg: c.dmg, r: 9, color: c.owner.def.eye, noEnergy: true,
      });
    } else if (f.act && (f.act.t += dt) > f.act.dur) f.act = null;
    if (c.life <= 0) sparks(f.x, f.y - f.h / 2, c.owner.def.color, 16, f.z);
  }
  game.clones = game.clones.filter((c) => c.life > 0);
}

const SPECIALS = {
  projectile: {
    dur: 0.55, fires: [0.2],
    fire: (f, o, sp) => shoot(f, sp.dmg, 640, 14),
  },
  burst: {
    dur: 1.0, fires: [0.15, 0.45, 0.75],
    fire: (f, o, sp) => shoot(f, sp.dmg, 720, 8),
  },
  shockwave: {
    dur: 0.75, fires: [0.3],
    fire: (f, o, sp) => {
      wave(f, -1, sp.dmg);
      wave(f, 1, sp.dmg);
      game.shake = 0.3;
    },
  },
  dash: {
    dur: 0.55, fires: [0.12],
    fire: (f) => { f.dashT = 0.28; f.act.hit = false; },
  },
  smash: {
    dur: 0.65, fires: [0.28],
    fire: (f, o, sp) => {
      game.shake = Math.max(game.shake, 0.2);
      meleeHit(f, o, sp.dmg, 85 * f.def.scale, 520);
    },
  },
  annihilate: {
    dur: 0.8, fires: [0.35],
    fire: (f, o, sp) => {
      game.shake = Math.max(game.shake, 0.35);
      meleeHit(f, o, sp.dmg, 95 * f.def.scale, 620);
    },
  },
  lob: {
    dur: 0.6, fires: [0.2],
    fire: (f, o, sp) => {
      const x0 = f.x + f.facing * (f.w / 2 + 8);
      const y0 = f.y - f.h * 0.6;
      const vy = -500;
      const grav = 1300;
      const t = (-vy + Math.sqrt(vy * vy - 2 * grav * (y0 - FLOOR))) / grav;
      const vx = clamp((o.x - x0) / t, -650, 650);
      const vz = (o.z - f.z) / t;
      game.projectiles.push({ owner: f, x: x0, y: y0, z: f.z, vx, vy, vz, grav, dmg: sp.dmg, r: 11, blast: 90, color: f.def.eye });
    },
  },
  beam: {
    dur: 0.7, fires: [0.3],
    fire: (f, o, sp) => {
      const x0 = f.x + f.facing * (f.w / 2);
      const x1 = f.x + f.facing * 820;
      game.beams.push({ x0, x1, y: f.y - f.h * 0.55, z: f.z, t: 0.2, max: 0.2, color: f.def.color });
      if (inLane(o, f.z, 22) && overlaps(o, x0, x1, f.y - f.h * 0.75, f.y - f.h * 0.35)) hurt(o, sp.dmg, f.facing, 360, f);
    },
  },
  barrier: {
    dur: 0.5, fires: [0.1],
    fire: (f, o, sp) => {
      f.shieldT = 1.1;
      f.invuln = Math.max(f.invuln, 1.1);
      f.hp = Math.min(f.maxHp, f.hp + sp.heal);
      sparks(f.x, f.y - f.h / 2, f.def.eye, 16, f.z);
    },
  },
  orbital: {
    dur: 0.7, fires: [0.25],
    fire: (f, o, sp) => {
      [0, -90, 90].forEach((off, i) => {
        game.strikes.push({ owner: f, x: clamp(o.x + off, 30, AW() - 30), z: o.z, t: 0, delay: 0.55 + i * 0.2, dmg: sp.dmg, done: false });
      });
    },
  },
  snowballs: {
    // Snöängelns Snöbollskrig: fem snöbollar i olika höga bågar som landar i och runt
    // motståndaren (även i djupled). Varje träff fryser en kort stund.
    dur: 0.8, fires: [0.2],
    fire: (f, o, sp) => {
      [[0, 0], [-80, 0], [80, 0], [0, -70], [0, 70]].forEach(([dx, dz], i) => {
        const x0 = f.x + f.facing * (f.w / 2 + 8);
        const y0 = f.y - f.h * 0.7;
        const vy = -520 - i * 90;
        const grav = 1300;
        const t = (-vy + Math.sqrt(vy * vy - 2 * grav * (y0 - FLOOR))) / grav;
        const tx = clamp(o.x + dx, 20, W - 20);
        const tz = clamp(o.z + dz, -DEPTH, DEPTH);
        game.projectiles.push({ owner: f, x: x0, y: y0, z: f.z, vx: clamp((tx - x0) / t, -700, 700), vy, vz: (tz - f.z) / t, grav, dmg: sp.dmg, r: 10, blast: 45, freeze: 0.55, color: '#eaf6ff' });
      });
    },
  },
  overdrive: {
    dur: 0.5, fires: [0.1],
    fire: (f) => {
      f.buffT = 5;
      sparks(f.x, f.y - f.h / 2, f.def.accent, 20, f.z);
    },
  },
  spread: {
    dur: 0.55, fires: [0.2],
    fire: (f, o, sp) => {
      for (const vy of [-170, 0, 170]) {
        game.projectiles.push({
          owner: f, x: f.x + f.facing * (f.w / 2 + 8), y: f.y - f.h * 0.6, z: f.z,
          vx: f.facing * 620, vy, dmg: sp.dmg, r: 7, color: f.def.color,
        });
      }
    },
  },
  drain: {
    dur: 0.55, fires: [0.22],
    fire: (f, o, sp) => {
      if (meleeHit(f, o, sp.dmg, 70 * f.def.scale, 300)) {
        f.hp = Math.min(f.maxHp, f.hp + sp.heal);
        sparks(f.x, f.y - f.h / 2, '#ff4d6d', 12, f.z);
      }
    },
  },
  reflect: {
    dur: 0.45, fires: [0.1],
    fire: (f) => {
      f.reflectT = 2;
      sparks(f.x, f.y - f.h / 2, f.def.color, 14, f.z);
    },
  },
  freeze: {
    dur: 0.6, fires: [0.2],
    fire: (f, o, sp) => {
      shoot(f, sp.dmg, 600, 12);
      game.projectiles[game.projectiles.length - 1].freeze = 1.1;
      game.projectiles[game.projectiles.length - 1].color = '#9be8ff';
    },
  },
  snipe: {
    dur: 1.15, fires: [0.85],
    fire: (f, o, sp) => {
      const x0 = f.x + f.facing * (f.w / 2);
      const x1 = f.x + f.facing * 900;
      game.beams.push({ x0, x1, y: f.y - f.h * 0.55, z: f.z, t: 0.25, max: 0.25, color: '#ff3030' });
      game.shake = Math.max(game.shake, 0.2);
      if (inLane(o, f.z, 16) && overlaps(o, x0, x1, f.y - f.h * 0.75, f.y - f.h * 0.35)) hurt(o, sp.dmg, f.facing, 480, f);
    },
  },
  flurry: {
    dur: 1.4, fires: [0.15, 0.45, 0.75, 1.05],
    fire: (f, o, sp) => {
      const last = f.act.i === 4;
      f.x = clamp(f.x + f.facing * 30, f.w / 2, AW() - f.w / 2);
      meleeHit(f, o, last ? sp.dmg * 1.5 : sp.dmg, 70 * f.def.scale, last ? 450 : 110);
    },
  },
  boomerang: {
    dur: 0.55, fires: [0.2],
    fire: (f, o, sp) => {
      game.projectiles.push({
        owner: f, x: f.x + f.facing * (f.w / 2 + 8), y: f.y - f.h * 0.6, z: f.z,
        vx: f.facing * 480, dmg: sp.dmg, r: 10, color: f.def.color, turnAt: 210,
      });
    },
  },
  // Laserspår: i några sekunder lämnar roboten ett laserfält efter sig, som ligger kvar hela matchen (se updateTrails).
  lasertrail: {
    dur: 0.35, fires: [0.1],
    fire: (f, o, sp) => {
      if (!f.trailCells) f.trailCells = new Set();
      f.trailT = TRAIL_SECONDS; // attacken varar en stund, men fältet den lägger ligger kvar hela matchen
      f.trailDmg = sp.dmg;
      sparks(f.x, f.y - 10, f.def.eye, 14, f.z);
    },
  },
  mine: {
    dur: 0.5, fires: [0.15],
    fire: (f, o, sp) => {
      const x = clamp(f.x + f.facing * 50, 24, AW() - 24);
      game.mines.push({ owner: f, x, z: f.z, armT: 0.55, life: 6, dmg: sp.dmg, r: 34, color: f.def.color });
      sparks(x, FLOOR - 6, f.def.accent, 8, f.z);
    },
  },
  grapple: {
    dur: 0.6, fires: [0.15],
    fire: (f, o, sp) => {
      game.projectiles.push({
        owner: f, x: f.x + f.facing * (f.w / 2 + 8), y: f.y - f.h * 0.6, z: f.z,
        vx: f.facing * 760, dmg: sp.dmg, r: 8, color: f.def.color, pull: true,
      });
    },
  },
  poison: {
    dur: 0.6, fires: [0.2],
    fire: (f, o, sp) => {
      const x0 = f.x + f.facing * (f.w / 2 + 8);
      const y0 = f.y - f.h * 0.6;
      const vy = -420;
      const grav = 1300;
      const t = (-vy + Math.sqrt(vy * vy - 2 * grav * (y0 - FLOOR))) / grav;
      const vx = clamp((o.x - x0) / t, -520, 520);
      game.projectiles.push({
        owner: f, x: x0, y: y0, z: f.z, vx, vy, vz: (o.z - f.z) / t, grav, dmg: 0, r: 10, blast: 0, color: '#8fe05a',
        cloud: { r: 88, life: 4.2, dmg: sp.dmg },
      });
    },
  },
  counter: {
    dur: 0.42, fires: [0, 0.4],
    fire: (f, o, sp) => {
      if (f.act.i === 1) {
        f.invuln = Math.max(f.invuln, 0.28);
        sparks(f.x, f.y - f.h / 2, f.def.eye, 10, f.z);
        return;
      }
      if (Math.abs(o.x - f.x) < (f.w + o.w) / 2 + 55 * f.def.scale) meleeHit(f, o, sp.dmg, 55 * f.def.scale, 360);
    },
  },
  meteorslam: {
    dur: 0.5, fires: [0.15],
    fire: (f, o, sp) => {
      game.strikes.push({ owner: f, x: clamp(o.x, 30, AW() - 30), z: o.z, t: 0, delay: 0.6, dmg: sp.dmg, done: false });
      game.shake = Math.max(game.shake, 0.3);
    },
  },
  teleport: {
    dur: 0.7, fires: [0.25],
    fire: (f, o, sp) => {
      sparks(f.x, f.y - f.h / 2, f.def.color, 14, f.z);
      const side = o.x >= f.x ? 1 : -1;
      f.x = clamp(o.x + side * (o.w / 2 + f.w / 2 + 10), f.w / 2, AW() - f.w / 2);
      f.z = o.z;
      f.facing = o.x >= f.x ? 1 : -1;
      sparks(f.x, f.y - f.h / 2, f.def.color, 14, f.z);
      meleeHit(f, o, sp.dmg, 50 * f.def.scale, 380);
    },
  },

  // ---- De gudomligas egna specialattacker ----
  // Unika: ingen annan robot har någon av de här tre mekanikerna.
  halo: {
    // En ljusring som sprider sig längs golvet åt ALLA håll, även i djupled — man måste hoppa
    // över kanten när den passerar. Läker samtidigt den som kastar den.
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      game.halos.push({ owner: f, x: f.x, z: f.z, r: 20, max: 420, speed: 460, dmg: sp.dmg, hit: false });
      f.hp = Math.min(f.maxHp, f.hp + sp.heal);
      sparks(f.x, f.y - f.h / 2, '#fff3b0', 20, f.z);
    },
  },
  quake: {
    // Tre skalv över HELA banan. Den som står på marken när ett skalv slår till tar skada —
    // hoppa i rätt ögonblick så klarar du dig.
    dur: 0.7, fires: [0.3],
    fire: (f, o, sp) => {
      game.quakes.push({ owner: f, x: f.x, z: f.z, t: 0, ticks: [0.35, 0.85, 1.35], i: 0, dmg: sp.dmg });
    },
  },
  blackhole: {
    // Ett svart hål öppnar sig där motståndaren står och suger in den i två sekunder, med skada
    // hela tiden, och imploderar sedan — gå därifrån så fort du kan.
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      game.holes.push({ owner: f, x: o.x, z: o.z, life: 2.2, max: 2.2, tickT: 0.45, dmg: sp.dmg, blast: sp.blast });
    },
  },
  wolves: {
    // Tre spökvargar springer mot motståndaren — de följer efter både åt sidorna och i
    // djupled, och smäller när de når fram. Spring undan eller hoppa över dem.
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      for (let i = 0; i < 3; i++) {
        game.wolves.push({ owner: f, x: f.x, z: f.z + (i - 1) * 40, t: -i * 0.35, life: 3.2, dmg: sp.dmg, done: false, boom: -1, dir: f.facing });
      }
    },
  },
  roots: {
    // Rötter rusar fram längs motståndarens fil (dess djupled när attacken kastas) och håller
    // fast den den träffar. Kliv ur filen i djupled så missar de.
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      game.roots.push({ owner: f, x0: f.x, dir: o.x >= f.x ? 1 : -1, z: o.z, t: 0, dmg: sp.dmg, hit: false });
    },
  },
  firebreath: {
    // Tiamats Drakandning: en eldkägla framåt som bränner fem gånger. Kägla = ju längre bort,
    // desto bredare i djupled. Kliv åt sidan (djupled) eller backa ur den.
    dur: 1.55, fires: [0.15, 0.45, 0.75, 1.05, 1.35],
    fire: (f, o, sp) => {
      const reach = 280 * f.def.scale;
      const x0 = f.x + f.facing * (f.w / 2);
      const mouthY = f.y - f.h * 0.7;
      for (let i = 0; i < 14; i++) {
        const d = rand(0.1, 1) * reach;
        game.particles.push({
          x: x0 + f.facing * d * 0.2, y: mouthY, z: f.z,
          vx: f.facing * rand(380, 620), vy: rand(-60, 40), vz: rand(-1, 1) * (40 + d * 0.5),
          life: rand(0.3, 0.5), max: 0.5, color: ['#ff3b1f', '#ff8a2a', '#ffd93d'][i % 3],
        });
      }
      const dx = (o.x - f.x) * f.facing;
      const width = 26 + (dx / reach) * 70;
      if (dx > 0 && dx < reach + o.w / 2 && Math.abs(o.z - f.z) < o.d / 2 + width && o.y > mouthY - 120) {
        const energy = f.energy; // brännträffarna ger ingen energi tillbaka, annars kan den sprutas hela tiden
        hurt(o, sp.dmg, f.facing, 80, f);
        f.energy = energy;
      }
    },
  },
  // ---- Robotbyggets egna attacker (se BYGGE_ATTACKS i shared.js) ----
  // ---- Superpansarens egna attacker (stridsvagnsrobotarna) ----
  tankshell: {
    // Ett tungt pansarbrytande skott som slänger iväg motståndaren — rekylen knuffar Larv bakåt.
    dur: 0.7, fires: [0.25],
    fire: (f, o, sp) => {
      shoot(f, sp.dmg, 760, 16);
      const p = game.projectiles[game.projectiles.length - 1];
      p.knock = 760;
      p.color = '#ffb347';
      f.kx = -f.facing * 320;
      game.shake = Math.max(game.shake, 0.3);
      sparks(f.x + f.facing * f.w, f.y - f.h * 0.6, '#ffd28a', 18, f.z);
    },
  },
  barrage: {
    // Tre haubitsgranater i höga bågar: en bakom, en på och en framför motståndaren.
    dur: 1.0, fires: [0.2, 0.45, 0.7],
    fire: (f, o, sp) => {
      const off = [-80, 0, 80][f.act.i - 1] || 0;
      const x0 = f.x + f.facing * (f.w / 2 + 8);
      const y0 = f.y - f.h * 0.9;
      const vy = -760;
      const grav = 1400;
      const tx = clamp(o.x + off, 20, AW() - 20);
      const t = (-vy + Math.sqrt(vy * vy - 2 * grav * (y0 - FLOOR))) / grav;
      game.projectiles.push({ owner: f, x: x0, y: y0, z: f.z, vx: (tx - x0) / t, vy, vz: (o.z - f.z) / t, grav, dmg: sp.dmg, r: 10, blast: 70, color: '#ff8a1a' });
      sparks(x0, y0, '#ffd28a', 8, f.z);
    },
  },
  treadcharge: {
    // Dundrar fram på larvbanden och avslutar med stötvågor åt båda hållen.
    dur: 0.95, fires: [0.1, 0.6],
    fire: (f, o, sp) => {
      if (f.act.i === 1) { f.dashT = 0.42; f.act.hit = false; return; }
      wave(f, -1, sp.dmg * 0.6);
      wave(f, 1, sp.dmg * 0.6);
      game.shake = Math.max(game.shake, 0.3);
    },
  },
  flak: {
    // Luftvärnseld: fem skott i en solfjäder uppåt — träffar den som hoppar.
    dur: 0.7, fires: [0.15, 0.4],
    fire: (f, o, sp) => {
      for (const vy of [-420, -280, -150, -50, 40]) {
        game.projectiles.push({
          owner: f, x: f.x + f.facing * (f.w / 2 + 8), y: f.y - f.h * 0.8, z: f.z,
          vx: f.facing * 640, vy, dmg: sp.dmg, r: 7, color: '#ffd93d',
        });
      }
    },
  },
  divebomb: {
    // Störtdykning: Järnörn skjuter upp i luften och släpper tre bomber framåt.
    dur: 0.9, fires: [0.05, 0.35, 0.5, 0.65],
    fire: (f, o, sp) => {
      if (f.act.i === 1) { f.vy = -1050; f.onGround = false; sparks(f.x, f.y, '#ffffff', 14, f.z); return; }
      game.projectiles.push({
        owner: f, x: f.x + f.facing * 20, y: f.y - f.h * 0.3, z: f.z,
        vx: f.facing * 260 + (o.x - f.x) * 0.6, vy: 120, vz: (o.z - f.z) * 0.8, grav: 1500,
        dmg: sp.dmg, r: 9, blast: 60, color: '#ff5030',
      });
    },
  },
  chainbolt: {
    // Kedjeblixt: en stråle som bedövar, och strax efter en blixt ner där motståndaren står.
    dur: 0.8, fires: [0.3],
    fire: (f, o, sp) => {
      const x0 = f.x + f.facing * (f.w / 2);
      const x1 = f.x + f.facing * 860;
      game.beams.push({ x0, x1, y: f.y - f.h * 0.55, z: f.z, t: 0.25, max: 0.25, color: '#9ff6ff' });
      if (inLane(o, f.z, 24) && overlaps(o, x0, x1, f.y - f.h * 0.8, f.y - f.h * 0.3) && hurt(o, sp.dmg, f.facing, 200, f)) {
        o.hurt = 0.6;
        o.frozenT = 0.6;
        sparks(o.x, o.y - o.h * 0.6, '#9ff6ff', 18, o.z);
      }
      game.strikes.push({ owner: f, x: clamp(o.x, 30, AW() - 30), z: o.z, t: 0, delay: 0.75, dmg: Math.round(sp.dmg * 0.6), done: false });
    },
  },
  artillery: {
    // Fullt bombardemang: Bastion gräver ner sig bakom en sköld medan fem granater slår ner i
    // en rad som vandrar fram mot motståndaren.
    dur: 0.9, fires: [0.2],
    fire: (f, o, sp) => {
      f.shieldT = 1.2;
      f.invuln = Math.max(f.invuln, 1.2);
      const dir = Math.sign(o.x - f.x) || f.facing;
      for (let k = 0; k < 5; k++) {
        const x = clamp(o.x + dir * (k - 2) * 70, 30, AW() - 30);
        game.strikes.push({ owner: f, x, z: o.z, t: 0, delay: 0.5 + k * 0.18, dmg: sp.dmg, done: false });
      }
      game.shake = Math.max(game.shake, 0.25);
      sparks(f.x, f.y - f.h, '#ff6a1a', 22, f.z);
    },
  },
  sizeshift: {
    // Bastions formskifte: varje gång specialen används blir det nästa form i tur och ordning —
    // jätte (stor och stark), mini (pytteliten och snabb, skott flyger över), klon (en liten
    // kopia springer med och skjuter) och evolutionsgranat.
    dur: 0.6, fires: [0.2],
    fire: (f, o, sp) => {
      const form = ['grow', 'shrink', 'clone', 'evolve'][(f.formIdx || 0) % 4];
      f.formIdx = (f.formIdx || 0) + 1;
      const banner = (name) => { if (f === game.player || f === game.ai) game.superBanner = { name, t: 1.3, mine: f === game.player }; };
      if (form === 'grow') {
        banner('Jätteform!');
        setMini(f, false);
        f.giantT = 6;
        sparks(f.x, f.y - f.h, '#ffe28a', 26, f.z);
        game.shake = Math.max(game.shake, 0.3);
      } else if (form === 'shrink') {
        banner('Miniform!');
        f.giantT = 0;
        setMini(f, true);
        f.miniT = 5;
        sparks(f.x, f.y - f.h / 2, '#9ff6ff', 20, f.z);
      } else if (form === 'clone') {
        banner('Klon!');
        spawnClone(f, o, Math.round(sp.dmg * 0.4));
      } else {
        SPECIALS.evolve.fire(f, o, sp);
      }
    },
  },
  // ---- Förmågor från berättelsen om leksaksstridsvagnarna ----
  evolve: {
    // Evolutionsgranat: granaten utvecklas till en av fyra saker — en åskfarkost som slår ner
    // blixtar, skräckklister som fastnar, en blixtpärla som gör en snabbare, eller ljuskanonen.
    dur: 0.8, fires: [0.3],
    fire: (f, o, sp) => {
      const pick = ['ufo', 'sticky', 'bead', 'light'][Math.floor(Math.random() * 4)];
      const banner = (name) => { if (f === game.player || f === game.ai) game.superBanner = { name, t: 1.3, mine: f === game.player }; };
      sparks(f.x + f.facing * f.w, f.y - f.h * 0.7, '#ffe28a', 20, f.z);
      if (pick === 'ufo') {
        banner('Evolution: Åskfarkosten!');
        for (let k = 0; k < 3; k++) game.strikes.push({ owner: f, x: clamp(o.x, 30, AW() - 30), z: o.z, t: 0, delay: 0.45 + k * 0.4, dmg: Math.round(sp.dmg * 0.7), done: false });
      } else if (pick === 'sticky') {
        banner('Evolution: Skräckklistret!');
        shoot(f, sp.dmg, 620, 14);
        const p = game.projectiles[game.projectiles.length - 1];
        p.freeze = 1.3;
        p.color = '#b46bff';
        p.scare = true;
      } else if (pick === 'bead') {
        banner('Evolution: Blixtpärlan!');
        f.buffT = Math.max(f.buffT, 6);
        f.energy = Math.min(MAX_ENERGY, f.energy + 25);
        sparks(f.x, f.y - f.h / 2, '#fff36b', 24, f.z);
      } else {
        banner('Evolution: Ljuskanonen!');
        const x0 = f.x + f.facing * (f.w / 2);
        const x1 = f.x + f.facing * 960;
        game.beams.push({ x0, x1, y: f.y - f.h * 0.6, z: f.z, t: 0.45, max: 0.45, color: '#fff6c0' });
        game.shake = Math.max(game.shake, 0.35);
        if (inLane(o, f.z, 40) && overlaps(o, x0, x1, f.y - f.h * 1.0, f.y - f.h * 0.1)) hurt(o, Math.round(sp.dmg * 1.8), f.facing, 600, f);
      }
    },
  },
  chrono: {
    // Tidsstopp: tiden står still för motståndaren — den kan inte röra sig, men kan bli träffad.
    dur: 0.6, fires: [0.2],
    fire: (f, o, sp) => {
      const energy = f.energy;
      hurt(o, sp.dmg, f.facing, 0, f);
      f.energy = energy;
      o.invuln = 0;
      o.hurt = 1.7;
      o.frozenT = 1.7;
      o.kx = 0;
      if (f === game.player || f === game.ai) game.superBanner = { name: 'Tiden står still!', t: 1.4, mine: f === game.player };
      for (let k = 0; k < 16; k++) sparks(o.x + Math.cos(k) * 50, o.y - o.h * 0.5 + Math.sin(k) * 50, '#9ff6ff', 1, o.z);
    },
  },
  phantoms: {
    // Skuggkloner: tre fantomkopior dyker upp runt motståndaren och skjuter från olika håll,
    // medan den riktiga Järnörn blir genomskinlig en stund.
    dur: 0.8, fires: [0.25],
    fire: (f, o, sp) => {
      f.invuln = Math.max(f.invuln, 0.7);
      const y = o.y - o.h * 0.6;
      const from = [[clamp(o.x - 240, 10, AW() - 10), y, 620, 0], [clamp(o.x + 240, 10, AW() - 10), y, -620, 0], [o.x - 120, y - 220, 300, 560]];
      for (const [x, y0, vx, vy] of from) {
        sparks(x, y0, f.def.color, 14, o.z);
        game.projectiles.push({ owner: f, x, y: y0, z: o.z, vx, vy, dmg: sp.dmg, r: 9, color: f.def.eye });
      }
    },
  },
  wormhole: {
    // Maskhålsgranat: en superpansarbrytande granat skjuts in i ett maskhål och kommer ut rakt
    // ovanför motståndaren.
    dur: 0.8, fires: [0.3],
    fire: (f, o, sp) => {
      sparks(f.x + f.facing * (f.w / 2 + 30), f.y - f.h * 0.7, '#b46bff', 26, f.z);
      game.strikes.push({ owner: f, x: clamp(o.x, 30, AW() - 30), z: o.z, t: 0, delay: 0.7, dmg: sp.dmg, done: false });
      game.shake = Math.max(game.shake, 0.2);
    },
  },
  rockets: {
    // Fem raketer från ryggen i en hög båge, som slår ner runt motståndaren en i taget.
    dur: 0.7, fires: [0.25],
    fire: (f, o, sp) => {
      [-70, -35, 0, 35, 70].forEach((off, i) => {
        const x0 = f.x - f.facing * 6;
        const y0 = f.y - f.h * 0.95;
        const vy = -620 - i * 60; // olika höga bågar: de landar en i taget
        const grav = 1300;
        const tx = clamp(o.x + off, 20, AW() - 20);
        const t = (-vy + Math.sqrt(vy * vy - 2 * grav * (y0 - FLOOR))) / grav;
        game.projectiles.push({ owner: f, x: x0, y: y0, z: f.z, vx: (tx - x0) / t, vy, vz: (o.z - f.z) / t, grav, dmg: sp.dmg, r: 8, blast: 34, color: '#ff9a2a', noEnergy: true, knock: 120 });
      });
      sparks(f.x, f.y - f.h, '#ff9a2a', 14, f.z);
    },
  },
  tesla: {
    // Ett elfält runt roboten i två sekunder: den som står nära får en stöt var tredje tiondel.
    dur: 2.0, fires: [0.15, 0.45, 0.75, 1.05, 1.35, 1.65, 1.95],
    fire: (f, o, sp) => {
      for (let k = 0; k < 10; k++) {
        const a = Math.random() * Math.PI * 2;
        sparks(f.x + Math.cos(a) * 95, f.y - f.h * 0.5 + Math.sin(a) * 20, '#7fe8ff', 2, f.z + Math.sin(a) * 60);
      }
      if (Math.hypot(o.x - f.x, o.z - f.z) < 125) {
        const energy = f.energy;
        hurt(o, sp.dmg, Math.sign(o.x - f.x) || f.facing, 70, f);
        f.energy = energy;
        sparks(o.x, o.y - o.h * 0.6, '#ffffff', 10, o.z);
      }
    },
  },
  spin: {
    // Snurrar fram som en snurra: rör sig framåt och slår allt i vägen, flera gånger.
    dur: 1.2, fires: [0.1, 0.3, 0.5, 0.7, 0.9, 1.1],
    fire: (f, o, sp) => {
      f.kx = f.facing * 420;
      sparks(f.x, f.y - f.h * 0.5, f.def.color, 8, f.z);
      const energy = f.energy;
      meleeHit(f, o, sp.dmg, 55 * f.def.scale, 140);
      f.energy = energy;
    },
  },
  net: {
    // Ett elnät som fastnar: den som träffas kan inte gå (men kan slå) en och en halv sekund.
    dur: 0.55, fires: [0.2],
    fire: (f, o, sp) => {
      game.projectiles.push({
        owner: f, x: f.x + f.facing * (f.w / 2 + 8), y: f.y - f.h * 0.6, z: f.z,
        vx: f.facing * 520, dmg: sp.dmg, r: 16, color: '#7fe8ff', root: 1.5, knock: 40,
      });
    },
  },
  magnet: {
    // Drar in motståndaren till roboten, var den än står (även i djupled), och ger en stöt.
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      const dir = Math.sign(f.x - o.x) || 1;
      const dist = Math.abs(f.x - o.x);
      for (let k = 0; k < 8; k++) sparks(o.x + dir * k * 20, o.y - o.h * 0.5, '#c77dff', 2, o.z);
      hurt(o, sp.dmg, dir, 0, f);
      // Dragningen efter träffen (hurt() sätter annars knuffen till noll).
      if (dist > 70) o.kx = dir * Math.min(1100, 300 + dist * 2.2);
      o.z += (f.z - o.z) * 0.8;
    },
  },
  railgun: {
    // Laddar upp (lyser) och skjuter sedan ett jätteskott genom allt — hinder och hela banan.
    dur: 1.15, fires: [0.1, 0.85],
    fire: (f, o, sp) => {
      if (f.act && f.act.i === 1) { // laddningen
        sparks(f.x + f.facing * 30, f.y - f.h * 0.55, '#7fe8ff', 16, f.z);
        return;
      }
      const x0 = f.x + f.facing * (f.w / 2);
      const x1 = f.x + f.facing * 1400;
      game.beams.push({ x0, x1, y: f.y - f.h * 0.55, z: f.z, t: 0.35, max: 0.35, color: '#7fe8ff' });
      game.shake = Math.max(game.shake, 0.35);
      if (inLane(o, f.z, 30) && overlaps(o, x0, x1, f.y - f.h * 0.85, f.y - f.h * 0.2)) hurt(o, sp.dmg, f.facing, 520, f);
    },
  },
  tether: {
    // En gyllene kedja binder motståndaren vid Valkyria i tre sekunder. Är den för långt bort
    // dras den in och tar skada — men den som står nära klarar sig.
    dur: 0.5, fires: [0.2],
    fire: (f, o, sp) => {
      game.tethers.push({ owner: f, target: o, life: 3, max: 3, tickT: 0.5, dmg: sp.dmg });
    },
  },
  timestop: {
    // Ett jättelikt urverk öppnar sig under motståndaren. Inne i det går tiden långsamt (allt
    // går i en tredjedels fart) och varje tick gör ont — ta dig ut ur cirkeln!
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      game.clocks.push({ owner: f, x: o.x, z: o.z, r: 165, life: 3.2, max: 3.2, tickT: 0.8, dmg: sp.dmg });
      sparks(o.x, FLOOR - 40, '#ffe28a', 16, o.z);
    },
  },
  magnet: {
    // En stark magnet drar in motståndaren till en och ger den en stöt (se updateMagnetPulls).
    dur: 0.7, fires: [0.25],
    fire: (f, o, sp) => {
      game.magnetPulls.push({ owner: f, target: o, t: 0, dmg: sp.dmg });
      sparks(f.x + f.facing * 30, f.y - f.h * 0.5, '#ff3b5a', 14, f.z);
    },
  },
  repel: {
    // Magnetstöten kastar bort den som står nära.
    dur: 0.5, fires: [0.2],
    fire: (f, o, sp) => {
      sparks(f.x, f.y - f.h * 0.5, '#3ee8ff', 26, f.z);
      game.shake = Math.max(game.shake, 0.2);
      if (Math.hypot(o.x - f.x, o.z - f.z) < 260) hurt(o, sp.dmg, Math.sign(o.x - f.x) || f.facing, 1100, f);
    },
  },
  meteor: {
    // Sju meteorer faller en i taget där motståndaren står just då. En röd ring på marken
    // visar var varje meteor slår ner — fortsätt röra på dig!
    dur: 0.7, fires: [0.3],
    fire: (f, o, sp) => {
      for (let i = 0; i < 7; i++) {
        game.meteors.push({ owner: f, t: -i * 0.34, delay: 0.75, x: o.x, z: o.z, dmg: sp.dmg, locked: false, boom: -1 });
      }
    },
  },
  tide: {
    // Två vattenväggar sköljer över hela banan. Varje vägg har bara EN lucka i djupled — gå
    // in i luckan innan vågen når dig. Hoppa över går inte, vågen är för hög.
    dur: 0.7, fires: [0.3],
    fire: (f, o, sp) => {
      const dir = o.x >= f.x ? 1 : -1;
      const g1 = (Math.random() * 2 - 1) * (DEPTH - 50);
      const g2 = clamp(-g1 + (Math.random() - 0.5) * 80, -(DEPTH - 50), DEPTH - 50);
      for (const [i, gapZ] of [g1, g2].entries()) {
        game.tides.push({ owner: f, x: f.x + dir * 30 - dir * i * 380, dir, speed: 400, gapZ, gapW: 110, dmg: sp.dmg, hit: false });
      }
    },
  },

  // ---- Jokerns egna specialattacker ----
  // Unika för jokern — ingen annan robot delar någon av dessa sex mekaniker, till skillnad
  // från den gamla lösningen som bara återanvände andra robotars befintliga attacktyper.
  copycat: {
    dur: 0.5, fires: [0.2],
    fire: (f, o, sp) => {
      const theirs = o.def.special;
      // Två jokrar som kopierar varandra skulle annars rekursera i oändlighet — då blir det
      // i stället ett vanligt, lite hårdare slag.
      if (!theirs || theirs.type === 'copycat') {
        meleeHit(f, o, sp.dmg, 60 * f.def.scale, 320);
        return;
      }
      sparks(f.x, f.y - f.h / 2, o.def.color, 14, f.z);
      SPECIALS[theirs.type].fire(f, o, theirs);
    },
  },
  gamble: {
    dur: 0.5, fires: [0.2],
    fire: (f, o, sp) => {
      if (Math.random() < 0.5) {
        meleeHit(f, o, sp.dmg * 2, 70 * f.def.scale, 440);
        sparks(f.x, f.y - f.h / 2, '#ffd93d', 22, f.z);
        game.shake = Math.max(game.shake, 0.25);
      } else {
        f.buffT = Math.max(f.buffT, 2.5); // helt bom, men inte helt förgäves
        sparks(f.x, f.y - f.h / 2, f.def.accent, 10, f.z);
      }
    },
  },
  swap: {
    dur: 0.5, fires: [0.2],
    fire: (f, o) => {
      // Drar båda mot samma liv mitt emellan — farligt om man leder, en räddning om man inte
      // gör det. Kringgår invuln med flit (det är ödet som byts, inget vanligt slag).
      const mid = (f.hp + o.hp) / 2;
      f.hp = clamp(mid, 0, f.maxHp);
      o.hp = clamp(mid, 0, o.maxHp);
      sparks(f.x, f.y - f.h / 2, f.def.color, 14, f.z);
      sparks(o.x, o.y - o.h / 2, o.def.color, 14, o.z);
      if (f.hp <= 0) f.dead = true;
      if (o.hp <= 0) o.dead = true;
    },
  },
  jinx: {
    dur: 0.5, fires: [0.2],
    fire: (f, o) => {
      o.energy = 0;
      o.jinxT = 4;
      sparks(o.x, o.y - o.h / 2, '#5a5366', 16, o.z);
    },
  },
  allin: {
    dur: 0.6, fires: [0.25],
    fire: (f, o, sp) => {
      const cost = Math.min(f.hp - 1, f.maxHp * 0.2); // offrar upp till 20 % av max-HP, dör aldrig av det
      f.hp -= cost;
      meleeHit(f, o, sp.dmg + cost * 2, 80 * f.def.scale, 500);
      sparks(f.x, f.y - f.h / 2, '#ff3030', 18, f.z);
      game.shake = Math.max(game.shake, 0.25);
    },
  },
  drawcard: {
    dur: 0.5, fires: [0.15],
    fire: (f, o, sp) => {
      const draw = ['buff', 'shield', 'heal'][Math.floor(Math.random() * 3)];
      if (draw === 'buff') f.buffT = Math.max(f.buffT, 4);
      else if (draw === 'shield') { f.shieldT = 1.5; f.invuln = Math.max(f.invuln, 1.5); }
      else f.hp = Math.min(f.maxHp, f.hp + sp.heal);
      sparks(f.x, f.y - f.h / 2, f.def.eye, 16, f.z);
    },
  },
  steal: {
    dur: 0.5, fires: [0.2],
    fire: (f, o, sp) => {
      const take = Math.min(o.energy, sp.steal);
      o.energy -= take;
      f.energy = Math.min(MAX_ENERGY, f.energy + take);
      sparks(o.x, o.y - o.h / 2, f.def.eye, 14, o.z);
    },
  },
  taunt: {
    dur: 0.5, fires: [0.2],
    fire: (f, o) => {
      o.vulnT = 3;
      sparks(o.x, o.y - o.h / 2, '#ff3030', 12, o.z);
    },
  },
  prophecy: {
    dur: 0.6, fires: [0.2],
    fire: (f, o, sp) => {
      // Återanvänder samma försenade-nedslag-system som orbital/meteorslam: siktet syns i förväg,
      // och flyttar man sig undan hinner man missa den helt.
      game.strikes.push({ owner: f, x: clamp(o.x, 30, AW() - 30), z: o.z, t: 0, delay: 1.1, dmg: sp.dmg, done: false });
    },
  },
  swapplace: {
    dur: 0.5, fires: [0.15],
    fire: (f, o) => {
      const fx = f.x;
      const fz = f.z;
      const ff = f.facing;
      f.x = o.x; f.z = o.z; f.facing = o.facing;
      o.x = fx; o.z = fz; o.facing = ff;
      sparks(f.x, f.y - f.h / 2, f.def.color, 12, f.z);
      sparks(o.x, o.y - o.h / 2, o.def.color, 12, o.z);
    },
  },
};

class Fighter {
  // De passiva förmågorna som räknar tid: Skuggform laddas, Havets kraft läker och
  // Återspolning minns HP bakåt i tiden.
  updatePassive(dt) {
    if (this.dead) return;
    if (this.passive === 'shadow') this.shadowCd = Math.max(0, this.shadowCd - dt);
    if (this.passive === 'coreshield' && !this.coreReady) { this.coreT = (this.coreT ?? 0) - dt; if (this.coreT <= 0) this.coreReady = true; }
    if (this.passive === 'shell') this.shellCd = Math.max(0, this.shellCd - dt);
    if (this.passive === 'tidal') this.hp = Math.min(this.maxHp, this.hp + 1.5 * dt);
    if (this.passive === 'rewind') {
      this.hpLogT -= dt;
      if (this.hpLogT <= 0) {
        this.hpLogT = 0.5;
        this.hpLog.push(this.hp);
        if (this.hpLog.length > 8) this.hpLog.shift(); // 8 x 0,5 s = fyra sekunder
      }
    }
  }

  constructor(def, x, facing) {
    this.def = def;
    this.w = BODY_W * def.scale;
    this.h = BODY_H * def.scale;
    this.d = BODY_D * def.scale;
    this.x = x;
    this.y = FLOOR;
    this.z = 0;
    this.facing = facing;
    this.vy = 0;
    this.kx = 0;
    this.onGround = true;
    this.hp = def.hp;
    this.maxHp = def.hp;
    this.energy = def.startEnergy || 30; // Energikärnan: full energi från start
    this.act = null;
    this.atkCd = 0;
    this.hurt = 0;
    this.invuln = 0;
    this.flash = 0;
    this.dashT = 0;
    this.buffT = 0;
    this.shieldT = 0;
    this.reflectT = 0;
    this.frozenT = 0;
    this.slowT = 0; // inne i Kronos urverk: allt går i en tredjedels fart
    // Supervapnets superkraft (se SUPERS): en gång per match, och bara om man bär ett supervapen.
    this.superReady = !!def.superPower;
    this.dragonT = 0;  // Drakvrede: dubbel slagskada, ingen knuff
    this.mirrorT = 0;  // Spegelvärn: skadan studsar tillbaka
    this.floatT = 0;   // Antigravitation: svävar hjälplöst i luften
    this.slam = null;  // { dmg, owner } — kraschen när Antigravitationen tar slut
    this.reviveT = 0;  // Livsljus: bara för att rita läkningen
    // De gudomligas passiva förmågor (def.passive), se PASSIVE i shared.js-robotarna.
    this.passive = def.passive ? def.passive.type : null;
    this.jumpHeld = false;   // Änglavingar: dubbelhoppet kräver ett nytt tryck i luften
    this.doubleUsed = false;
    this.shellCd = 0;        // Pansarskal: klar när den når 0
    this.shadowCd = 0;       // Skuggform: klar när den når 0
    this.revived = false;    // Livsgnistan: bara en gång per match
    this.rewound = false;    // Återspolning: bara en gång per match
    this.hpLog = [];         // Återspolning: HP de senaste sekunderna
    this.hpLogT = 0;
    this.stillT = 0;         // Rotad: hur länge Gaia stått still
    this.rootT = 0;          // fasthållen av Gaias Rotfäste
    this.jinxT = 0; // bara jokerns "Förbannelse": halverar energiåterhämtningen medan den räknar ner
    this.vulnT = 0; // bara jokerns "Hån": tar 40 % mer skada medan den räknar ner
    this.dead = false;
    this.moving = false;
    this.time = 0;
    this.walkT = 0;
    this.enrage = 1; // bara bossen: skalar skadan den gör, se updateBossEnrage()
    // Blockera (F): tar bara en fjärdedel av skadan men tär på blocket (guard). Tar det slut
    // går blocket sönder och roboten står stilla en stund (guardBreakT). Se hurt().
    this.blocking = false;
    this.guard = MAX_GUARD;
    this.guardBreakT = 0;
  }

  startAct(kind, move = 'jab') {
    if (kind === 'punch') {
      const m = MOVES[move];
      this.act = { kind, move, dur: m.dur, fires: m.fires, t: 0, i: 0, hit: false };
      if (m.cd) { this.moveCd = this.moveCd || {}; this.moveCd[move] = m.cd; }
      if (move === 'dashpunch') sparks(this.x + this.facing * 30, this.y - this.h * 0.6, '#7fd8ff', 12, this.z);
      if (this === game.player && move !== 'shot') {
        if (move === 'jab') Sound.swing(); else Sound.kick();
        game.punches = (game.punches || 0) + 1;
      }
    } else {
      Sound.special(this.def.special.type, this.def.types[0]);
      // Två slag som träffade alldeles innan: kombo-special (+50 % i 2,5 sekunder).
      if ((this.comboHits || 0) >= 2 && this.time - (this.comboLastT ?? -9) < COMBO_WINDOW) {
        this.comboBoostT = 2.5;
        this.comboHits = 0;
        comboBanner(this, null, '💥 KOMBO-SPECIAL! +50 % skada');
      }
      const spec = SPECIALS[this.def.special.type];
      this.act = { kind: 'special', dur: spec.dur, fires: spec.fires, t: 0, i: 0, hit: false };
    }
  }

  // Dash: åt hållet man styr (i både sidled och djupled), annars rakt fram.
  dodge(input) {
    let dx = input.dir || 0;
    const dz = input.depth || 0;
    if (!dx && !dz) dx = this.facing;
    const len = Math.hypot(dx, dz);
    this.dodgeX = dx / len;
    this.dodgeZ = dz / len;
    this.dodgeT = DODGE_TIME;
    this.dodgeCd = DODGE_CD;
    this.invuln = Math.max(this.invuln, DODGE_TIME + 0.05);
    sparks(this.x, this.y - 10, '#bfefff', 8, this.z);
    if (this === game.player) Sound.dash();
  }

  updateAct(dt, opp) {
    const a = this.act;
    a.t += dt * (this.buffT > 0 ? 1.5 : 1);
    while (this.act && a.i < a.fires.length && a.t >= a.fires[a.i]) {
      a.i++;
      if (a.kind === 'punch') {
        const m = MOVES[a.move || 'jab'];
        if (m.ranged) { fireBlaster(this, opp); continue; }
        const hit = meleeHit(this, opp, this.def.punch * m.dmg * (this.buffT > 0 ? 1.4 : 1), (PUNCH_REACH + m.reach) * this.def.scale, m.knock);
        if (hit && m.label) moveHit(this, opp, m);
      } else {
        SPECIALS[this.def.special.type].fire(this, opp, this.def.special);
      }
    }
    if (this.act && a.t >= a.dur) {
      this.act = null;
      this.atkCd = 0.08;
    }
  }

  step(dt, input, opp, canFight) {
    this.time += dt;
    this.comboBoostT = Math.max(0, (this.comboBoostT || 0) - dt);
    this.hurt = Math.max(0, this.hurt - dt);
    this.invuln = Math.max(0, this.invuln - dt);
    this.flash = Math.max(0, this.flash - dt);
    this.atkCd = Math.max(0, this.atkCd - dt * (this.buffT > 0 ? 2 : 1));
    if (this.moveCd) for (const k in this.moveCd) this.moveCd[k] = Math.max(0, this.moveCd[k] - dt);
    if (this.burnT > 0 && !this.dead) { // typskott: eld och gift
      this.burnT -= dt;
      this.hp = Math.max(Math.min(this.hp, 1), this.hp - this.burnDps * dt);
      if (Math.random() < 0.3) sparks(this.x, this.y - this.h * 0.5, this.burnColor, 1, this.z);
    }
    this.speedT = Math.max(0, (this.speedT || 0) - dt); // kraftlådan SUPERFART
    this.powerT = Math.max(0, (this.powerT || 0) - dt); // kraftlådan DUBBEL SKADA
    this.dodgeCd = Math.max(0, (this.dodgeCd || 0) - dt);
    this.shootCd = Math.max(0, (this.shootCd || 0) - dt);
    this.buffT = Math.max(0, this.buffT - dt);
    if (this.giantT > 0) this.giantT = Math.max(0, this.giantT - dt);
    if (this.miniT > 0) { this.miniT -= dt; if (this.miniT <= 0) setMini(this, false); }
    this.shieldT = Math.max(0, this.shieldT - dt);
    this.reflectT = Math.max(0, this.reflectT - dt);
    this.frozenT = Math.max(0, this.frozenT - dt);
    this.jinxT = Math.max(0, this.jinxT - dt);
    this.vulnT = Math.max(0, this.vulnT - dt);
    const slow = (this.slowT > 0 ? 0.33 : 1) * iceSlow(this) * floodSlow(this) * (this.scrap ? 1 - 0.03 * this.scrap : 1);
    this.slowT = Math.max(0, this.slowT - dt);
    this.dragonT = Math.max(0, this.dragonT - dt);
    this.mirrorT = Math.max(0, this.mirrorT - dt);
    this.reviveT = Math.max(0, this.reviveT - dt);
    this.rootT = Math.max(0, this.rootT - dt);
    this.guardBreakT = Math.max(0, this.guardBreakT - dt);
    if (!this.blocking) this.guard = Math.min(MAX_GUARD, this.guard + GUARD_REGEN * dt);
    this.blocking = false; // sätts igen nedan om man håller F och kan blockera
    const rooted = this.rootT > 0;
    const floating = this.floatT > 0;
    if (floating) {
      this.floatT -= dt;
      if (this.floatT <= 0) this.vy = 900; // kraschar ner
    }

    let walk = 0;
    let walkZ = 0;
    if (!this.dead) {
      this.facing = opp.x >= this.x ? 1 : -1;
      if (canFight) this.energy = Math.min(MAX_ENERGY, this.energy + 6 * dt * (this.jinxT > 0 ? 0.5 : 1) * (this.passive === 'solar' ? 2 : 1));
      if (canFight && game.arena.infiniteEnergy) this.energy = MAX_ENERGY; // Energiverket
      if (canFight) this.updatePassive(dt);
      if (canFight && this.def.startShield && !this.startShieldDone) {
        // Sköldgeneratorn: osårbar de första sekunderna när striden väl börjat.
        this.startShieldDone = true;
        this.shieldT = this.def.startShield;
        this.invuln = Math.max(this.invuln, this.def.startShield);
      }
      if (this.hurt <= 0 && canFight && !floating) {
        if (canFight) addUlt(this, dt * 0.8); // lite av sig själv också
        if (input.ult && this.ult >= 100 && !this.ultUsed && !game.mini) useUlt(this, opp);
        if (input.super && this.superReady && !this.act) {
          this.superReady = false;
          useSuper(this, opp);
        }
        if (this.act) {
          this.updateAct(dt * slow, opp);
        } else if (input.block && this.onGround && this.guardBreakT <= 0) {
          this.blocking = true; // står still med armarna uppe, kan inte slå eller hoppa
          this.jumpHeld = !!input.jump;
        } else {
          // Vargblod: Fenrir springer fortare under halva HP.
          const rage = (this.passive === 'bloodrage' && this.hp < this.maxHp * 0.5 ? 1.2 : 1) * (this.speedT > 0 ? 1.5 : 1);
          walk = rooted ? 0 : input.dir * this.def.speed * (this.buffT > 0 ? 1.35 : 1) * game.arena.speedMul * slow * rage * (this.miniT > 0 ? 1.45 : this.giantT > 0 ? 0.85 : 1);
          walkZ = rooted ? 0 : (input.depth || 0) * this.def.speed * DEPTH_SPEED * (this.buffT > 0 ? 1.35 : 1) * game.arena.speedMul * slow * rage * (this.miniT > 0 ? 1.45 : this.giantT > 0 ? 0.85 : 1);
          if (input.jump && this.onGround && !rooted) {
            this.vy = -JUMP_V * (this.def.jumpMul || 1); // Fjäderskorna hoppar högre
            if (this === game.player) { Sound.jump(); game.jumps = (game.jumps || 0) + 1; }
            this.onGround = false;
          } else if (input.jump && !this.jumpHeld && !this.onGround && this.passive === 'doublejump' && !this.doubleUsed) {
            // Änglavingar: ett extra hopp mitt i luften.
            this.vy = -JUMP_V * 0.9 * (this.def.jumpMul || 1);
            this.doubleUsed = true;
            sparks(this.x, this.y - 10, '#fff3b0', 12, this.z);
          }
          this.jumpHeld = !!input.jump;
          const ready = (move) => !this.moveCd || !(this.moveCd[move] > 0);
          const dashing = (this.dodgeT > 0 || this.time - (this.dodgeEndT ?? -9) < 0.15) && ready('dashpunch');
          if (input.dash && this.dodgeCd <= 0 && !rooted) this.dodge(input);
          // Robotarna slåss med armarna och skjuter — inga sparkar eller stampar.
          if (input.attack && this.atkCd <= 0) {
            this.startAct('punch', dashing ? 'dashpunch' : 'jab');
          } else if (input.shoot && this.shootCd <= 0 && this.atkCd <= 0 && (!game.mini || miniTeams())) {
            // Håll in för att ladda skottet, släpp för att skjuta.
            this.chargeT = Math.min(CHARGE_MAX, (this.chargeT || 0) + dt);
            if (this.chargeT > 0.2 && Math.random() < 0.5) sparks(this.x + this.facing * 30, this.y - this.h * 0.6, (Shared.TYPES[this.def.types[0]] || {}).color || '#fff', 1, this.z);
            if (this.chargeT >= CHARGE_MAX && !this.chargeFull) {
              this.chargeFull = true;
              sparks(this.x + this.facing * 30, this.y - this.h * 0.6, '#ffffff', 12, this.z);
              if (this === game.player) Sound.quest();
            }
          } else if (this.chargeT > 0) {
            this.shotCharge = this.chargeT >= 0.25 ? this.chargeT / CHARGE_MAX : 0;
            this.chargeT = 0;
            this.chargeFull = false;
            this.shootCd = BLASTER_CD;
            this.startAct('punch', 'shot');
          } else if (input.special && this.energy >= specialCost(this)) {
            this.energy -= specialCost(this);
            this.startAct('special');
          }
        }
      }
    }

    let dash = 0;
    if (this.dashT > 0) {
      this.dashT -= dt;
      dash = this.facing * 1100;
      if (this.act && !this.act.hit && meleeHit(this, opp, this.def.special.dmg, 30, 420)) {
        this.act.hit = true;
        this.dashT = 0;
      }
    }

    if (this.dodgeT > 0) {
      this.dodgeT -= dt;
      walk += this.dodgeX * DODGE_SPEED;
      walkZ += this.dodgeZ * DODGE_SPEED;
      if (this.dodgeT <= 0) this.dodgeEndT = this.time;
    }
    this.moving = walk !== 0 || walkZ !== 0;
    this.stillT = this.moving || !this.onGround ? 0 : this.stillT + dt; // Rotad
    if (this.moving) this.walkT += dt;
    this.x += (walk + dash + this.kx) * dt;
    this.kx *= Math.exp(-9 * dt);
    this.x = clamp(this.x, this.w / 2, AW() - this.w / 2);
    this.z = clamp(this.z + walkZ * dt, -DEPTH, DEPTH);

    if (floating) {
      // Antigravitation: lyfts mjukt upp och hänger kvar där.
      this.y += (FLOOR - 170 - this.y) * Math.min(1, dt * 4);
      this.vy = 0;
      this.onGround = false;
      return;
    }
    const prevY = this.y;
    this.vy += GRAVITY * game.arena.gravityMul * (game.gravityEvent || 1) * dt;
    this.y += this.vy * dt;
    if (this.y >= FLOOR) {
      this.y = FLOOR;
      this.vy = 0;
      this.onGround = true;
      this.doubleUsed = false;
      if (this.slam) {
        const { dmg, owner } = this.slam;
        this.slam = null;
        game.shake = Math.max(game.shake, 0.45);
        sparks(this.x, FLOOR - 6, '#b46bff', 22, this.z);
        hurt(this, dmg, Math.sign(this.x - owner.x) || 1, 200, owner);
      }
    }
    if (game.arena.obstacles) resolveObstacles(this, prevY);
    this.blockedT = Math.max(0, (this.blockedT || 0) - dt);
  }
}

// Vem en attack från `owner` ska träffa. I en vanlig match är det bara den andra. I en
// kungastrid (game.allies) slåss spelaren och fyra AI-robotar tillsammans mot kungen, som i
// sin tur anfaller den i laget den just nu siktar på (game.ai.target, se chooseBossTarget).
// I en lagstrid (game.team) har varje robot ett eget mål (f.target, se chooseTeamTargets).
function enemyOf(owner) {
  if (owner.target && !owner.target.dead) return owner.target;
  if (owner === game.ai || owner.side === 'B') return game.ai.target || game.player;
  return game.ai;
}

// ---------- Fällor på banan (arena.traps, se ARENAS i shared.js) ----------
// Fällorna skadar som en "neutral" källa: ingen typfördel, inga passiva förmågor, ingen
// spegling. game.trapT räknar tiden sedan matchen började, så att sågklingorna rör sig.
const TRAP_SOURCE = { def: { types: [] }, passive: null, act: null, enrage: 1, energy: 0, dead: true };
const LAVA_DMG = 5;          // per bränning
const LAVA_EVERY = 0.45;     // sekunder mellan bränningarna
const SAW_DMG = 12;
const SAW_HEIGHT = 40;       // hoppar man högre än så går sågen under en
const SPRING_LAUNCH = 1.55;  // gånger ett vanligt hopp

function updateTraps(dt, fighters) {
  const traps = game.arena.traps;
  if (!traps) return;
  game.trapT += dt;
  for (const f of fighters) {
    if (!f || f.dead) continue;
    f.trapCd = Math.max(0, (f.trapCd || 0) - dt);
    const height = FLOOR - f.y;
    for (const tr of traps) {
      if (tr.kind === 'lava') {
        if (game.mini === 'hinder' && height < 4 && Math.hypot(f.x - tr.x, f.z - tr.z) < tr.r) { hinderLava(f); continue; }
        if (height < 4 && Math.hypot(f.x - tr.x, f.z - tr.z) < tr.r && f.trapCd <= 0) {
          f.trapCd = LAVA_EVERY;
          hurt(f, LAVA_DMG, Math.sign(f.x - tr.x) || 1, 80, TRAP_SOURCE);
          sparks(f.x, f.y - 6, '#ff5a1a', 8, f.z);
        }
      } else if (tr.kind === 'saw') {
        const z = Shared.trapZ(tr, game.trapT);
        if (height < SAW_HEIGHT && Math.abs(f.x - tr.x) < 26 + f.w / 2 && Math.abs(f.z - z) < 22 + f.d / 2 && f.trapCd <= 0) {
          f.trapCd = 0.8;
          hurt(f, SAW_DMG, Math.sign(f.x - tr.x) || 1, 420, TRAP_SOURCE);
          sparks(f.x, f.y - 20, '#ffffff', 16, f.z);
        }
      } else if (tr.kind === 'spring') {
        if (f.onGround && Math.hypot(f.x - tr.x, f.z - tr.z) < tr.r) {
          f.vy = -JUMP_V * SPRING_LAUNCH;
          f.onGround = false;
          sparks(f.x, f.y, '#7fd94a', 12, f.z);
          if (f === game.player) Sound.spring();
        }
      }
    }
  }
}

// ---------- Hinder på banan ----------
// Banans hinder (arena.obstacles) som rutor i (x, z) med en höjd. hit(): är punkten inne i ett
// hinder (och lägre än dess topp)?
const obstacles = () => {
  const ev = game.mapEvent;
  const base = game.arena.obstacles || [];
  return ev && ev.walls ? base.concat(ev.walls.filter((w) => w.h > 4)) : base;
};
function obstacleAt(x, z, height, pad = 0) {
  for (const o of obstacles()) {
    if (Math.abs(x - o.x) < o.w / 2 + pad && Math.abs(z - o.z) < o.d / 2 + pad && height < o.h) return o;
  }
  return null;
}

// Knuffar ut en kämpe ur hindren, och låter den stå på lådor.
// prevY: var fötterna var förra bildrutan, så en snabb landning på en låda inte missas.
function resolveObstacles(f, prevY) {
  let support = 0; // höjden på det man står på (0 = golvet)
  for (const o of obstacles()) {
    const ox = o.w / 2 + f.w / 2 * 0.8;
    const oz = o.d / 2 + f.d / 2;
    const dx = f.x - o.x;
    const dz = f.z - o.z;
    if (Math.abs(dx) >= ox || Math.abs(dz) >= oz) continue;
    const feet = FLOOR - f.y; // hur högt fötterna är
    const prevFeet = FLOOR - prevY;
    if (prevFeet >= o.h - 2 && f.vy >= 0) { support = Math.max(support, o.h); continue; } // landar/står på toppen
    if (feet >= o.h) continue;
    // Inne i hindret: ut den kortaste vägen, åt sidan eller i djupled.
    const px = ox - Math.abs(dx);
    const pz = oz - Math.abs(dz);
    if (px < pz) { f.x = o.x + Math.sign(dx || 1) * ox; f.kx = 0; f.blockedT = 0.4; }
    else f.z = o.z + Math.sign(dz || 1) * oz;
  }
  f.x = clamp(f.x, f.w / 2, AW() - f.w / 2);
  if (support > 0 && f.y >= FLOOR - support) {
    f.y = FLOOR - support;
    f.vy = 0;
    f.onGround = true;
    f.doubleUsed = false;
  } else if (support === 0 && f.y < FLOOR && f.onGround && f.vy === 0) {
    f.onGround = false; // klev av lådan
  }
}

function separate(a, b) {
  if (a.dead || b.dead) return;
  const minDx = ((a.w + b.w) / 2) * 0.85;
  const dx = b.x - a.x;
  if (Math.abs(dx) >= minDx) return;
  if (Math.abs(a.y - b.y) > Math.min(a.h, b.h) * 0.7) return;
  if (Math.abs(a.z - b.z) > (a.d + b.d) / 2) return;
  const push = (minDx - Math.abs(dx)) / 2;
  const s = dx >= 0 ? 1 : -1;
  a.x = clamp(a.x - s * push, a.w / 2, AW() - a.w / 2);
  b.x = clamp(b.x + s * push, b.w / 2, AW() - b.w / 2);
}

function updateProjectiles(dt) {
  const list = game.projectiles;
  for (const p of list) {
    if (p.dead) continue;
    p.x += p.vx * dt;
    p.z = clamp((p.z || 0) + (p.vz || 0) * dt, -DEPTH - 30, DEPTH + 30);
    if (p.turnAt !== undefined && !p.turned) {
      p.travelled = (p.travelled || 0) + Math.abs(p.vx) * dt;
      if (p.travelled >= p.turnAt) { p.vx = -p.vx; p.turned = true; }
    }
    if (p.grav || p.vy) {
      p.vy += (p.grav || 0) * dt;
      p.y += p.vy * dt;
    }
    if (!p.grav && (p.y < -40 || p.y > FLOOR)) { p.dead = true; continue; }
    if (p.homing && !p.dead) { const t = enemyOf(p.owner); if (t) p.vz = clamp(((t.z || 0) - p.z) * 5, -420, 420); } // psykiska skott
    if (obstacleAt(p.x, p.z, FLOOR - p.y, p.r * 0.5)) { p.dead = true; sparks(p.x, p.y, '#cfcfcf', 8, p.z); continue; } // stoppas av hinder
    const target = enemyOf(p.owner);
    if (p.x < -60 || p.x > AW() + 60) { p.dead = true; continue; }
    for (const q of list) {
      if (q !== p && !q.dead && q.owner !== p.owner && Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < p.r + q.r) {
        p.dead = true;
        q.dead = true;
        sparks((p.x + q.x) / 2, p.y, '#ffffff', 10, p.z);
      }
    }
    if (p.dead) continue;
    const hit = Math.abs(p.x - target.x) < target.w / 2 + p.r && inLane(target, p.z, p.r)
      && p.y > target.y - target.h - p.r && p.y < target.y + p.r;
    if (hit && target.reflectT > 0) {
      sparks(p.x, p.y, target.def.color, 8, p.z);
      p.owner = target;
      p.vx = -p.vx;
      p.x += Math.sign(p.vx) * (target.w / 2 + p.r + 6);
      continue;
    }
    if (hit) {
      // Krok (grapple) drar motståndaren mot den som kastade den, i stället för bort.
      const dir = p.pull ? (Math.sign(p.owner.x - target.x) || 1) : Math.sign(p.vx);
      const knock = p.pull ? 260 : 300;
      const energy = p.owner.energy;
      if (p.blaster && hurt(target, p.dmg, dir, p.knock, p.owner)) {
        for (const type of (p.owner.def && p.owner.def.types) || []) { const ts = TYPE_SHOTS[type]; if (ts && ts.hit) ts.hit(p.owner, target, p); }
        p.dead = true;
        sparks(p.x, p.y, p.color, 10, p.z);
        continue;
      }
      if (!p.blaster && hurt(target, p.dmg, dir, p.knock !== undefined ? p.knock : knock, p.owner)) {
        p.dead = true;
        if (p.noEnergy) p.owner.energy = energy; // byggets raketer ger ingen energi tillbaka
        if (p.root) target.rootT = Math.max(target.rootT || 0, p.root); // elnätet
        if (p.scare) target.vulnT = Math.max(target.vulnT || 0, 2.5); // skräckklistret gör en rädd och sårbar
        if (p.freeze) freezeHit(target, p.freeze);
      }
    }
    if (!p.dead && p.grav && p.y >= FLOOR - 6) {
      p.dead = true;
      sparks(p.x, FLOOR - 10, p.color, 22, p.z);
      game.shake = Math.max(game.shake, 0.25);
      if (p.cloud) {
        game.clouds.push({ owner: p.owner, x: p.x, z: p.z, r: p.cloud.r, life: p.cloud.life, tickT: 0.15, dmg: p.cloud.dmg, color: p.color });
      } else if (Math.abs(p.x - target.x) < p.blast + target.w / 2 && inLane(target, p.z, p.blast * 0.6) && target.y >= FLOOR - 50) {
        const energy = p.owner.energy;
        const hit = hurt(target, p.dmg, Math.sign(target.x - p.x) || 1, p.knock !== undefined ? p.knock * 2 : p.freeze ? 120 : 420, p.owner);
        if (hit && p.freeze) freezeHit(target, p.freeze); // Snöängelns snöbollar
        if (p.noEnergy) p.owner.energy = energy;
      }
    }
  }
  game.projectiles = list.filter((p) => !p.dead);
}

function freezeHit(target, t) {
  target.hurt = t;
  target.invuln = t + 0.1;
  target.frozenT = t;
}

function updateWaves(dt) {
  for (const w of game.waves) {
    w.x += w.vx * dt;
    w.travelled += Math.abs(w.vx) * dt;
    const target = enemyOf(w.owner);
    if (w.travelled > 560 || w.x < -30 || w.x > AW() + 30) { w.dead = true; continue; }
    if (obstacleAt(w.x, w.z, 10)) { w.dead = true; sparks(w.x, FLOOR - 10, '#cfcfcf', 8, w.z); continue; }
    if (Math.abs(w.x - target.x) < target.w / 2 + 14 && inLane(target, w.z, 18) && target.y >= FLOOR - 26) {
      if (hurt(target, w.dmg, w.dir, 420, w.owner)) w.dead = true;
    }
  }
  game.waves = game.waves.filter((w) => !w.dead);
}

function updateBeams(dt) {
  for (const b of game.beams) b.t -= dt;
  game.beams = game.beams.filter((b) => b.t > 0);
}

function updateStrikes(dt) {
  for (const st of game.strikes) {
    st.t += dt;
    if (!st.done && st.t >= st.delay) {
      st.done = true;
      const target = enemyOf(st.owner);
      sparks(st.x, FLOOR - 20, st.owner.def.color, 16, st.z);
      game.shake = Math.max(game.shake, 0.2);
      if (Math.abs(st.x - target.x) < 46 && inLane(target, st.z, 34)) hurt(target, st.dmg, Math.sign(target.x - st.x) || 1, 300, st.owner);
    }
  }
  game.strikes = game.strikes.filter((st) => st.t < st.delay + 0.25);
}

// Laserspåret: i TRAIL_SECONDS efter attacken lämnar roboten laserfält efter sig där den går,
// och fältet ligger kvar resten av matchen. En motståndare som står på det tar skada — högst en gång
// per TRAIL_HIT_EVERY. Fältet läggs i ett rutnät (en bit per ruta), med ett tak på antalet bitar
// så att spelet inte blir segt; blir det för många försvinner de äldsta.
const TRAIL_SECONDS = 4;      // så länge attacken lägger laserfält
const TRAIL_CELL = 14;        // rutornas storlek
const TRAIL_MAX = 700;        // högst så många bitar laserfält på banan
const TRAIL_HIT_EVERY = 0.45;

function updateTrails(dt, fighters) {
  for (const f of fighters) {
    if (!f) continue;
    f.trailHitT = Math.max(0, (f.trailHitT || 0) - dt);
    if (!(f.trailT > 0) || f.dead) continue;
    f.trailT -= dt;
    if (!f.onGround) continue;
    const cell = `${Math.round(f.x / TRAIL_CELL)},${Math.round(f.z / TRAIL_CELL)}`;
    if (f.trailCells.has(cell)) continue;
    f.trailCells.add(cell);
    game.trails.push({ owner: f, x: f.x, z: f.z, cell, dmg: f.trailDmg, color: f.def.eye });
    if (game.trails.length > TRAIL_MAX) {
      const old = game.trails.shift();
      old.owner.trailCells.delete(old.cell);
    }
  }
  for (const s of game.trails) {
    const target = enemyOf(s.owner);
    if (!target || target.dead || target.trailHitT > 0 || target.y < FLOOR - 10) continue;
    if (Math.abs(target.x - s.x) < 14 + target.w * 0.3 && inLane(target, s.z, 14)) {
      target.trailHitT = TRAIL_HIT_EVERY;
      hurt(target, s.dmg, Math.sign(target.x - s.x) || 1, 60, s.owner);
      sparks(target.x, FLOOR - 6, s.color, 8, target.z);
    }
  }
}

function updateMines(dt) {
  for (const m of game.mines) {
    m.armT = Math.max(0, m.armT - dt);
    m.life -= dt;
    if (m.dead) continue;
    const target = enemyOf(m.owner);
    if (m.armT <= 0 && Math.abs(m.x - target.x) < m.r + target.w / 2 && inLane(target, m.z, m.r * 0.6) && target.y >= FLOOR - 40) {
      m.dead = true;
      sparks(m.x, FLOOR - 10, m.color, 20, m.z);
      game.shake = Math.max(game.shake, 0.25);
      hurt(target, m.dmg, Math.sign(target.x - m.x) || 1, 400, m.owner);
    } else if (m.life <= 0) {
      m.dead = true;
    }
  }
  game.mines = game.mines.filter((m) => !m.dead);
}

function updateHalos(dt) {
  for (const h of game.halos) {
    h.r += h.speed * dt;
    const target = enemyOf(h.owner);
    const d = Math.hypot(target.x - h.x, target.z - h.z);
    if (!h.hit && Math.abs(d - h.r) < 26 + target.w / 2 && target.y >= FLOOR - 40) {
      if (hurt(target, h.dmg, Math.sign(target.x - h.x) || 1, 380, h.owner)) h.hit = true;
    }
  }
  game.halos = game.halos.filter((h) => h.r < h.max);
}

function updateQuakes(dt) {
  for (const q of game.quakes) {
    q.t += dt;
    if (q.i < q.ticks.length && q.t >= q.ticks[q.i]) {
      q.i++;
      game.shake = Math.max(game.shake, 0.35);
      const target = enemyOf(q.owner);
      sparks(target.x, FLOOR - 4, '#caa968', 10, target.z);
      if (target.y >= FLOOR - 4) hurt(target, q.dmg, Math.sign(target.x - q.owner.x) || 1, 160, q.owner);
    }
  }
  game.quakes = game.quakes.filter((q) => q.t < q.ticks[q.ticks.length - 1] + 0.3);
}

function updateHoles(dt) {
  for (const h of game.holes) {
    h.life -= dt;
    h.tickT -= dt;
    const target = enemyOf(h.owner);
    if (target.dead) continue;
    const dx = h.x - target.x;
    const dz = h.z - target.z;
    const d = Math.hypot(dx, dz);
    if (d > 4 && d < 320) {
      const pull = 175 * dt / d;
      target.x = clamp(target.x + dx * pull, target.w / 2, AW() - target.w / 2);
      target.z = clamp(target.z + dz * pull, -DEPTH, DEPTH);
    }
    if (h.tickT <= 0 && h.life > 0) {
      h.tickT = 0.45;
      if (d < 120) hurt(target, h.dmg, Math.sign(-dx) || 1, 0, h.owner);
    }
    if (h.life <= 0 && !h.done) {
      h.done = true;
      game.shake = Math.max(game.shake, 0.4);
      sparks(h.x, FLOOR - 60, '#b46bff', 26, h.z);
      if (d < 90) hurt(target, h.blast, Math.sign(-dx) || 1, 520, h.owner);
    }
  }
  game.holes = game.holes.filter((h) => !h.done);
}

function updateWolves(dt) {
  for (const w of game.wolves) {
    if (w.boom >= 0) { w.boom += dt; continue; }
    w.t += dt;
    if (w.t < 0) continue;
    w.life -= dt;
    const target = enemyOf(w.owner);
    const dx = target.x - w.x;
    const dz = target.z - w.z;
    const d = Math.hypot(dx, dz);
    if (d > 1) {
      w.x += (dx / d) * 330 * dt;
      w.z += (dz / d) * 330 * dt;
      w.dir = dx >= 0 ? 1 : -1;
    }
    if (d < 34 && target.y > FLOOR - 50 && !target.dead) {
      w.boom = 0;
      sparks(w.x, FLOOR - 20, '#9fe8ff', 14, w.z);
      hurt(target, w.dmg, w.dir, 300, w.owner);
    } else if (w.life <= 0) {
      w.boom = 0; // försvinner i ett moln
    }
  }
  game.wolves = game.wolves.filter((w) => w.boom < 0.35);
}

function updateRoots(dt) {
  for (const r of game.roots) {
    r.t += dt;
    const front = r.x0 + r.dir * 900 * r.t;
    const target = enemyOf(r.owner);
    const passed = r.dir > 0 ? front >= target.x : front <= target.x;
    if (!r.hit && passed && Math.abs(target.z - r.z) < 40 && target.y > FLOOR - 30 && !target.dead) {
      r.hit = true;
      if (hurt(target, r.dmg, r.dir, 0, r.owner)) target.rootT = 1.5;
    }
  }
  game.roots = game.roots.filter((r) => r.t < 1.6);
}

function updateTethers(dt) {
  for (const c of game.tethers) {
    c.life -= dt;
    c.tickT -= dt;
    const o = c.target;
    const f = c.owner;
    if (o.dead || f.dead) { c.life = 0; continue; }
    if (c.tickT <= 0) {
      c.tickT = 0.5;
      const d = Math.hypot(o.x - f.x, o.z - f.z);
      if (d > 200) {
        // För långt bort: kedjan rycker in en bit och gör ont.
        const k = 120 / d;
        o.x = clamp(o.x + (f.x - o.x) * k, o.w / 2, W - o.w / 2);
        o.z = clamp(o.z + (f.z - o.z) * k, -DEPTH, DEPTH);
        o.invuln = 0;
        hurt(o, c.dmg, Math.sign(f.x - o.x) || 1, 0, f);
      }
    }
  }
  game.tethers = game.tethers.filter((c) => c.life > 0);
}

function updateClocks(dt) {
  for (const c of game.clocks) {
    c.life -= dt;
    c.tickT -= dt;
    const target = enemyOf(c.owner);
    const inside = Math.hypot(target.x - c.x, target.z - c.z) < c.r;
    if (inside) target.slowT = 0.15; // håller i sig så länge man står kvar i urverket
    if (c.tickT <= 0) {
      c.tickT = 0.8;
      if (inside && !target.dead) hurt(target, c.dmg, Math.sign(target.x - c.x) || 1, 0, c.owner);
    }
  }
  game.clocks = game.clocks.filter((c) => c.life > 0);
}

function updateMeteors(dt) {
  for (const m of game.meteors) {
    if (m.boom >= 0) { m.boom += dt; continue; } // smällen ritas en kort stund efter nedslaget
    m.t += dt;
    const target = enemyOf(m.owner);
    if (!m.locked && m.t >= 0) {
      // Varje meteor siktar på där motståndaren står precis när den börjar falla.
      m.locked = true;
      m.x = clamp(target.x + (Math.random() * 2 - 1) * 25, 30, W - 30);
      m.z = clamp(target.z + (Math.random() * 2 - 1) * 25, -DEPTH, DEPTH);
    }
    if (m.locked && m.t >= m.delay) {
      m.boom = 0;
      game.shake = Math.max(game.shake, 0.22);
      sparks(m.x, FLOOR - 10, '#ff8a2a', 14, m.z);
      if (!target.dead && Math.hypot(target.x - m.x, target.z - m.z) < 58 && target.y > FLOOR - 110) {
        hurt(target, m.dmg, Math.sign(target.x - m.x) || 1, 260, m.owner);
      }
    }
  }
  game.meteors = game.meteors.filter((m) => m.boom < 0.45);
}

function updateTides(dt) {
  for (const w of game.tides) {
    w.x += w.dir * w.speed * dt;
    const target = enemyOf(w.owner);
    const inGap = Math.abs(target.z - w.gapZ) < w.gapW / 2 - 10;
    if (!w.hit && !target.dead && !inGap && Math.abs(target.x - w.x) < 26 + target.w / 2) {
      if (hurt(target, w.dmg, w.dir, 700, w.owner)) w.hit = true;
    }
  }
  game.tides = game.tides.filter((w) => (w.dir > 0 ? w.x < W + 80 : w.x > -80));
}

// ---------- Supervapnens superkrafter ----------
// Varje supervapen (se EQUIPMENT i shared.js) har en egen kraft som inget annat har. Den
// används en gång per match med Q eller I, och bara om man bär supervapnet.
const SUPERS = {
  megabeam: (f) => { game.megabeams.push({ owner: f, x: f.x, z: f.z, y: f.y - f.h * 0.55, dir: f.facing, t: 0, hit: false }); },
  thunder: (f) => { for (let i = 0; i < 5; i++) game.bolts.push({ owner: f, t: -0.15 - i * 0.3, x: 0, z: 0, done: false }); },
  dragon: (f) => { f.dragonT = 6; sparks(f.x, f.y - f.h / 2, '#ff6a1a', 24, f.z); },
  mirror: (f) => { f.mirrorT = 5; sparks(f.x, f.y - f.h / 2, '#dff6ff', 20, f.z); },
  revive: (f) => { f.hp = Math.min(f.maxHp, f.hp + f.maxHp * 0.5); f.reviveT = 1.4; sparks(f.x, f.y - f.h / 2, '#7dffb0', 26, f.z); },
  gravity: (f, o) => {
    if (o.dead) return;
    o.floatT = 2;
    o.act = null;
    o.dashT = 0;
    o.slam = { dmg: 16, owner: f };
  },
};

// ---------- Ultimata attacker ----------
// Varje robot har en ultimat attack som hör till dess (första) typ. Mätaren (f.ult, 0–100)
// laddas när man gör och tar skada och lite av sig själv. Full mätare: X (eller N), en gång
// per match. Se hurt() och Fighter.step().
const ULT_KINDS = {
  meteor: { name: 'METEORSTORM', icon: '☄️', go: (f) => { for (let i = 0; i < 8; i++) game.meteors.push({ owner: f, t: -i * 0.22, delay: 0.6, x: 0, z: 0, dmg: 8, locked: false, boom: -1 }); } },
  thunder: { name: 'ÅSKSTORM', icon: '🌩', go: (f) => { for (let i = 0; i < 8; i++) game.bolts.push({ owner: f, t: -0.2 - i * 0.22, x: 0, z: 0, done: false }); } },
  laser: { name: 'JÄTTELASER', icon: '🔆', go: (f, o) => {
    for (let i = 0; i < 2; i++) game.megabeams.push({ owner: f, x: f.x, z: o.z, y: f.y - f.h * 0.55, dir: Math.sign(o.x - f.x) || f.facing, t: -i * 0.55, hit: false });
  } },
  freeze: { name: 'ISTID', icon: '🧊', go: (f, o) => {
    if (o.dead) return;
    o.invuln = 0;
    hurt(o, 18, Math.sign(o.x - f.x) || 1, 0, f);
    o.hurt = 2.5; o.frozenT = 2.5; o.kx = 0; o.act = null;
    sparks(o.x, o.y - o.h * 0.5, '#9fe8ff', 40, o.z);
  } },
  quake: { name: 'JORDBÄVNING', icon: '🌋', go: (f, o) => {
    for (let i = 0; i < 2; i++) game.quakes.push({ owner: f, x: o.x, z: o.z, t: -i * 0.6, ticks: [0.35, 0.85, 1.35], i: 0, dmg: 9 });
    if (o.onGround && !o.def.noKnock) { o.vy = -600; o.onGround = false; }
  } },
  tornado: { name: 'TORNADO', icon: '🌪', go: (f, o) => {
    f.hp = Math.min(f.maxHp, f.hp + f.maxHp * 0.35);
    sparks(f.x, f.y - f.h * 0.5, '#7dffb0', 30, f.z);
    if (!o.dead) { o.invuln = 0; hurt(o, 20, Math.sign(o.x - f.x) || 1, 900, f); if (!o.def.noKnock) { o.vy = -700; o.onGround = false; } }
  } },
  shadow: { name: 'SKUGGSTORM', icon: '🌑', go: (f, o) => {
    if (o.dead) return;
    burn(o, 5, 8, '#b46bff');
    o.energy = 0;
    o.vulnT = Math.max(o.vulnT, 3);
    sparks(o.x, o.y - o.h * 0.5, '#5a3a8a', 40, o.z);
  } },
};
const ULT_BY_TYPE = {
  eld: 'meteor', drake: 'meteor', elektrisk: 'thunder', psykisk: 'thunder', stål: 'laser', fe: 'laser', normal: 'laser',
  is: 'freeze', vatten: 'freeze', mark: 'quake', sten: 'quake', strid: 'quake', kryp: 'quake',
  gräs: 'tornado', flygande: 'tornado', spöke: 'shadow', mörk: 'shadow', gift: 'shadow',
};
const ultOf = (f) => ULT_KINDS[ULT_BY_TYPE[f.def.types && f.def.types[0]] || 'laser'];
const addUlt = (f, n) => { if (f && f.def && !f.ultUsed && !game.mini) f.ult = Math.min(100, (f.ult || 0) + n); };
function useUlt(f, opp) {
  const u = ultOf(f);
  if (f === game.player) cheer(40);
  f.ult = 0;
  f.ultUsed = true;
  game.shake = Math.max(game.shake, 0.6);
  game.slowMo = Math.max(game.slowMo || 0, 0.5);
  game.superBanner = { name: `${u.icon} ${f === game.player ? '' : `${f.def.name}: `}${u.name}!`, t: 2, mine: f === game.player };
  sparks(f.x, f.y - f.h * 0.5, '#ffd93d', 40, f.z);
  Sound.superPower();
  u.go(f, opp);
}

function useSuper(f, opp) {
  const power = f.def.superPower;
  if (!power || !SUPERS[power.type]) return;
  game.shake = Math.max(game.shake, 0.2);
  game.superBanner = { name: power.name, t: 1.4, mine: f === game.player };
  Sound.superPower();
  SUPERS[power.type](f, opp);
}

function updateSupers(dt) {
  for (const b of game.megabeams) {
    b.t += dt;
    const target = enemyOf(b.owner);
    if (!b.hit && b.t >= 0.4) {
      // Strålen laddas en kort stund och skjuter sedan tvärs över hela banan i ens egen fil.
      b.hit = true;
      game.shake = Math.max(game.shake, 0.5);
      if (inLane(target, b.z, 40) && b.dir * (target.x - b.x) > 0) hurt(target, 28, b.dir, 650, b.owner);
    }
  }
  game.megabeams = game.megabeams.filter((b) => b.t < 1.0);
  for (const b of game.bolts) {
    b.t += dt;
    if (!b.done && b.t >= 0) {
      const target = enemyOf(b.owner);
      b.done = true;
      b.x = target.x;
      b.z = target.z;
      game.shake = Math.max(game.shake, 0.3);
      sparks(target.x, target.y - target.h * 0.5, '#fff6a0', 14, target.z);
      if (!target.dead) {
        target.invuln = 0; // blixtarna kommer tätt — varje blixt ska träffa
        hurt(target, 6, Math.sign(target.x - b.owner.x) || 1, 120, b.owner);
      }
    }
  }
  game.bolts = game.bolts.filter((b) => b.t < 0.25);
}

function updateClouds(dt) {
  for (const c of game.clouds) {
    c.life -= dt;
    c.tickT -= dt;
    if (c.tickT <= 0) {
      c.tickT = 0.35;
      const target = enemyOf(c.owner);
      if (Math.abs(c.x - target.x) < c.r + target.w / 2 && inLane(target, c.z, c.r * 0.6) && target.y >= FLOOR - 60) {
        hurt(target, c.dmg, Math.sign(target.x - c.x) || 1, 40, c.owner);
      }
    }
  }
  game.clouds = game.clouds.filter((c) => c.life > 0);
}

// ---------- AI ----------
// Hur bra AI:n är. Lägre värden gör den enklare att slå.
const SKILL_EASY = { think: [0.3, 0.55], attack: 0.5, dodge: 0.25, special: 0.3, speed: 0.85, jitter: 0.06 };
const SKILL_HARD = { think: [0.16, 0.34], attack: 0.7, dodge: 0.55, special: 0.5, speed: 1, jitter: 0.04 };
const SKILL_MAX_LEVEL = 10; // nivån där AI:n når SKILL_HARD

// Bossarnas tre svårighetsgrader: hur bra AI:n spelar och hur mycket den stridstillfälliga
// boostern maxar ut (och hur snabbt den gör det). "medium" motsvarar den gamla, enda nivån.
const BOSS_TIERS = {
  easy: { skill: { think: [0.22, 0.42], attack: 0.58, dodge: 0.38, special: 0.4, speed: 0.95, jitter: 0.05 }, enrageMax: 2, enrageSeconds: 70 },
  medium: { skill: SKILL_HARD, enrageMax: 3, enrageSeconds: 60 },
  hard: { skill: { think: [0.1, 0.2], attack: 0.85, dodge: 0.72, special: 0.6, speed: 1.1, jitter: 0.02 }, enrageMax: 4, enrageSeconds: 45 },
};
const bossTier = (def) => BOSS_TIERS[def.difficulty] || BOSS_TIERS.medium;
// Elitrobotarna i staden (från nivå 20): de svåraste bossarnas AI och en växande ilska, och ju
// högre nivå du har desto mer liv och ilska får de. Stadens mästare (från nivå 30) har
// drottningens AI, 1,8x liv och en ilska som snabbt når 3,5x skada.
// Turneringen: kvartsfinalen som en vanlig match på din nivå, semifinalen som en boss och
// finalen som de svåraste bossarna med lite mer liv.
function tourneyTier(round) {
  if (round === 1) return { skill: skillForLevel(Math.max(game.acct.level, 6)), enrageMax: 1, enrageSeconds: 60 };
  if (round === 2) return { skill: BOSS_TIERS.medium.skill, enrageMax: 1.6, enrageSeconds: 60 };
  return { skill: BOSS_TIERS.hard.skill, enrageMax: 2.2, enrageSeconds: 55, hpMul: 1.3 };
}

function eliteTier(level, champion) {
  if (champion) return { skill: ROYAL_TIERS.queen.skill, enrageMax: 3.5, enrageSeconds: 40, hpMul: 1.8 };
  const over = clamp(level - 20, 0, 30);
  return { skill: BOSS_TIERS.hard.skill, enrageMax: 2.5 + over * 0.05, enrageSeconds: 50, hpMul: 1 + over * 0.02 };
}
// Utmaningstornet: AI:n går från de svåraste bossarnas till drottningens ju högre upp man
// kommer, och motståndaren får mer liv (upp till 2,25x) och mer ilska (upp till 4x skada).
function towerTier(floor) {
  const t = clamp(floor / Shared.TOWER_TOP, 0, 1);
  const a = BOSS_TIERS.hard.skill;
  const b = ROYAL_TIERS.queen.skill;
  const mix = (x, y) => x + (y - x) * t;
  const skill = {
    think: [mix(a.think[0], b.think[0]), mix(a.think[1], b.think[1])],
    attack: mix(a.attack, b.attack), dodge: mix(a.dodge, b.dodge), special: mix(a.special, b.special),
    speed: mix(a.speed, b.speed), jitter: mix(a.jitter, b.jitter),
  };
  return { skill, enrageMax: 2 + 2 * t, enrageSeconds: 60, hpMul: 1 + 1.25 * t };
}
// Berättelsen: första kapitlet är lätt, och sedan blir det svårare för varje kapitel ända upp
// till de svåraste bossarnas AI. Sista kapitlet (Rostkungen) har mycket mer liv.
function storyTier(ch) {
  const t = clamp((ch - 1) / (Shared.STORY_TOP - 1), 0, 1);
  const a = SKILL_EASY;
  const b = BOSS_TIERS.hard.skill;
  const mix = (x, y) => x + (y - x) * t;
  const skill = {
    think: [mix(a.think[0], b.think[0]), mix(a.think[1], b.think[1])],
    attack: mix(a.attack, b.attack), dodge: mix(a.dodge, b.dodge), special: mix(a.special, b.special),
    speed: mix(a.speed, b.speed), jitter: mix(a.jitter, b.jitter),
  };
  const boss = Shared.STORY[ch - 1].boss;
  return { skill, enrageMax: 1 + 1.4 * t, enrageSeconds: 70, hpMul: boss ? 2.4 : 1 + 0.5 * t };
}
// Typmästarna: starka som en boss, med två faser.
const MASTER_TIER = { skill: BOSS_TIERS.hard.skill, enrageMax: 2, enrageSeconds: 60, hpMul: 1.6 };
// Veckans utmaning: en stark motståndare, ungefär som en boss.
const WCHALLENGE_TIER = { skill: SKILL_HARD, enrageMax: 1.8, enrageSeconds: 60, hpMul: 1.3 };

// Veckans regel ändrar båda robotarna (def) och/eller banan.
function applyRule(rule, def) {
  if (!rule) return def;
  if (rule.id === 'mini') return { ...def, scale: def.scale * 0.6, speed: def.speed * 1.3 };
  if (rule.id === 'giant') return { ...def, scale: def.scale * 1.45, hp: Math.round(def.hp * 1.6) };
  if (rule.id === 'glass') return { ...def, hp: Math.round(def.hp * 0.5) };
  return def;
}
function ruleArena(rule, arena) {
  if (!rule) return arena;
  if (rule.id === 'energy') return { ...arena, infiniteEnergy: true };
  if (rule.id === 'moon') return { ...arena, gravityMul: arena.gravityMul * 0.4 };
  if (rule.id === 'turbo') return { ...arena, speedMul: arena.speedMul * 1.8 };
  return arena;
}

// Monstervärldens kungar och drottning: den skarpaste AI:n av alla, och en ilska som snabbt
// växer till 2x skada (drottningen 2,5x).
const ROYAL_TIERS = {
  king: { skill: { think: [0.08, 0.16], attack: 0.9, dodge: 0.8, special: 0.7, speed: 1.15, jitter: 0.02 }, enrageMax: 2, enrageSeconds: 90 },
  queen: { skill: { think: [0.06, 0.12], attack: 0.95, dodge: 0.88, special: 0.8, speed: 1.2, jitter: 0.01 }, enrageMax: 2.5, enrageSeconds: 80 },
};
// Jättebossen i staden: drottningens AI, sex gånger så mycket liv och en ilska som växer
// långsamt — du och fyra kompisar behöver hjälpas åt (se startMatch, game.event).
const GIANT_TIER = { skill: ROYAL_TIERS.queen.skill, enrageMax: 2.5, enrageSeconds: 90, hpMul: 6 };
// Spela tillsammans (vänmatch): du och en kompis mot en stark robot med tre gånger så mycket liv.
const COOP_TIER = { skill: ROYAL_TIERS.king.skill, enrageMax: 2, enrageSeconds: 90, hpMul: 3 };
function pickCoopBoss() {
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.mimic && !r.holiday && r.id !== 'wildcard' && (r.rarity === 'legendary' || r.rarity === 'divine'));
  return pool[Math.floor(Math.random() * pool.length)].id;
}

// AI:n blir svårare ju högre nivå du är — lätt i början, nästan SKILL_HARD från nivå 10.
function skillForLevel(level) {
  const t = clamp((level - 1) / (SKILL_MAX_LEVEL - 1), 0, 1);
  const mix = (a, b) => a + (b - a) * t;
  return {
    think: [mix(SKILL_EASY.think[0], SKILL_HARD.think[0]), mix(SKILL_EASY.think[1], SKILL_HARD.think[1])],
    attack: mix(SKILL_EASY.attack, SKILL_HARD.attack),
    dodge: mix(SKILL_EASY.dodge, SKILL_HARD.dodge),
    special: mix(SKILL_EASY.special, SKILL_HARD.special),
    speed: mix(SKILL_EASY.speed, SKILL_HARD.speed),
    jitter: mix(SKILL_EASY.jitter, SKILL_HARD.jitter),
  };
}

function makeBrain(skill = SKILL_EASY) {
  // style: 'skytt' håller avstånd och skjuter mest, 'fajter' går fram men skjuter på vägen.
  return { skill, timer: 0.9, dir: 0, depth: 0, attack: false, jump: false, special: false, retreat: 0, style: Math.random() < 0.5 ? 'skytt' : 'fajter' };
}

function incomingThreat(f, o) {
  for (const p of game.projectiles) {
    if (p.owner !== o || !inLane(f, p.z, p.r + 10)) continue;
    if (Math.sign(p.vx) === Math.sign(f.x - p.x) && Math.abs(p.x - f.x) < 300) return true;
  }
  for (const w of game.waves) {
    if (w.owner !== o || !inLane(f, w.z, 18)) continue;
    if (Math.sign(w.vx) === Math.sign(f.x - w.x) && Math.abs(w.x - f.x) < 240) return true;
  }
  return false;
}

function wantsSpecial(f, o, dist) {
  switch (f.def.special.type) {
    case 'projectile': return dist > 180 && dist < 650;
    case 'burst': return dist > 200 && dist < 700;
    case 'shockwave': return dist < 300 && o.onGround;
    case 'dash': return dist > 140 && dist < 420;
    case 'teleport': return dist > 200;
    case 'smash': return dist < (f.w + o.w) / 2 + 85 * f.def.scale - 12;
    case 'lob': return dist > 220 && dist < 650;
    case 'beam': return dist > 150 && dist < 780;
    case 'barrier': return incomingThreat(f, o) || f.hp < f.maxHp * 0.5;
    case 'orbital': return dist > 120;
    case 'overdrive': return dist < 420 && f.buffT <= 0;
    case 'spread': return dist > 150 && dist < 560;
    case 'drain': return dist < (f.w + o.w) / 2 + 70 * f.def.scale - 12;
    case 'reflect': return incomingThreat(f, o);
    case 'freeze': return dist > 200 && dist < 650;
    case 'snipe': return dist > 250;
    case 'flurry': return dist < (f.w + o.w) / 2 + 70 * f.def.scale - 12;
    case 'boomerang': return dist > 120 && dist < 500;
    case 'mine': return dist > 150 && dist < 500;
    case 'grapple': return dist > 200 && dist < 620;
    case 'poison': return dist > 180 && dist < 650;
    case 'counter': return dist < (f.w + o.w) / 2 + 70 * f.def.scale + 20;
    case 'meteorslam': return dist > 100;
    case 'annihilate': return dist < (f.w + o.w) / 2 + 95 * f.def.scale - 12;
    case 'copycat': return true; // anpassar sig alltid efter det den kopierar
    case 'gamble': return dist < (f.w + o.w) / 2 + 70 * f.def.scale - 12;
    case 'swap': return f.hp < f.maxHp * 0.6; // mest värt när man själv ligger risigt till
    case 'jinx': return o.energy > 30; // inte mycket att tömma annars
    case 'allin': return dist < (f.w + o.w) / 2 + 80 * f.def.scale - 12 && f.hp > f.maxHp * 0.3;
    case 'drawcard': return true;
    case 'steal': return o.energy > 20;
    case 'taunt': return dist < 500;
    case 'prophecy': return dist > 100;
    case 'swapplace': return dist > 220;
    case 'halo': return dist < 380 || f.hp < f.maxHp * 0.6;
    case 'quake': return o.onGround;
    case 'blackhole': return true;
    case 'timestop': return dist < 300;
    case 'wolves': return dist > 120;
    case 'roots': return true;
    case 'tether': return dist > 250;
    case 'meteor': return true;
    case 'magnet': return dist > 150 && dist < 520;
    case 'repel': return dist < 160;
    case 'tide': return true;
    case 'snowballs': return dist > 160 && dist < 700;
    case 'tankshell': return dist > 160 && dist < 700;
    case 'barrage': return dist > 180;
    case 'treadcharge': return dist > 140 && dist < 460;
    case 'flak': return dist > 150 && dist < 640;
    case 'divebomb': return dist > 120 && dist < 520;
    case 'chainbolt': return dist > 150 && dist < 800;
    case 'artillery': return dist > 120 || f.hp < f.maxHp * 0.5;
    case 'evolve': return dist > 140 && dist < 800;
    case 'sizeshift': return dist < 600;
    case 'chrono': return dist < 400;
    case 'phantoms': return dist > 100;
    case 'wormhole': return dist > 150;
    default: return false;
  }
}

function aiInput(f, o, brain, dt) {
  const k = brain.skill;
  brain.timer -= dt;
  brain.retreat -= dt;
  // Blockera: när motståndaren börjar ett slag nära en kan AI:n hinna lyfta armarna (bättre AI
  // gör det oftare). Varje slag bedöms bara en gång.
  brain.blockT = Math.max(0, (brain.blockT || 0) - dt);
  brain.holdShoot = Math.max(0, (brain.holdShoot || 0) - dt); // laddar ett skott
  if (o.act && o.act !== brain.sawAct) {
    brain.sawAct = o.act;
    const near = Math.abs(o.x - f.x) < (f.w + o.w) / 2 + PUNCH_REACH * o.def.scale + 20;
    if (o.act.kind === 'punch' && near && f.guardBreakT <= 0 && Math.random() < k.dodge * 0.55) brain.blockT = rand(0.3, 0.55);
  }
  const blocking = brain.blockT > 0;
  const input = {
    dir: blocking ? 0 : brain.dir * k.speed, depth: blocking ? 0 : brain.depth * k.speed,
    jump: brain.jump, attack: !blocking && brain.attack, special: !blocking && brain.special, block: blocking,
    dash: !blocking && brain.dash, shoot: !blocking && (brain.shoot || brain.holdShoot > 0),
    ult: f.ult >= 100 && Math.random() < dt * 0.8, // AI:n väntar lite innan den använder sin ultimata
  };
  brain.jump = false;
  brain.special = false;
  brain.dash = false;
  brain.shoot = false;

  if (brain.timer <= 0) {
    brain.timer = rand(k.think[0], k.think[1]);
    const dx = o.x - f.x;
    const dist = Math.abs(dx);
    const s = Math.sign(dx) || 1;
    const reach = (f.w + o.w) / 2 + PUNCH_REACH * f.def.scale - 10;
    brain.attack = false;
    brain.dir = 0;
    // Djupled: ställ sig i samma fil som motståndaren (annars missar slagen), men ibland kliva
    // undan i sidled i stället för att hoppa när något är på väg.
    const dz = o.z - f.z;
    brain.depth = Math.abs(dz) > Math.min(f.d, o.d) * 0.35 ? Math.sign(dz) : 0;
    if (brain.retreat > 0 && Math.random() < 0.4) brain.depth = f.z > 0 ? -1 : 1;

    // Fastnat mot ett hinder: gå runt i djupled, eller hoppa upp om det är en låda.
    if (f.blockedT > 0) {
      brain.depth = f.z > 0 ? -1 : 1;
      if (f.onGround && Math.random() < 0.5) brain.jump = true;
    }
    if (incomingThreat(f, o) && Math.random() < k.dodge) {
      const r = Math.random();
      if (r < 0.35 && f.onGround) brain.jump = true;
      else brain.depth = f.z > 0 ? -1 : 1;
      if (r > 0.6) brain.dash = true; // dashar undan i djupled
    }
    const skytt = brain.style === 'skytt';
    if (brain.retreat > 0) brain.dir = -s;
    else if (dist > reach && (!game.mini || miniTeams()) && Math.random() < (skytt ? 0.75 : 0.4)) {
      // På avstånd: skjut, och kliv åt sidan så att motståndarens skott missar.
      brain.shoot = true;
      if (Math.random() < (skytt ? 0.35 : 0.15)) brain.holdShoot = rand(0.6, 1.3);
      brain.dir = skytt ? (dist < 380 ? -s : dist > 650 ? s : 0) : s;
      if (Math.random() < 0.4) brain.depth = Math.random() < 0.5 ? -1 : 1;
    } else if (skytt && dist <= reach && Math.random() < 0.35 && !game.mini) {
      // Skytten vill inte stå nära: dasha undan.
      brain.dir = -s;
      brain.dash = Math.random() < 0.5;
      brain.retreat = rand(0.3, 0.6);
    } else if (dist > reach) {
      brain.dir = s;
      // Långt bort: dasha fram, ibland rakt in i ett dashslag.
      if (dist > reach * 2.2 && Math.random() < 0.25 * k.attack) { brain.dash = true; if (Math.random() < 0.5) brain.attack = true; }
    } else if (Math.random() < k.attack) {
      brain.attack = true;
    } else brain.retreat = rand(0.35, 0.8);
    const mev = game.mapEvent;
    if (mev && mev.kind === 'lava' && Math.sign(f.x - W / 2) === mev.side) { brain.dir = -mev.side; brain.attack = false; } // bort från lavan
    const pu = (game.powerups || [])[0];
    if (pu && pu.y >= FLOOR - 5 && Math.random() < 0.45) { // springer efter kraftlådan
      brain.dir = Math.abs(pu.x - f.x) > 10 ? Math.sign(pu.x - f.x) : 0;
      brain.depth = Math.abs(pu.z - f.z) > 12 ? Math.sign(pu.z - f.z) : 0;
      brain.attack = false;
    }

    if (f.energy >= specialCost(f) && Math.random() < k.special && wantsSpecial(f, o, dist)) brain.special = true;
    if (f.onGround && Math.random() < k.jitter) brain.jump = true;
  }
  return input;
}

// ---------- Input ----------
const keys = {};
let specialBuffer = 0;    // kort tidsfönster så en tidig tryckning inte missas, lokalt och i vänmatch
let superBuffer = 0;      // samma sak för supervapnets superkraft (Q eller I)

function playerInput() {
  const right = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const back = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  const input = {
    dir: right,
    // +z är mot kameran: S/↓ går närmare, W/↑ längre in i bilden.
    depth: back,
    jump: !!(keys.ShiftLeft || keys.ShiftRight || keys.KeyL),
    attack: !!(keys.Space || keys.KeyJ),
    block: !!keys.KeyF,
    dash: !!(keys.KeyC || keys.KeyO),
    shoot: !!(keys.KeyG || keys.KeyH),
    ult: !!(keys.KeyX || keys.KeyN),
    special: specialBuffer > 0,
    super: superBuffer > 0,
    turn: 0,
  };
  // Med kameran bakom roboten eller i dess ögon följer tangenterna kameran: W framåt, S bakåt.
  // I en match låser kameran på motståndaren och A/D kliver åt sidan; i staden och
  // Monstervärlden svänger A/D roboten (heading). Vänmatcher har alltid de vanliga tangenterna.
  if (!r3d || cameraMode === 'side' || game.online) return input;
  const fwd = -back;
  const opp = (game.phase === 'intro' || game.phase === 'fight') && game.player && game.ai ? game.player.target || game.ai : null;
  if (opp) {
    let dx = opp.x - game.player.x;
    let dz = (opp.z || 0) - (game.player.z || 0);
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    input.dir = fwd * dx - right * dz;
    input.depth = fwd * dz + right * dx;
  } else {
    input.dir = fwd * Math.cos(heading);
    input.depth = fwd * Math.sin(heading);
    input.turn = right;
  }
  return input;
}

// Åt vilket håll roboten tittar när man går runt med kameran bakom den (radianer, 0 = höger
// längs gatan). Ändras med A/D, se turnRobot().
let heading = 0;
const TURN_SPEED = 2.6;

// Svänger roboten med A/D och vänder den åt hållet den tittar. Bara i de följande kameralägena.
function turnRobot(p, input, dt) {
  if (cameraMode === 'side' || !r3d) return;
  heading += input.turn * TURN_SPEED * dt;
  p.facing = Math.cos(heading) >= 0 ? 1 : -1;
}

// En punkt framför roboten, dit kameran ska titta när man går runt.
const headingTarget = (p) => ({ x: p.x + Math.cos(heading) * 200, z: (p.z || 0) + Math.sin(heading) * 200 });
const following = () => !!r3d && cameraMode !== 'side';

// Den egna roboten när man går runt: med kameran bakom den tittar den åt hållet man svängt.
function walkerPose(p) {
  const pose = fighterPose(p);
  if (following()) { pose.aimX = Math.cos(heading); pose.aimZ = Math.sin(heading); }
  pose.car = !!p.car; // robotbilen i staden
  if (p.car && game.hub && p === game.hub.player) pose.carColor = carUp().color; // lacken från Bilverkstaden
  return pose;
}

function toggleSound() {
  Sound.toggle();
  renderSoundButton();
}
// byId finns inte än här uppe (den definieras längre ner), därav getElementById.
function renderSoundButton() {
  document.getElementById('btn-sound').textContent = Sound.muted ? '🔇 Ljud av (M)' : '🔊 Ljud på (M)';
}
document.getElementById('btn-sound').addEventListener('click', (e) => {
  toggleSound();
  e.currentTarget.blur(); // annars "klickar" mellanslag på knappen i stället för att slå
});
renderSoundButton();

function triggerSpecial() { specialBuffer = 0.15; }
function triggerSuper() { superBuffer = 0.15; }

window.addEventListener('keydown', (e) => {
  // Skriver man i en textruta (Mimiks beskrivning, jokerns namn, klannamnet...) ska spelets
  // tangenter inte göra något — annars försvinner mellanslagen och M/V/F slår av ljud m.m.
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  const handled = ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  if (handled.includes(e.code)) e.preventDefault();
  if (guideStep >= 0) { // guiden är öppen: Enter/mellanslag bläddrar, Escape stänger, inget annat händer
    if (!e.repeat && (e.code === 'Enter' || e.code === 'Space')) { e.preventDefault(); guideNext(); }
    if (e.code === 'Escape') closeGuide();
    return;
  }
  if (!e.repeat) {
    if (e.code === 'KeyE' || e.code === 'KeyK') triggerSpecial();
    if (e.code === 'KeyQ' || e.code === 'KeyI') triggerSuper();
    if (e.code === 'KeyR' && game.phase === 'fight') useTypeWeapon();
    const onButton = e.target && (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT');
    if (e.code === 'KeyM' && !(e.target && e.target.tagName === 'INPUT')) toggleSound();
    if (e.code === 'KeyV' && !(e.target && e.target.tagName === 'INPUT')) cycleCamera();
    if (e.code === 'KeyB' && game.phase === 'hub') toggleHubCar();
    if (e.code === 'Enter' && !onButton) onEnter();
    const locked = (game.stake || game.online) && (game.phase === 'intro' || game.phase === 'fight');
    if (e.code === 'KeyT' && game.phase === 'hub') { e.preventDefault(); showTravel(); } // annars hamnar ett t i sökrutan
    else if ((e.code === 'KeyT' || e.code === 'Escape') && game.phase === 'travel') { closeTravel(); return; }
    if (e.code === 'Escape' && game.phase !== 'menu' && game.phase !== 'hub' && !locked) showHub();
  }
  keys[e.code] = true;
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => {
  for (const k in keys) keys[k] = false;
});

// ---------- Pekskärmskontroller (iPad/iPhone m.fl.) ----------
// Sätter EXAKT samma keys[...]-fält som tangentbordet redan läser (playerInput() bryr sig
// aldrig om var en tryckning kom ifrån) — så hela resten av spelet (strid, gå-runt-läget i
// Monstervärlden osv.) fungerar oförändrat, utan att veta att pekskärmar ens finns.
function bindTouchButton(id, onDown, onUp) {
  // document.getElementById direkt, inte byId — den hjälpfunktionen definieras längre ner i
  // filen (i skärm-avsnittet), och den här kodblocken körs vid sidladdning, före dess.
  const el = document.getElementById(id);
  if (!el) return;
  const down = (e) => { e.preventDefault(); onDown(); };
  const up = (e) => { e.preventDefault(); if (onUp) onUp(); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('pointerleave', up);
  // Webbläsaren skickar annars en "ghost click" efter pointerup på vissa enheter, vilket kan
  // trigga knappar som råkar ligga under fingret när man släpper.
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
bindTouchButton('touch-left', () => { keys.ArrowLeft = true; }, () => { keys.ArrowLeft = false; });
bindTouchButton('touch-right', () => { keys.ArrowRight = true; }, () => { keys.ArrowRight = false; });
bindTouchButton('touch-up', () => { keys.ArrowUp = true; }, () => { keys.ArrowUp = false; });
bindTouchButton('touch-down', () => { keys.ArrowDown = true; }, () => { keys.ArrowDown = false; });
bindTouchButton('touch-jump', () => { keys.KeyL = true; }, () => { keys.KeyL = false; });
bindTouchButton('touch-attack', () => { keys.Space = true; }, () => { keys.Space = false; });
bindTouchButton('touch-special', () => { triggerSpecial(); });
bindTouchButton('touch-super', () => { triggerSuper(); });
bindTouchButton('touch-block', () => { keys.KeyF = true; }, () => { keys.KeyF = false; });
bindTouchButton('touch-dash', () => { keys.KeyC = true; }, () => { keys.KeyC = false; });
bindTouchButton('touch-shoot', () => { keys.KeyG = true; }, () => { keys.KeyG = false; });
bindTouchButton('touch-ult', () => { keys.KeyX = true; }, () => { keys.KeyX = false; });

// ---------- Spelstate ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
// 3D-renderaren (render3d.js). null om WebGL eller three.js saknas — då ritas allt i 2D som förut.
const r3d = window.Render3D ? Render3D.init(document.getElementById('game3d')) : null;

// Kameran: man ser det robotens ögon ser. V växlar till den gamla vyn från sidan (och tillbaka),
// om man behöver se hela banan. Minns valet i webbläsaren. Fungerar bara med 3D — utan WebGL
// finns bara den vanliga 2D-vyn.
const CAMERA_MODES = [
  { id: 'eyes', label: '👀 Robotens ögon (V)' },
  { id: 'side', label: '🎥 Från sidan (V)' },
];
const CAMERA_KEY = 'robotbattle-camera-v2'; // nytt namn: alla börjar i robotens ögon
let cameraMode = 'eyes';
try { if (localStorage.getItem(CAMERA_KEY) === 'side') cameraMode = 'side'; } catch (e) { /* ingen lagring */ }

function applyCameraMode() {
  if (r3d) r3d.setCameraMode(cameraMode);
  const btn = document.getElementById('btn-camera');
  btn.hidden = !r3d;
  btn.textContent = CAMERA_MODES.find((m) => m.id === cameraMode).label;
}

function cycleCamera() {
  if (!r3d) return;
  const i = CAMERA_MODES.findIndex((m) => m.id === cameraMode);
  cameraMode = CAMERA_MODES[(i + 1) % CAMERA_MODES.length].id;
  try { localStorage.setItem(CAMERA_KEY, cameraMode); } catch (e) { /* ingen lagring */ }
  applyCameraMode();
}
document.getElementById('btn-camera').addEventListener('click', (e) => {
  cycleCamera();
  e.currentTarget.blur(); // annars "klickar" mellanslag på knappen i stället för att slå
});
applyCameraMode();

// Var en spelpunkt hamnar på skärmen, för text ovanpå 3D:n. Ligger den bakom kameran (kan
// hända bakom eller i roboten) hamnar den utanför bild, så att ingen text ritas där.
function proj3d(x, y, z) {
  const p = r3d.project(x, y, z);
  return p.behind ? { x: -9999, y: -9999 } : p;
}
if (!r3d) document.getElementById('game3d').hidden = true;
const overlay = document.getElementById('overlay');
const screens = {
  menu: document.getElementById('screen-menu'),
  auth: document.getElementById('screen-auth'),
  select: document.getElementById('screen-select'),
  result: document.getElementById('screen-result'),
  box: document.getElementById('screen-box'),
  friend: document.getElementById('screen-friend'),
  world: document.getElementById('screen-world'),
  teleport: document.getElementById('screen-teleport'),
  clan: document.getElementById('screen-clan'),
  xmas: document.getElementById('screen-xmas'),
  wboss: document.getElementById('screen-wboss'),
  cave: document.getElementById('screen-cave'),
  quiz: document.getElementById('screen-quiz'),
  friends: document.getElementById('screen-friends'),
  fishing: document.getElementById('screen-fishing'),
  defense: document.getElementById('screen-defense'),
  treasure: document.getElementById('screen-treasure'),
  cards: document.getElementById('screen-cards'),
  rocket: document.getElementById('screen-rocket'),
  olympics: document.getElementById('screen-olympics'),
  codes: document.getElementById('screen-codes'),
  bank: document.getElementById('screen-bank'),
  zoo: document.getElementById('screen-zoo'),
  wheel: document.getElementById('screen-wheel'),
  school: document.getElementById('screen-school'),
  secret: document.getElementById('screen-secret'),
  evolab: document.getElementById('screen-evolab'),
  portal: document.getElementById('screen-portal'),
  hall: document.getElementById('screen-hall'),
  final: document.getElementById('screen-final'),
  aicoach: document.getElementById('screen-aicoach'),
  weapons: document.getElementById('screen-weapons'),
  newyear: document.getElementById('screen-newyear'),
  monthboss: document.getElementById('screen-monthboss'),
  floorgame: document.getElementById('screen-floorgame'),
  specials: document.getElementById('screen-specials'),
  vote: document.getElementById('screen-vote'),
  mtour: document.getElementById('screen-mtour'),
  hill: document.getElementById('screen-hill'),
  chain: document.getElementById('screen-chain'),
  superform: document.getElementById('screen-superform'),
  arenawar: document.getElementById('screen-arenawar'),
  chaos: document.getElementById('screen-chaos'),
  clanboss: document.getElementById('screen-clanboss'),
  nursery: document.getElementById('screen-nursery'),
  shelf: document.getElementById('screen-shelf'),
  fusion: document.getElementById('screen-fusion'),
  league: document.getElementById('screen-league'),
  santa: document.getElementById('screen-santa'),
  ski: document.getElementById('screen-ski'),
  ninja: document.getElementById('screen-ninja'),
  escape: document.getElementById('screen-escape'),
  dragon: document.getElementById('screen-dragon'),
  museum: document.getElementById('screen-museum'),
  archery: document.getElementById('screen-archery'),
  carshop: document.getElementById('screen-carshop'),
  football: document.getElementById('screen-football'),
  police: document.getElementById('screen-police'),
  garden: document.getElementById('screen-garden'),
  space: document.getElementById('screen-space'),
  detective: document.getElementById('screen-detective'),
  island: document.getElementById('screen-island'),
  hatchery: document.getElementById('screen-hatchery'),
  circus: document.getElementById('screen-circus'),
  lab: document.getElementById('screen-lab'),
  heli: document.getElementById('screen-heli'),
  nightmarket: document.getElementById('screen-nightmarket'),
  boat: document.getElementById('screen-boat'),
  pethome: document.getElementById('screen-pethome'),
  carRace: document.getElementById('screen-carRace'),
  water: document.getElementById('screen-water'),
  saga: document.getElementById('screen-saga'),
  champ: document.getElementById('screen-champ'),
  forge: document.getElementById('screen-forge'),
  metro: document.getElementById('screen-metro'),
  maze: document.getElementById('screen-maze'),
  questboard: document.getElementById('screen-questboard'),
  tower: document.getElementById('screen-tower'),
  team: document.getElementById('screen-team'),
  tourney: document.getElementById('screen-tourney'),
  tops: document.getElementById('screen-tops'),
  album: document.getElementById('screen-album'),
  daily: document.getElementById('screen-daily'),
  story: document.getElementById('screen-story'),
  survival: document.getElementById('screen-survival'),
  minigames: document.getElementById('screen-minigames'),
  editor: document.getElementById('screen-editor'),
  wchallenge: document.getElementById('screen-wchallenge'),
  masters: document.getElementById('screen-masters'),
  bossrush: document.getElementById('screen-bossrush'),
  home: document.getElementById('screen-home'),
  bygge: document.getElementById('screen-bygge'),
  mimik: document.getElementById('screen-mimik'),
  travel: document.getElementById('screen-travel'),
  royals: document.getElementById('screen-royals'),
  shop: document.getElementById('screen-shop'),
  trade: document.getElementById('screen-trade'),
};
const hud = {
  namePlayer: document.getElementById('name-player'),
  nameAi: document.getElementById('name-ai'),
  typePlayer: document.getElementById('type-player'),
  typeAi: document.getElementById('type-ai'),
  hpPlayer: document.getElementById('hp-player'),
  hpAi: document.getElementById('hp-ai'),
  enPlayer: document.getElementById('en-player'),
  enAi: document.getElementById('en-ai'),
  arena: document.getElementById('arena-label'),
  superPlayer: document.getElementById('super-player'),
};

function showArenaLabel(def) {
  hud.arena.textContent = def.hint ? `BANA: ${def.name.toUpperCase()} — ${def.hint}` : `BANA: ${def.name.toUpperCase()}`;
}

// net är kontots "backend": LocalBackend sparar bara i webbläsaren (gäst, ingen inloggning
// behövs), RemoteBackend pratar med servern (konto, kan spela vänmatcher). Byts vid inloggning.
let net = new Backend.LocalBackend();
// Sant bara om den här sidan faktiskt har en egen inloggningsserver att prata med (satt i
// boot()) — t.ex. INTE på GitHub Pages, som bara kan visa sidor och aldrig kan svara på ett
// inloggningsförsök. Styr om "Logga in / skapa konto"-knappen ens visas som gäst.
let accountsAvailable = false;

const game = {
  phase: 'menu',      // menu | auth | select | box | friend | intro | fight | over
  acct: null,          // {inv, boxes, selected, dailyAvailable, dailyMinutes} — se shared.js: view()
  selectedId: 'bolt',
  mode: 'normal',       // normal | stake (gäller bara matcher mot AI)
  stake: false,          // pågående match är en insatsmatch
  boss: false,            // pågående match är en bossmatch (okänd identitet tills vunnen)
  bossTime: 0,             // hur länge bossmatchen pågått, styr hur boostad bossen är
  bossTier: null,          // {skill, enrageMax, enrageSeconds} för just den här bossens svårighetsgrad
  monster: false,          // pågående match är en monsterstrid (egen bana, ger utrustning i stället för låda)
  elite: false,            // pågående match är mot en elitrobot i staden (slåss som en boss)
  champion: false,         // ... och då kanske mot stadens mästare (nivå 30+)
  tower: 0,                // våningen i Utmaningstornet som pågående match gäller (0 = ingen tornmatch)
  weekly: 0,               // våningen i veckans torn som pågående match gäller (0 = ingen sådan match)
  story: 0,                // kapitlet i berättelsen som pågående match gäller (0 = inget)
  wchallenge: null,        // veckans utmanings regel ({id, ...}) under en sådan match
  tourney: 0,              // turneringsrundan som pågående match gäller (1–3, 0 = ingen)
  event: false,            // pågående match är mot jättebossen i staden (se Shared.eventWindow)
  explore: null,           // {player, monsters, near, attackHeld} medan man går runt i Monstervärlden
  arena: arenaById.classic, // banan som pågående/senaste match spelades på, se pickArena()
  matchToken: null,       // matchen som pågår mot AI, från net.startMatch()
  result: null,
  opening: false,
  online: null,   // {isHost, oppName, ended, frame, lastGuestInput} medan en vänmatch pågår — se startFriendMatch()
  fighters: null, // [fighter0, fighter1] i vänmatch, i samma ordning för båda spelarna
  player: null,
  ai: null,
  brain: makeBrain(),
  projectiles: [],
  waves: [],
  beams: [],
  strikes: [],
  mines: [],
  clouds: [],
  halos: [],
  quakes: [],
  holes: [],
  wolves: [],
  roots: [],
  tethers: [],
  allies: [],     // [{ f, brain }] — dina fyra AI-robotar i en kungastrid, annars tomt
  foes: [],       // [{ f, brain }] — motståndarlaget utöver game.ai i en lagstrid, annars tomt
  team: 0,        // 3 eller 5 i en lagstrid (se setupTeamFight), annars 0
  megabeams: [],
  bolts: [],
  superBanner: null,
  clocks: [],
  meteors: [],
  magnetPulls: [],
  tides: [],
  particles: [],
  shake: 0,
  introT: 0,
  banner: 0,
  overT: 0,
  winner: null,
};

const invCount = (id) => (game.acct ? game.acct.inv[id] || 0 : 0);
const totalRobots = () => (game.acct ? Object.values(game.acct.inv).reduce((a, b) => a + b, 0) : 0);
const canStake = () => totalRobots() >= 2;

function applyAcct(acct) {
  // En hemlig robot som låstes upp utanför en matchs slut (t.ex. när en match startar): fira!
  const before = game.acct && game.acct.secrets;
  if (before && Array.isArray(acct.secrets) && game.phase !== 'over') { // efter en match firas de i resultatet
    for (const id of acct.secrets) {
      if (!before.includes(id) && robotById[id]) setTimeout(() => celebrate('🔓 HEMLIG ROBOT!', `${robotById[id].name} är din! Titta i Garaget.`, true), 400);
    }
  }
  game.acct = acct;
  if (!acct.inv[game.selectedId]) game.selectedId = Object.keys(acct.inv)[0];
}

function dailyCountdown() {
  const m = game.acct.dailyMinutes;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

async function claimDaily() {
  try {
    const r = await net.claimDaily();
    applyAcct(r.acct);
  } catch (e) {
    // Ingen låda att hämta ännu — inget att göra.
  }
  showSelect();
}

function showScreen(name) {
  overlay.hidden = !name;
  const haunt = document.getElementById('haunt-overlay');
  if (haunt && name) haunt.hidden = true; // spökmörkret bara mitt i striden
  const hideBar = document.getElementById('hide-bar');
  if (hideBar && name) hideBar.hidden = true; // kurragömma-raden syns bara i staden
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== name;
}

// modeOverride: 'boss' från bossknappen (alltid tillgänglig, bossen slumpas) eller 'monster'
// + monsterId. Annars avgörs läget av de vanliga match/insats-knapparna.
// forceAi: alltid mot AI, även när tillräckligt många spelar för riktiga motståndare.
async function startMatch(modeOverride, monsterId, forceAi) {
  byId('hide-bar').hidden = true;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  // När tillräckligt många spelar möter en vanlig match en riktig spelare i stället för AI.
  // Insatsmatcher, bossar och monster är alltid mot AI.
  if (!forceAi && !modeOverride && !(game.mode === 'stake' && canStake()) && pvpInfo && pvpInfo.pvp && roomCap) {
    startRealMatch();
    return;
  }
  byId('explore-bar').hidden = true; // en match (även en ny monsterstrid) stänger av gå-runt-läget
  if (friendRoom) leaveFriendRoom(); // en match mot AI ska aldrig lämna ett vänmatchsrum öppet i bakgrunden
  const wantStake = game.mode === 'stake' && canStake();
  byId('select-error').textContent = '';
  let started;
  try {
    started = await net.startMatch(game.selectedId, modeOverride || (wantStake ? 'stake' : 'normal'), monsterId);
  } catch (e) {
    byId('select-error').textContent = e.message;
    if (game.phase === 'hub') { // en stadsrobot som hann gå vidare: stanna kvar i staden
      byId('explore-bar').hidden = false;
      byId('explore-hint').textContent = e.message;
      if (game.hub) game.hub.near = null;
    }
    return;
  }
  applyAcct(started.acct);
  game.matchToken = started.match;
  game.stake = started.match.stake;
  game.boss = !!started.match.boss;
  game.monster = !!started.match.monster;
  game.oceanFight = game.monster && !!(robotById[started.match.opp] || {}).ocean;
  game.moonFight = game.monster && !!(robotById[started.match.opp] || {}).moonMonster;
  game.olympics = started.match.olympics !== undefined;
  game.worldFight = game.monster ? worldOf(robotById[started.match.opp]) : null; // Vulkanön, Spökslottet, Skattön
  game.volcanoFight = game.worldFight === 'volcano';
  game.hauntT = 7;
  game.saga = started.match.saga || null;
  game.ufo = started.match.ufo || null;
  game.champ = started.match.champ || null;
  game.eruptT = 5;
  game.holiday = started.match.holiday ? Shared.holidayById[started.match.holiday] : null;
  game.bossTime = 0;
  game.mode = game.stake ? 'stake' : 'normal';
  // Banan slumpas lokalt för matcher mot AI — den påverkar inte ekonomin eller vem som vinner,
  // bara känslan i just den matchen, så den behöver inte vara server-synkad som i vänmatcher.
  // Monstervärlden har sin egen, fasta bana i stället för en slumpad — "en annan värld".
  game.arena = robotById[started.match.opp] && robotById[started.match.opp].titanBoss ? arenaById.titan1 : game.worldFight ? arenaById[EXPLORE_WORLDS[game.worldFight].arena] : game.ufo ? arenaById.space : game.moonFight ? arenaById.manen : game.oceanFight ? arenaById.havet : game.monster ? arenaById.direworld : game.holiday ? arenaById[game.holiday.arena] : started.match.newyear ? arenaById.nyarsnatt : started.match.monthArena ? arenaById[started.match.monthArena] : started.match.tornado ? arenaById.tornadodalen : started.match.flood ? arenaById.platforms : started.match.balls ? arenaById.colosseum : started.match.castle ? arenaById.classic : started.match.scrap ? arenaById.scrapyard : Shared.pickArena(Math.random);
  if (game.nextArena) { game.arena = game.nextArena; game.nextArena = null; }
  game.mini = started.match.mini || null;
  if (game.mini === 'sumo') game.arena = SUMO_ARENA;
  if (game.mini === 'soccer') game.arena = SOCCER_ARENA;
  if (game.mini === 'flag') game.arena = FLAG_ARENA;
  if (game.mini === 'race') game.arena = RACE_ARENA;
  if (game.mini === 'hinder') game.arena = HINDER_ARENA;
  game.flags = null;
  game.weather = game.mini ? null : game.holiday ? game.holiday.weather || null : started.match.street !== undefined ? Shared.cityWeather(Date.now()) : pickWeather();
  if (game.arena.weather && !game.mini) game.weather = game.arena.weather; // banor med eget väder (Stormtoppen ...)
  if (game.weather === 'snow') game.arena = { ...game.arena, speedMul: game.arena.speedMul * 1.2 };
  game.lightning = [];
  game.thunderT = 3;
  game.ball = null;
  showArenaLabel(game.arena);
  if (game.weather) hud.arena.textContent += ` · ${WEATHERS[game.weather].icon} ${WEATHERS[game.weather].name}: ${WEATHERS[game.weather].desc}`;
  if (!game.mini && comboKnown().includes(started.match.robot)) hud.arena.textContent += ` · 💥 Kombo: ${comboFor(started.match.robot).join(' ')}`;

  let pDef = growDef(applyEquipment(myDef(robotById[started.match.robot])), started.match.robot); // stjärnor och mutation
  // Dagens hjälte: starkare i matchen (och dubbel XP, se Shared.finishMatch).
  game.hero = game.acct.hero === started.match.robot;
  if (game.hero) pDef = { ...pDef, hp: Math.round(pDef.hp * 1.2), punch: pDef.punch * 1.2 };
  // Trolldrycken från Robotlabbet (dricks av servern i början av matchen).
  game.potion = started.match.potion || null;
  if (game.potion) pDef = { ...potionDef(pDef, game.potion), name: `${pDef.name} ${Shared.potionById[game.potion].icon}` };
  game.raid = started.match.raid ? started.match.raidName : null;
  const oppDef = started.match.mirror ? mirrorDef(pDef) : started.match.oppMods ? Shared.friendDef(robotById[started.match.opp], started.match.oppMods) : started.match.revenge ? revengeDef(robotById[started.match.opp]) : robotById[started.match.opp]; // en eventuell AI-joker är alltid namnlös, får förvalet
  game.elite = !!started.match.elite;
  game.champion = !!started.match.champion;
  game.tower = started.match.tower || 0;
  game.weekly = started.match.weekly ? started.match.weekly.floor : 0;
  game.tourney = started.match.tourney || 0;
  game.final = started.match.final || 0;
  game.event = started.match.event !== undefined;
  game.worldboss = started.match.worldboss || null;
  game.clanboss = started.match.clanboss || null;
  game.newyear = !!started.match.newyear;
  game.month = started.match.month || null;
  game.floor = null;
  game.revengeFight = !!started.match.revenge;
  game.freezeFight = !!started.match.freeze;
  game.tornadoFight = !!started.match.tornado;
  game.flood = started.match.flood ? { t: 0, level: 0, tick: 0 } : null;
  game.ghost = started.match.ghost ? { t: 0, hidden: false } : null;
  game.voteRule = started.match.vote ? pendingVote || VOTE_RULES[Math.floor(Math.random() * VOTE_RULES.length)].id : null;
  pendingVote = null;
  game.zombies = null;
  game.mirror = !!started.match.mirror;
  mirrorLog.length = 0;
  game.dice = started.match.dice ? { t: 2, rule: null } : null;
  game.bigBalls = null;
  game.castles = null;
  game.dayNight = started.match.daynight ? { t: 0, night: false } : null;
  game.scrapRain = started.match.scrap ? { t: 1 } : null;
  game.pranks = started.match.prank ? { traps: [] } : null;
  game.masters = started.match.masters || 0;
  game.crystal = started.match.crystal ? { t: 3 } : null;
  game.hill = null;
  game.chain = started.match.chain || null;
  game.crowd = 0;
  game.chaos = started.match.chaos ? { t: 0, rule: null, n: 0 } : null;
  game.cave = started.match.cave || null;
  if (game.cave) game.arena = arenaById[game.cave.room === 'trap' ? 'grottfalla' : 'grotta'];
  game.daily = !!started.match.daily;
  game.story = started.match.story || 0;
  game.master = started.match.master || null;
  game.wchallenge = started.match.wchallenge ? Shared.CHALLENGE_RULES.find((r) => r.id === started.match.wchallenge.rule) : null;
  game.arena = ruleArena(game.wchallenge, game.arena);
  // Veckans torn är svårt redan från början: våning 1 är som tornets våning 32, våning 10 som toppen.
  game.bossTier = started.match.masters ? towerTier(12 + started.match.masters * 4) : game.saga ? sagaTier(game.saga) : game.champ ? towerTier(8 + game.champ.n * 3) : game.master ? MASTER_TIER : game.story ? storyTier(game.story) : game.wchallenge ? WCHALLENGE_TIER : game.event ? GIANT_TIER : game.worldboss || game.clanboss ? WORLD_TIER : game.chain ? towerTier(12 + game.chain * 5) : game.revengeFight ? towerTier(26) : game.month ? towerTier(22) : game.newyear ? bossTier(oppDef) : game.cave ? caveTier(game.cave.at, game.cave.room) : game.daily ? towerTier(20) : game.final ? towerTier(22 + game.final * 6) : game.tourney ? tourneyTier(game.tourney) : game.weekly ? towerTier(30 + game.weekly * 2) : game.tower ? towerTier(game.tower) : game.boss || game.holiday ? bossTier(oppDef) : oppDef.titanBoss ? TITAN_TIER : oppDef.oceanBoss || oppDef.moonBoss || oppDef.volcanoBoss || oppDef.hauntedBoss || oppDef.pirateBoss || oppDef.jungleBoss || oppDef.pastBoss || oppDef.futureBoss ? OCEAN_TIER : oppDef.royal ? ROYAL_TIERS[oppDef.royal]
    : game.elite ? eliteTier(game.acct.level, game.champion) : null;
  const tierDef = game.bossTier && game.bossTier.hpMul ? { ...oppDef, hp: Math.round(oppDef.hp * game.bossTier.hpMul) } : oppDef;
  const aDef = applyRule(game.wchallenge, game.event || game.worldboss || game.clanboss ? { ...tierDef, scale: tierDef.scale * GIANT_SCALE } : game.month ? { ...tierDef, scale: tierDef.scale * 1.6 } : tierDef); // jättebossen och världsbossen är jättestora
  // Bossar byter fas när de har halva livet kvar (se updateBossEnrage).
  game.titan = !!oppDef.titanBoss;
  game.titanPhase = 0;
  game.playerComboId = started.match.robot;
  game.comboCd = 0;
  comboBuf = [];
  game.bossPhases = !!oppDef.titanBoss || !!game.master || game.boss || !!game.holiday || game.event || !!game.worldboss || !!game.clanboss || game.newyear || game.chain === 5 || !!game.month || game.revengeFight || !!oppDef.oceanBoss || !!oppDef.moonBoss || !!oppDef.volcanoBoss || !!oppDef.hauntedBoss || !!oppDef.pirateBoss || !!oppDef.jungleBoss || !!oppDef.pastBoss || !!oppDef.futureBoss || (game.saga && !!Shared.SAGA[game.saga.ch - 1].boss) || !!(game.cave && game.cave.room === 'boss') || !!oppDef.royal || !!oppDef.boss || (game.story && !!Shared.STORY[game.story - 1].boss) || game.tourney === 3;
  game.online = null;
  game.fighters = null;
  const [pMim, aMim] = mimicSpecials(applyRule(game.wchallenge, pDef), aDef);
  game.player = new Fighter(pMim, W * 0.25, 1);
  game.ai = new Fighter(aMim, W * 0.75, -1);
  game.brain = makeBrain(game.bossTier ? game.bossTier.skill : skillForLevel(game.acct.level));
  if (started.match.oppStyle) game.brain = styleBrain(started.match.oppStyle); // en kompis robot slåss som kompisen tränat den
  game.autoBrain = game.wantAuto ? styleBrain(game.acct.aiStyle) : null; // AI-tränaren: roboten slåss själv
  game.wantAuto = false;
  game.allies = aDef.royal || game.event ? makeAllies() : [];
  game.foes = [];
  game.team = started.match.team || 0;
  if (game.team) setupTeamFight(game.team, started.match.foes || []);
  game.survival = started.match.survival ? { wave: 1 } : null;
  game.bossrush = started.match.bossrush ? { i: 0 } : null;
  if (game.bossrush) { game.bossPhases = true; spawnRushBoss(); }
  if (game.survival) {
    game.team = 1;
    game.player.side = 'A';
    game.allies = [];
  }
  game.training = null;
  resetArena();
  announceMimic(game.player, game.ai);
  hud.namePlayer.textContent = `${game.hero ? '⭐ ' : ''}DU (nivå ${game.acct.level}) · ${displayName(pDef, true)}${game.stake ? ' (insats)' : ''}`;
  hud.nameAi.textContent = game.event ? `👹 JÄTTEBOSSEN · ${aDef.name}`
    : game.worldboss ? `🌋 VÄRLDSBOSSEN · ${aDef.name}`
    : game.clanboss ? `👥 KLANBOSSEN · ${aDef.name}`
    : game.newyear ? `🎆 NYÅRSSTRIDEN · ${aDef.name}`
    : game.month ? `📅 MÅNADENS BOSS · ${aDef.name}`
    : game.revengeFight ? `😤 BOSSENS HÄMND · ${aDef.name}`
    : started.match.floor ? `🌋 GOLVET RASAR · ${aDef.name}`
    : started.match.tornado ? `🌪 TORNADODALEN · ${aDef.name}`
    : started.match.freeze ? `🧊 FRYSSTRIDEN · ${aDef.name}`
    : started.match.crystal ? `💎 KRISTALLJAKTEN · ${aDef.name}`
    : started.match.flood ? `🌊 ÖVERSVÄMNINGEN · ${aDef.name}`
    : started.match.ghost ? `👻 SPÖKMATCHEN · ${aDef.name}`
    : started.match.vote ? `🎪 PUBLIKENS VAL · ${aDef.name}`
    : started.match.mirror ? `🪞 SPEGELMATCHEN · ${aDef.name}`
    : started.match.dice ? `🎲 TÄRNINGSSTRIDEN · ${aDef.name}`
    : started.match.balls ? `⚽ BOLLKRIGET · ${aDef.name}`
    : started.match.castle ? `🏰 BORGSTRIDEN · ${aDef.name}`
    : started.match.daynight ? `🌗 DAG OCH NATT · ${aDef.name}`
    : started.match.scrap ? `🔩 METALLREGNET · ${aDef.name}`
    : started.match.prank ? `🤡 BUSMATCHEN · ${aDef.name}`
    : game.chain ? `🐉 BOSSJAKT ${game.chain}/${Shared.CHAIN_LEN} · ${aDef.name}`
    : game.chaos ? `🌀 KAOSMATCH · ${aDef.name}`
    : game.raid ? `⚔ RAID · ${game.raid}s ${aDef.name}`
    : game.saga ? `📖 KAPITEL ${game.saga.ch} · ${aDef.name}`
    : game.ufo ? `🛸 UFO-INVASION · ${aDef.name}`
    : game.champ ? `🏆 HELGMÄSTERSKAPET · match ${game.champ.n + 1}/${Shared.CHAMP_MATCHES}`
    : game.worldFight ? `${EXPLORE_WORLDS[game.worldFight].icon} ${oppDef[EXPLORE_WORLDS[game.worldFight].boss] ? 'BOSS' : 'MONSTER'} · ${aDef.name}`
    : game.moonFight ? (oppDef.moonBoss ? `🌙 MÅNENS BOSS · ${aDef.name}` : `🌙 MÅNMONSTER · ${aDef.name}`)
    : game.oceanFight ? (oppDef.oceanBoss ? `🌊 HAVETS BOSS · ${aDef.name}` : `🌊 HAVSMONSTER · ${aDef.name}`)
    : game.cave ? (game.cave.room === 'boss' ? `💀 GROTTBOSSEN · ${aDef.name}` : `🕳 GROTTAN RUM ${game.cave.at + 1}/${Shared.CAVE_ROOMS} · ${aDef.name}`)
    : game.master ? `🥋 ${Shared.TYPES[game.master].label.toUpperCase()}MÄSTAREN · ${aDef.name}`
    : game.story ? `📚 KAPITEL ${game.story} · ${game.story === Shared.STORY_TOP ? 'ROSTKUNGEN' : aDef.name}`
    : game.wchallenge ? `🎯 ${game.wchallenge.icon} ${game.wchallenge.name.toUpperCase()} · ${aDef.name}`
    : game.daily ? `📅 DAGENS UTMANING · ${aDef.name}`
    : game.tourney ? `🏆 ${Shared.TOURNEY_ROUNDS[game.tourney - 1].toUpperCase()} · ${aDef.name}`
    : game.team ? `👥 LAGSTRID ${game.team} MOT ${game.team} · ${aDef.name} leder`
    : game.weekly ? `📅 VECKANS TORN ${game.weekly}/${Shared.WEEKLY_TOP} · ${aDef.name}`
    : game.tower ? `🗼 VÅNING ${game.tower}/${Shared.TOWER_TOP} · ${aDef.name}`
    : game.holiday ? `${game.holiday.bossTitle} · ${aDef.name}`
    : game.boss ? '??? · MYSTISK ROBOT' : game.champion ? `👑 ${aDef.name} · STADENS MÄSTARE`
    : `${game.elite ? '⭐ ' : ''}${aDef.name} · ${game.monster ? 'MONSTER' : game.elite ? 'ELIT' : 'AI'}`;
  setHudType(hud.typePlayer, game.player.def); // Mimik kan ha bytt typ (mimicSpecials)
  setHudType(hud.typeAi, game.ai.def);
  setupDrone();
  setupPet();
  setupTypeWeapon();
  if (game.chain && started.match.chainHp < 1) game.player.hp = Math.max(1, Math.round(game.player.maxHp * started.match.chainHp)); // bossjakten: ingen läkning
  announceArenaOwner();
  if (started.match.power) applyLottoPower(started.match.power);
  if (started.match.hill) setupHill();
  if (started.match.floor) setupFloor();
  if (started.match.zombie) setupZombies();
  if (started.match.balls) setupBalls();
  if (started.match.castle) setupCastles();
  if (game.masters) hud.nameAi.textContent = `🏆 MÄSTARNAS TURNERING ${game.masters}/${Shared.MASTERS_MODES.length} · ${hud.nameAi.textContent}`;
  if (game.voteRule) hud.arena.textContent += ` · 🎪 Publikens val: ${voteRule().icon} ${voteRule().name}`;
  if (game.survival) spawnWave();
  game.miniOver = null;
  if (miniTeams()) setupMiniTeams();
  if (game.mini === 'soccer') setupSoccer();
  if (game.mini === 'flag') setupFlag();
  if (isRaceMini()) setupRace();
  if (game.bossrush) hud.nameAi.textContent = `💀 BOSSRUSH 1/${Shared.BOSSRUSH.length} · ${game.ai.def.name}`;
  if (game.mini === 'sumo') hud.nameAi.textContent = `🥋 SUMO · ${game.ai.def.name}`;
  if (game.wchallenge) game.superBanner = { name: `${game.wchallenge.icon} ${game.wchallenge.name}: ${game.wchallenge.desc}`, t: 3, mine: true };
  else if (game.hero) game.superBanner = { name: '⭐ DAGENS HJÄLTE: starkare och dubbel XP!', t: 2.5, mine: true };
  showScreen(null);
}

// Mimik (def.mimic) tar motståndarens specialattack när matchen börjar. Ger [a, b] med
// härmningen gjord (är båda Mimik härmar de bara varandras Härma).
// Mimik byter också typ till motståndarens, eftersom typen hör ihop med attacken.
function mimicSpecials(a, b) {
  return [a.mimic ? { ...a, special: b.special, types: b.types } : a, b.mimic ? { ...b, special: a.special, types: a.types } : b];
}

// Visar vad Mimik härmar, i början av matchen.
function announceMimic(player, opp) {
  if (player.def.mimic) game.superBanner = { name: `Mimik härmar: ${player.def.special.name} (${player.def.types.map((t) => Shared.TYPES[t].label).join('/')})`, t: 2.2, mine: true };
  else if (opp.def.mimic) game.superBanner = { name: `Mimik härmar din ${player.def.special.name}!`, t: 2.2, mine: false };
}

// Tömmer banan på alla attacker och effekter och startar nedräkningen till en ny match.
function resetArena() {
  for (const k of ['projectiles', 'waves', 'beams', 'strikes', 'mines', 'trails', 'clouds', 'halos', 'quakes', 'holes',
    'wolves', 'roots', 'tethers', 'megabeams', 'bolts', 'clocks', 'meteors', 'tides', 'particles']) game[k] = [];
  game.superBanner = null;
  game.winner = null;
  game.result = null;
  game.powerups = [];
  game.powerT = rand(7, 10);
  game.mapEvent = null;
  game.mapEventT = game.arena && game.arena.eventGap ? rand(3, 5) : rand(16, 22);
  game.gravityEvent = 1;
  game.hitTaken = false;
  game.jumps = 0;
  game.punches = 0;
  game.trapT = 0; // fällornas klocka, se updateTraps
  game.introT = 2.4;
  game.banner = 0;
  specialBuffer = 0;
  game.phase = 'intro';
}

// ---------- Träningsarenan ----------
// En träningsdocka som aldrig slår tillbaka och aldrig går sönder (den lagar sig själv), så
// man kan prova sina attacker i lugn och ro och se hur mycket skada de gör. Ger inga priser.
const DUMMY = {
  id: 'dummy', name: 'Träningsdocka', rarity: 'common', types: ['normal'],
  color: '#c9a36b', accent: '#7a5a32', eye: '#ff3b1f', head: 'round', extra: 'none',
  scale: 1.15, hp: 2000, speed: 170, punch: 0,
  special: { type: 'none', name: '—', desc: '' },
};

// Kampdockan slår och skjuter tillbaka (lätt), så man kan öva på att blockera och undvika.
const FIGHT_DUMMY = {
  ...DUMMY, name: 'Kampdocka', punch: 4, speed: 190, color: '#d98a5a', eye: '#ffd93d',
  special: { ...ROBOTS.find((r) => r.special.type === 'projectile').special, name: 'Träningsskott', desc: 'Ett skott rakt fram.' },
};

// moving: dockan går omkring. attacking: dockan anfaller dig också (Kampdockan).
function startTraining(moving, attacking = false) {
  if (friendRoom) leaveFriendRoom();
  game.matchToken = null;
  game.stake = false;
  game.boss = false;
  game.monster = false;
  game.bossTier = null;
  game.bossPhases = false;
  game.mini = null;
  game.weather = null;
  game.survival = null;
  game.drone = null;
  game.ball = null;
  game.allies = [];
  game.foes = [];
  game.team = 0;
  game.online = null;
  game.fighters = null;
  game.arena = arenaById.classic;
  showArenaLabel(game.arena);
  const pDef = applyEquipment(myDef(robotById[game.selectedId]));
  game.player = new Fighter(pDef, W * 0.3, 1);
  const dummy = attacking ? FIGHT_DUMMY : DUMMY;
  game.ai = new Fighter(dummy, W * 0.65, -1);
  game.brain = makeBrain(SKILL_EASY);
  game.training = { moving, attacking, total: 0, last: 0, hits: [], taken: 0, blocked: 0, time: 0, moveT: 0, dir: 0, depth: 0 };
  resetArena();
  game.introT = 0.8;
  hud.namePlayer.textContent = `DU · ${displayName(pDef, true)}`;
  hud.nameAi.textContent = attacking ? 'Kampdocka · ANFALLER' : moving ? 'Träningsdocka · RÖRLIG' : 'Träningsdocka · STILLA';
  setHudType(hud.typePlayer, game.player.def); // Mimik kan ha bytt typ (mimicSpecials)
  setHudType(hud.typeAi, dummy);
  byId('explore-bar').hidden = false;
  byId('btn-explore-back').hidden = false;
  byId('btn-travel').hidden = true;
  byId('explore-hint').textContent = attacking
    ? 'Träning — Kampdockan slår tillbaka! Öva på att blockera (håll F) och kliva undan. Du kan inte förlora.'
    : 'Träning — prova dina attacker. Dockan slår aldrig tillbaka.';
  showScreen(null);
}

// Dockans "AI": står still, eller vandrar fram och tillbaka (även i djupled) — men anfaller aldrig.
function trainingInput(dt) {
  const tr = game.training;
  if (tr.attacking) return aiInput(game.ai, game.player, game.brain, dt);
  if (!tr.moving) return IDLE;
  tr.moveT -= dt;
  if (tr.moveT <= 0) {
    tr.moveT = rand(0.6, 1.5);
    tr.dir = [-1, 0, 1][Math.floor(Math.random() * 3)];
    tr.depth = [-1, 0, 1][Math.floor(Math.random() * 3)];
  }
  return { ...IDLE, dir: tr.dir * 0.6, depth: tr.depth * 0.6 };
}

function updateTraining(dt) {
  const tr = game.training;
  tr.time += dt;
  const { player, ai } = game;
  if (ai.hp < ai.maxHp * 0.5) ai.hp = ai.maxHp; // dockan lagar sig själv
  ai.dead = false;
  if (player.hp < player.maxHp * 0.35) { player.hp = player.maxHp; player.dead = false; } // du lagas också — ingen förlust i träningen
  if (player.def.superPower && !player.superReady) {
    // I träningen laddas superkraften om efter fem sekunder, så man kan öva på den.
    tr.superT = (tr.superT || 5) - dt;
    if (tr.superT <= 0) { player.superReady = true; tr.superT = 5; }
  }
  tr.hits = tr.hits.filter((h) => tr.time - h.t < 5);
}

// Anropas från hurt(): räkna skadan på dockan.
function trainingHit(dmg) {
  const tr = game.training;
  tr.total += dmg;
  tr.last = dmg;
  tr.hits.push({ t: tr.time, dmg });
}

function drawTrainingStats() {
  const tr = game.training;
  const dps = tr.hits.reduce((a, h) => a + h.dmg, 0) / 5;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(W / 2 - 170, 60, 340, tr.attacking ? 86 : 62);
  ctx.font = 'bold 15px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd93d';
  ctx.fillText(`Senaste träff: ${Math.round(tr.last)}   Totalt: ${Math.round(tr.total)}`, W / 2, 84);
  ctx.fillStyle = '#9fe8ff';
  ctx.fillText(`Skada per sekund: ${dps.toFixed(1)}`, W / 2, 108);
  if (tr.attacking) {
    ctx.fillStyle = '#ff9a8a';
    ctx.fillText(`Skada du tagit: ${Math.round(tr.taken)}`, W / 2, 132);
  }
  ctx.restore();
}

// ---------- Kungastrid: du och fyra robotar mot en kung eller drottningen ----------
const RAID_ALLIES = 4;
function makeAllies() {
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.holiday && r.rarity !== 'divine' && r.id !== 'wildcard');
  const allies = [];
  for (let i = 0; i < RAID_ALLIES; i++) {
    const def = pool[Math.floor(Math.random() * pool.length)];
    // Lagkamraterna tål lite mer än vanligt, annars hinner kungen slå ut dem direkt.
    const f = new Fighter({ ...def, hp: Math.round(def.hp * 1.5) }, W * (0.08 + i * 0.07), 1);
    f.z = [-0.75, -0.3, 0.3, 0.75][i] * DEPTH;
    allies.push({ f, brain: makeBrain(SKILL_HARD) });
  }
  return allies;
}

// ---------- Lagstrid: 3 mot 3 eller 5 mot 5 ----------
// Ditt lag (side 'A': du och dina AI-kompisar) till vänster, motståndarlaget (side 'B':
// game.ai och game.foes, valda av servern) till höger. Alla har vanligt liv och lika bra AI.
const TEAM_Z = { 2: [-0.6, 0.6], 4: [-0.75, -0.3, 0.3, 0.75] };

function makeTeamSide(defs, x, facing, side) {
  const zs = TEAM_Z[defs.length] || [];
  return defs.map((def, i) => {
    const f = new Fighter(def, x, facing);
    f.z = (zs[i] || 0) * DEPTH;
    f.side = side;
    return { f, brain: makeBrain(skillForLevel(game.acct.level)) };
  });
}

function setupTeamFight(size, foeIds) {
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.holiday && r.rarity !== 'divine' && r.id !== 'wildcard');
  const mates = [];
  for (let i = 0; i < size - 1; i++) mates.push(pool[Math.floor(Math.random() * pool.length)]);
  game.player.side = 'A';
  game.ai.side = 'B';
  game.allies = makeTeamSide(mates, W * 0.12, 1, 'A');
  game.foes = makeTeamSide(foeIds.map((id) => robotById[id]), W * 0.88, -1, 'B');
}

const teamA = () => [game.player, ...game.allies.map((a) => a.f)];
const teamB = () => [game.ai, ...game.foes.map((x) => x.f)];
const teamDown = (team) => team.every((f) => f.hp <= 0);

// Varje robot siktar på en fiende: oftast den närmaste, ibland någon annan, och byter med
// jämna mellanrum. Den egna roboten siktar alltid på den närmaste.
function chooseTeamTargets(dt) {
  const a = teamA();
  const b = teamB();
  for (const f of [...a, ...b]) {
    if (f.dead) continue;
    const enemies = (f.side === 'A' ? b : a).filter((e) => !e.dead);
    if (!enemies.length) continue;
    f.retargetT = (f.retargetT || 0) - dt;
    if (f.target && !f.target.dead && f.retargetT > 0) continue;
    f.retargetT = f === game.player ? 0.5 : rand(2.5, 4.5);
    enemies.sort((p, q) => Math.hypot(p.x - f.x, p.z - f.z) - Math.hypot(q.x - f.x, q.z - f.z));
    f.target = f === game.player || Math.random() < 0.7 ? enemies[0] : enemies[Math.floor(Math.random() * enemies.length)];
  }
}

// Ett steg i lagstriden: alla rör sig och slåss mot sina mål, och ingen går igenom någon annan.
function stepTeamFight(dt, fighting) {
  if (fighting) chooseTeamTargets(dt);
  const { player, ai } = game;
  player.step(dt, fighting ? (game.autoBrain ? aiInput(player, player.target || ai, game.autoBrain, dt) : playerInput()) : IDLE, player.target || ai, fighting);
  ai.step(dt, fighting ? aiInput(ai, ai.target || player, game.brain, dt) : IDLE, ai.target || player, fighting);
  for (const m of game.allies) m.f.step(dt, fighting ? aiInput(m.f, m.f.target || ai, m.brain, dt) : IDLE, m.f.target || ai, fighting);
  for (const m of game.foes) m.f.step(dt, fighting ? aiInput(m.f, m.f.target || player, m.brain, dt) : IDLE, m.f.target || player, fighting);
  const all = [...teamA(), ...teamB()];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) separate(all[i], all[j]);
}

// ---------- Väder ----------
// Ibland är det väder i en match mot AI. Det påverkar båda lika: regn dämpar eld och stärker
// vatten, hetta tvärtom, snö gör banan hal och is starkare, och i åskväder slår blixtar ner där
// robotarna står (en gul gnistring en sekund innan — flytta dig!). El-robotar laddar snabbare i åska.
const WEATHERS = {
  rain: { icon: '🌧', name: 'Regn', desc: 'eld blir svagare och vatten starkare', mul: { eld: 0.75, vatten: 1.25 } },
  sun: { icon: '☀', name: 'Hetta', desc: 'eld blir starkare och vatten svagare', mul: { eld: 1.25, vatten: 0.8, gräs: 1.1 } },
  snow: { icon: '❄', name: 'Snöstorm', desc: 'halt underlag och is blir starkare', mul: { is: 1.3, eld: 0.9 } },
  thunder: { icon: '⛈', name: 'Åskväder', desc: 'blixtar slår ner — flytta dig från de gula gnistorna!', mul: { elektrisk: 1.15 } },
};
function weatherMul(types) {
  const w = game.weather && WEATHERS[game.weather];
  if (!w || !types) return 1;
  let m = 1;
  for (const t of types) m *= w.mul[t] || 1;
  return m;
}
function pickWeather() {
  const r = Math.random();
  return r < 0.15 ? 'rain' : r < 0.27 ? 'thunder' : r < 0.38 ? 'snow' : r < 0.47 ? 'sun' : null;
}
// Blixten har ingen ägare; den här låtsasroboten står för skadan.
const SKY = { def: { types: ['elektrisk'], scale: 1, name: 'Blixten' }, energy: 0, act: null, enrage: 1, x: 0, z: 0, y: FLOOR, hp: 1, dead: false };
// ---------- Kraftlådor ----------
// Ibland faller en låda ner på banan i matcher mot AI. Den som först går fram till den får
// kraften en stund: snabbare fart, dubbel skada eller en sköld som stoppar all skada.
const POWERUPS = {
  fart: { icon: '⚡', name: 'SUPERFART', color: '#ffe066', t: 6 },
  kraft: { icon: '💪', name: 'DUBBEL SKADA', color: '#ff4f4f', t: 5 },
  skold: { icon: '🛡', name: 'SKÖLD', color: '#3ee8ff', t: 4 },
  kristall: { icon: '💎', name: 'EN KRISTALL', color: '#d08aff', t: 0, crystal: true }, // bara i kristalljakten
  skrot: { icon: '🔩', name: 'SKROT', color: '#a0a8b8', t: 0, crystal: true }, // bara i metallregnet
};
function updatePowerups(dt, fighters) {
  if (game.mini || game.online || game.training) return;
  game.powerT -= dt;
  if (game.powerT <= 0 && !game.powerups.length) {
    game.powerT = rand(10, 15);
    const kinds = Object.keys(POWERUPS).filter((k) => !POWERUPS[k].crystal);
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    game.powerups.push({ kind, color: POWERUPS[kind].color, x: rand(W * 0.2, W * 0.8), z: rand(-DEPTH * 0.6, DEPTH * 0.6), y: FLOOR - 520, vy: 0, t: 0 });
    game.superBanner = { name: '🎁 En kraftlåda faller ner — ta den först!', t: 1.6, mine: true };
  }
  for (const pu of game.powerups) {
    pu.t += dt;
    if (pu.y < FLOOR) { pu.vy += 900 * dt; pu.y = Math.min(FLOOR, pu.y + pu.vy * dt); }
    const f = fighters.find((x) => x && !x.dead && x !== game.ballF && Math.abs(x.x - pu.x) < x.w / 2 + 26
      && Math.abs((x.z || 0) - pu.z) < x.d / 2 + 26 && pu.y > x.y - x.h - 20);
    if (f) { grabPowerup(f, pu); pu.done = true; }
    if (pu.t > 15) pu.done = true;
  }
  game.powerups = game.powerups.filter((pu) => !pu.done);
}
function grabPowerup(f, pu) {
  const p = POWERUPS[pu.kind];
  if (pu.kind === 'fart') f.speedT = p.t;
  if (pu.kind === 'kraft') f.powerT = p.t;
  if (pu.kind === 'skold') { f.shieldT = p.t; f.invuln = Math.max(f.invuln, p.t); }
  if (pu.kind === 'kristall') f.crystals = (f.crystals || 0) + 1;
  if (pu.kind === 'skrot') f.scrap = Math.min(SCRAP_MAX, (f.scrap || 0) + 1);
  sparks(pu.x, FLOOR - 20, p.color, 24, pu.z);
  const mine = f === game.player;
  game.superBanner = { name: `${p.icon} ${mine ? 'DU' : f.def.name.toUpperCase()} TOG ${p.name}!`, t: 1.4, mine };
  if (mine) Sound.quest();
}

// ---------- Kartor som ändras ----------
// Mitt i matcher mot AI händer något med banan då och då: lavan stiger på ena halvan, väggar
// växer upp ur golvet, det blåser hårt eller tyngdkraften försvinner. Först en varning, sedan
// händelsen en stund. game.mapEvent = { kind, t, warn, dur, ... }.
const MAP_EVENTS = {
  lava: { name: '🌋 LAVAN STIGER på ena sidan — spring därifrån!', warn: 2, dur: 6 },
  walls: { name: '🧱 VÄGGAR VÄXER UPP UR GOLVET!', warn: 1.2, dur: 9 },
  wind: { name: '🌬 STORM! Vinden blåser alla åt sidan!', warn: 1, dur: 6 },
  float: { name: '🪐 TYNGDKRAFTEN FÖRSVINNER!', warn: 1, dur: 7 },
  fireworks: { name: '🎆 FYRVERKERI! Spring från de färgade ringarna!', warn: 0.5, dur: 9 },
  tornado: { name: '🌪 EN TORNADO! Håll dig undan — den suger upp robotar!', warn: 0.5, dur: 10 },
  magnets: { name: '🧲 MAGNETFÄLLOR! Golvet drar i dig — håll dig borta från plattorna!', warn: 0.8, dur: 8 },
};
function updateMapEvent(dt, fighters) {
  if (game.mini || game.online || game.training) return;
  const ev = game.mapEvent;
  if (!ev) {
    game.mapEventT -= dt;
    if (game.mapEventT > 0) return;
    const kinds = game.arena.events || Object.keys(MAP_EVENTS).filter((k) => k !== 'fireworks' && k !== 'tornado'); // fyrverkeri och tornado bara på sina egna banor // fyrverkeri bara på nyårsbanan
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    const e = { kind, t: 0, ...MAP_EVENTS[kind], side: Math.random() < 0.5 ? -1 : 1, tick: 0 };
    if (kind === 'walls') e.walls = [0, 1, 2].map((i) => ({ x: W * (0.32 + i * 0.18), z: rand(-120, 120), w: 30, d: 120, h: 0, max: 120, kind: 'wall' }));
    game.mapEvent = e;
    game.superBanner = { name: e.name, t: 2, mine: true };
    Sound.bossPhase();
    return;
  }
  ev.t += dt;
  const on = ev.t >= ev.warn;
  if (ev.kind === 'lava' && on) {
    ev.tick -= dt;
    if (ev.tick <= 0) {
      ev.tick = 0.45;
      for (const f of fighters) {
        if (!f || f.dead || f === game.ballF || !f.onGround) continue;
        if (Math.sign(f.x - W / 2) === ev.side) hurt(f, 5, -ev.side, 120, TRAP_SOURCE);
      }
    }
  }
  if (ev.kind === 'walls') for (const w of ev.walls) w.h = on ? Math.min(w.max, w.h + dt * 240) : 0;
  if (ev.kind === 'wind' && on) {
    for (const f of fighters) if (f && !f.dead && f !== game.ballF && !f.def.noKnock) f.x = clamp(f.x + ev.side * 140 * dt, f.w / 2, AW() - f.w / 2);
    if (Math.random() < 0.6) game.particles.push({ x: ev.side > 0 ? 0 : W, y: rand(FLOOR - 260, FLOOR - 10), z: rand(-DEPTH, DEPTH), vx: ev.side * rand(500, 800), vy: 0, vz: 0, life: 1.4, max: 1.4, color: '#dff6ff', float: true });
  }
  if (ev.kind === 'float') game.gravityEvent = on ? 0.35 : 1;
  if (ev.kind === 'fireworks' && on) updateFireworks(ev, dt, fighters);
  if (ev.kind === 'magnets' && on) updateMagnetTraps(ev, dt, fighters);
  if (ev.kind === 'tornado' && on) updateTornado(ev, dt, fighters);
  if (ev.t >= ev.warn + ev.dur) {
    if (ev.kind === 'walls') for (const w of ev.walls) w.h = 0;
    game.gravityEvent = 1;
    game.mapEvent = null;
    game.mapEventT = game.arena.eventGap ? rand(...game.arena.eventGap) : rand(14, 22);
  }
}

function allFighters() {
  return [game.player, game.ai, ...(game.allies || []).map((a) => a.f), ...(game.foes || []).map((x) => x.f)].filter((f) => f && !f.dead);
}
function updateWeather(dt) {
  const w = game.weather;
  if (!w) return;
  // Regndroppar och snöflingor faller över banan.
  const n = w === 'rain' || w === 'thunder' ? 5 : w === 'snow' ? 3 : 0;
  for (let i = 0; i < n; i++) {
    const snow = w === 'snow';
    const life = snow ? 2.2 : 0.55;
    game.particles.push({
      x: rand(-100, W + 100), y: FLOOR - rand(380, 560), z: rand(-DEPTH, DEPTH), vx: snow ? rand(-40, 40) : -60, vy: snow ? 140 : 1100, vz: 0,
      life, max: life, color: snow ? '#ffffff' : '#8fc8ff', float: true,
    });
  }
  if (w !== 'thunder') return;
  for (const f of allFighters()) if (f.def.types.includes('elektrisk')) f.energy = Math.min(MAX_ENERGY, f.energy + 3 * dt);
  game.thunderT = (game.thunderT ?? 3) - dt;
  if (game.thunderT <= 0) {
    game.thunderT = game.arena.thunderGap ? rand(...game.arena.thunderGap) : rand(3.5, 6);
    const fs = allFighters();
    const f = fs[Math.floor(Math.random() * fs.length)];
    if (f) (game.lightning || (game.lightning = [])).push({ x: f.x + rand(-50, 50), z: clamp(f.z + rand(-40, 40), -DEPTH, DEPTH), t: 0 });
  }
  for (const l of game.lightning || []) {
    l.t += dt;
    if (l.t < 1.1) {
      if (Math.random() < 0.5) game.particles.push({ x: l.x + rand(-45, 45), y: FLOOR - 4, z: l.z + rand(-30, 30), vx: 0, vy: -60, vz: 0, life: 0.3, max: 0.3, color: '#fff36b', float: true });
    } else if (!l.done) {
      l.done = true;
      game.bolts.push({ owner: SKY, t: 0, x: l.x, z: l.z, done: true });
      game.shake = Math.max(game.shake, 0.45);
      sparks(l.x, FLOOR - 10, '#fff36b', 24, l.z);
      Sound.special('orbital', 'elektrisk');
      for (const f of allFighters()) {
        if (Math.abs(f.x - l.x) < 55 && Math.abs(f.z - l.z) < 45) hurt(f, 12, Math.sign(f.x - l.x) || 1, 260, SKY);
      }
    }
  }
  game.lightning = (game.lightning || []).filter((l) => l.t < 1.4);
}

// ---------- Drönaren ----------
// Flyger bredvid din robot i matcher mot AI (inte i minispelen). Se Shared.DRONES.
function setupDrone() {
  const id = game.acct.drone;
  const p = game.player;
  game.drone = id && !game.mini ? { id, x: p.x - 40, y: p.y - p.h - 30, z: p.z, t: 0, cd: 2 } : null;
  if (id === 'skold' && game.drone) p.droneShield = true;
}
// ---------- Husdjursrobotar ----------
// Hunden och katten springer på marken fram till motståndaren och biter/klöser. Drakungen
// flyger bredvid dig och sprutar eldklot. Se Shared.PETS.
const PET_STATS = {
  hund: { speed: 300, dmg: 5, cd: 2.2, reach: 46 },
  katt: { speed: 380, dmg: 3, cd: 1.2, reach: 40 },
  drakunge: { speed: 260, dmg: 6, cd: 3, fly: true },
  pingvin: { speed: 280, dmg: 4, cd: 1.6, reach: 42, freeze: true },
  uggla: { speed: 300, dmg: 4, cd: 2, fly: true },
};
function setupPet() {
  const id = game.acct.pet;
  const p = game.player;
  const ps = Shared.PET_STAGES[Shared.petStage((game.acct.petXp || {})[id])];
  game.pet = id && PET_STATS[id] && !game.mini ? { id, x: p.x - 50, y: FLOOR, z: p.z + 40, t: 0, cd: 2, facing: 1, moving: false, mul: ps.mul, scale: ps.scale } : null;
}
function updatePet(dt) {
  const pet = game.pet;
  if (!pet) return;
  const st = PET_STATS[pet.id];
  const p = game.player;
  pet.t += dt;
  pet.cd -= dt;
  const e = p.dead ? null : nearestEnemy(p);
  let tx;
  let tz;
  if (st.fly || !e) {
    tx = p.x - p.facing * 55;
    tz = p.z + 45;
  } else {
    const side = Math.sign(p.x - e.x) || -1;
    tx = e.x + side * (e.w / 2 + 14);
    tz = e.z + 20;
  }
  const dx = tx - pet.x;
  const dz = tz - pet.z;
  const dist = Math.hypot(dx, dz);
  pet.moving = dist > 8;
  if (pet.moving) {
    const step = Math.min(dist, st.speed * dt);
    pet.x += (dx / dist) * step;
    pet.z += (dz / dist) * step;
    if (Math.abs(dx) > 4) pet.facing = Math.sign(dx);
  }
  pet.y = st.fly ? FLOOR - 95 + Math.sin(pet.t * 4) * 8 : FLOOR;
  pet.superCd = (pet.superCd == null ? PET_SUPER_CD : pet.superCd) - dt;
  if (e && pet.superCd <= 0) { petSuper(pet, st, e, p); return; }
  if (!e || pet.cd > 0) return;
  if (st.fly) {
    pet.cd = st.cd;
    const dir = Math.sign(e.x - pet.x) || 1;
    pet.facing = dir;
    const dxe = Math.max(60, Math.abs(e.x - pet.x));
    game.projectiles.push({ owner: p, x: pet.x + dir * 20, y: pet.y, z: pet.z, vx: dir * 700, vz: clamp((e.z - pet.z) * 700 / dxe, -400, 400),
      vy: clamp(((e.y - e.h * 0.5) - pet.y) * 700 / dxe, -400, 400), dmg: st.dmg * (pet.mul || 1), r: 10 * (pet.scale || 1), color: '#ff6b3d', knock: 120 });
    sparks(pet.x + dir * 20, pet.y, '#ff6b3d', 6, pet.z);
  } else if (Math.abs(e.x - pet.x) < e.w / 2 + st.reach && Math.abs(e.z - pet.z) < 50 && e.y > FLOOR - 80) {
    pet.cd = st.cd;
    pet.facing = Math.sign(e.x - pet.x) || 1;
    pet.bite = 0.2;
    if (hurt(e, st.dmg * (pet.mul || 1), pet.facing, 120, p)) {
      sparks(e.x, e.y - 20, st.freeze ? '#bfe8ff' : '#ffffff', 8, e.z);
      if (st.freeze) e.frozenT = Math.max(e.frozenT || 0, 0.5); // pingvinen fryser lite
    }
  }
}

function nearestEnemy(f) {
  const enemies = (game.team ? teamB() : [game.ai]).filter((e) => e && !e.dead);
  enemies.sort((a, b) => Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z));
  return enemies[0] || null;
}
function updateDrone(dt) {
  const d = game.drone;
  if (!d) return;
  const p = game.player;
  d.t += dt;
  // Snett framför och ovanför roboten, så att den syns även med robotens ögon (V).
  const tx = p.x + p.facing * 70;
  const ty = p.y - p.h * 0.95 + Math.sin(d.t * 4) * 6;
  const tz = p.z + 42;
  const k = Math.min(1, dt * 6);
  d.x += (tx - d.x) * k;
  d.y += (ty - d.y) * k;
  d.z += (tz - d.z) * k;
  if (p.dead) return;
  if (d.id === 'skold') {
    if (p.droneShield) return;
    d.cd -= dt;
    if (d.cd <= 0) { d.cd = 10; p.droneShield = true; sparks(d.x, d.y, '#3ee8ff', 10, d.z); }
    return;
  }
  d.cd -= dt;
  if (d.cd > 0) return;
  if (d.id === 'skytt') {
    const e = nearestEnemy(p);
    if (!e) return;
    d.cd = 3;
    const dir = Math.sign(e.x - d.x) || 1;
    game.projectiles.push({ owner: p, x: d.x, y: e.y - e.h * 0.6, z: e.z, vx: dir * 760, dmg: 4, r: 6, color: '#ffd93d' });
    Sound.special('projectile');
  } else if (d.id === 'lakare') {
    d.cd = 4;
    if (p.hp < p.maxHp) {
      p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.04);
      sparks(p.x, p.y - p.h * 0.6, '#3ddc84', 10, p.z);
    }
  }
}

// ---------- Överlevnad ----------
// Vågor av robotar: fler och starkare för varje våg (högst fem åt gången). Mellan vågorna får man
// tillbaka en del liv och full energi. Matchen tar slut när man själv ligger ner.
function survivalPool(wave) {
  const maxRank = Math.min(4, Math.floor((wave - 1) / 3));
  return ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !r.holiday && !r.mimic && r.id !== 'wildcard' && r.rarity !== 'super' && RARITY[r.rarity].rank <= maxRank);
}
function spawnWave() {
  const sv = game.survival;
  const n = Math.min(5, 1 + Math.floor((sv.wave - 1) / 2));
  const pool = survivalPool(sv.wave);
  const hpMul = 1 + (sv.wave - 1) * 0.06;
  const defs = [];
  for (let i = 0; i < n; i++) {
    const def = pool[Math.floor(Math.random() * pool.length)];
    defs.push({ ...def, hp: Math.round(def.hp * hpMul) });
  }
  game.ai = new Fighter(defs[0], W * 0.85, -1);
  game.ai.side = 'B';
  game.brain = makeBrain(skillForLevel(Math.min(SKILL_MAX_LEVEL, sv.wave)));
  game.foes = makeTeamSide(defs.slice(1), W * 0.9, -1, 'B');
  game.superBanner = { name: `🌊 VÅG ${sv.wave}!`, t: 1.6, mine: true };
  hud.nameAi.textContent = `🌊 ÖVERLEVNAD · VÅG ${sv.wave} · ${n === 1 ? 'en robot' : `${n} robotar`}`;
}
function nextWave() {
  const sv = game.survival;
  sv.wave += 1;
  const p = game.player;
  p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.3);
  p.energy = MAX_ENERGY;
  sparks(p.x, p.y - p.h * 0.6, '#3ddc84', 16, p.z);
  Sound.quest();
  spawnWave();
}

// ---------- Bossrush ----------
// Alla mystiska bossar efter varandra (Shared.BOSSRUSH). Livet kommer inte tillbaka emellan,
// bara energin. Varje boss är lite svårare än den förra.
function rushTier(i) {
  const t = i / (Shared.BOSSRUSH.length - 1);
  return { skill: t < 0.5 ? BOSS_TIERS.easy.skill : t < 0.9 ? BOSS_TIERS.medium.skill : BOSS_TIERS.hard.skill, enrageMax: 1.4 + t, enrageSeconds: 60, hpMul: 0.8 + 0.3 * t };
}
function spawnRushBoss() {
  const br = game.bossrush;
  const base = robotById[Shared.BOSSRUSH[br.i]];
  game.bossTier = rushTier(br.i);
  const def = { ...base, hp: Math.round(base.hp * game.bossTier.hpMul) };
  game.ai = new Fighter(def, W * 0.8, -1);
  game.brain = makeBrain(game.bossTier.skill);
  game.bossTime = 0;
  hud.nameAi.textContent = `💀 BOSSRUSH ${br.i + 1}/${Shared.BOSSRUSH.length} · ${def.name}`;
  setHudType(hud.typeAi, game.ai.def);
  game.superBanner = { name: `💀 BOSS ${br.i + 1} AV ${Shared.BOSSRUSH.length}: ${def.name.toUpperCase()}!`, t: 1.8, mine: false };
}
function nextRushBoss() {
  game.bossrush.i += 1;
  const p = game.player;
  p.energy = MAX_ENERGY;
  sparks(p.x, p.y - p.h * 0.6, '#ffd93d', 16, p.z);
  Sound.quest();
  spawnRushBoss();
}
function showBossrush() {
  game.phase = 'bossrush';
  const best = game.acct.rushBest || 0;
  byId('bossrush-list').textContent = Shared.BOSSRUSH.map((id, i) => `${i + 1}. ${robotById[id].name}`).join('  ·  ');
  byId('bossrush-status').textContent = `🏅 Ditt rekord: ${best} av ${Shared.BOSSRUSH.length} bossar · ${Shared.BOSSRUSH_COINS} 🪙 per boss · alla: ${Shared.BOSSRUSH_TOP_COINS} 🪙 + ${Shared.BOSSRUSH_TOP_BOXES} lådor${game.acct.rushBeaten ? '' : ' + en legendarisk robot första gången'}!`;
  showScreen('bossrush');
}

// ---------- Minispel ----------
// Sumo: en rund ring. Den som hamnar utanför kanten (på marken) ramlar ner och förlorar. Träffar
// gör ingen skada men knuffar längre och längre (se hurt()).
const SUMO_RING = { x: W / 2, rx: 300, rz: 175 };
const SUMO_ARENA = {
  id: 'sumo', name: 'Sumoringen', hint: 'Putta ner motståndaren från ringen!',
  gravityMul: 1, speedMul: 1, dmgMul: 1, sky: '#1d0f22', ground: '#0d0610', line: '#ff8ac0', ring: SUMO_RING,
};
// Fotbollen och Fånga flaggan spelas på en större bana (MINI_W bred), tre mot tre: du och två
// robotkompisar mot tre motståndare. Den som dör kommer tillbaka efter några sekunder vid sin
// egen ände (se updateRespawns). I varje lag (utom du) är den första AI:n "löparen" som går på
// bollen/flaggan, de andra slåss mot närmaste fiende. Sumo är som förut: en mot en, ingen återkomst.
const MINI_W = 1500;
const MINI_TEAM = 3;
const RESPAWN_T = 3;
const AW = () => (game.mini && game.arena && game.arena.width) || W; // banans bredd
const miniTeams = () => game.mini === 'soccer' || game.mini === 'flag';
const sideDir = (f) => (f.side === 'B' ? -1 : 1); // åt vilket håll laget anfaller
const spawnX = (side) => (side === 'B' ? MINI_W * 0.85 : MINI_W * 0.15);
function setupMiniTeams() {
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !r.holiday && r.rarity !== 'divine' && r.rarity !== 'super' && r.id !== 'wildcard' && !r.mimic);
  const pick = () => pool[Math.floor(Math.random() * pool.length)];
  game.player.side = 'A';
  game.ai.side = 'B';
  game.player.x = spawnX('A');
  game.ai.x = spawnX('B');
  game.player.z = 0;
  game.ai.z = 0;
  game.allies = makeTeamSide(Array.from({ length: MINI_TEAM - 1 }, pick), spawnX('A'), 1, 'A');
  game.foes = makeTeamSide(Array.from({ length: MINI_TEAM - 1 }, pick), spawnX('B'), -1, 'B');
  game.allies[0].runner = true;
  game.runnerB = true; // game.ai är lag B:s löpare
}
function miniFighters() { return [game.player, game.ai, ...game.allies.map((a) => a.f), ...game.foes.map((x) => x.f)]; }
function brainOf(f) {
  if (f === game.ai) return game.brain;
  const m = [...game.allies, ...game.foes].find((x) => x.f === f);
  return m ? m.brain : game.brain;
}
const isRunner = (f) => f === game.ai || (game.allies[0] && game.allies[0].f === f);
// Döda robotar kommer tillbaka efter RESPAWN_T sekunder vid sin egen ände, med fullt liv.
function updateRespawns(dt) {
  for (const f of miniFighters()) {
    if (!f.dead) { f.respawnT = 0; continue; }
    if (!f.respawnT) {
      f.respawnT = RESPAWN_T;
      if (f === game.player) game.superBanner = { name: `💀 Du kommer tillbaka om ${RESPAWN_T} sekunder...`, t: 1.6, mine: false };
      continue;
    }
    f.respawnT -= dt;
    if (f.respawnT > 0) continue;
    f.respawnT = 0;
    f.dead = false;
    f.hp = f.maxHp;
    f.x = spawnX(f.side);
    f.z = rand(-60, 60);
    f.y = FLOOR;
    f.vy = 0;
    f.kx = 0;
    f.act = null;
    f.hurt = 0;
    f.burnT = 0;
    f.invuln = 1.5;
    f.shieldT = 1.5;
    sparks(f.x, f.y - f.h / 2, f.side === 'A' ? '#35d0ff' : '#ff4d4d', 24, f.z);
    if (f === game.player) game.superBanner = { name: '✨ DU ÄR TILLBAKA!', t: 1.2, mine: true };
  }
}
// Ett steg för alla sex robotarna i fotboll och Fånga flaggan.
function stepMiniTeams(dt, fighting) {
  if (fighting) chooseTeamTargets(dt);
  const soccer = game.mini === 'soccer';
  if (soccer) syncBallF();
  const { player } = game;
  // Du slår bollen om den är närmare än närmaste fiende.
  let pTarget = player.target || game.ai;
  if (soccer && Math.hypot(game.ball.x - player.x, game.ball.z - player.z) < Math.hypot(pTarget.x - player.x, pTarget.z - player.z) + 40) pTarget = game.ballF;
  player.step(dt, fighting ? playerInput() : IDLE, pTarget, fighting);
  for (const f of miniFighters()) {
    if (f === player) continue;
    const runner = isRunner(f);
    const enemy = f.target || (f.side === 'A' ? game.ai : player);
    let input = IDLE;
    if (fighting) input = soccer ? (runner ? soccerInput(f, dt) : aiInput(f, enemy, brainOf(f), dt)) : flagInput(f, enemy, dt);
    f.step(dt, input, soccer && runner ? game.ballF : enemy, fighting);
  }
  const all = miniFighters();
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) separate(all[i], all[j]);
  if (fighting) updateRespawns(dt);
}

// Robotfotboll: mål i varsin ände (mellan stolparna). Ditt lag anfaller åt höger. Först till 3 mål.
const GOAL_Z = 110;
const GOAL_X = [40, MINI_W - 40];
const BALL_R = 16;
const SOCCER_TOP = 3;
const SOCCER_ARENA = {
  id: 'soccer', name: 'Robotstadion', hint: 'Slå in bollen i målet till höger! Tre mot tre, först till 3 mål.', width: MINI_W,
  gravityMul: 1, speedMul: 1, dmgMul: 1, sky: '#0b1f14', ground: '#06140b', line: '#7fd94a',
  obstacles: [
    { x: GOAL_X[0], z: -GOAL_Z - 8, w: 14, d: 14, h: 110, kind: 'pillar' },
    { x: GOAL_X[0], z: GOAL_Z + 8, w: 14, d: 14, h: 110, kind: 'pillar' },
    { x: GOAL_X[1], z: -GOAL_Z - 8, w: 14, d: 14, h: 110, kind: 'pillar' },
    { x: GOAL_X[1], z: GOAL_Z + 8, w: 14, d: 14, h: 110, kind: 'pillar' },
  ],
};
function updateSumo() {
  for (const f of [game.player, game.ai]) {
    if (f.dead || !f.onGround) continue;
    const out = ((f.x - SUMO_RING.x) / SUMO_RING.rx) ** 2 + (f.z / SUMO_RING.rz) ** 2 > 1;
    if (!out) continue;
    f.hp = 0;
    f.dead = true;
    sparks(f.x, f.y - 20, '#ff8ac0', 26, f.z);
    game.shake = 0.5;
    game.superBanner = { name: f === game.player ? 'Du ramlade ner!' : 'NER FRÅN RINGEN!', t: 1.6, mine: f !== game.player };
    Sound.ko();
  }
}

// Fånga flaggan: ditt lags (blå) flagga står till vänster, motståndarnas (röda) till höger. Ta den
// röda och spring hem till din bas med den. Blir man träffad FLAG_HITS gånger tappar man flaggan där man står: en
// lagkamrat kan plocka upp den och springa vidare, och rör försvararna den åker den hem (annars
// efter FLAG_RETURN sekunder). Först till 3 — eller flest poäng när klockan (FLAG_SECONDS) är slut.
const FLAG_BASE = [90, MINI_W - 90];
const FLAG_TOP = 3;
const FLAG_SECONDS = 150;
const FLAG_RETURN = 8;
const FLAG_ARENA = {
  id: 'flag', name: 'Flaggfältet', hint: 'Ta den röda flaggan och spring hem till vänster med den! Tre mot tre, först till 3 — eller flest poäng när tiden är slut.', width: MINI_W,
  gravityMul: 1, speedMul: 1, dmgMul: 1, sky: '#14102a', ground: '#0a0816', line: '#ffd93d',
  obstacles: [
    { x: MINI_W * 0.35, z: -90, w: 50, d: 50, h: 55, kind: 'crate' },
    { x: MINI_W * 0.5, z: 110, w: 28, d: 140, h: 120, kind: 'wall' },
    { x: MINI_W * 0.5, z: -130, w: 46, d: 46, h: 200, kind: 'pillar' },
    { x: MINI_W * 0.65, z: 90, w: 50, d: 50, h: 55, kind: 'crate' },
  ],
};
function setupFlag() {
  game.score = [0, 0];
  game.flagT = FLAG_SECONDS;
  game.flags = [
    { side: 'A', base: FLAG_BASE[0], x: FLAG_BASE[0], z: 0, y: FLOOR, carrier: null, color: '#35d0ff' },
    { side: 'B', base: FLAG_BASE[1], x: FLAG_BASE[1], z: 0, y: FLOOR, carrier: null, color: '#ff4d4d' },
  ];
  flagHud();
}
function flagHud() {
  const t = Math.max(0, Math.ceil(game.flagT));
  const clock = `⏱ ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  hud.namePlayer.textContent = `DITT LAG · 🚩 ${game.score[0]} · ${clock}`;
  hud.nameAi.textContent = `🚩 ${game.score[1]} · MOTSTÅNDARNA`;
}
function flagHome(fl) {
  fl.carrier = null;
  fl.dropT = 0;
  fl.x = fl.base;
  fl.z = 0;
  fl.y = FLOOR;
}
// Den som bär en flagga tål FLAG_HITS träffar innan den tappar den.
const FLAG_HITS = 3;
function hitFlagCarrier(f) {
  if (!(game.flags || []).some((fl) => fl.carrier === f)) return;
  f.flagHits = (f.flagHits || 0) + 1;
  if (f.flagHits >= FLAG_HITS) dropFlag(f);
  else if (f === game.player) game.superBanner = { name: `🚩 Akta! ${FLAG_HITS - f.flagHits} ${FLAG_HITS - f.flagHits === 1 ? 'träff' : 'träffar'} till så tappar du flaggan`, t: 1, mine: false };
}
function dropFlag(f) {
  for (const fl of game.flags || []) {
    if (fl.carrier !== f) continue;
    // Flaggan blir liggande där bäraren tappade den.
    fl.carrier = null;
    fl.x = Math.max(40, Math.min(MINI_W - 40, f.x));
    fl.z = f.z;
    fl.y = FLOOR;
    fl.dropT = FLAG_RETURN;
    fl.grabCd = 0.6; // så att samma robot inte plockar upp den direkt igen
    sparks(f.x, f.y - f.h, fl.color, 16, f.z);
    if (f === game.player) game.superBanner = { name: 'Du tappade flaggan!', t: 1.2, mine: false };
    else if (f.side === 'B') game.superBanner = { name: '🚩 Motståndarna tappade din flagga!', t: 1.2, mine: true };
  }
}
function updateFlag(dt) {
  const before = Math.ceil(game.flagT);
  game.flagT -= dt;
  const left = Math.ceil(game.flagT);
  if (left !== before) {
    flagHud();
    if (left === 30 || left === 10) game.superBanner = { name: `⏱ ${left} sekunder kvar!`, t: 1.4, mine: true };
  }
  if (game.flagT <= 0 && !game.miniOver) {
    const [a, b] = game.score;
    game.miniOver = a > b ? 'A' : b > a ? 'B' : 'tie';
    game.superBanner = { name: a === b ? `⏱ Tiden är slut — oavgjort ${a}–${b}!` : `⏱ Tiden är slut! ${a}–${b}`, t: 2, mine: a > b };
    return;
  }
  for (const fl of game.flags) {
    if (fl.carrier) {
      const c = fl.carrier;
      if (c.dead) { dropFlag(c); continue; }
      fl.x = c.x - c.facing * 18;
      fl.z = c.z;
      fl.y = c.y - c.h * 0.4;
      const home = c.side === 'A' ? FLAG_BASE[0] : FLAG_BASE[1];
      if (Math.abs(c.x - home) < 60 && Math.abs(c.z) < 80) flagScore(c.side === 'A' ? 0 : 1, fl, c);
      continue;
    }
    const touching = (f) => !f.dead && Math.abs(f.x - fl.x) < f.w / 2 + 22 && Math.abs(f.z - fl.z) < f.d / 2 + 22;
    if (fl.dropT > 0) {
      // En tappad flagga: försvararna skickar hem den genom att röra den, annars åker den hem av sig själv.
      fl.dropT -= dt;
      fl.grabCd = Math.max(0, (fl.grabCd || 0) - dt);
      const saver = miniFighters().find((f) => f.side === fl.side && touching(f));
      if (saver || fl.dropT <= 0) {
        flagHome(fl);
        if (saver) game.superBanner = { name: fl.side === 'A' ? '🚩 Er flagga är räddad!' : '🚩 Motståndarna räddade sin flagga!', t: 1.2, mine: fl.side === 'A' };
        continue;
      }
      if (fl.grabCd > 0) continue;
    }
    const thief = miniFighters().find((f) => f.side !== fl.side && touching(f));
    if (!thief) continue;
    fl.dropT = 0;
    thief.flagHits = 0;
    fl.carrier = thief;
    game.superBanner = {
      name: thief === game.player ? '🚩 Du har flaggan — spring hem!' : thief.side === 'A' ? `🚩 ${thief.def.name} har flaggan!` : '🚩 Motståndarna tog er flagga!',
      t: 1.2, mine: thief.side === 'A',
    };
    if (thief === game.player) Sound.quest();
  }
}
function flagScore(who, fl, carrier) {
  game.score[who] += 1;
  flagHome(fl);
  const [a, c] = game.score;
  flagHud();
  game.shake = 0.5;
  game.superBanner = { name: who === 0 ? `🚩 POÄNG${carrier === game.player ? '' : ` (${carrier.def.name})`}! ${a}–${c}` : `Motståndarna tog poäng. ${a}–${c}`, t: 1.6, mine: who === 0 };
  if (who === 0) Sound.fanfare(false); else Sound.lose();
  if (game.score[who] >= FLAG_TOP) game.miniOver = who === 0 ? 'A' : 'B';
}
// AI:n i Fånga flaggan: löparen springer mot fiendens flagga (och hem med den), de andra
// slåss — men har en fiende ens egen flagga jagar alla den.
function flagInput(f, enemy, dt) {
  const brain = brainOf(f);
  const mine = game.flags.find((fl) => fl.side === f.side);
  const theirs = game.flags.find((fl) => fl.side !== f.side);
  if (mine.carrier) f.target = mine.carrier; // jaga den som har vår flagga
  // En tappad flagga: närmaste i laget springer dit (vår egen för att rädda den, deras för att ta den).
  const loose = [mine, theirs].find((fl) => !fl.carrier && fl.dropT > 0);
  if (loose && !theirs.carrier) {
    const team = miniFighters().filter((x) => x.side === f.side && !x.dead && x !== game.player);
    const closest = team.sort((p, q) => Math.abs(p.x - loose.x) - Math.abs(q.x - loose.x))[0];
    if (closest === f) {
      const input = aiInput(f, enemy, brain, dt);
      const sp = brain.skill.speed;
      input.dir = Math.abs(loose.x - f.x) > 12 ? Math.sign(loose.x - f.x) * sp : 0;
      input.depth = Math.abs(loose.z - f.z) > 12 ? Math.sign(loose.z - f.z) * sp : 0;
      return input;
    }
  }
  const input = aiInput(f, f.target || enemy, brain, dt);
  if (!isRunner(f) && theirs.carrier !== f) return input;
  const home = f.side === 'A' ? FLAG_BASE[0] : FLAG_BASE[1];
  const tx = theirs.carrier === f ? home : theirs.x;
  const tz = theirs.carrier === f ? 0 : theirs.z;
  const sp = brain.skill.speed;
  input.dir = Math.abs(tx - f.x) > 12 ? Math.sign(tx - f.x) * sp : 0;
  input.depth = Math.abs(tz - f.z) > 12 ? Math.sign(tz - f.z) * sp : 0;
  return input;
}

function setupSoccer() {
  game.score = [0, 0];
  game.ball = { x: MINI_W / 2, y: FLOOR - BALL_R, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 };
  // En osynlig "robot" som följer bollen: den är vad robotarna siktar och slår på (se updateSoccer).
  game.ballF = new Fighter({ ...DUMMY, id: 'ball', name: 'Bollen', scale: 0.35, hp: 1e9 }, MINI_W / 2, 1);
  game.ballF.side = 'ball';
  hud.namePlayer.textContent = 'DITT LAG · ⚽ 0';
  hud.nameAi.textContent = '⚽ 0 · MOTSTÅNDARNA';
}
function syncBallF() {
  const b = game.ball;
  const bf = game.ballF;
  bf.x = b.x;
  bf.z = b.z;
  bf.y = b.y + BALL_R;
  bf.kx = 0;
  bf.invuln = 0;
  bf.dead = false;
  bf.hp = bf.maxHp;
}
// Löparen springer till platsen bakom bollen (sett från det mål laget försvarar) och slår den
// mot motståndarnas mål.
function soccerInput(f, dt) {
  const b = game.ball;
  const dir = sideDir(f);
  f.soccerT = (f.soccerT || 0) - dt;
  const wrongSide = dir > 0 ? f.x > b.x + 10 : f.x < b.x - 10;
  const tx = wrongSide ? b.x - dir * 70 : b.x - dir * 34;
  const tz = wrongSide ? b.z + (f.z > b.z ? 70 : -70) : b.z;
  const sp = brainOf(f).skill.speed * 0.9;
  const mx = Math.abs(tx - f.x) > 10 ? Math.sign(tx - f.x) * sp : 0;
  const depth = Math.abs(tz - f.z) > 10 ? Math.sign(tz - f.z) * sp : 0;
  const near = !wrongSide && Math.abs(b.x - f.x) < f.w / 2 + 46 && Math.abs(b.z - f.z) < 26;
  const attack = near && f.soccerT <= 0;
  if (attack) f.soccerT = rand(0.35, 0.8);
  return { dir: mx, depth, jump: false, attack, special: false, block: false, super: false };
}
function updateSoccer(dt) {
  const b = game.ball;
  const bf = game.ballF;
  // Ett slag som träffade bollen (hurt() gav den en knuff): en hård spark.
  if (bf.kx) {
    const dir = Math.sign(bf.kx);
    const kicker = miniFighters().filter((f) => !f.dead).sort((p, q) => Math.hypot(p.x - b.x, p.z - b.z) - Math.hypot(q.x - b.x, q.z - b.z))[0];
    b.vx = dir * 780;
    b.vz = clamp((b.z - (kicker ? kicker.z : 0)) * 5, -260, 260);
    b.vy = -360;
  }
  b.vy += 1400 * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
  b.spin += b.vx * dt * 0.05;
  if (b.y > FLOOR - BALL_R) {
    b.y = FLOOR - BALL_R;
    b.vy = Math.abs(b.vy) > 120 ? -b.vy * 0.45 : 0;
  }
  if (b.y >= FLOOR - BALL_R - 1) { b.vx *= 1 - 1.1 * dt; b.vz *= 1 - 1.1 * dt; }
  if (Math.abs(b.z) > DEPTH - BALL_R) { b.z = Math.sign(b.z) * (DEPTH - BALL_R); b.vz *= -0.8; }
  // Robotarna knuffar bollen när de springer in i den.
  for (const f of miniFighters()) {
    if (f.dead) continue;
    const dx = b.x - f.x;
    const dz = b.z - f.z;
    const dist = Math.hypot(dx, dz) || 1;
    const minD = f.w / 2 + BALL_R;
    if (dist < minD && b.y > f.y - f.h) {
      b.x = f.x + (dx / dist) * minD;
      b.z = f.z + (dz / dist) * minD;
      const sp = Math.max(Math.hypot(b.vx, b.vz), 260);
      b.vx = (dx / dist) * sp;
      b.vz = (dz / dist) * sp;
    }
  }
  // Mål, eller studs mot kortsidan.
  for (const side of [0, 1]) {
    const gx = GOAL_X[side];
    const past = side === 0 ? b.x < gx : b.x > gx;
    if (!past) continue;
    if (Math.abs(b.z) < GOAL_Z) { goal(side === 1 ? 0 : 1); return; }
    b.x = gx;
    b.vx *= -0.8;
  }
  syncBallF();
}
function goal(who) {
  game.score[who] += 1;
  const [a, c] = game.score;
  hud.namePlayer.textContent = `DITT LAG · ⚽ ${a}`;
  hud.nameAi.textContent = `⚽ ${c} · MOTSTÅNDARNA`;
  sparks(game.ball.x, game.ball.y, who === 0 ? '#3ddc84' : '#ff4d4d', 40, game.ball.z);
  game.shake = 0.5;
  game.superBanner = { name: who === 0 ? `⚽ MÅÅÅL! ${a}–${c}` : `Motståndarna gjorde mål. ${a}–${c}`, t: 1.6, mine: who === 0 };
  if (who === 0) Sound.fanfare(false); else Sound.lose();
  if (game.score[who] >= SOCCER_TOP) { game.miniOver = who === 0 ? 'A' : 'B'; return; }
  Object.assign(game.ball, { x: MINI_W / 2, y: FLOOR - BALL_R - 120, z: 0, vx: 0, vy: 0, vz: 0 });
  for (const f of miniFighters()) { f.x = spawnX(f.side) + sideDir(f) * MINI_W * 0.15; f.kx = 0; }
  syncBallF();
}

function showSurvival() {
  game.phase = 'survival';
  const best = game.acct.survivalBest || 0;
  byId('survival-status').textContent = `🏅 Ditt rekord: ${best} ${best === 1 ? 'våg' : 'vågor'} · ${Shared.SURVIVAL_COINS} 🪙 per våg och en låda var ${Shared.SURVIVAL_BOX_EVERY}:e våg`;
  showScreen('survival');
}
function showMinigames() {
  game.phase = 'minigames';
  const list = byId('minigame-list');
  list.replaceChildren();
  for (const m of Shared.MINIGAMES) {
    list.append(worldButton(`${m.icon} ${m.name} — ${m.desc} (+${Shared.MINIGAME_COINS} 🪙)`, () => startMatch('mini', m.id)));
  }
  showScreen('minigames');
}

// ---------- Banbyggaren ----------
// En egen bana byggs på ett rutnät (EDIT_COLS × EDIT_ROWS) och sparas som en kort kod, som
// kompisar kan skriva in för att spela samma bana. Koden: tre inställningar och sedan tre tecken
// per sak (sort, kolumn, rad). Bara banan är egen — matchen är en vanlig match mot AI.
const EDIT_COLS = 12;
const EDIT_ROWS = 5;
const EDIT_MAX = 24;
const EDIT_KINDS = {
  c: { name: 'Låda', icon: '📦', color: '#c9a36b' },
  p: { name: 'Pelare', icon: '🗿', color: '#8a7a9e' },
  w: { name: 'Mur', icon: '🧱', color: '#6aa87a' },
  l: { name: 'Lava', icon: '🔥', color: '#ff5a1a' },
  s: { name: 'Studsmatta', icon: '🟢', color: '#3ddc84' },
  x: { name: 'Sågklinga', icon: '⚙', color: '#d0d0d0' },
};
const cellX = (col) => 150 + col * ((W - 300) / (EDIT_COLS - 1));
const cellZ = (row) => -180 + row * (360 / (EDIT_ROWS - 1));
function arenaFromCode(code) {
  const m = /^([0-2])([01])([0-2])-((?:[cpwlsx][0-9ab][0-4]){0,24})$/.exec(String(code || '').trim().toLowerCase());
  if (!m) return null;
  const [, g, e, sp, items] = m;
  const arena = {
    id: `custom-${code.trim().toLowerCase()}`, name: 'Egen bana', hint: 'Byggd i Banbyggaren',
    gravityMul: [1, 0.6, 0.38][g], speedMul: [1, 1.3, 0.8][sp], dmgMul: 1, infiniteEnergy: e === '1',
    sky: '#14102a', ground: '#0a0816', line: '#ffb347', obstacles: [], traps: [],
  };
  for (let i = 0; i < items.length; i += 3) {
    const k = items[i];
    const x = cellX(parseInt(items[i + 1], 12));
    const z = cellZ(Number(items[i + 2]));
    if (k === 'c') arena.obstacles.push({ x, z, w: 50, d: 50, h: 55, kind: 'crate' });
    else if (k === 'p') arena.obstacles.push({ x, z, w: 44, d: 44, h: 210, kind: 'pillar' });
    else if (k === 'w') arena.obstacles.push({ x, z, w: 26, d: 90, h: 120, kind: 'wall' });
    else if (k === 'l') arena.traps.push({ kind: 'lava', x, z, r: 42 });
    else if (k === 's') arena.traps.push({ kind: 'spring', x, z, r: 30 });
    else if (k === 'x') arena.traps.push({ kind: 'saw', x, z, range: 120, speed: 1.2, phase: i });
  }
  return arena;
}
const editor = { items: [], tool: 'c', g: 0, e: 0, sp: 0 };
function editorCode() {
  return `${editor.g}${editor.e}${editor.sp}-${editor.items.map((it) => `${it.k}${it.col.toString(12)}${it.row}`).join('')}`;
}
function loadEditorCode(code) {
  const m = /^([0-2])([01])([0-2])-((?:[cpwlsx][0-9ab][0-4]){0,24})$/.exec(String(code || '').trim().toLowerCase());
  if (!m) return false;
  editor.g = Number(m[1]); editor.e = Number(m[2]); editor.sp = Number(m[3]);
  editor.items = [];
  for (let i = 0; i < m[4].length; i += 3) editor.items.push({ k: m[4][i], col: parseInt(m[4][i + 1], 12), row: Number(m[4][i + 2]) });
  return true;
}
function showEditor() {
  game.phase = 'editor';
  try { if (!editor.loaded) { editor.loaded = true; loadEditorCode(localStorage.getItem('robotbattle-bana')); } } catch (e) { /* ingen lagring */ }
  const tools = byId('editor-tools');
  tools.replaceChildren();
  for (const [k, def] of [...Object.entries(EDIT_KINDS), ['-', { name: 'Sudd', icon: '🧽' }]]) {
    const b = el('button', `secondary${editor.tool === k ? ' on' : ''}`, `${def.icon} ${def.name}`);
    b.type = 'button';
    b.addEventListener('click', () => { editor.tool = k; showEditor(); });
    tools.append(b);
  }
  const opts = byId('editor-opts');
  opts.replaceChildren();
  for (const [key, labels] of [['g', ['🌍 Vanlig tyngdkraft', '🌙 Låg tyngdkraft', '🚀 Rymden']], ['e', ['🔋 Vanlig energi', '⚡ Oändlig energi']], ['sp', ['🏃 Vanlig fart', '💨 Snabbt', '🐢 Långsamt']]]) {
    const b = el('button', 'secondary', labels[editor[key]]);
    b.type = 'button';
    b.addEventListener('click', () => { editor[key] = (editor[key] + 1) % labels.length; showEditor(); });
    opts.append(b);
  }
  drawEditor();
  byId('editor-code').textContent = editorCode();
  byId('editor-count').textContent = `${editor.items.length}/${EDIT_MAX} saker`;
  try { localStorage.setItem('robotbattle-bana', editorCode()); } catch (e) { /* ingen lagring */ }
  showScreen('editor');
}
function drawEditor() {
  const cv = byId('editor-grid');
  const c = cv.getContext('2d');
  const cw = cv.width / EDIT_COLS;
  const ch = cv.height / EDIT_ROWS;
  c.fillStyle = '#0a0816';
  c.fillRect(0, 0, cv.width, cv.height);
  c.strokeStyle = '#3a2f66';
  for (let i = 0; i <= EDIT_COLS; i++) { c.beginPath(); c.moveTo(i * cw, 0); c.lineTo(i * cw, cv.height); c.stroke(); }
  for (let j = 0; j <= EDIT_ROWS; j++) { c.beginPath(); c.moveTo(0, j * ch); c.lineTo(cv.width, j * ch); c.stroke(); }
  c.font = `${Math.floor(ch * 0.55)}px sans-serif`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = 'rgba(62,232,255,0.5)';
  c.fillText('🤖', cw * 0.5, ch * 2.5);
  c.fillStyle = 'rgba(255,77,77,0.5)';
  c.fillText('🤖', cw * (EDIT_COLS - 0.5), ch * 2.5);
  for (const it of editor.items) {
    c.fillStyle = EDIT_KINDS[it.k].color;
    c.globalAlpha = 0.35;
    c.fillRect(it.col * cw + 2, it.row * ch + 2, cw - 4, ch - 4);
    c.globalAlpha = 1;
    c.fillText(EDIT_KINDS[it.k].icon, it.col * cw + cw / 2, it.row * ch + ch / 2);
  }
}
function editorClick(ev) {
  const cv = byId('editor-grid');
  const r = cv.getBoundingClientRect();
  const col = Math.floor(((ev.clientX - r.left) / r.width) * EDIT_COLS);
  const row = Math.floor(((ev.clientY - r.top) / r.height) * EDIT_ROWS);
  if (col < 0 || col >= EDIT_COLS || row < 0 || row >= EDIT_ROWS) return;
  if (col === 0 || col === EDIT_COLS - 1) return; // där robotarna börjar
  editor.items = editor.items.filter((it) => it.col !== col || it.row !== row);
  if (editor.tool !== '-' && editor.items.length < EDIT_MAX) editor.items.push({ k: editor.tool, col, row });
  showEditor();
}
function playEditor() {
  game.nextArena = arenaFromCode(editorCode());
  startMatch(undefined, undefined, true);
}

// ---------- Turneringen ----------
// Lottningen: kvartsfinalerna du–field[0], field[1]–field[3], field[2]–field[4] och
// field[5]–field[6]. Du möter field[1] i semifinalen och field[2] i finalen (se shared.js), så
// de vinner alltid sina matcher i lottningen — de andra åker ut.
const TOURNEY_QF = [['du', 0], [1, 3], [2, 4], [5, 6]];

function showTourney() {
  game.phase = 'tourneypick';
  renderTourney();
  showScreen('tourney');
}

function renderTourney() {
  const t = game.acct.tourney;
  const round = t ? t.round : 0;
  // slot: 'du', ett index i field, eller '?' för en plats som inte är avgjord än.
  const name = (slot) => (slot === 'du' ? `🤖 Du (${robotById[game.selectedId].name})` : slot === '?' ? '?' : robotById[t.field[slot]].name);
  // En ny turnering kan bara startas en gång per fem minuter (Shared.TOURNEY_EVERY_MS).
  const now = Date.now();
  const slot = Shared.tourneySlot(now);
  const waitMs = !t && game.acct.tourneyStarted === slot ? (slot + 1) * Shared.TOURNEY_EVERY_MS - now : 0;
  const waitS = Math.ceil(waitMs / 1000);
  const wait = `${Math.floor(waitS / 60)}:${String(waitS % 60).padStart(2, '0')}`;
  byId('tourney-status').textContent = t
    ? `Du är i ${Shared.TOURNEY_ROUNDS[round].toLowerCase()}en! Nästa motståndare: ${robotById[t.field[round]].name} (${RARITY[robotById[t.field[round]].rarity].label}).`
    : waitMs > 0 ? `⏳ Nästa turnering börjar om ${wait}. Det går en turnering var femte minut.`
      : 'Åtta robotar, tre matcher till pokalen. En ny lottning görs när du startar — det går en turnering var femte minut.';
  const btn = byId('btn-tourney-play');
  btn.textContent = t ? `⚔ Spela ${Shared.TOURNEY_ROUNDS[round].toLowerCase()}en` : waitMs > 0 ? `⏳ Nästa turnering om ${wait}` : '🏆 Starta en ny turnering';
  btn.disabled = waitMs > 0;
  if (waitMs > 0) setTimeout(() => { if (game.phase === 'tourneypick') renderTourney(); }, 1000); // räkna ner
  const box = byId('tourney-bracket');
  box.replaceChildren();
  if (!t) return;
  const col = (title, pairs, active) => {
    const c = el('div', `tcol${active ? ' active' : ''}`);
    c.append(el('p', 'quests-title', title));
    for (const [a, b] of pairs) {
      const m = el('div', 'tmatch');
      for (const s of [a, b]) m.append(el('div', `tslot${s === 'du' ? ' me' : ''}`, name(s)));
      c.append(m);
    }
    return c;
  };
  box.append(
    col('Kvartsfinal', TOURNEY_QF, round === 0),
    col('Semifinal', round >= 1 ? [['du', 1], [2, 5]] : [['?', '?'], ['?', '?']], round === 1),
    col('Final', round >= 2 ? [['du', 2]] : [['?', '?']], round === 2),
  );
}

// Arenan: vanlig match, insatsmatch, lagstrid och träning — en portal i staden i stället för fyra.
function showArenaPick() {
  game.phase = 'teampick';
  const stake = byId('btn-arena-stake');
  stake.disabled = !canStake();
  stake.textContent = canStake() ? '💰 Insatsmatch · sätt en robot på spel' : '💰 Insatsmatch · kräver minst 2 robotar';
  showScreen('team');
}

// Kungen byter mål med jämna mellanrum: oftast den närmaste i laget, ibland någon annan.
function chooseBossTarget(dt) {
  const boss = game.ai;
  boss.retargetT = (boss.retargetT || 0) - dt;
  const alive = [game.player, ...game.allies.map((a) => a.f)].filter((f) => !f.dead);
  if (!alive.length) return;
  if (boss.target && !boss.target.dead && boss.retargetT > 0) return;
  boss.retargetT = rand(2.5, 4.5);
  alive.sort((a, b) => Math.hypot(a.x - boss.x, a.z - boss.z) - Math.hypot(b.x - boss.x, b.z - boss.z));
  boss.target = Math.random() < 0.7 ? alive[0] : alive[Math.floor(Math.random() * alive.length)];
}

// Ju längre en bossmatch pågår, desto hårdare slår bossen — upp till 3x skada efter en minut.
function updateBossEnrage(dt) {
  if (!game.bossTier) return;
  game.bossTime += dt;
  const { enrageMax, enrageSeconds } = game.bossTier;
  game.ai.enrage = clamp(1 + (enrageMax - 1) * (game.bossTime / enrageSeconds), 1, enrageMax);
  // Fas 2: när bossen har halva livet kvar blir den arg. En chockvåg slår bort dig, energin
  // fylls, ilskan hoppar upp, den tänker snabbare och använder specialen oftare. Den lyser rött.
  const boss = game.ai;
  if (game.bossPhases && !game.titan && !boss.phase2 && boss.hp > 0 && boss.hp <= boss.maxHp * 0.5) {
    boss.phase2 = true;
    boss.energy = MAX_ENERGY;
    game.bossTime += enrageSeconds * 0.3;
    const sk = game.bossTier.skill;
    game.brain = makeBrain({
      ...sk, think: [sk.think[0] * 0.75, sk.think[1] * 0.75], special: Math.min(0.95, sk.special + 0.25), speed: sk.speed * 1.1,
    });
    for (const f of [game.player, ...(game.allies || [])]) {
      if (!f || f.dead) continue;
      const dir = Math.sign(f.x - boss.x) || 1;
      f.kx = dir * 520;
      if (f.onGround) { f.vy = -380; f.onGround = false; }
    }
    game.shake = Math.max(game.shake, 0.7);
    game.slowMo = Math.max(game.slowMo || 0, 0.6);
    game.superBanner = { name: '🔥 FAS 2 — BOSSEN BLIR ARG!', t: 2.4, mine: false };
    Sound.bossPhase();
  }
}

// Matchen mot AI:n är slut. Resultatet (låda, ev. vunnen/förlorad robot) avgörs av servern
// (eller den lokala motsvarigheten som gäst) — klienten kan inte fuska till en bättre utgång.
function endMatch() {
  // I en kungastrid vinner laget när kungen faller, även om du själv redan ligger ner. I en
  // lagstrid när hela motståndarlaget ligger ner.
  const won = game.hill ? game.hill.score >= Shared.HILL_WIN : game.miniOver ? game.miniOver === 'A' : game.team ? teamDown(teamB()) : game.allies.length ? game.ai.hp <= 0 : game.player.hp > 0;
  game.phase = 'over';
  game.slowMo = 1.2;
  game.winner = won ? game.player : game.ai;
  game.overT = won && !game.player.dead ? 3.6 : 1.6; // längre när man vann: segerdansen
  game.result = null;
  setTimeout(() => (won ? Sound.win() : Sound.lose()), 800); // efter K.O.-smällen
  const token = game.matchToken;
  const extra = {
    jumps: game.jumps || 0, noPunch: (game.punches || 0) <= 5, lowHp: game.player.hp > 0 && game.player.hp < game.player.maxHp * 0.25,
    waves: game.survival ? game.survival.wave - 1 : 0,
    rush: game.bossrush ? game.bossrush.i + (game.ai.hp <= 0 ? 1 : 0) : 0,
    hill: game.hill ? Math.floor(game.hill.score) : 0,
    hpLeft: game.player.maxHp ? Math.max(0, game.player.hp) / game.player.maxHp : 0,
    arena: game.arena && game.arena.id,
    wbDmg: game.worldboss || game.clanboss ? Math.round(game.ai.maxHp - Math.max(0, game.ai.hp)) : 0,
  };
  net.finishMatch(token, won, won && !game.hitTaken, extra)
    .then((r) => { applyAcct(r.acct); game.result = r.result; })
    .catch((e) => { game.result = { won, stake: game.stake, gained: null, lost: null, error: e.message }; });
}

// "Kämpa igen": efter en tornmatch blir det nästa (eller samma) våning, annars en vanlig match.
function fightAgain() {
  if (game.saga) {
    showSaga();
  } else if (game.champ) {
    showChamp();
  } else if (game.ufo) {
    showHub();
  } else if (game.worldFight) {
    showExploreWorld(game.worldFight);
  } else if (game.raid) {
    showFriends();
  } else if (game.moonFight) {
    showMoon();
  } else if (game.olympics) {
    showOlympics();
  } else if (game.oceanFight) {
    showOcean();
  } else if (game.cave) {
    showCave();
  } else if (game.worldboss) {
    startMatch('worldboss');
  } else if (game.clanboss) {
    showClanBoss();
  } else if (game.chain) {
    showChain();
  } else if (game.masters) {
    showMTour();
  } else if (game.hill) {
    startMatch('hill');
  } else if (game.floor) {
    startMatch('floor');
  } else if (game.freezeFight) {
    startMatch('freeze');
  } else if (game.crystal) {
    startMatch('crystal');
  } else if (game.mirror) {
    startMatch('mirror');
  } else if (game.dice) {
    startMatch('dice');
  } else if (game.castles) {
    startMatch('castle');
  } else if (game.dayNight) {
    startMatch('daynight');
  } else if (game.scrapRain) {
    startMatch('scrap');
  } else if (game.pranks) {
    startMatch('prank');
  } else if (game.bigBalls) {
    startMatch('balls');
  } else if (game.flood) {
    startMatch('flood');
  } else if (game.ghost) {
    startMatch('ghost');
  } else if (game.voteRule) {
    showVote();
  } else if (game.zombies) {
    startMatch('zombie');
  } else if (game.tornadoFight) {
    startMatch('tornado');
  } else if (game.month) {
    startMatch('month');
  } else if (game.newyear) {
    showNewYear();
  } else if (game.chaos) {
    startMatch('chaos');
  } else if (game.holiday) {
    startMatch('holiday');
  } else if (game.bossrush) {
    startMatch('bossrush');
  } else if (game.survival) {
    startMatch('survival');
  } else if (game.mini) {
    startMatch('mini', game.mini);
  } else if (game.arena && String(game.arena.id).startsWith('custom-')) {
    game.nextArena = arenaFromCode(game.arena.id.slice(7));
    startMatch(undefined, undefined, true);
  } else if (game.story) {
    if (game.result && game.result.story) showStory(); // läs nästa kapitel först
    else if ((game.acct.story || 1) <= Shared.STORY_TOP) startMatch('story');
    else showHub();
  } else if (game.master) {
    showMasters();
  } else if (game.wchallenge) {
    if (game.acct.wchallenge.won) showHub();
    else startMatch('wchallenge');
  } else if (game.event) {
    showHub(); // jättebossen står i staden — gå dit igen
  } else if (game.tourney) {
    showTourney(); // till lottningen: nästa runda, eller en ny turnering
  } else if (game.team) {
    startMatch('team', String(game.team));
  } else if (game.weekly) {
    if (weeklyFloorNow() <= Shared.WEEKLY_TOP) startMatch('weekly');
    else showTower();
  } else if (!game.tower) startMatch();
  else if (game.acct.tower <= Shared.TOWER_TOP) startMatch('tower');
  else showHub();
}

// Våningen man står på i veckans torn just nu (1 om en ny vecka har börjat).
function weeklyFloorNow() {
  const w = game.acct.weekly;
  return w && w.week === Shared.weekOf(Date.now()) ? w.floor : 1;
}

function onEnter() {
  if (game.phase === 'menu') showSelect();
  else if (game.phase === 'select') showHub();
  else if (game.phase === 'teleport') startMatch();
  else if (game.phase === 'over' && !screens.result.hidden && !game.online) fightAgain();
  else if (game.phase === 'box') {
    if (game.acct.boxes > 0) openBox();
    else showSelect();
  }
}

// ---------- Skärmar ----------
const byId = (id) => document.getElementById(id);
// Eventet som pågår just nu, eller null (kontot vet vilken dag det är, se view() i shared.js).
const holidayNow = () => (game.acct && game.acct.holiday) || null;
// Vad som faller från himlen (snö, blomblad, löv...) under eventet, eller i en snöstorm.
const EMBERS = { color: '#ff7a1a', size: 5, speed: -45 }; // glöd som stiger på Vulkanön
const fallNow = () => (game.arena && game.arena.id === 'vulkanon' ? EMBERS : game.arena && game.arena.id === 'spokslottet' ? EXPLORE_WORLDS.haunted.fall : game.arena && Object.values(EXPLORE_WORLDS).some((w) => w.arena === game.arena.id && w.fall) ? Object.values(EXPLORE_WORLDS).find((w) => w.arena === game.arena.id).fall : game.weather === 'snow' ? { color: '#ffffff', size: 6, speed: 50 } : (holidayNow() && holidayNow().fall) || null);

// Jokerroboten heter "???" tills man döper den själv — och då bara för EN:s egen samling, inte
// för en motståndares likadana robot (vars namn man inte känner till).
function displayName(def, mine) {
  return (mine && def.id === 'wildcard' && game.acct && game.acct.wildcardName) || def.name;
}

// Jokerns attack beror på namnet du gett den, om du inte beskrivit en egen attack i text (den
// vinner alltid) — den här ger tillbaka DIN egen jokers riktiga attack, färg, huvudform och
// extradetalj i stället för förvalen, för kort/detaljvy och för striden (effekternas färg ärvs
// av robotens egen färg, se sparks()-anropen i SPECIALS). Elementet (typerna) följer alltid
// vilken attack som råkar vara aktiv just nu — special.types, se WILDCARD_SPECIALS/
// customWildcardSpecial i shared.js — så byter man attack byter man automatiskt element också.
// En motståndares namnlösa joker förblir förvalet som det är.
function myDef(def) {
  const acct = game.acct;
  let out = def;
  if (def.id === 'wildcard') {
    const special = Shared.wildcardSpecialFor(acct && acct.wildcardName, acct && acct.wildcardSpecialType, acct && acct.wildcardCustomSpecial);
    const color = (acct && acct.wildcardColor) || def.color;
    const head = (acct && acct.wildcardHead) || def.head;
    const extra = (acct && acct.wildcardExtra) || def.extra;
    const types = special.types || def.types;
    out = { ...def, special, color, head, extra, types };
  }
  if (def.id === 'mimik') out = Shared.mimikDef(def, acct && acct.mimikCustom); // eget bygge, se showMimik()
  if (def.id === 'bygge') out = Shared.byggeDef(acct && acct.bygge); // robotbygget, se showBygge()
  if (def.id === 'ungen') out = Shared.babyDef(acct && acct.baby); // robotungen, se showNursery()
  // Robotens nivå (uppgraderad med dubbletter) och skin (valt i Garaget).
  const lv = acct && acct.robotLv ? acct.robotLv[def.id] || 1 : 1;
  out = Shared.levelUpDef(out, lv);
  out = Shared.evoDef(out, acct && acct.evo ? acct.evo[def.id] || 0 : 0); // Evolutionen
  out = Shared.schoolDef(out, acct && acct.school && acct.school[def.id]); // Robotskolan
  const skin = acct && acct.robotSkin && Shared.skinById[acct.robotSkin[def.id]];
  if (skin) out = { ...out, color: skin.color, accent: skin.accent, eye: skin.eye, skin: { id: skin.id, mat: skin.mat } };
  return out;
}

// Lägger på bonusen från det utrustningsföremål man bär (om något) — gäller alltid, oavsett
// vilken robot man valt eller vilken sorts match det är (vanlig, insats, boss, monster). Man
// kan bara bära ETT i taget, se equipItem().
function applyEquipment(def) {
  const out = { ...def };
  // Setbonus: äger man alla föremål i ett set gäller bonusen hela tiden.
  for (const set of (game.acct && game.acct.sets) || []) {
    if (set.done) for (const [stat, amount] of Object.entries(set.bonus)) out[stat] = (out[stat] || 0) + amount;
  }
  const itemId = game.acct && game.acct.equippedItem;
  const item = itemId && Shared.EQUIPMENT.find((e) => e.id === itemId);
  if (!item) return out;
  // Föremålet syns på roboten (se ITEM_LOOK i shared.js och buildGear i render3d.js).
  const look = Shared.ITEM_LOOK[item.id];
  if (look) out.gear = { look: look[0], color: look[1] };
  for (const [stat, amount] of Object.entries(item.stat)) out[stat] = (out[stat] || 0) + amount;
  if (item.power) out.superPower = item.power;
  if (item.effect) Object.assign(out, item.effect); // butiksvarornas egna effekter, t.ex. startEnergy

  return out;
}

// Typens/typernas namn (1–2 st, t.ex. "Eld/Flygande") plus vilka typer den sammanlagt är
// stark/svag mot — räknas fram dynamiskt mot varje enskild typ i stället för att slå upp en
// enda fast motsvarighet, eftersom en typ (och särskilt en dubbeltyp) kan ha flera.
function typesText(def) {
  const label = def.types.map((t) => Shared.TYPES[t].label).join('/');
  const allTypes = Object.keys(Shared.TYPES);
  const strongVs = allTypes.filter((t) => Shared.typeMultiplier(def.types, [t]) > 1);
  const weakVs = allTypes.filter((t) => Shared.typeMultiplier(def.types, [t]) < 1);
  const bits = [];
  if (strongVs.length) bits.push(`stark mot ${strongVs.map((t) => Shared.TYPES[t].label).join('/')}`);
  if (weakVs.length) bits.push(`svag mot ${weakVs.map((t) => Shared.TYPES[t].label).join('/')}`);
  return bits.length ? `${label} (${bits.join(', ')})` : label;
}

// Visar vems typ är vad under namnen i HUD:en under hela striden, inte bara innan man valt
// robot — en kort form (bara namnen, i typens egen färg), ingen stark/svag-lista här, den finns
// redan i detaljvyn innan matchen.
function setHudType(el, def) {
  el.textContent = def.types.map((t) => Shared.TYPES[t].label).join('/');
  el.style.color = Shared.TYPES[def.types[0]].color;
}

// Robotkortet i Garaget: porträtt, personlighet, stjärnor, förmågor och svaghet (se
// Shared.robotProfile). Visar den valda roboten, eller den man håller musen över.
function renderProfile(def) {
  const box = byId('robot-profile');
  if (!box) return;
  box.replaceChildren();
  box.className = `robot-profile ${def.rarity}`;
  const prof = Shared.robotProfile(def);
  const head = el('div', 'rp-head', displayName(def, true));
  const cv = document.createElement('canvas');
  cv.width = 340;
  cv.height = 418;
  cv.className = 'rp-portrait';
  if (r3d) r3d.drawCard(cv.getContext('2d'), def);
  else drawRobot(cv.getContext('2d'), def, { x: 110, y: 255, facing: 1 });
  const info = el('div', 'rp-info');
  info.append(el('p', 'rp-desc', `${RARITY[def.rarity].label} · ${typesText(def)} · HP ${def.hp} · Fart ${def.speed} · Slag ${def.punch}`));
  const row = (label, value, cls = '') => {
    const r = el('div', `rp-row ${cls}`);
    r.append(el('span', 'rp-label', label), el('span', 'rp-value', value));
    info.append(r);
  };
  row('Personlighet', prof.personality);
  row('Stjärnor', '★'.repeat(prof.stars) + '☆'.repeat(Math.max(0, 5 - prof.stars)), 'rp-stars');
  row('Förmågor', prof.abilities.join(', '));
  row('Svaghet', prof.weakness);
  const body = el('div', 'rp-body');
  body.append(cv, info);
  box.append(head, body);
}

function detailText(def) {
  return `${displayName(def, true)} (${RARITY[def.rarity].label} · ${typesText(def)}) · HP ${def.hp} · Fart ${def.speed} · Slag ${def.punch} · ${def.special.name}: ${def.special.desc}${def.passive ? ` · ✦ ${def.passive.name}: ${def.passive.desc}` : ''}`;
}

function createCard(def, { locked = false, selected = false, isNew = false, reveal = false, compact = false, n = null } = {}) {
  const card = document.createElement('div');
  card.className = `card ${def.rarity}${locked ? ' locked' : ''}${selected ? ' selected' : ''}`
    + `${isNew ? ' new' : ''}${reveal ? ' reveal' : ''}${compact ? ' compact' : ''}`;

  const cv = document.createElement('canvas');
  cv.width = 130;
  cv.height = 170;
  if (r3d) r3d.drawCard(cv.getContext('2d'), def, { silhouette: locked });
  else drawRobot(cv.getContext('2d'), def, { x: 65, y: 160, facing: 1, silhouette: locked });
  card.appendChild(cv);

  const add = (cls, text) => {
    const line = document.createElement('div');
    line.className = cls;
    line.textContent = text;
    card.appendChild(line);
    return line;
  };
  add('name', locked ? '???' : `${displayName(def, true)}${n !== null ? ` ×${n}` : ''}`);
  if (!locked && growthText(def.id)) add('growth', growthText(def.id));
  if (!locked && def.level > 1) add('stars', '★'.repeat(def.level));
  add('rarity', locked ? 'Låst' : RARITY[def.rarity].label);
  if (!locked && !compact) {
    add('element', typesText(def)).style.color = Shared.TYPES[def.types[0]].color;
    add('stats', `HP ${def.hp} · Fart ${def.speed} · Slag ${def.punch}`);
    const sp = add('special', '');
    const b = document.createElement('b');
    b.textContent = def.special.name;
    sp.append(b, `: ${def.special.desc}`);
    if (def.passive) {
      const ps = add('special passive', '');
      const pb = document.createElement('b');
      pb.textContent = `✦ ${def.passive.name}`;
      ps.append(pb, `: ${def.passive.desc}`);
    }
  }
  return card;
}

// Visar om framstegen sparas till ens Claude-konto eller bara i webbläsaren som gäst.
// (Den här byggen av spelet har ingen inloggningsknapp — se boot() nedan.)
function renderAccountBar() {
  const bar = byId('account-bar');
  const btn = byId('btn-account');
  if (net.kind === 'artifact') {
    // Claude-sidan har redan en identitet (tittarens eget Claude-konto) — en egen
    // inloggningsknapp här skulle bara leda till ett API som inte finns där.
    bar.textContent = 'Ditt framsteg sparas till ditt Claude-konto';
    btn.hidden = true;
  } else if (net.kind === 'remote') {
    bar.textContent = `Inloggad som ${net.username} — framsteget sparas på kontot`;
    btn.hidden = false;
    btn.textContent = 'Logga ut';
  } else {
    bar.textContent = 'Spelar som gäst (sparas bara i den här webbläsaren)';
    btn.hidden = !accountsAvailable; // t.ex. GitHub Pages har ingen egen server att logga in mot
    btn.textContent = 'Logga in / skapa konto';
  }
  if (game.acct && game.acct.league) bar.textContent += ` · ${leagueText(game.acct.league)}`;
}

// Garagets lista: sök, "mina" eller "alla", typ, sällsynthet och sortering. Eventrobotar
// (holiday) syns bara när man har dem — de ska vara en överraskning ur eventets gåvor.
const garageFilter = { show: 'mine', q: '', type: '', rarity: '', sort: 'rarity' };
function setupGarageFilter() {
  if (byId('gf-search')) return;
  const bar = el('div', 'garage-filter');
  const search = el('input');
  search.id = 'gf-search';
  search.type = 'search';
  search.placeholder = '🔍 Sök robot...';
  search.addEventListener('input', () => { garageFilter.q = search.value; renderGarageCards(); });
  const chips = el('span', 'gf-chips');
  for (const [show, label] of [['mine', '🤖 Mina robotar'], ['all', '📖 Alla robotar']]) {
    const b = el('button', `gf-chip${garageFilter.show === show ? ' active' : ''}`, label);
    b.type = 'button';
    b.dataset.show = show;
    b.addEventListener('click', () => {
      garageFilter.show = show;
      for (const c of chips.children) c.classList.toggle('active', c.dataset.show === show);
      renderGarageCards();
      b.blur();
    });
    chips.append(b);
  }
  const select = (id, options, key) => {
    const s = el('select');
    s.id = id;
    for (const [v, label] of options) s.append(new Option(label, v, false, garageFilter[key] === v));
    s.addEventListener('change', () => { garageFilter[key] = s.value; renderGarageCards(); s.blur(); });
    return s;
  };
  const rarities = Object.keys(Shared.RARITY).filter((k) => k !== 'monster').sort((a, b) => Shared.RARITY[a].rank - Shared.RARITY[b].rank);
  bar.append(search, chips,
    select('gf-type', [['', 'Alla typer'], ...Object.entries(Shared.TYPES).map(([k, t]) => [k, t.label])], 'type'),
    select('gf-rarity', [['', 'All sällsynthet'], ...rarities.map((k) => [k, Shared.RARITY[k].label])], 'rarity'),
    select('gf-sort', [['rarity', 'Sällsyntast först'], ['name', 'Namn A–Ö'], ['count', 'Flest först'], ['level', 'Högst nivå'], ['type', 'Efter typ']], 'sort'));
  const count = el('p', 'hint');
  count.id = 'gf-count';
  byId('cards').before(bar, count);
}

function garageList() {
  const f = garageFilter;
  const q = f.q.trim().toLowerCase();
  const lv = (id) => (game.acct.robotLv || {})[id] || 1;
  const list = [...(invCount('bygge') > 0 ? [robotById.bygge] : []), ...(invCount('ungen') > 0 ? [robotById.ungen] : []), ...ROBOTS.filter((r) => !r.monster)]
    .filter((def) => {
      const n = invCount(def.id);
      if ((def.holiday || def.night || def.sea || def.moon || def.weatherBot) && n === 0) return false; // event- och nattrobotar syns först när man har dem
      if (f.show === 'mine' && n === 0) return false;
      if (f.type && !def.types.includes(f.type)) return false;
      if (f.rarity && def.rarity !== f.rarity) return false;
      if (q && !(`${myDef(def).name} ${def.name} ${def.types.map((t) => Shared.TYPES[t].label).join(' ')}`.toLowerCase().includes(q))) return false;
      return true;
    });
  const byName = (a, b) => myDef(a).name.localeCompare(myDef(b).name, 'sv');
  const sorts = {
    rarity: (a, b) => Shared.rankOf(b) - Shared.rankOf(a) || byName(a, b),
    name: byName,
    count: (a, b) => invCount(b.id) - invCount(a.id) || byName(a, b),
    level: (a, b) => lv(b.id) - lv(a.id) || Shared.rankOf(b) - Shared.rankOf(a) || byName(a, b),
    type: (a, b) => a.types[0].localeCompare(b.types[0], 'sv') || byName(a, b),
  };
  // Den valda roboten först, sedan de man har, sedan (i "alla") de man inte har än.
  return list.sort((a, b) => (b.id === game.selectedId) - (a.id === game.selectedId) || (invCount(b.id) > 0) - (invCount(a.id) > 0) || sorts[f.sort](a, b));
}

function renderGarageCards() {
  const cards = byId('cards');
  cards.replaceChildren();
  const list = garageList();
  const owned = list.filter((d) => invCount(d.id) > 0).length;
  byId('gf-count').textContent = garageFilter.show === 'mine'
    ? `Visar ${owned} av dina robotar.`
    : `Visar ${list.length} ${list.length === 1 ? 'robot' : 'robotar'} — du har ${owned} av ${list.length === 1 ? 'den' : 'dem'}.`;
  if (!list.length) cards.append(el('p', 'hint', 'Inga robotar passar. Prova att söka på något annat.'));
  for (const def of list) {
    const n = invCount(def.id);
    const card = createCard(myDef(def), { locked: n === 0, selected: n > 0 && def.id === game.selectedId, compact: true, n });
    if (n > 0) {
      card.classList.add('pickable');
      card.addEventListener('mouseenter', () => { byId('detail').textContent = detailText(myDef(def)); renderProfile(myDef(def)); });
      card.addEventListener('mouseleave', () => { byId('detail').textContent = detailText(myDef(robotById[game.selectedId])); renderProfile(myDef(robotById[game.selectedId])); });
      card.addEventListener('click', () => {
        game.selectedId = def.id;
        net.select(def.id).then((r) => applyAcct(r.acct));
        showSelect();
      });
    }
    cards.appendChild(card);
  }
}

function showSelect() {
  if (!game.acct) return; // kontot är inte klart inläst än (t.ex. Enter tryckt innan boot() hann klart)
  byId('explore-bar').hidden = true; // t.ex. Escape rakt ut ur Monstervärlden, inte bara "Tillbaka"-knappen
  game.explore = null;
  game.training = null;
  game.hub = null;
  if (friendRoom) leaveFriendRoom(); // t.ex. Escape rakt ut ur en vänmatch, inte bara "Lämna"-knappen
  game.phase = 'select';
  if (game.mode === 'stake' && !canStake()) game.mode = 'normal';
  if (!game.acct.inv[game.selectedId]) game.selectedId = Object.keys(game.acct.inv)[0];
  const hero = game.acct.hero && robotById[game.acct.hero];
  byId('select-hero').textContent = !hero ? ''
    : game.acct.inv[hero.id] ? `⭐ Dagens hjälte är ${hero.name} — och du har den! Spela med den: den blir starkare och du får dubbel XP.`
      : `⭐ Dagens hjälte är ${hero.name}. Har du den blir den starkare och ger dubbel XP i dag.`;

  // Monster hör inte hemma i samlingen — de går aldrig att äga/spela som, bara att utmana i
  // Monstervärlden (se showMonsters). Robotbygget (står inte i ROBOTS) visas om man byggt ett.
  setupGarageFilter();
  renderGarageCards();

  byId('detail').textContent = detailText(myDef(robotById[game.selectedId]));
  renderProfile(myDef(robotById[game.selectedId]));
  renderGaragePanel();
  byId('btn-rename-wildcard').hidden = invCount('wildcard') < 1;
  byId('btn-choose-wildcard-attack').hidden = invCount('wildcard') < 1;
  byId('btn-mimik').hidden = invCount('mimik') < 1;
  byId('collection').textContent = `Robotar: ${totalRobots()} st · Lådor: ${game.acct.boxes} · 🪙 ${game.acct.coins || 0} mynt`;
  byId('level-info').textContent = `Nivå ${game.acct.level} · ${game.acct.xp}/${game.acct.xpNeeded} XP till nästa nivå`;
  byId('xp-fill').style.width = `${(100 * game.acct.xp) / game.acct.xpNeeded}%`;
  // En enda bossknapp: servern slumpar vilken boss du möter, och namnet döljs tills du vunnit
  // mot just den.
  const bossButtons = byId('boss-buttons');
  bossButtons.replaceChildren();
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'boss-btn tier-medium';
  btn.textContent = 'Möt en mystisk robot';
  btn.addEventListener('click', () => startMatch('boss'));
  bossButtons.appendChild(btn);
  byId('mode-normal').classList.toggle('active', game.mode === 'normal');
  byId('mode-stake').classList.toggle('active', game.mode === 'stake');
  byId('mode-stake').disabled = !canStake();
  const sel = robotById[game.selectedId];
  const isLastBolt = game.selectedId === 'bolt' && invCount('bolt') <= 1;
  byId('mode-info').textContent = game.mode === 'stake'
    ? isLastBolt
      ? 'Din sista Bolt går inte att sätta i insats — du har alltid minst en kvar. Matchen blir en vanlig match i stället.'
      : `Du sätter in 1 st ${sel.name}. Vinner du får du motståndarens robot och en låda. Förlorar du tappar du din insats.`
    : `Inget står på spel. Du får en låda om du vinner.${canStake() ? '' : ' Insatsmatch kräver minst 2 robotar.'}`;
  byId('btn-daily').hidden = !game.acct.dailyAvailable;
  byId('daily-info').textContent = game.acct.dailyAvailable
    ? 'Din dagliga låda väntar!'
    : `Nästa dagliga låda om ${dailyCountdown()}.`;
  byId('btn-boxes').hidden = game.acct.boxes === 0;
  byId('btn-boxes').textContent = `Öppna låda (${game.acct.boxes})`;
  byId('btn-friend').disabled = !roomCap;
  byId('friend-hint').textContent = roomCap ? '' : 'Vänmatcher går inte att spela i den här vyn just nu.';

  // Gästsamlingen ligger kvar i webbläsaren även efter inloggning. Ge en enkel väg att lägga
  // till den i kontot i stället för att den bara blir liggande oanvänd.
  const guest = net.kind === 'remote' ? Backend.readGuestSave() : null;
  byId('btn-import-guest').hidden = !guest;
  byId('import-info').textContent = guest
    ? `Du har en gästsamling på den här datorn: ${Shared.total(guest)} robotar och ${guest.boxes} lådor.`
    : '';

  byId('select-error').textContent = '';
  renderQuests();
  renderOnlineInfo();
  renderAccountBar();
  showScreen('select');
}

// ---------- Garaget: uppgradera med dubbletter och välj skin ----------
function renderGaragePanel() {
  const box = byId('garage-panel');
  box.replaceChildren();
  const id = game.selectedId;
  const def = robotById[id];
  const lv = (game.acct.robotLv || {})[id] || 1;
  const spare = invCount(id) - 1;
  const lvRow = el('div', 'garage-row');
  lvRow.append(el('span', 'garage-stars', `${'★'.repeat(lv)}${'☆'.repeat(Shared.ROBOT_MAX_LV - lv)}`), el('span', '', ` Nivå ${lv} · ${spare} ${spare === 1 ? 'dubblett' : 'dubbletter'}`));
  if (lv < Shared.ROBOT_MAX_LV) {
    const cost = Shared.upgradeCost(lv);
    lvRow.append(worldButton(`⬆ Uppgradera (${cost} ${cost === 1 ? 'dubblett' : 'dubbletter'})`, async () => {
      try { const r = await net.upgradeRobot(id); applyAcct(r.acct); } catch (e) { byId('select-error').textContent = e.message; return; }
      showSelect();
    }, { disabled: spare < cost }));
  } else {
    lvRow.append(el('span', 'garage-max', ' Högsta nivån!'));
  }
  box.append(lvRow, el('p', 'hint', 'Varje nivå ger +6 % HP och slag och +3 % fart. Dubbletter får du ur lådor.'));
  // Skins
  const owned = game.acct.skins || [];
  const current = (game.acct.robotSkin || {})[id] || null;
  const skinRow = el('div', 'buttons');
  const pick = (skinId) => async () => {
    try { const r = await net.setSkin(id, skinId); applyAcct(r.acct); } catch (e) { byId('select-error').textContent = e.message; return; }
    showSelect();
  };
  skinRow.append(worldButton(current ? 'Utan skin' : '✓ Utan skin', pick(null), { secondary: true, disabled: !current }));
  for (const sid of owned) {
    const skin = Shared.skinById[sid];
    if (!skin) continue;
    const b = worldButton(`${current === sid ? '✓ ' : ''}🎨 ${skin.name}`, pick(sid), { secondary: current !== sid, disabled: current === sid });
    b.style.borderColor = skin.accent;
    skinRow.append(b);
  }
  box.append(skinRow);
  if (!owned.length) box.append(el('p', 'hint', `Skins köper du i Butiken och sätter sedan på ${def.name} här.`));
}

// ---------- Butiken ----------
// Varor som BARA går att köpa för mynt (se SHOP_ITEMS i shared.js), aldrig vinna i en strid.
// Mynt tjänar man i matcher och på den dagliga lådan.
function showShop(message) {
  if (!game.acct) return;
  game.phase = 'shop';
  byId('shop-coins').textContent = `🪙 Du har ${game.acct.coins || 0} mynt`;
  byId('shop-error').textContent = message || '';
  const list = byId('shop-list');
  list.replaceChildren();
  // Lådor går alltid att köpa, så mynten är värda något även när man köpt allt annat.
  const boxes = [
    { kind: 'box', name: '📦 Robotlåda', desc: 'En vanlig låda — öppna den under Lådor.' },
    { kind: 'gold', name: '💎 Guldlåda', desc: 'Alltid minst en episk robot! Öppnas först under Lådor.' },
  ];
  for (const b of boxes) {
    const price = Shared.BOX_PRICES[b.kind];
    const row = el('div', `shop-item box-offer${b.kind === 'gold' ? ' gold' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', b.name), el('div', 'stats', b.desc));
    const btn = worldButton(`Köp · ${price} 🪙`, async () => {
      try { const r = await net.buyBox(b.kind); applyAcct(r.acct); } catch (e) { showShop(e.message); return; }
      showShop(`Du köpte en ${b.kind === 'gold' ? 'guldlåda' : 'robotlåda'}! Öppna den under Lådor (du har ${game.acct.boxes}).`);
    }, { disabled: (game.acct.coins || 0) < price });
    row.append(info, btn);
    list.append(row);
  }
  for (const item of [...Shared.SHOP_ITEMS].sort((a, b) => a.shop - b.shop)) {
    const owned = (game.acct.equipmentInv[item.id] || 0) > 0;
    const row = el('div', `shop-item${owned ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', item.name), el('div', 'stats', item.desc));
    const afford = (game.acct.coins || 0) >= item.shop;
    const btn = worldButton(owned ? 'Köpt ✓' : `Köp · ${item.shop} 🪙`, () => buyShopItem(item), { disabled: owned || !afford });
    row.append(info, btn);
    list.append(row);
  }
  // Drönare: flyger bredvid ens robot. Köp en gång, välj sedan vilken som följer med.
  const drones = byId('shop-drones');
  drones.replaceChildren(el('p', 'quests-title', '🛸 Drönare — flyger med din robot i alla matcher mot AI'));
  const dgrid = el('div', 'shop-list');
  for (const d of Shared.DRONES) {
    const owned = (game.acct.drones || []).includes(d.id);
    const on = game.acct.drone === d.id;
    const row = el('div', `shop-item${owned ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${d.icon} ${d.name}`), el('div', 'stats', d.desc));
    const btn = worldButton(on ? 'Med ✓ (ta av)' : owned ? 'Ta med' : `Köp · ${d.price} 🪙`, async () => {
      try { const r = await net.setDrone(on ? null : d.id); applyAcct(r.acct); } catch (e) { showShop(e.message); return; }
      showShop(on ? `${d.name} stannar hemma.` : `${d.name} flyger nu med din robot!`);
    }, { disabled: !owned && (game.acct.coins || 0) < d.price });
    row.append(info, btn);
    dgrid.append(row);
  }
  drones.append(dgrid);
  const pets = byId('shop-pets');
  pets.replaceChildren(el('p', 'quests-title', '🐾 Husdjursrobotar — följer med och hjälper dig i matcher mot AI'));
  const pgrid = el('div', 'shop-list');
  for (const d of Shared.PETS) {
    const owned = (game.acct.pets || []).includes(d.id);
    const on = game.acct.pet === d.id;
    const row = el('div', `shop-item${owned ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${d.icon} ${d.name}`), el('div', 'stats', d.desc));
    const btn = worldButton(on ? 'Med ✓ (lämna hemma)' : owned ? 'Ta med' : `Köp · ${d.price} 🪙`, async () => {
      try { const r = await net.setPet(on ? null : d.id); applyAcct(r.acct); } catch (e) { showShop(e.message); return; }
      showShop(on ? `${d.name} stannar hemma.` : `${d.name} följer nu med dig!`);
    }, { disabled: !owned && (game.acct.coins || 0) < d.price });
    row.append(info, btn);
    pgrid.append(row);
  }
  pets.append(pgrid);
  const dances = byId('shop-dances');
  dances.replaceChildren(el('p', 'quests-title', '🕺 Segerdanser — din robot dansar när du vinner'));
  const dagrid = el('div', 'shop-list');
  for (const d of Shared.DANCES) {
    const owned = d.price === 0 || (game.acct.dances || []).includes(d.id);
    const on = (game.acct.dance || 'jubel') === d.id;
    const row = el('div', `shop-item${owned ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${d.icon} ${d.name}`), el('div', 'stats', d.desc));
    const btn = worldButton(on ? 'Vald ✓' : owned ? 'Välj' : `Köp · ${d.price} 🪙`, async () => {
      try { const r = await net.setDance(d.id); applyAcct(r.acct); } catch (e) { showShop(e.message); return; }
      showShop(`Din robot dansar nu ${d.name} när du vinner!`);
    }, { disabled: on || (!owned && (game.acct.coins || 0) < d.price) });
    row.append(info, btn);
    dagrid.append(row);
  }
  dances.append(dagrid);
  // Skins: ändrar hur en robot ser ut. Sätts på i Garaget.
  const skins = byId('shop-skins');
  skins.replaceChildren(el('p', 'quests-title', '🎨 Skins — sätt på vilken robot du vill i Garaget'));
  const grid = el('div', 'shop-list');
  for (const skin of Shared.SKINS) {
    const owned = (game.acct.skins || []).includes(skin.id);
    const row = el('div', `shop-item${owned ? ' owned' : ''}`);
    const swatch = el('span', 'swatch');
    swatch.style.background = skin.mat.rainbow ? 'linear-gradient(90deg,#ff3b3b,#ffd93d,#3ddc84,#3ee8ff,#b46bff)' : `linear-gradient(135deg, ${skin.color}, ${skin.accent})`;
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', skin.name), el('div', 'stats', skin.desc || (skin.mat.neon ? 'Lysande neonkanter.' : skin.mat.crystal ? 'Genomskinlig kristall.' : skin.mat.rainbow ? 'Byter färg hela tiden!' : 'En helt ny färg och yta.')));
    const btn = skin.price === null
      ? worldButton(owned ? 'Din ✓' : skin.id === 'sasong' ? `🌟 Säsongsnivå ${Shared.SEASON_LEVELS}` : '🔥 365 dagar', () => {}, { disabled: true })
      : worldButton(owned ? 'Köpt ✓' : `Köp · ${skin.price} 🪙`, async () => {
        try { const r = await net.buySkin(skin.id); applyAcct(r.acct); } catch (e) { showShop(e.message); return; }
        showShop(`Du köpte skinnet ${skin.name}! Sätt på det i Garaget.`);
      }, { disabled: owned || (game.acct.coins || 0) < skin.price });
    row.append(swatch, info, btn);
    grid.append(row);
  }
  skins.append(grid);
  showScreen('shop');
}

async function buyShopItem(item) {
  try {
    const r = await net.buyItem(item.id);
    applyAcct(r.acct);
  } catch (e) {
    showShop(e.message);
    return;
  }
  showShop(`Du köpte ${item.name}! Bär den under Utrustning.`);
}

byId('btn-shop').addEventListener('click', () => { game.fromHub = false; showShop(); });
byId('btn-shop-back').addEventListener('click', () => (game.fromHub ? showHub() : showSelect()));

// ---------- Byteshandel ----------
// Handlaren är en AI som byter bort robotar mot andra robotar som tillsammans är värda minst
// lika mycket (se trade() i shared.js) — t.ex. tio Nova (episka) mot en Omega (legendarisk).
const tradeState = { want: null, give: {} };
const tradeTotal = () => Object.entries(tradeState.give).reduce((sum, [id, n]) => sum + n * Shared.tradeValue(id), 0);
// Hur många av en robot man kan ge bort (alltid minst en Bolt kvar).
const tradeable = (id) => Math.max(0, invCount(id) - (id === 'bolt' ? 1 : 0));

function showTrade() {
  if (!game.acct) return;
  game.phase = 'trade';
  tradeState.give = {};
  byId('trade-error').textContent = '';
  byId('trade-reveal').replaceChildren();
  renderTradeWant();
  renderTradeGive();
  showScreen('trade');
}

function renderTradeWant() {
  const box = byId('trade-want');
  box.replaceChildren();
  for (const def of ROBOTS.filter((r) => Shared.canTradeFor(r.id))) {
    const card = createCard(myDef(def), { compact: true, selected: tradeState.want === def.id, n: invCount(def.id) || null });
    const price = document.createElement('div');
    price.className = 'price';
    price.textContent = `${Shared.tradeValue(def.id)} p`;
    card.append(price);
    card.addEventListener('click', () => { tradeState.want = def.id; byId('trade-reveal').replaceChildren(); renderTradeWant(); renderTradeGive(); });
    box.append(card);
  }
}

function renderTradeGive() {
  const box = byId('trade-give');
  box.replaceChildren();
  const owned = ROBOTS.filter((r) => tradeable(r.id) > 0 && Shared.tradeValue(r.id) > 0)
    .sort((a, b) => Shared.tradeValue(a.id) - Shared.tradeValue(b.id));
  if (!owned.length) box.append(el('p', 'hint', 'Du har inga robotar att byta bort än — öppna lådor eller vinn matcher först.'));
  for (const def of owned) {
    const n = tradeState.give[def.id] || 0;
    const row = el('div', `give-row${n ? ' giving' : ''}`);
    const name = el('span', 'gname', displayName(myDef(def), true));
    name.append(el('span', 'gmeta', `${RARITY[def.rarity].label} · ${Shared.tradeValue(def.id)} p · du har ${invCount(def.id)}`));
    const minus = worldButton('−', () => setGive(def.id, n - 1), { secondary: true, disabled: n === 0 });
    const plus = worldButton('+', () => setGive(def.id, n + 1), { secondary: true, disabled: n >= tradeable(def.id) });
    row.append(name, minus, el('span', 'gcount', String(n)), plus);
    box.append(row);
  }
  renderTradeTotal();
}

function setGive(id, n) {
  tradeState.give[id] = clamp(n, 0, tradeable(id));
  if (!tradeState.give[id]) delete tradeState.give[id];
  byId('trade-error').textContent = '';
  renderTradeGive();
}

function renderTradeTotal() {
  const total = tradeTotal();
  const want = robotById[tradeState.want];
  const price = want ? Shared.tradeValue(want.id) : 0;
  const ok = !!want && total >= price;
  const t = byId('trade-total');
  t.classList.toggle('ok', ok);
  t.textContent = want ? `Du ger ${total} p · ${want.name} kostar ${price} p` : `Du ger ${total} p`;
  byId('btn-trade-do').disabled = !ok;
  byId('btn-trade-auto').disabled = !want;
  // Handlaren säger vad den tycker om affären.
  byId('trade-says').textContent = !want
    ? '🤖 Handlaren: "Välkommen! Vilken robot vill du ha? Jag byter mot vad som helst som är värt lika mycket."'
    : total === 0
      ? `🤖 Handlaren: "${want.name}? Ett fint val. Den kostar ${price} poäng i robotar."`
      : total < price
        ? `🤖 Handlaren: "Hmm, det räcker inte riktigt. Jag vill ha ${price - total} poäng till."`
        : total === price
          ? '🤖 Handlaren: "Affär! Tryck på Byt!"'
          : `🤖 Handlaren: "Generöst! Men jag ger ingen växel — du ger ${total - price} poäng för mycket."`;
}

// Fyller i ett förslag som går så jämnt ut som möjligt: de mest värdefulla som får plats
// först (och då helst sådana man har flera av), sedan mindre för att fylla upp resten.
function autoFillTrade() {
  const want = tradeState.want;
  if (!want) return;
  const price = Shared.tradeValue(want);
  const units = [];
  for (const def of ROBOTS) {
    const v = Shared.tradeValue(def.id);
    if (!v || def.id === want) continue;
    for (let i = 0; i < tradeable(def.id); i++) units.push({ id: def.id, v, spare: i < invCount(def.id) - 1 });
  }
  units.sort((a, b) => (b.v - a.v) || (b.spare - a.spare));
  const give = {};
  let left = price;
  for (const u of units) {
    if (left <= 0) break;
    if (u.v > left) continue;
    give[u.id] = (give[u.id] || 0) + 1;
    left -= u.v;
  }
  if (left > 0) {
    // Räcker inte utan att runda uppåt: lägg till den billigaste som täcker resten.
    const used = (id) => give[id] || 0;
    const extra = units.filter((u) => used(u.id) < tradeable(u.id)).sort((a, b) => a.v - b.v).find((u) => u.v >= left)
      || units.filter((u) => used(u.id) < tradeable(u.id)).sort((a, b) => b.v - a.v)[0];
    if (extra) give[extra.id] = used(extra.id) + 1;
  }
  tradeState.give = give;
  byId('trade-error').textContent = tradeTotal() < price ? 'Du har inte robotar värda tillräckligt för den här än.' : '';
  renderTradeGive();
}

async function doTrade() {
  const want = tradeState.want;
  if (!want) return;
  try {
    const r = await net.trade(tradeState.give, want);
    applyAcct(r.acct);
  } catch (e) {
    byId('trade-error').textContent = e.message;
    return;
  }
  tradeState.give = {};
  renderTradeWant();
  renderTradeGive();
  byId('trade-says').textContent = `🤖 Handlaren: "Tack för affären! ${robotById[want].name} är din."`;
  const reveal = byId('trade-reveal');
  reveal.replaceChildren(el('div', 'reward-title', 'BYTE KLART!'), createCard(myDef(robotById[want]), { reveal: true, isNew: invCount(want) === 1, n: invCount(want) }));
  if (want === 'wildcard') maybePromptWildcardName('wildcard');
}

byId('btn-trade').addEventListener('click', () => { game.fromHub = false; showTrade(); });
byId('btn-trade-back').addEventListener('click', () => (game.fromHub ? showHub() : showSelect()));
byId('btn-trade-auto').addEventListener('click', autoFillTrade);
byId('btn-trade-do').addEventListener('click', doTrade);

// ---------- Uppdrag ----------
// Uppdragen tar aldrig slut: så fort ett blir klart kommer ett nytt (se questEvent i shared.js).
function showQuestBoard() {
  game.phase = 'questboard';
  const box = byId('quests-board');
  renderQuests(box);
  for (const pq of [game.acct.weekQuests, game.acct.monthQuests]) {
    if (!pq) continue;
    box.append(el('p', 'quests-title', `📅 ${pq.label} uppdrag`));
    for (const it of pq.list) {
      const row = el('div', `quest${it.done ? ' done' : ''}`);
      row.append(el('span', 'qname', `${it.done ? '✅' : '◻️'} ${it.name}`), el('span', 'qprog', `${it.prog}/${it.goal} · +${it.coins} 🪙`));
      box.append(row);
    }
    box.append(el('p', 'hint', pq.bonus ? `Alla klara — du fick ${pq.bonusBoxes} bonuslådor!` : `Klara alla för ${pq.bonusBoxes} bonuslådor.`));
  }
  const st = game.acct.streak || { count: 0, best: 0 };
  const next = Object.keys(Shared.STREAK_MILESTONES).map(Number).find((d) => d > st.count);
  box.append(el('p', 'quests-title', `🔥 Streak: ${st.count} ${st.count === 1 ? 'dag' : 'dagar'} i rad`),
    el('p', 'hint', `Hämta den dagliga lådan varje dag för att hålla streaken vid liv (bäst hittills: ${st.best}).${next ? ` Nästa belöning vid ${next} dagar${next === 365 ? ' — en hel årsstreak ger skinnet Årsguld!' : '.'}` : ' Du har nått en hel årsstreak!'}`));
  const hunt = game.acct.hunt;
  if (hunt && robotById[hunt.id]) {
    box.append(el('p', 'quests-title', '🎯 Dagens monsterjakt'),
      el('p', 'hint', hunt.done ? `Du har redan fällt dagens jaktbyte, ${robotById[hunt.id].name}. Nytt byte i morgon!` : `Jaga ${robotById[hunt.id].name} i Monstervärlden: +${hunt.coins} mynt och en supervapendel!`));
  }
  renderSeason(box);
  renderMedals(box);
  showScreen('questboard');
}

// Vad ett säsongspris är, i ord.
function seasonRewardText(r) {
  if (r.skin) return `skinnet ${Shared.SKINS.find((k) => k.id === r.skin).name}`;
  if (r.gold) return 'en guldlåda';
  if (r.boxes) return `${r.boxes === 1 ? 'en låda' : `${r.boxes} lådor`}`;
  return `${r.coins} 🪙`;
}

// Säsongen: nivå, en mätare till nästa nivå och vad nästa nivå ger.
function renderSeason(box) {
  const s = game.acct.season;
  if (!s) return;
  box.append(el('p', 'quests-title', `🌟 ${s.name}: säsongsnivå ${s.level} av ${s.max}`));
  const row = el('div', 'quest');
  const bar = el('span', 'qbar');
  bar.append(el('i'));
  bar.firstChild.style.width = `${s.level >= s.max ? 100 : (100 * s.xp) / s.need}%`;
  row.append(
    el('span', 'qname', s.next ? `Nästa nivå ger ${seasonRewardText(s.next)}` : '🏆 Du har klarat hela säsongen!'),
    el('span', 'qprog', s.level >= s.max ? 'MAX' : `${s.xp}/${s.need} XP`), bar,
  );
  box.append(row, el('p', 'hint', `Varje match ger säsongs-XP. Nivå 10 ger en guldlåda och nivå ${s.max} skinnet Säsongsmästare. ${s.daysLeft} dagar kvar av säsongen.`));
}

// Medaljskåpet: de man tagit lyser, de andra är gråa men visar vad som krävs.
// Medaljer för borttagna minispel visas bara om man redan har dem.
const GONE_MEDALS = new Set(['fisher', 'cards', 'racer', 'detective']);
function renderMedals(box) {
  const have = game.acct.medals || [];
  box.append(el('p', 'quests-title', `🏅 Medaljer: ${have.length} av ${Shared.MEDALS.filter((x) => !GONE_MEDALS.has(x.id) || have.includes(x.id)).length}`));
  const grid = el('div', 'medals');
  for (const m of Shared.MEDALS.filter((x) => !GONE_MEDALS.has(x.id) || have.includes(x.id))) {
    const got = have.includes(m.id);
    const cell = el('div', `medal${got ? ' got' : ''}`);
    cell.title = m.desc;
    cell.append(el('span', 'micon', m.icon), el('b', 'mname', m.name), el('span', 'mdesc', m.desc));
    grid.append(cell);
  }
  box.append(grid);
}

// ---------- Guiden ----------
// Visas automatiskt första gången man kommer till staden (minns det i webbläsaren), och går
// att öppna igen med ❔ Guide. Medan den är öppen står spelaren still i staden.
const GUIDE = [
  { icon: '🤖', title: 'Välkommen till Robotstaden!', text: 'Staden har sex kvarter med en stor port och skylt vid varje: 🏠 Hemma, ⚔ Arenan, 🛒 Torget, 👾 Äventyr, 🎪 Nöjesfältet och ⚓ Hamnen. Varje portal har en skylt med namnet. Kartan längst ner visar var du är — och med T kan du söka och resa dit du vill direkt!' },
  { icon: '👀', title: 'Du är roboten', text: 'Du ser allt genom din robots ögon. W går framåt, S bakåt och A/D svänger. I en match tittar du alltid på motståndaren och A/D kliver åt sidan. V byter till vyn från sidan.' },
  { icon: '⚔️', title: 'Slåss', text: 'J eller MELLANSLAG slår, Shift eller L hoppar, E är din specialattack (när linjerna på roboten lyser starkt är den laddad) och Q är ditt supervapen om du bär ett.' },
  { icon: '💨', title: 'Dash och nya attacker', text: 'C dashar snabbt åt hållet du går — medan du dashar kan inget träffa dig! Slår du under dashen blir det ett DASHSLAG. G skjuter — håll in för ett laddat skott. Dash och dashslag måste laddas en stund mellan varje gång — uppe i hörnet ser du när de är klara.' },
  { icon: '🔫', title: 'Skjut på långt håll', text: 'G (eller H) skjuter ett skott i din robots typfärg — alla robotar kan det! HÅLL in G för att ladda ett jätteskott. Varje typ gör något eget (har roboten två typer får den båda): eld bränner, is fryser, el tömmer energi, gräs lagar dig, vatten knuffar och psykiska skott svänger efter motståndaren. Vissa motståndare är skyttar som håller avstånd — kliv åt sidan eller dasha!' },
  { icon: '🌟', title: 'Ultimata attacker och husdjur', text: 'Den gula 🌟-mätaren laddas när du slåss. När den är full trycker du X för din ULTIMATA attack — den hör till din robots typ: meteorstorm, åskstorm, jättelaser, istid, jordbävning, tornado eller skuggstorm. En gång per match! Banan kan också ändras mitt i matchen: lava, väggar, storm eller tyngdlöshet. Och i Butiken finns husdjursrobotar som hjälper dig.' },
  { icon: '💀', title: 'Bossrush och Fånga flaggan', text: 'I Bossrush möter du alla mystiska bossar i rad utan att få tillbaka livet. I Minispel finns Fånga flaggan: ta den röda flaggan och spring hem — blir du träffad tappar du den! Och på Plattformsstaden kan du klättra upp högt och skjuta ner.' },
  { icon: '🎁', title: 'Kraftlådor, mästare och danser', text: 'Ibland faller en kraftlåda ner mitt i matchen: ⚡ superfart, 💪 dubbel skada eller 🛡 sköld — spring dit först! 🥋 Typmästarna vaktar varsin typ: besegra dem och samla märken. Varje dag är en robot ⭐ Dagens hjälte och ger dubbel XP. Och i Butiken kan du köpa segerdanser.' },
  { icon: '🛡', title: 'Blockera och undvik', text: 'Håll F för att blockera: du tar bara en fjärdedel av skadan, men blocket går sönder om du tar för många slag i rad. Ett steg åt sidan räddar dig ofta — skott flyger längs en linje.' },
  { icon: '💥', title: 'Kombinationer', text: 'Slå tre slag i rad som träffar snabbt: det tredje gör DUBBEL skada och knuffar iväg motståndaren. Eller slå två slag och tryck sedan E direkt — då gör specialattacken 50 % mer skada!' },
  { icon: '🆕', title: 'Nytt i staden', text: '📖 Samlaralbumet: samla alla robotar av en typ och få ett pris. 🏠 Mitt hem: ställ upp dina favoritrobotar. 📅 Dagens utmaning: en ny stark robot varje dag. 🛡 Klankrig i Klanhuset varje vecka. 🔧 Robotbygge i garaget: sätt ihop din egen robot!' },
  { icon: '🎁', title: 'Lådor, mynt och nivåer', text: 'Varannan vinst ger en låda. Lådor kan också köpas i Butiken för mynt. Vinster ger XP så att du går upp i nivå — det tar ett tag, så kämpa på! Uppdragstavlan ger mynt, och var tredje uppdrag ger en bonuslåda.' },
  { icon: '🚶', title: 'Robotarna på gatan', text: 'Robotarna som går omkring kan du utmana: gå fram och tryck J. Vinner du får du roboten! Från nivå 20 kommer elitrobotar och från nivå 30 stadens mästare.' },
  { icon: '⚔', title: 'Arenan', text: 'I Arenan väljer du vanlig match, insatsmatch (sätt en robot på spel och vinn motståndarens), lagstrid 3 mot 3 eller 5 mot 5, eller träning på en docka.' },
  { icon: '🏆', title: 'Turnering och jätteboss', text: `Var femte minut går en turnering: vinn tre matcher i rad och ta pokalen. Var tionde minut kommer jättebossen till staden — du och fyra robotkompisar mot en jätte. Den ger ${Shared.EVENT_COINS} mynt!` },
  { icon: '🤝', title: 'Spela med en kompis', text: 'I Vänmatch skapar du ett rum och ger koden till din kompis. Välj "mot varandra" för att slåss mot varandra, eller "tillsammans" för att slåss sida vid sida mot en stark boss.' },
  { icon: '🪞', title: 'Mimik', text: 'Mimik är den allra sällsyntaste roboten. Den härmar motståndarens specialattack och typ. Får du en kan du bygga den själv: skriv hur den ska se ut och vad den ska kunna, i garaget.' },
  { icon: '🗼', title: 'Utmaningstornet', text: 'Från nivå 20: klättra 50 våningar mot allt starkare robotar. Var femte våning ger ett pris, och högst upp väntar 1000 mynt. Lycka till!' },
];
const GUIDE_SEEN = 'robotbattle-guide-v2'; // ny guide: alla får se den en gång till
let guideStep = -1; // -1 = stängd

function openGuide() {
  guideStep = 0;
  renderGuide();
  document.getElementById('guide').hidden = false;
}

function closeGuide() {
  guideStep = -1;
  document.getElementById('guide').hidden = true;
  try { localStorage.setItem(GUIDE_SEEN, '1'); } catch (e) { /* ingen lagring */ }
}

function renderGuide() {
  const s = GUIDE[guideStep];
  byId('guide-step').textContent = `${guideStep + 1} / ${GUIDE.length}`;
  byId('guide-icon').textContent = s.icon;
  byId('guide-title').textContent = s.title;
  byId('guide-text').textContent = s.text;
  byId('guide-next').textContent = guideStep === GUIDE.length - 1 ? 'Nu kör vi! 🚀' : 'Nästa';
  byId('guide-skip').hidden = guideStep === GUIDE.length - 1;
}

function guideNext() {
  if (guideStep < GUIDE.length - 1) {
    guideStep += 1;
    renderGuide();
  } else {
    closeGuide();
  }
}

function maybeShowGuide() {
  let seen = false;
  try { seen = localStorage.getItem(GUIDE_SEEN) === '1'; } catch (e) { /* ingen lagring */ }
  if (!seen && guideStep < 0) openGuide();
}

// ---------- Utmaningstornet: kartan ----------
// Alla våningar staplade med toppen överst. Klarade våningar visar vem man besegrade, den
// man står på visar nästa motståndare, och de ovanför är hemliga — utom att man ser vilka som
// vaktas av en mystisk robot och vilka som ger pris.
function showTower() {
  game.phase = 'tower';
  showScreen('tower'); // först synlig, annars har kartan ingen höjd att skrolla i
  renderTower();
}

function renderTower() {
  const top = Shared.TOWER_TOP;
  const floor = game.acct.tower;
  const done = floor > top;
  const next = !done && robotById[Shared.towerOpponent(floor)];
  byId('tower-status').textContent = done ? `🏆 Du har klarat alla ${top} våningar!`
    : `Du är på våning ${floor} av ${top}. Nästa motståndare: ${floor % 10 === 0 ? '❓ en mystisk robot' : `${next.name} (${RARITY[next.rarity].label})`}.`;
  const climb = byId('btn-tower-climb');
  climb.hidden = done;
  climb.textContent = `🗼 Klättra: våning ${floor}`;
  const map = byId('tower-map');
  map.replaceChildren();
  for (let f = top; f >= 1; f--) {
    const boss = f % 10 === 0;
    const prize = f % Shared.TOWER_PRIZE_EVERY === 0 && !boss;
    const cls = f < floor ? 'done' : f === floor ? 'here' : 'locked';
    const cell = el('div', `floor ${cls}${boss ? ' boss' : ''}${prize ? ' prize' : ''}${f === top ? ' summit' : ''}`);
    const icon = f === top ? '🏆' : boss ? '❓' : prize ? '🎁' : '';
    cell.append(el('b', 'fnum', `${f}`));
    if (f < floor) cell.append(el('span', 'fwho', `✅ ${robotById[Shared.towerOpponent(f)].name}`));
    else if (f === floor) cell.append(el('span', 'fwho', `👉 ${boss ? '???' : next.name}`));
    else cell.append(el('span', 'fwho', icon || '🔒'));
    if (icon && f <= floor) cell.append(el('span', 'ficon', icon));
    map.append(cell);
  }
  // Skrolla bara kartan (inte hela sidan) så att våningen man står på syns.
  const here = map.querySelector('.here');
  if (here) map.scrollTop = here.offsetTop - map.clientHeight / 2;
  renderWeekly();
  renderTops();
}

// Veckans torn: tio våningar, samma för alla den här veckan.
function renderWeekly() {
  const top = Shared.WEEKLY_TOP;
  const w = game.acct.weekly || { floor: 1 };
  const week = Shared.weekOf(Date.now());
  const floor = w.week === week ? w.floor : 1;
  const done = floor > top;
  byId('weekly-status').textContent = done
    ? '🎉 Du har klarat veckans torn! Ett nytt torn kommer på måndag.'
    : `Våning ${floor} av ${top}. Klara alla tio för en legendarisk robot, ${Shared.WEEKLY_TOP_COINS} 🪙 och ${Shared.WEEKLY_TOP_BOXES} lådor! Nytt torn varje måndag.`;
  const map = byId('weekly-map');
  map.replaceChildren();
  for (let f = 1; f <= top; f++) {
    const def = robotById[Shared.weeklyOpponent(week, f)];
    const cell = el('div', `wfloor ${f < floor ? 'done' : f === floor ? 'here' : 'locked'}`);
    cell.title = f <= floor ? def.name : 'Hemlig';
    cell.append(el('b', '', `${f}`), el('span', '', f < floor ? '✅' : f === floor ? def.name : f === top ? '👑' : '🔒'));
    map.append(cell);
  }
  const btn = byId('btn-weekly-climb');
  btn.hidden = done;
  btn.textContent = `📅 Klättra i veckans torn: våning ${floor}`;
}

// Topplistan kommer från servern och kräver konto. Gäster ser en uppmaning i stället.
// ---------- Bygg Mimik ----------
// Man beskriver Mimik med egna ord. Medan man skriver visas vad spelet förstod (samma
// Shared.describeMimik som servern använder), och "Spara" skickar texten.
function showMimik() {
  game.phase = 'mimikbuild';
  byId('mimik-error').textContent = '';
  byId('mimik-text').value = (game.acct.mimikCustom && game.acct.mimikCustom.text) || '';
  byId('mimik-attack-text').value = (game.acct.mimikCustom && game.acct.mimikCustom.attack) || '';
  renderMimik();
  showScreen('mimik');
  byId('mimik-text').focus();
}

function renderMimik() {
  const { build, understood } = Shared.describeMimik(byId('mimik-text').value, byId('mimik-attack-text').value);
  const box = byId('mimik-understood');
  box.replaceChildren();
  if (!build.text && !build.attack) {
    box.append(el('span', 'hint', 'Skriv något så visar spelet vad det förstår.'));
  } else if (!understood.length) {
    box.append(el('span', 'hint', 'Spelet förstod inga ord än — prova med en färg, ett huvud eller ett element.'));
  } else {
    for (const u of understood) box.append(el('span', 'mimik-chip', `✓ ${u}`));
  }
  const def = Shared.mimikDef(robotById.mimik, build);
  renderMimikAttacks(build);
  const how = build.special === 'custom' && build.attack && Shared.MIMIK_ATTACKS.find((a) => a.mech === def.special.type);
  const attack = build.special === 'mimic' ? 'härmar motståndarens specialattack'
    : `${def.special.name}: ${def.special.desc}${how ? ` (${how.desc})` : ''}`;
  byId('mimik-preview').textContent = `Så blir ${def.name}: storlek ${build.scale} · liv ${def.hp} · fart ${def.speed} · slag ${def.punch} · ${attack}`;
}

// Alla attacker Mimik kan få, som knappar. Ett klick byter ut attackordet i texten.
function renderMimikAttacks(build) {
  const box = byId('mimik-attacks');
  box.replaceChildren();
  const chosen = build.special === 'mimic' ? 'mimic' : build.customSpecial && build.customSpecial.type;
  const add = (mech, word, title, desc) => {
    const b = el('button', `mimik-attack${chosen === mech ? ' chosen' : ''}`);
    b.type = 'button';
    b.append(el('b', '', title), el('span', '', desc));
    b.addEventListener('click', () => pickMimikAttack(word));
    box.append(b);
  };
  add('mimic', 'härma', '🪞 härma', 'Härmar motståndarens attack och typ.');
  for (const a of Shared.MIMIK_ATTACKS) add(a.mech, a.word, a.word, a.desc);
}

function pickMimikAttack(word) {
  const ta = byId('mimik-attack-text');
  let text = ta.value.replace(/härma\S*/gi, '');
  for (const a of Shared.MIMIK_ATTACKS) text = text.replace(new RegExp(a.re.source, 'gi'), '');
  text = text.replace(/\s+([,.])/g, '$1').replace(/([,.])\s*[,.]+/g, '$1').replace(/\s+/g, ' ').trim().replace(/[,.]$/, '');
  ta.value = `${text}${text ? ' ' : ''}${word}`.slice(0, Shared.MIMIK_ATTACK_MAX);
  renderMimik();
}

async function saveMimik() {
  try {
    const r = await net.setMimikCustom(byId('mimik-text').value, byId('mimik-attack-text').value);
    applyAcct(r.acct);
  } catch (e) {
    byId('mimik-error').textContent = e.message;
    return;
  }
  showSelect();
}

// ---------- Robotbygget ----------
// Tre listor med robotar man äger (huvud, kropp, attack) och ett namn; förhandsvisningen
// ritas om vid varje ändring. Sparas med net.setBygge (servern kollar att man äger delarna).
function byggeOwned() {
  return ROBOTS.filter((r) => !r.monster && !r.boss && r.id !== 'wildcard' && invCount(r.id) > 0)
    .sort((a, b) => Shared.rankOf(b) - Shared.rankOf(a) || a.name.localeCompare(b.name));
}

function showBygge() {
  game.phase = 'bygge';
  byId('bygge-error').textContent = '';
  const owned = byggeOwned();
  const current = game.acct.bygge;
  const fill = (id, pick) => {
    const sel = byId(id);
    sel.replaceChildren();
    for (const r of owned) sel.append(new Option(`${r.name} (${RARITY[r.rarity].label})`, r.id, false, r.id === pick));
  };
  fill('bygge-head', current ? current.head : owned[0] && owned[0].id);
  fill('bygge-body', current ? current.body : (owned[1] || owned[0] || {}).id);
  const atk = byId('bygge-special');
  atk.replaceChildren();
  for (const a of Shared.BYGGE_ATTACKS) atk.append(new Option(`${a.name} — ${a.desc}`, a.type, false, current ? a.type === current.special : a === Shared.BYGGE_ATTACKS[0]));
  byId('bygge-name').value = current ? current.name : '';
  byId('btn-bygge-save').textContent = current ? '🔧 Bygg om roboten' : '🔧 Bygg roboten!';
  renderBygge();
  showScreen('bygge');
}

function byggeChoice() {
  return { head: byId('bygge-head').value, body: byId('bygge-body').value, special: byId('bygge-special').value, name: byId('bygge-name').value.trim() || 'Mitt bygge' };
}

function renderBygge() {
  const box = byId('bygge-preview');
  box.replaceChildren();
  const b = byggeChoice();
  if (!b.head || !b.body || !b.special) { byId('bygge-info').textContent = 'Du behöver minst en robot.'; return; }
  const def = Shared.byggeDef(b);
  box.append(createCard(def, {}));
  byId('bygge-info').textContent = `Huvud: ${robotById[b.head].name} · Kropp och typ: ${robotById[b.body].name} · Attack: ${def.special.name}`;
}

async function saveBygge() {
  const first = invCount('bygge') < 1;
  try {
    const r = await net.setBygge(byggeChoice());
    applyAcct(r.acct);
  } catch (e) {
    byId('bygge-error').textContent = e.message;
    return;
  }
  game.selectedId = 'bygge';
  net.select('bygge').then((r) => applyAcct(r.acct)).catch(() => {});
  if (first) celebrate('🔧 DIN ROBOT ÄR BYGGD!', `${game.acct.bygge.name} står i garaget — och du spelar med den nu!`, true);
  showSelect();
}

// ---------- Hemmet ----------
// Tre piedestaler (mitten störst) med favoritrobotarna, en hylla med rekord och medaljerna.
// Har man inte valt något står ens tre finaste robotar där.
function homeShow() {
  const saved = (game.acct.home && game.acct.home.show) || [];
  if (saved.some(Boolean)) return [0, 1, 2].map((i) => saved[i] || null);
  const owned = Object.keys(game.acct.inv).filter((id) => game.acct.inv[id] > 0 && robotById[id]);
  owned.sort((a, b) => Shared.rankOf(robotById[b]) - Shared.rankOf(robotById[a]));
  return [owned[1] || null, owned[0] || null, owned[2] || null];
}

function showHome() {
  game.phase = 'home';
  byId('home-error').textContent = '';
  renderHome();
  showScreen('home');
}

function renderHome() {
  const acct = game.acct;
  const show = homeShow();
  const owned = Object.keys(acct.inv).filter((id) => acct.inv[id] > 0 && robotById[id])
    .sort((a, b) => Shared.rankOf(robotById[b]) - Shared.rankOf(robotById[a]) || robotById[a].name.localeCompare(robotById[b].name));
  const box = byId('home-show');
  box.replaceChildren();
  show.forEach((id, i) => {
    const ped = document.createElement('div');
    ped.className = `pedestal${i === 1 ? ' middle' : ''}`;
    if (id) ped.append(createCard(myDef(robotById[id]), { compact: true })); // bara bild, namn och sällsynthet
    else ped.append(el_('div', '＋ Välj robot'));
    if (!id) ped.lastChild.className = 'empty';
    const base = document.createElement('div');
    base.className = 'base';
    const sel = document.createElement('select');
    sel.append(new Option('— tom —', ''));
    for (const o of owned) sel.append(new Option(`${robotById[o].name} (${RARITY[robotById[o].rarity].label})`, o, false, o === id));
    sel.addEventListener('change', async () => {
      const next = [...show];
      next[i] = sel.value || null;
      for (let k = 0; k < next.length; k++) if (k !== i && next[k] === next[i]) next[k] = null; // ingen dubblett
      try {
        const r = await net.setHome(next);
        applyAcct(r.acct);
      } catch (e) {
        byId('home-error').textContent = e.message;
      }
      renderHome();
    });
    ped.append(base, sel);
    box.append(ped);
  });
  const stats = acct.stats || {};
  const albumAll = new Set(Shared.albumPages().flatMap((p) => p.ids));
  const albumHave = [...albumAll].filter((id) => (acct.inv[id] || 0) > 0).length;
  const tiles = [
    ['🏆', stats.trophies || 0, 'pokaler'],
    ['🏟', acct.finalTrophies || 0, 'söndagsfinaler'],
    ['⚔', stats.wins || 0, 'vinster'],
    ['⭐', acct.level || 1, 'nivå'],
    ['🗼', Math.max(0, (acct.tower || 1) - 1), 'tornvåningar'],
    ['📖', `${albumHave}/${albumAll.size}`, 'i albumet'],
    ['🎖', `${(acct.medals || []).length}/${Shared.MEDALS.length}`, 'medaljer'],
    ['🌋', stats.worldBosses || 0, 'världsbossar'],
    ['🎉', stats.holidayBoss || 0, 'eventbossar'],
  ];
  const shelf = byId('home-shelf');
  shelf.replaceChildren();
  for (const [icon, value, label] of tiles) {
    const t = document.createElement('div');
    t.className = 'home-tile';
    t.append(el_('b', `${icon} ${value}`), el_('span', label));
    shelf.append(t);
  }
  // Eventhyllan: hur många av varje events fem robotar man har.
  let evShelf = byId('home-events');
  if (!evShelf) { evShelf = el('div', 'home-shelf'); evShelf.id = 'home-events'; shelf.after(evShelf); }
  evShelf.replaceChildren();
  for (const h of Shared.HOLIDAYS) {
    const ids = Shared.holidaySet(h);
    const have = ids.filter((id) => (acct.inv[id] || 0) > 0).length;
    const t = el('div', `home-tile${have === ids.length ? ' full' : ''}`);
    t.title = ids.map((id) => ((acct.inv[id] || 0) > 0 ? `✓ ${robotById[id].name}` : '· ???')).join('\n');
    t.append(el_('b', `${h.emoji} ${have}/${ids.length}`), el_('span', h.name));
    evShelf.append(t);
  }
  const medals = byId('home-medals');
  medals.replaceChildren();
  for (const m of Shared.MEDALS) {
    const s = el_('span', m.icon);
    s.title = `${m.name}: ${m.desc}`;
    if (!(acct.medals || []).includes(m.id)) s.className = 'off';
    medals.append(s);
  }
}

// ---------- Dagens utmaning ----------
// Dagens robot (från servern, samma för alla). Vinner man blir den ens egen, en gång per dag.
function showDaily() {
  game.phase = 'daily';
  const dc = game.acct.dailyChallenge;
  const box = byId('daily-card');
  box.replaceChildren();
  const btn = byId('btn-daily-fight');
  if (!dc) {
    byId('daily-status').textContent = 'Ingen utmaning just nu.';
    btn.disabled = true;
  } else {
    const def = robotById[dc.opp];
    box.append(createCard(def, {}));
    byId('daily-status').textContent = dc.won
      ? `✅ Du har klarat dagens utmaning och vunnit ${def.name}! En ny robot kommer i morgon.`
      : `I dag är det ${def.name} (${RARITY[def.rarity].label}). Den är stark — som en boss! Besegra den så blir den din, och du får ${Shared.DAILY_COINS} 🪙. Du kan försöka hur många gånger du vill i dag.`;
    btn.disabled = dc.won;
    btn.textContent = dc.won ? '✅ Klarad i dag' : `⚔ Utmana ${def.name}`;
  }
  showScreen('daily');
}

// ---------- Berättelsen ----------
// Kapitlen i ordning: en karta med alla kapitel, texten för det man står på och motståndaren.
function showStory() {
  game.phase = 'story';
  const ch = game.acct.story || 1;
  const done = ch > Shared.STORY_TOP;
  const map = byId('story-map');
  map.replaceChildren();
  Shared.STORY.forEach((c, i) => {
    const n = i + 1;
    const dot = el('span', `story-dot${n < ch ? ' done' : n === ch ? ' now' : ''}`, n < ch ? '✓' : c.boss ? '👑' : String(n));
    dot.title = c.title;
    map.append(dot);
  });
  const card = byId('story-card');
  card.replaceChildren();
  const btn = byId('btn-story-fight');
  if (done) {
    const last = Shared.STORY[Shared.STORY_TOP - 1];
    byId('story-title').textContent = '🏆 Slut — du räddade Robotstad!';
    byId('story-text').textContent = last.outro;
    btn.hidden = true;
    byId('btn-story-restart').hidden = false;
  } else {
    const c = Shared.STORY[ch - 1];
    byId('story-title').textContent = `Kapitel ${ch}: ${c.title}`;
    byId('story-text').textContent = c.intro;
    const def = robotById[c.opp];
    card.append(createCard(c.boss ? { ...def, name: 'Rostkungen' } : def, {}));
    btn.hidden = false;
    byId('btn-story-restart').hidden = true;
    btn.textContent = c.boss ? '👑 Möt Rostkungen!' : `⚔ Strid mot ${def.name}! (+${Shared.storyCoins(ch)} 🪙)`;
  }
  showScreen('story');
}

// ---------- Typmästarna ----------
function showMasters(msg) {
  game.phase = 'masters';
  const won = game.acct.masters || [];
  byId('masters-status').textContent = won.length === Shared.MASTERS.length
    ? `👑 Du är STORMÄSTARE — alla ${Shared.MASTERS.length} märken! Du kan utmana mästarna igen när du vill.`
    : `Märken: ${won.length} av ${Shared.MASTERS.length}. Varje ny mästare ger ${Shared.MASTER_COINS} 🪙 och en låda. Alla märken: ${Shared.GRANDMASTER_COINS} 🪙 och ${Shared.GRANDMASTER_BOXES} lådor!`;
  byId('masters-error').textContent = msg || '';
  const list = byId('masters-list');
  list.replaceChildren();
  for (const m of Shared.MASTERS) {
    const def = robotById[m.opp];
    const t = Shared.TYPES[m.type];
    const beaten = won.includes(m.type);
    const row = el('div', `shop-item${beaten ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    const name = el('div', 'name', `${beaten ? '🏅' : '🥋'} ${t.label}mästaren`);
    name.style.color = t.color;
    info.append(name, el('div', 'stats', `${def.name}${beaten ? ' — besegrad!' : ''}`));
    const btn = worldButton(beaten ? '⚔ Igen' : '⚔ Utmana', async () => {
      await startMatch('master', m.type);
      const err = byId('select-error').textContent;
      if (game.phase === 'masters' && err) byId('masters-error').textContent = err;
    });
    row.append(info, btn);
    list.append(row);
  }
  showScreen('masters');
}

// ---------- Veckans utmaning ----------
function showWChallenge() {
  game.phase = 'wchallenge';
  const wc = game.acct.wchallenge;
  const rule = Shared.CHALLENGE_RULES.find((r) => r.id === wc.rule);
  const def = robotById[wc.opp];
  byId('wchallenge-rule').textContent = `${rule.icon} ${rule.name}: ${rule.desc}`;
  byId('wchallenge-error').textContent = '';
  const card = byId('wchallenge-card');
  card.replaceChildren(createCard(def, {}));
  const btn = byId('btn-wchallenge-fight');
  byId('wchallenge-status').textContent = wc.won
    ? '✅ Du har klarat veckans utmaning! En ny regel och en ny motståndare kommer på måndag.'
    : `Den här veckan möter du ${def.name}. Vinn så får du ${Shared.CHALLENGE_COINS} 🪙 och en låda! Du kan försöka hur många gånger du vill.`;
  btn.disabled = wc.won;
  btn.textContent = wc.won ? '✅ Klarad den här veckan' : '⚔ Anta utmaningen';
  showScreen('wchallenge');
}

// ---------- Samlaralbumet ----------
// En sida per typ: robotarna du har syns, de du saknar är silhuetter. En hel sida ger ett pris
// (mynt och en låda) som man hämtar en gång.
function showAlbum() {
  game.phase = 'album';
  renderAlbum();
  showScreen('album');
}

function renderAlbum() {
  const acct = game.acct;
  const pages = Shared.albumPages();
  const all = new Set(pages.flatMap((p) => p.ids));
  const have = [...all].filter((id) => (acct.inv[id] || 0) > 0).length;
  const claimed = acct.albumClaimed || [];
  byId('album-status').textContent = `Du har ${have} av ${all.size} robotar. Samla alla på en sida så får du ${Shared.ALBUM_COINS} 🪙 och en låda! (En robot med två typer finns på två sidor.)`;
  const box = byId('album-pages');
  box.replaceChildren();
  for (const page of pages) {
    const owned = page.ids.filter((id) => (acct.inv[id] || 0) > 0).length;
    const done = owned === page.ids.length;
    const el = document.createElement('div');
    el.className = `album-page${done ? ' done' : ''}`;
    const head = document.createElement('div');
    head.className = 'album-head';
    const title = document.createElement('span');
    title.textContent = `${Shared.TYPES[page.type].label} · ${owned}/${page.ids.length}`;
    title.style.color = Shared.TYPES[page.type].color;
    head.append(title);
    if (claimed.includes(page.type)) {
      head.append(el_('span', '✅ Priset hämtat'));
    } else if (done) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `🎁 Hämta ${Shared.ALBUM_COINS} 🪙 + låda`;
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          const r = await net.claimAlbum(page.type);
          applyAcct(r.acct);
          celebrate('📖 ALBUMSIDAN ÄR KLAR!', `${Shared.TYPES[page.type].label}: ${Shared.ALBUM_COINS} 🪙 + en låda!`, true);
        } catch (e) {
          byId('album-status').textContent = e.message;
        }
        renderAlbum();
      });
      head.append(b);
    } else {
      head.append(el_('span', `Saknar ${page.ids.length - owned}`));
    }
    const cards = document.createElement('div');
    cards.className = 'album-cards';
    for (const id of page.ids) {
      const locked = !((acct.inv[id] || 0) > 0);
      cards.append(createCard(myDef(robotById[id]), { locked, compact: true }));
    }
    el.append(head, cards);
    box.append(el);
  }
  // Hemliga robotar: syns som silhuetter med en ledtråd tills man låst upp dem.
  const sec = byId('album-secrets');
  sec.replaceChildren();
  const page = document.createElement('div');
  page.className = 'album-page';
  const head = document.createElement('div');
  head.className = 'album-head';
  const got = (acct.secrets || []).length;
  head.append(el_('b', `🔓 Hemliga robotar (${got}/${Shared.SECRETS.length})`));
  const cards = document.createElement('div');
  cards.className = 'album-cards';
  for (const sc of Shared.SECRETS) {
    const has = (acct.secrets || []).includes(sc.id);
    const wrap = document.createElement('div');
    wrap.className = 'secret-card';
    wrap.append(createCard(has ? myDef(robotById[sc.id]) : { ...robotById[sc.id], name: '???' }, { locked: !has, compact: true }));
    let hint = sc.hint;
    if (sc.id === 'hoppsan' && !has) hint += ` (${Math.min(Shared.SECRET_JUMPS, game.acct.secretJumps || 0)}/${Shared.SECRET_JUMPS})`;
    wrap.append(el_('p', has ? '✅ Upplåst!' : `🤫 ${hint}`));
    cards.append(wrap);
  }
  page.append(head, cards);
  sec.append(page);
}
const el_ = (tag, text) => { const e = document.createElement(tag); e.textContent = text; return e; };

// ---------- Ligan ----------
// Vanliga matcher ger ligapoäng (förluster tar några). Ny liga första gången = mynt och lådor.
function leagueText(lg) {
  return `${lg.emoji} ${lg.name} · ${lg.lp} 🎖`;
}

function renderLeagueCard(box) {
  const lg = game.acct.league;
  box.replaceChildren();
  const card = el('div', 'league-card');
  card.style.borderColor = lg.color;
  card.append(el('p', 'league-big', `${lg.emoji} ${lg.name}`), el('p', 'league-trophies', `${lg.lp} ligapoäng 🎖`));
  if (lg.next) {
    const prevMin = Shared.LEAGUES.find((l) => l.id === lg.id).min;
    const bar = el('div', 'league-bar');
    const fill = el('div', 'league-fill');
    fill.style.width = `${Math.round(100 * (lg.lp - prevMin) / (lg.next.min - prevMin))}%`;
    fill.style.background = lg.color;
    bar.append(fill);
    card.append(bar, el('p', 'hint', `${lg.next.min - lg.lp} poäng kvar till ${lg.next.emoji} ${lg.next.name}`));
  } else {
    card.append(el('p', 'hint', 'Du är i den högsta ligan!'));
  }
  const p = Shared.LEAGUE_POINTS;
  card.append(el('p', 'hint', `Vinst +${p.win} (insats +${p.stakeWin}, mystisk robot +${p.bossWin}) · förlust ${p.loss}`));
  const ladder = el('div', 'league-ladder');
  for (const l of Shared.LEAGUES) {
    const step = el('span', `league-step${l.id === lg.id ? ' here' : ''}`, `${l.emoji} ${l.name} ${l.min}+${l.reward ? ` · 🎁 ${l.reward.boxes} lådor + ${l.reward.coins} 🪙` : ''}`);
    step.style.borderColor = l.color;
    ladder.append(step);
  }
  card.append(ladder);
  box.append(card);
}

// ---------- Hamnen: Fiskesjön ----------
// En riktig fiskescen på en duk: sjön med vågor och fiskskuggor, bryggan där din robot står med
// spöet, kastet (flötet flyger ut och plaskar ner), flötet som guppar och nafsar, nappet (flötet
// dras ner) och fångsten som flyger upp ur vattnet. Servern bestämmer när det nappar
// (castFish/reelFish i shared.js); MELLANSLAG/J eller knappen kastar och drar upp.
const FW = 900;
const FH = 480;
const HORIZON = 175;
const ROD_BASE = { x: 205, y: 330 };
const fishing = { state: 'idle', timer: null, raf: 0, t: 0, ripples: [], drops: [], shadows: [], catchAnim: null, log: [] };
function showFishing(message) {
  if (!game.acct) return;
  game.phase = 'fishing';
  showScreen('fishing');
  clearTimeout(fishing.timer);
  cancelAnimationFrame(fishing.raf);
  Object.assign(fishing, { state: 'idle', ripples: [], drops: [], catchAnim: null, rod: 0, bob: null });
  fishing.shadows = Array.from({ length: 6 }, () => ({ x: rand(380, 880), y: rand(230, 460), vx: rand(-14, 14) || 8, s: rand(0.6, 1.3), t: rand(0, 9) }));
  const box = byId('fishing-body');
  box.replaceChildren();
  const cv = el('canvas', 'fish-canvas');
  cv.width = FW;
  cv.height = FH;
  cv.addEventListener('click', fishAction);
  fishing.cv = cv;
  fishing.ctx = cv.getContext('2d');
  const buttons = el('div', 'buttons');
  fishing.btn = worldButton('🎣 Kasta ut (MELLANSLAG)', fishAction);
  buttons.append(fishing.btn);
  fishing.catchBox = el('div', 'fish-catch');
  fishing.logEl = el('p', 'hint fish-log');
  box.append(cv, buttons, fishing.catchBox, fishing.logEl);
  fishStatus(message || 'Kasta ut och vänta. Flötet nafsar ibland — vänta tills det dras ner under vattnet och det står NAPP! Dra upp då, snabbt!');
  renderFishLog();
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== 'fishing') return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    stepFishing(dt);
    drawFishing();
    fishing.raf = requestAnimationFrame(loop);
  };
  fishing.raf = requestAnimationFrame(loop);
}
function fishStatus(text) { byId('fishing-status').textContent = text; }
function setFishButton() {
  const b = fishing.btn;
  b.classList.toggle('bite-btn', fishing.state === 'bite');
  b.textContent = fishing.state === 'bite' ? '🎣 NAPP! DRA UPP!' : fishing.state === 'idle' ? '🎣 Kasta ut (MELLANSLAG)' : '🎣 Dra upp (MELLANSLAG)';
  b.disabled = fishing.state === 'casting' || fishing.state === 'reeling';
}
function renderFishLog() {
  const counts = {};
  for (const id of fishing.log) counts[id] = (counts[id] || 0) + 1;
  const parts = Object.entries(counts).map(([id, n]) => {
    const f = Shared.FISH_TABLE.find((x) => x.id === id);
    return `${f.robot ? '🤖' : f.icon} ${n}`;
  });
  fishing.logEl.textContent = parts.length ? `Dagens fångst: ${parts.join('  ')}` : '';
}
function fishAction() {
  if (fishing.state === 'idle') castLine();
  else if (fishing.state === 'wait' || fishing.state === 'bite') reelLine();
}
window.addEventListener('keydown', (e) => {
  if (game.phase !== 'fishing' || (e.code !== 'Space' && e.code !== 'KeyJ') || e.repeat) return;
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  e.preventDefault();
  fishAction();
});
function rodTip() {
  const a = -0.9 + fishing.rod; // spöets vinkel (0 = rakt fram)
  const L = 175;
  return { x: ROD_BASE.x + Math.cos(a) * L, y: ROD_BASE.y + Math.sin(a) * L };
}
async function castLine() {
  fishing.catchBox.replaceChildren();
  fishing.state = 'casting';
  setFishButton();
  let r;
  try { r = await net.fishCast(); applyAcct(r.acct); } catch (e) { fishing.state = 'idle'; setFishButton(); fishStatus(e.message); return; }
  Sound.swing && Sound.swing();
  const target = { x: rand(480, 820), y: rand(250, 400) };
  fishing.cast = { t: 0, from: rodTip(), to: target };
  fishing.bob = { x: target.x, y: target.y, dip: 0, twitch: 0, flying: true };
  fishStatus('Plask! Vänta... vänta...');
  const biteAt = performance.now() + r.r.wait;
  fishing.nibbleT = rand(1, 2.5);
  fishing.timer = setTimeout(() => {
    if (fishing.state !== 'wait') return;
    fishing.state = 'bite';
    fishing.biteAt = performance.now();
    splash(fishing.bob.x, fishing.bob.y, 16);
    Sound.challenge && Sound.challenge();
    fishStatus('NAPP! Dra upp nu!');
    setFishButton();
    // Hinner man inte dra upp slipper fisken (servern säger "för sent").
    fishing.timer = setTimeout(() => { if (fishing.state === 'bite') reelLine(); }, Shared.FISH_WINDOW_MS + 150);
  }, Math.max(0, biteAt - performance.now()));
}
function splash(x, y, n) {
  fishing.ripples.push({ x, y, r: 4, a: 1 });
  for (let i = 0; i < n; i++) fishing.drops.push({ x, y, vx: rand(-90, 90), vy: rand(-220, -90), a: 1 });
}
async function reelLine() {
  clearTimeout(fishing.timer);
  const was = fishing.state;
  fishing.state = 'reeling';
  setFishButton();
  let r;
  try { r = await net.fishReel(); applyAcct(r.acct); } catch (e) { fishing.state = 'idle'; fishing.bob = null; setFishButton(); fishStatus(e.message); return; }
  const c = r.r;
  const bob = fishing.bob;
  fishing.rod = -0.5; // spöet dras bakåt
  if (c.early || c.late) {
    splash(bob.x, bob.y, 6);
    fishing.catchAnim = { t: 0, miss: true, from: { x: bob.x, y: bob.y } };
    fishStatus(c.early ? 'Du drog upp för tidigt — fisken skrämdes iväg! Vänta tills flötet dras NER.' : 'För sent — fisken slet sig och simmade iväg!');
    if (c.late) fishing.shadows.push({ x: bob.x, y: bob.y + 20, vx: 120, s: 1.2, t: 0, flee: 2 });
    return;
  }
  const f = Shared.FISH_TABLE.find((x) => x.id === c.catch);
  splash(bob.x, bob.y, 22);
  Sound.quest && Sound.quest();
  fishing.log.push(c.catch);
  renderFishLog();
  fishing.catchAnim = { t: 0, from: { x: bob.x, y: bob.y }, icon: c.robot ? '🤖' : f.icon, robot: c.robot && robotById[c.robot] };
  if (c.robot) {
    const def = robotById[c.robot];
    fishing.catchBox.replaceChildren(createCard(myDef(def), { isNew: c.n === 1, reveal: true, n: c.n }));
    celebrate('🎣 EN HAVSROBOT!', `Du fiskade upp ${def.name}!`, true);
    fishStatus(`WOW! Du fiskade upp ${def.name}!`);
  } else {
    fishStatus(`${f.icon} Du fick ${f.name}!${c.coins ? ` +${c.coins} 🪙` : ''}${c.boxes ? ' En hel låda! 🎁' : ''}${c.scrap ? ` +${c.scrap} 🔩` : ''}`);
  }
}
function stepFishing(dt) {
  fishing.t += dt;
  fishing.rod *= Math.exp(-dt * 4); // spöet fjädrar tillbaka
  const bob = fishing.bob;
  if (fishing.cast) {
    const k = (fishing.cast.t += dt / 0.7);
    fishing.rod = k < 0.3 ? -0.6 * (k / 0.3) : 0.35 * (1 - k);
    if (k >= 1) {
      fishing.cast = null;
      bob.flying = false;
      splash(bob.x, bob.y, 10);
      if (fishing.state === 'casting') { fishing.state = 'wait'; setFishButton(); }
    }
  }
  if (bob && !bob.flying) {
    if (fishing.state === 'wait') {
      // Små nafsar — det är inte på riktigt än!
      fishing.nibbleT -= dt;
      if (fishing.nibbleT <= 0) { bob.twitch = 0.25; fishing.nibbleT = rand(1.2, 3); fishing.ripples.push({ x: bob.x, y: bob.y, r: 3, a: 0.6 }); }
    }
    bob.twitch = Math.max(0, bob.twitch - dt);
    const target = fishing.state === 'bite' ? 16 + Math.sin(fishing.t * 30) * 4 : bob.twitch > 0 ? 6 : 0;
    bob.dip += (target - bob.dip) * Math.min(1, dt * 18);
    if (fishing.state === 'bite') { fishing.rod = 0.18 + Math.sin(fishing.t * 25) * 0.05; if (Math.random() < dt * 10) splash(bob.x + rand(-8, 8), bob.y, 2); }
  }
  for (const r of fishing.ripples) { r.r += dt * 40; r.a -= dt * 0.7; }
  fishing.ripples = fishing.ripples.filter((r) => r.a > 0);
  for (const d of fishing.drops) { d.x += d.vx * dt; d.y += d.vy * dt; d.vy += 600 * dt; d.a -= dt * 1.4; }
  fishing.drops = fishing.drops.filter((d) => d.a > 0);
  for (const s of fishing.shadows) {
    s.t += dt;
    s.x += s.vx * dt * (s.flee ? 2 : 1);
    s.y += Math.sin(s.t * 0.7) * 6 * dt;
    if (s.flee) s.flee -= dt;
    if (s.x < 360 || s.x > FW + 40) s.vx *= -1;
  }
  fishing.shadows = fishing.shadows.filter((s) => s.flee === undefined || s.flee > 0);
  const ca = fishing.catchAnim;
  if (ca) {
    ca.t += dt;
    if (ca.t > (ca.miss ? 0.6 : 2.4)) {
      fishing.catchAnim = null;
      fishing.bob = null;
      fishing.state = 'idle';
      setFishButton();
    }
  }
}
function drawFishRobot(c, def, x, y) {
  // Din robot på bryggan, lite förenklad, med spöet i handen.
  const body = def.color;
  c.fillStyle = 'rgba(0,0,0,0.35)';
  c.beginPath(); c.ellipse(x, y + 4, 34, 8, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = shade(body, -40);
  c.fillRect(x - 18, y - 40, 12, 40); // ben
  c.fillRect(x + 6, y - 40, 12, 40);
  c.fillStyle = body;
  c.fillRect(x - 26, y - 100, 52, 62); // kropp
  c.fillStyle = def.accent;
  c.fillRect(x - 26, y - 70, 52, 8);
  c.fillStyle = body;
  c.fillRect(x - 20, y - 140, 40, 36); // huvud
  c.fillStyle = def.eye;
  c.shadowColor = def.eye;
  c.shadowBlur = 12;
  c.fillRect(x - 4, y - 128, 22, 9); // ögonen tittar ut mot sjön
  c.shadowBlur = 0;
  c.fillStyle = shade(body, -25);
  c.fillRect(x + 20, y - 92, 26, 11); // armen mot spöet
}
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, v + amt));
  return `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}
function drawFishing() {
  const c = fishing.ctx;
  const t = fishing.t;
  const night = Shared.isNight(Date.now());
  // Himlen och solen/månen.
  const sky = c.createLinearGradient(0, 0, 0, HORIZON);
  sky.addColorStop(0, night ? '#050a1e' : '#3a8ee8');
  sky.addColorStop(1, night ? '#1a2350' : '#ffd9a0');
  c.fillStyle = sky;
  c.fillRect(0, 0, FW, HORIZON);
  if (night) {
    c.fillStyle = '#ffffff';
    for (let i = 0; i < 60; i++) c.fillRect((i * 151) % FW, (i * 67) % (HORIZON - 30), 2, 2);
    c.fillStyle = '#f4f1d0';
    c.beginPath(); c.arc(720, 60, 26, 0, Math.PI * 2); c.fill();
  } else {
    c.fillStyle = 'rgba(255,240,180,0.9)';
    c.shadowColor = '#ffd36b';
    c.shadowBlur = 40;
    c.beginPath(); c.arc(720, 70, 34, 0, Math.PI * 2); c.fill();
    c.shadowBlur = 0;
    c.fillStyle = 'rgba(255,255,255,0.85)';
    for (let i = 0; i < 4; i++) {
      const cx = ((i * 260 + t * 12) % (FW + 200)) - 100;
      const cy = 40 + (i % 2) * 35;
      for (const [dx, dy, r] of [[0, 0, 22], [22, -8, 26], [46, 0, 20], [24, 8, 22]]) { c.beginPath(); c.arc(cx + dx, cy + dy, r, 0, Math.PI * 2); c.fill(); }
    }
  }
  // Berg och skog på andra sidan sjön.
  c.fillStyle = night ? '#141a33' : '#6b86a8';
  c.beginPath(); c.moveTo(0, HORIZON);
  for (let x = 0; x <= FW; x += 60) c.lineTo(x, HORIZON - 40 - Math.abs(Math.sin(x * 0.011)) * 55);
  c.lineTo(FW, HORIZON); c.fill();
  c.fillStyle = night ? '#0b1a14' : '#2d5a3a';
  for (let x = 0; x < FW; x += 18) {
    const h = 18 + ((x * 7) % 15);
    c.beginPath(); c.moveTo(x, HORIZON); c.lineTo(x + 9, HORIZON - h); c.lineTo(x + 18, HORIZON); c.fill();
  }
  // Sjön.
  const water = c.createLinearGradient(0, HORIZON, 0, FH);
  water.addColorStop(0, night ? '#1c2a55' : '#5fa8d8');
  water.addColorStop(1, night ? '#050a1a' : '#0e3a66');
  c.fillStyle = water;
  c.fillRect(0, HORIZON, FW, FH - HORIZON);
  // Solens/månens spegling.
  c.fillStyle = night ? 'rgba(244,241,208,0.25)' : 'rgba(255,230,160,0.35)';
  for (let y = HORIZON + 6; y < 330; y += 10) {
    const w = 14 + (y - HORIZON) * 0.25 + Math.sin(t * 2 + y) * 6;
    c.fillRect(720 - w / 2 + Math.sin(t * 1.5 + y * 0.1) * 4, y, w, 3);
  }
  // Fiskskuggor under ytan.
  for (const s of fishing.shadows) {
    c.save();
    c.translate(s.x, s.y);
    c.scale(Math.sign(s.vx) * s.s, s.s);
    c.fillStyle = 'rgba(0,15,35,0.35)';
    c.beginPath(); c.ellipse(0, 0, 26, 9, 0, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.moveTo(-22, 0); c.lineTo(-38, -9 + Math.sin(s.t * 8) * 3); c.lineTo(-38, 9 + Math.sin(s.t * 8) * 3); c.fill();
    c.restore();
  }
  // Vågor.
  c.strokeStyle = night ? 'rgba(160,190,255,0.18)' : 'rgba(255,255,255,0.28)';
  c.lineWidth = 2;
  for (let i = 0; i < 26; i++) {
    const y = HORIZON + 12 + ((i * 37) % (FH - HORIZON - 20));
    const x = ((i * 173 + t * (10 + (i % 4) * 5)) % (FW + 100)) - 50;
    const w = 20 + (y - HORIZON) * 0.15;
    c.beginPath(); c.moveTo(x, y); c.quadraticCurveTo(x + w / 2, y - 4, x + w, y); c.stroke();
  }
  // Ringar och stänk.
  for (const r of fishing.ripples) {
    c.strokeStyle = `rgba(255,255,255,${r.a * 0.7})`;
    c.beginPath(); c.ellipse(r.x, r.y, r.r, r.r * 0.35, 0, 0, Math.PI * 2); c.stroke();
  }
  for (const d of fishing.drops) { c.fillStyle = `rgba(220,240,255,${d.a})`; c.fillRect(d.x, d.y, 3, 3); }
  // Bryggan.
  c.fillStyle = '#6b4a2e';
  c.beginPath(); c.moveTo(0, 300); c.lineTo(250, 318); c.lineTo(300, FH); c.lineTo(0, FH); c.fill();
  c.strokeStyle = '#4a311d';
  c.lineWidth = 3;
  for (let i = 1; i < 8; i++) { const y = 300 + i * 25; c.beginPath(); c.moveTo(0, y); c.lineTo(250 + i * 7, y + 18 - i * 2); c.stroke(); }
  c.fillStyle = '#4a311d';
  for (const x of [20, 240]) c.fillRect(x, 300, 12, 40);
  // Roboten och spöet.
  const def = myDef(robotById[game.selectedId]);
  drawFishRobot(c, def, 150, 395);
  const tip = rodTip();
  c.strokeStyle = '#2b2b2b';
  c.lineWidth = 5;
  c.beginPath(); c.moveTo(ROD_BASE.x, ROD_BASE.y);
  const bend = fishing.state === 'bite' ? 40 : 10;
  c.quadraticCurveTo((ROD_BASE.x + tip.x) / 2 + 10, (ROD_BASE.y + tip.y) / 2 - bend * 0.2 + bend, tip.x, tip.y);
  c.stroke();
  c.fillStyle = '#c0c0c0';
  c.beginPath(); c.arc(ROD_BASE.x + 14, ROD_BASE.y - 12, 7, 0, Math.PI * 2); c.fill(); // rullen
  // Linan och flötet.
  const bob = fishing.bob;
  let bx = null;
  let by = null;
  if (fishing.cast) {
    const k = Math.min(1, fishing.cast.t);
    const { from, to } = fishing.cast;
    bx = from.x + (to.x - from.x) * k;
    by = from.y + (to.y - from.y) * k - Math.sin(k * Math.PI) * 120;
  } else if (bob && !fishing.catchAnim) {
    bx = bob.x;
    by = bob.y + bob.dip;
  } else if (fishing.catchAnim) {
    const ca = fishing.catchAnim;
    const k = Math.min(1, ca.t / 0.8);
    bx = ca.from.x + (tip.x + 30 - ca.from.x) * k;
    by = ca.from.y + (tip.y + 40 - ca.from.y) * k - Math.sin(k * Math.PI) * 140;
  }
  if (bx !== null) {
    c.strokeStyle = 'rgba(255,255,255,0.7)';
    c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(tip.x, tip.y);
    const slack = fishing.state === 'bite' ? 0 : 40;
    c.quadraticCurveTo((tip.x + bx) / 2, Math.max(tip.y, by) + slack, bx, by);
    c.stroke();
    const ca = fishing.catchAnim;
    if (ca && !ca.miss) {
      // Fångsten dinglar på kroken.
      c.save();
      c.translate(bx, by + 26);
      c.rotate(Math.sin(t * 12) * 0.4);
      c.font = `${ca.robot ? 56 : 46}px sans-serif`;
      c.textAlign = 'center';
      c.fillText(ca.icon, 0, 18);
      c.restore();
      if (ca.t > 0.8) {
        c.font = 'bold 34px system-ui, sans-serif';
        c.textAlign = 'center';
        c.lineWidth = 6;
        c.strokeStyle = 'rgba(0,0,0,0.6)';
        c.fillStyle = ca.robot ? '#ffe066' : '#ffffff';
        const txt = ca.robot ? `🤖 ${ca.robot.name.toUpperCase()}!` : 'FÅNGST!';
        c.strokeText(txt, FW / 2, 120);
        c.fillText(txt, FW / 2, 120);
      }
    } else {
      // Flötet: rött och vitt, med glimt.
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(bx, by, 8, 0, Math.PI); c.fill();
      c.fillStyle = '#e8322b';
      c.beginPath(); c.arc(bx, by, 8, Math.PI, Math.PI * 2); c.fill();
      c.fillStyle = '#222';
      c.fillRect(bx - 1, by - 16, 2, 8);
    }
  }
  if (fishing.state === 'bite') {
    c.font = 'bold 54px system-ui, sans-serif';
    c.textAlign = 'center';
    c.lineWidth = 8;
    c.strokeStyle = '#7a0000';
    c.fillStyle = '#ffdd33';
    const s = 1 + Math.sin(t * 20) * 0.06;
    c.save(); c.translate(bob.x, bob.y - 60); c.scale(s, s);
    c.strokeText('NAPP!', 0, 0); c.fillText('NAPP!', 0, 0);
    c.restore();
  }
}
byId('btn-fishing-back').addEventListener('click', () => { clearTimeout(fishing.timer); cancelAnimationFrame(fishing.raf); fishing.state = 'idle'; showHub(); });

// ---------- Hamnen: Undervattensvärlden ----------
// Som Monstervärlden (samma gå-omkring-läge, se updateExplore), men på havets botten med
// havsmonstren och Leviatan längst in. Vinner man mot Leviatan kan man få en havsrobot.
function showOcean() {
  if (!game.acct) return;
  byId('btn-explore-back').hidden = false;
  byId('btn-travel').hidden = true;
  game.phase = 'monsters';
  game.arena = arenaById.havet;
  showArenaLabel(game.arena);
  const sea = ROBOTS.filter((r) => r.ocean && !r.oceanBoss);
  const boss = ROBOTS.find((r) => r.oceanBoss);
  const player = new Fighter(applyEquipment(myDef(robotById[game.selectedId])), 60, 1);
  player.z = DEPTH * 0.6;
  heading = 0;
  const monsters = sea.map((def, i) => {
    const m = new Fighter(def, 150 + (i * (W - 300)) / Math.max(1, sea.length - 1), -1);
    m.z = [0.3, -0.3, 0.6, -0.1][i % 4] * DEPTH;
    return m;
  });
  const lev = new Fighter(boss, W * 0.5, -1);
  lev.z = -DEPTH * 0.9;
  monsters.push(lev);
  game.explore = { player, monsters, near: null, attackHeld: true, ocean: true };
  byId('explore-bar').hidden = false;
  byId('explore-hint').textContent = 'Du är på havets botten! Gå med WASD. Leviatan väntar längst in.';
  showScreen(null);
}
const TITAN_TIER = { skill: BOSS_TIERS.medium.skill, enrageMax: 2.2, enrageSeconds: 80, hpMul: 1.5 };
const OCEAN_TIER = { skill: BOSS_TIERS.hard.skill, enrageMax: 2.5, enrageSeconds: 50, hpMul: 2.2 };

// ---------- Hamnen: Försvara staden ----------
// Ett tornförsvar på en egen duk: fiender går längs vägen mot stadsporten till vänster, och du
// bygger robottorn på platserna bredvid vägen för skrot (som du får för varje fiende). Varje
// femte våg kommer en boss. Når för många fram faller porten. Mynt per klarad våg (servern
// godtar inte fler vågor än tiden räcker till, se finishDefense i shared.js).
const TD_W = 900;
const TD_H = 420;
const TD_PATH = [[930, 90], [700, 90], [700, 320], [430, 320], [430, 110], [170, 110], [170, 300], [-20, 300]];
const TD_SLOTS = [[790, 190], [600, 200], [600, 30], [520, 230], [330, 220], [330, 30], [300, 380], [260, 200], [80, 200], [80, 380], [800, 30], [520, 400]];
const TD_TOWERS = {
  laser: { name: 'Laserbot', icon: '🔫', cost: 50, range: 120, rate: 0.35, dmg: 6, color: '#35d0ff' },
  frys: { name: 'Frysbot', icon: '❄', cost: 70, range: 100, rate: 0.9, dmg: 3, slow: 0.5, color: '#bfe8ff' },
  raket: { name: 'Raketbot', icon: '🚀', cost: 110, range: 160, rate: 1.4, dmg: 22, splash: 60, color: '#ff7a1a' },
};
let td = null;
function tdLen() {
  let L = 0;
  for (let i = 1; i < TD_PATH.length; i++) L += Math.hypot(TD_PATH[i][0] - TD_PATH[i - 1][0], TD_PATH[i][1] - TD_PATH[i - 1][1]);
  return L;
}
function tdPos(d) {
  for (let i = 1; i < TD_PATH.length; i++) {
    const [x0, y0] = TD_PATH[i - 1];
    const [x1, y1] = TD_PATH[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    if (d <= seg) return [x0 + ((x1 - x0) * d) / seg, y0 + ((y1 - y0) * d) / seg];
    d -= seg;
  }
  return TD_PATH[TD_PATH.length - 1];
}
async function showDefense(message) {
  if (!game.acct) return;
  game.phase = 'defense';
  showScreen('defense');
  if (td) { cancelAnimationFrame(td.raf); td = null; }
  const box = byId('defense-body');
  box.replaceChildren(
    el('p', 'hint', `Fiender går längs vägen mot stadsporten till vänster. Bygg robottorn på de runda platserna — du får skrot för varje fiende. ${Shared.DEFENSE_COINS} mynt per klarad våg och en låda var ${Shared.DEFENSE_BOX_EVERY}:e. Ditt rekord: ${game.acct.defenseBest} vågor.`),
    worldButton('🛡 Starta försvaret', startDefenseGame),
  );
  byId('defense-status').textContent = message || '';
}
async function startDefenseGame() {
  try { const r = await net.defenseStart(); applyAcct(r.acct); } catch (e) { byId('defense-status').textContent = e.message; return; }
  const box = byId('defense-body');
  box.replaceChildren();
  const bar = el('div', 'td-bar');
  const info = el('span', 'td-info');
  bar.append(info);
  const picks = el('span', 'td-picks');
  for (const [id, t] of Object.entries(TD_TOWERS)) {
    const b = el('button', 'gf-chip', `${t.icon} ${t.name} (${t.cost})`);
    b.type = 'button';
    b.dataset.t = id;
    b.addEventListener('click', () => { td.pick = id; for (const x of picks.children) x.classList.toggle('active', x.dataset.t === id); });
    picks.append(b);
  }
  bar.append(picks, worldButton('🏳 Sluta', () => endDefense(), { secondary: true }));
  const cv = el('canvas', 'td-canvas');
  cv.width = TD_W;
  cv.height = TD_H;
  box.append(bar, cv);
  td = { cv, ctx: cv.getContext('2d'), info, picks, pick: 'laser', scrap: 120, gate: 20, wave: 0, cleared: 0, enemies: [], towers: [], shots: [], spawnLeft: 0, spawnT: 0, pause: 6, last: performance.now(), len: tdLen(), over: false, parts: [], texts: [] };
  picks.firstChild.classList.add('active');
  cv.addEventListener('click', (e) => {
    const rect = cv.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * TD_W;
    const y = ((e.clientY - rect.top) / rect.height) * TD_H;
    const slot = TD_SLOTS.findIndex(([sx, sy]) => Math.hypot(sx - x, sy - y) < 26);
    if (slot < 0 || td.towers.some((t) => t.slot === slot)) return;
    const T = TD_TOWERS[td.pick];
    if (td.scrap < T.cost) { byId('defense-status').textContent = `Du behöver ${T.cost - td.scrap} skrot till för en ${T.name}.`; return; }
    td.scrap -= T.cost;
    td.towers.push({ slot, x: TD_SLOTS[slot][0], y: TD_SLOTS[slot][1], type: td.pick, cd: 0 });
    byId('defense-status').textContent = `${T.name} byggd!`;
  });
  const tick = (now) => {
    if (!td || td.over) return;
    const dt = Math.min(0.05, (now - td.last) / 1000);
    td.last = now;
    stepDefense(dt);
    drawDefense();
    td.raf = requestAnimationFrame(tick);
  };
  td.raf = requestAnimationFrame(tick);
}
function stepDefense(dt) {
  // Ny våg när den förra är klar.
  if (!td.spawnLeft && !td.enemies.length) {
    if (td.wave > td.cleared) { td.cleared = td.wave; td.scrap += 20 + td.wave * 5; td.pause = 3; }
    if (td.cleared >= Shared.DEFENSE_MAX) { endDefense(); return; }
    td.pause -= dt;
    if (td.pause <= 0) { td.wave += 1; td.spawnLeft = 5 + td.wave * 2; td.spawnT = 0; td.bossDue = td.wave % 5 === 0; }
  }
  if (td.spawnLeft > 0) {
    td.spawnT -= dt;
    if (td.spawnT <= 0) {
      td.spawnT = 0.7;
      td.spawnLeft -= 1;
      const boss = td.bossDue && td.spawnLeft === 0;
      const hp = Math.round(18 * 1.17 ** td.wave * (boss ? 8 : 1));
      const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !r.holiday && !r.night && !r.sea && r.id !== 'wildcard');
      const def = pool[Math.floor(Math.random() * pool.length)];
      td.enemies.push({ d: 0, hp, max: hp, speed: (boss ? 55 : 80) + td.wave * 3, slowT: 0, boss, color: def.color, eye: def.eye, scrap: boss ? 40 : 6 });
    }
  }
  for (const e of td.enemies) {
    e.slowT = Math.max(0, e.slowT - dt);
    e.d += e.speed * (e.slowT > 0 ? 0.5 : 1) * dt;
    [e.x, e.y] = tdPos(e.d);
    if (e.d >= td.len) { e.dead = true; td.gate -= e.boss ? 5 : 1; td.gateHit = 0.4; Sound.hit && Sound.hit(); }
  }
  for (const t of td.towers) {
    const T = TD_TOWERS[t.type];
    t.cd -= dt;
    if (t.cd > 0) continue;
    const target = td.enemies.filter((e) => !e.dead && Math.hypot(e.x - t.x, e.y - t.y) < T.range).sort((a, b) => b.d - a.d)[0];
    if (!target) continue;
    t.cd = T.rate;
    t.angle = Math.atan2(target.y - t.y, target.x - t.x);
    t.kick = 0.12;
    td.shots.push({ x0: t.x + Math.cos(t.angle) * 22, y0: t.y + Math.sin(t.angle) * 22, x1: target.x, y1: target.y, t: t.type === 'raket' ? 0.3 : 0.12, max: t.type === 'raket' ? 0.3 : 0.12, color: T.color, splash: T.splash, type: t.type });
    if (T.splash) tdBoom(target.x, target.y, T.splash, '#ff9a2a');
    const hits = T.splash ? td.enemies.filter((e) => !e.dead && Math.hypot(e.x - target.x, e.y - target.y) < T.splash) : [target];
    for (const e of hits) {
      e.hp -= T.dmg;
      if (T.slow) e.slowT = 1.2;
      if (e.hp <= 0 && !e.dead) { e.dead = true; td.scrap += e.scrap; tdBoom(e.x, e.y, e.boss ? 50 : 20, e.color); td.texts.push({ x: e.x, y: e.y - 20, s: `+${e.scrap} 🔩`, t: 1 }); }
    }
  }
  td.enemies = td.enemies.filter((e) => !e.dead);
  for (const s of td.shots) s.t -= dt;
  for (const t of td.towers) t.kick = Math.max(0, (t.kick || 0) - dt);
  for (const p of td.parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.92; p.vy *= 0.92; p.t -= dt; }
  td.parts = td.parts.filter((p) => p.t > 0);
  for (const x of td.texts) { x.y -= 30 * dt; x.t -= dt; }
  td.texts = td.texts.filter((x) => x.t > 0);
  td.gateHit = Math.max(0, (td.gateHit || 0) - dt);
  td.time = (td.time || 0) + dt;
  td.shots = td.shots.filter((s) => s.t > 0);
  if (td.gate <= 0) endDefense();
}
function tdBoom(x, y, r, color) {
  for (let i = 0; i < 14; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = rand(40, 40 + r * 4);
    td.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: rand(0.3, 0.6), c: Math.random() < 0.5 ? color : '#ffe066' });
  }
}
// Bakgrunden (gräs, blommor, vägen och slottet) ritas en gång till en egen duk.
let tdBg = null;
function tdBackground() {
  if (tdBg) return tdBg;
  const cv = document.createElement('canvas');
  cv.width = TD_W;
  cv.height = TD_H;
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, 0, TD_H);
  g.addColorStop(0, '#4d8a3a');
  g.addColorStop(1, '#3a7030');
  c.fillStyle = g;
  c.fillRect(0, 0, TD_W, TD_H);
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 900; i++) { c.fillStyle = rnd() < 0.5 ? 'rgba(90,150,60,0.6)' : 'rgba(40,90,30,0.5)'; c.fillRect(rnd() * TD_W, rnd() * TD_H, 2, 4); }
  for (let i = 0; i < 40; i++) { c.fillStyle = ['#ffe066', '#ff8ac0', '#ffffff'][i % 3]; c.beginPath(); c.arc(rnd() * TD_W, rnd() * TD_H, 2.5, 0, Math.PI * 2); c.fill(); }
  // Vägen: grus med kanter.
  const path = () => { c.beginPath(); TD_PATH.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); };
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.strokeStyle = '#6b5233'; c.lineWidth = 44; path(); c.stroke();
  c.strokeStyle = '#b8955e'; c.lineWidth = 36; path(); c.stroke();
  c.strokeStyle = 'rgba(120,90,50,0.35)'; c.lineWidth = 2; c.setLineDash([3, 9]);
  for (const off of [-8, 8]) { c.save(); c.translate(0, off); path(); c.stroke(); c.restore(); }
  c.setLineDash([]);
  // Träd i hörnen.
  for (const [x, y] of [[860, 380], [880, 260], [40, 40], [260, 400], [560, 400], [380, 30]]) {
    c.fillStyle = 'rgba(0,0,0,0.25)'; c.beginPath(); c.ellipse(x + 4, y + 14, 16, 6, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#5a3d26'; c.fillRect(x - 3, y, 6, 14);
    c.fillStyle = '#2f7a3a'; c.beginPath(); c.arc(x, y - 4, 15, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#3d9a4a'; c.beginPath(); c.arc(x - 4, y - 8, 9, 0, Math.PI * 2); c.fill();
  }
  // Slottet vid stadsporten.
  c.fillStyle = '#8a8f9c';
  c.fillRect(0, 240, 46, 120);
  c.fillStyle = '#9aa0ad';
  for (let x = 0; x < 46; x += 12) c.fillRect(x, 230, 8, 12);
  c.fillStyle = '#5a3d26';
  c.beginPath(); c.moveTo(14, 360); c.lineTo(14, 312); c.arc(28, 312, 14, Math.PI, 0); c.lineTo(42, 360); c.fill();
  c.fillStyle = '#ff4d4d';
  c.beginPath(); c.moveTo(22, 200); c.lineTo(22, 232); c.lineTo(24, 232); c.lineTo(24, 214); c.lineTo(40, 207); c.lineTo(24, 200); c.fill();
  tdBg = cv;
  return cv;
}
function drawTdEnemy(c, e) {
  const r = e.boss ? 17 : 10;
  const step = Math.sin(td.time * 14 + e.d * 0.1);
  c.fillStyle = 'rgba(0,0,0,0.3)';
  c.beginPath(); c.ellipse(e.x, e.y + r + 2, r, r * 0.35, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#2a2f3a';
  c.fillRect(e.x - r * 0.6, e.y + r * 0.3 + step * 2, r * 0.45, r * 0.8);
  c.fillRect(e.x + r * 0.15, e.y + r * 0.3 - step * 2, r * 0.45, r * 0.8);
  c.fillStyle = e.color;
  c.fillRect(e.x - r, e.y - r * 0.6, r * 2, r * 1.2);
  c.fillRect(e.x - r * 0.7, e.y - r * 1.4, r * 1.4, r * 0.8);
  c.fillStyle = e.slowT > 0 ? '#bfe8ff' : e.eye;
  c.shadowColor = c.fillStyle;
  c.shadowBlur = 6;
  c.fillRect(e.x - r * 0.5, e.y - r * 1.15, r, r * 0.25);
  c.shadowBlur = 0;
  if (e.boss) { c.font = '16px sans-serif'; c.textAlign = 'center'; c.fillText('👑', e.x, e.y - r * 1.5); }
  if (e.slowT > 0) { c.fillStyle = 'rgba(191,232,255,0.35)'; c.fillRect(e.x - r - 2, e.y - r * 1.5, r * 2 + 4, r * 2.4); }
  c.fillStyle = '#300';
  c.fillRect(e.x - r, e.y - r * 1.4 - 8, r * 2, 4);
  c.fillStyle = e.hp > e.max * 0.5 ? '#5ad15a' : e.hp > e.max * 0.25 ? '#ffd93d' : '#ff4d4d';
  c.fillRect(e.x - r, e.y - r * 1.4 - 8, (r * 2 * Math.max(0, e.hp)) / e.max, 4);
}
function drawTdTower(c, t) {
  const T = TD_TOWERS[t.type];
  const a = t.angle || -Math.PI / 2;
  c.fillStyle = 'rgba(0,0,0,0.3)';
  c.beginPath(); c.ellipse(t.x + 3, t.y + 6, 20, 9, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#6a7080';
  c.beginPath(); c.arc(t.x, t.y, 19, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#8a909c';
  c.beginPath(); c.arc(t.x, t.y, 15, 0, Math.PI * 2); c.fill();
  c.save();
  c.translate(t.x, t.y);
  c.rotate(a);
  const back = (t.kick || 0) * 30;
  c.fillStyle = '#2a2f3a';
  if (t.type === 'raket') { c.fillRect(2 - back, -8, 22, 6); c.fillRect(2 - back, 2, 22, 6); }
  else c.fillRect(4 - back, -3, t.type === 'frys' ? 18 : 24, 6);
  c.fillStyle = T.color;
  c.beginPath(); c.arc(0, 0, 10, 0, Math.PI * 2); c.fill();
  c.restore();
  c.font = '12px sans-serif';
  c.textAlign = 'center';
  c.fillText(T.icon, t.x, t.y + 4);
}
function drawDefense() {
  const { ctx } = td;
  ctx.drawImage(tdBackground(), 0, 0);
  if (td.gateHit > 0) { ctx.fillStyle = `rgba(255,0,0,${td.gateHit * 0.6})`; ctx.fillRect(0, 220, 60, 150); }
  // Lediga platser: stenplattor som lyser lite när man har råd med valt torn.
  const afford = td.scrap >= TD_TOWERS[td.pick].cost;
  TD_SLOTS.forEach(([x, y], i) => {
    if (td.towers.some((t) => t.slot === i)) return;
    ctx.fillStyle = 'rgba(160,160,170,0.55)';
    ctx.beginPath(); ctx.arc(x, y, 19, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = afford ? `rgba(255,255,255,${0.5 + Math.sin(td.time * 4) * 0.3})` : 'rgba(80,80,90,0.8)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.arc(x, y, 21, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('+', x, y + 6);
  });
  const sorted = [...td.enemies].sort((a, b) => a.y - b.y);
  for (const e of sorted) drawTdEnemy(ctx, e);
  for (const t of td.towers) drawTdTower(ctx, t);
  for (const s of td.shots) {
    const k = 1 - s.t / s.max;
    if (s.type === 'raket') {
      const x = s.x0 + (s.x1 - s.x0) * k;
      const y = s.y0 + (s.y1 - s.y0) * k - Math.sin(k * Math.PI) * 40;
      ctx.fillStyle = '#ffcc66';
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(200,200,200,0.5)';
      ctx.beginPath(); ctx.arc(x - (s.x1 - s.x0) * 0.05, y + 4, 4, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.type === 'frys' ? 5 : 3;
      ctx.shadowColor = s.color;
      ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.moveTo(s.x0, s.y0); ctx.lineTo(s.x1, s.y1); ctx.stroke();
      ctx.shadowBlur = 0;
    }
  }
  for (const p of td.parts) { ctx.globalAlpha = Math.min(1, p.t * 3); ctx.fillStyle = p.c; ctx.fillRect(p.x - 2, p.y - 2, 4, 4); }
  ctx.globalAlpha = 1;
  ctx.font = 'bold 14px system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (const x of td.texts) { ctx.globalAlpha = Math.min(1, x.t * 2); ctx.fillStyle = '#ffe066'; ctx.fillText(x.s, x.x, x.y); }
  ctx.globalAlpha = 1;
  // Infopanel upptill.
  ctx.fillStyle = 'rgba(10,15,30,0.7)';
  ctx.fillRect(TD_W / 2 - 210, 6, 420, 30);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 16px system-ui, sans-serif';
  const boss = td.wave % 5 === 0 && td.spawnLeft > 0;
  ctx.fillText(`🌊 Våg ${td.wave}${boss ? ' — BOSS!' : ''}   🏰 ${Math.max(0, td.gate)}   🔩 ${td.scrap}`, TD_W / 2, 27);
  if (td.pause > 0 && !td.enemies.length && !td.spawnLeft) {
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    const txt = td.wave ? `Våg ${td.wave + 1} kommer om ${Math.ceil(td.pause)}...` : `Bygg torn! Första vågen om ${Math.ceil(td.pause)}...`;
    ctx.strokeText(txt, TD_W / 2, TD_H / 2);
    ctx.fillText(txt, TD_W / 2, TD_H / 2);
  }
  td.info.textContent = `🌊 Våg ${td.wave} · 🏰 Porten ${Math.max(0, td.gate)} · 🔩 Skrot ${td.scrap}`;
}
async function endDefense() {
  if (!td || td.over) return;
  td.over = true;
  cancelAnimationFrame(td.raf);
  const waves = td.cleared;
  td = null;
  let r;
  try { r = await net.defenseFinish(waves); applyAcct(r.acct); } catch (e) { showDefense(e.message); return; }
  const res = r.r;
  if (res.best && res.waves >= 5) celebrate('🛡 NYTT REKORD!', `${res.waves} vågor!`, res.waves >= 15);
  showDefense(`Försvaret är slut! Du klarade ${res.waves} ${res.waves === 1 ? 'våg' : 'vågor'} och fick ${res.coins} mynt${res.scrap ? ` och ${res.scrap} skrot` : ''}${res.boxes ? ` och ${res.boxes} ${res.boxes === 1 ? 'låda' : 'lådor'}` : ''}.${res.best ? ' Nytt rekord!' : ''}`);
}
byId('btn-defense-back').addEventListener('click', () => { if (td) endDefense(); showHub(); });

// ---------- Skattjakten ----------
// Skattkartan (en portal i Hamnen) visar dagens ledtrådar. Kistorna ligger på riktigt i staden:
// gå dit och tryck MELLANSLAG/J för att gräva (se updateHub och treasureNear).
const TREASURE_RANGE = 45;
function treasureNear(p) {
  if (REMOVED_STATIONS.has('treasure')) return null;
  for (const t of (game.acct && game.acct.treasure) || []) {
    if (!t.found && Math.hypot(t.x - p.x, t.z - p.z) < TREASURE_RANGE) return { treasure: t.i, x: t.x, z: t.z };
  }
  return null;
}
function showTreasureMap(message) {
  game.phase = 'treasure';
  showScreen('treasure');
  byId('treasure-status').textContent = message || '';
  const box = byId('treasure-body');
  box.replaceChildren();
  const list = game.acct.treasure || [];
  const found = list.filter((t) => t.found).length;
  box.append(el('p', 'xmas-count', `🗺 Dagens skattkarta: ${found} av ${list.length} kistor hittade`));
  const map = el('div', 'tmap');
  for (const t of list) {
    const dot = el('span', `tmap-x${t.found ? ' found' : ''}`, t.found ? '✓' : '✖');
    // Kartan är lite slarvig: krysset hamnar ungefär där kistan är.
    dot.style.left = `${((t.x + ((t.i * 37) % 60) - 30) / HUB_W) * 100}%`;
    dot.style.top = `${50 + ((t.z / DEPTH) * 42)}%`;
    map.append(dot);
  }
  box.append(map);
  for (const t of list) box.append(el('p', t.found ? 'hint' : 'tclue', `${t.found ? '✓' : `${t.i + 1}.`} Kistan ligger ${t.clue}.${t.found ? ' (hittad!)' : ''}`));
  box.append(el('p', 'hint', `Gå dit i staden och tryck MELLANSLAG/J när det glittrar i marken. Varje kista ger ${Shared.TREASURE_COINS} mynt — hittar du alla får du en låda! Nya kistor göms varje dag.`));
}
byId('btn-treasure-back').addEventListener('click', showHub);
async function digTreasure(i) {
  let r;
  try { r = await net.treasureDig(i); applyAcct(r.acct); } catch (e) { byId('explore-hint').textContent = e.message; return; }
  Sound.quest && Sound.quest();
  celebrate('💰 DU HITTADE EN SKATT!', r.r.all ? `+${r.r.coins} mynt — och alla kistor hittade: en låda!` : `+${r.r.coins} mynt!`, r.r.all);
  byId('explore-hint').textContent = r.r.all ? '💰 Du har hittat alla dagens kistor! Nya göms i morgon.' : '💰 En skatt! Titta på skattkartan i Hamnen för nästa ledtråd.';
}

// ---------- Hamnen: Robotkortspelet ----------
// Datorn lägger ett kort öppet, du svarar med ett av dina fem. Starkast (med typfördel) vinner
// rundan, först till tre vinner spelet. Allt avgörs av servern (se startCards/playCard).
// Kortduellen: båda korten flyger in mot varandra, styrkan räknas upp, vinnaren lyser och
// förloraren skakar — sedan fortsätter spelet.
let cardBusy = false;
function showCardClash(round, score) {
  return new Promise((done) => {
    const me = robotById[round.me];
    const them = robotById[round.ai];
    const wrap = el('div', 'clash');
    const side = (def, power, cls, label) => {
      const s = el('div', `clash-side ${cls}`);
      const num = el('div', 'clash-power', '⚡ 0');
      s.append(el('div', 'clash-label', label), createCard(myDef(def), { compact: true }), num);
      return { s, num, power };
    };
    const a = side(them, round.theirs, 'theirs', 'Datorn');
    const b = side(me, round.mine, 'mine', 'Du');
    wrap.append(a.s, el('div', 'clash-vs', 'VS'), b.s);
    document.body.append(wrap);
    Sound.swing && Sound.swing();
    const t0 = performance.now();
    const count = (now) => {
      const k = Math.min(1, (now - t0 - 400) / 600);
      if (k > 0) { a.num.textContent = `⚡ ${Math.round(a.power * k)}`; b.num.textContent = `⚡ ${Math.round(b.power * k)}`; }
      if (k < 1) requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
    setTimeout(() => {
      wrap.classList.add('hit');
      Sound.hit && Sound.hit();
      if (round.winner === 0) { b.s.classList.add('win'); a.s.classList.add('lose'); }
      else if (round.winner === 1) { a.s.classList.add('win'); b.s.classList.add('lose'); }
      const msg = round.winner === 0 ? 'DU VANN RUNDAN!' : round.winner === 1 ? 'DATORN VANN RUNDAN' : 'OAVGJORT';
      wrap.append(el('div', `clash-result ${round.winner === 0 ? 'good' : ''}`, `${msg}  ${score[0]}–${score[1]}`));
    }, 1100);
    setTimeout(() => { wrap.remove(); done(); }, 2400);
  });
}
function cardBadge(def, other) {
  const p = Shared.cardPower(def);
  const mul = other ? Shared.typeMultiplier(def.types, other.types) : 1;
  return `⚡ ${p}${mul > 1 ? ' 🔺' : mul < 1 ? ' 🔻' : ''}`;
}
async function showCards(message) {
  if (!game.acct) return;
  game.phase = 'cards';
  showScreen('cards');
  byId('cards-status').textContent = message || '';
  renderCardGame(game.acct.cards);
}
function renderCardGame(c, last) {
  const box = byId('cards-body');
  box.replaceChildren();
  if (!c) {
    box.append(el('p', 'hint', `Fem av dina robotar blir kort. Datorn lägger ett kort öppet och du väljer vilket av dina du svarar med. Varje kort har en styrka (⚡) — och har din typ fördel (🔺) blir den större. Först till tre vunna rundor! Vinst ger ${Shared.CARD_COINS} mynt (${game.acct.cardWinsLeft} vinster med mynt kvar i dag).`));
    box.append(worldButton('🃏 Ge mig korten!', async () => {
      let r;
      try { r = await net.cardsStart(); applyAcct(r.acct); } catch (e) { byId('cards-status').textContent = e.message; return; }
      byId('cards-status').textContent = '';
      renderCardGame(r.r.cards);
    }));
    return;
  }
  const ai = c.next && robotById[c.next];
  box.append(el('p', 'xmas-count', `Du ${c.score[0]} – ${c.score[1]} Datorn`));
  if (last) {
    const me = robotById[last.me];
    const them = robotById[last.ai];
    box.append(el('p', last.winner === 0 ? 'tclue' : 'hint', `${me.name} (⚡${last.mine}) mot ${them.name} (⚡${last.theirs}): ${last.winner === 0 ? 'du vann rundan! ✅' : last.winner === 1 ? 'datorn vann rundan ❌' : 'oavgjort'}`));
  }
  if (ai) {
    box.append(el('p', 'quests-title', 'Datorn lägger:'));
    const aiWrap = el('div', 'card-slot');
    aiWrap.append(createCard(myDef(ai), { compact: true }), el('span', 'card-power', cardBadge(ai)));
    box.append(aiWrap);
  }
  box.append(el('p', 'quests-title', 'Välj ditt kort:'));
  const hand = el('div', 'xmas-robots');
  c.hand.forEach((id, i) => {
    const def = robotById[id];
    const used = c.used.includes(i);
    const wrap = el('div', `card-slot${used ? ' used' : ' pickable'}`);
    wrap.append(createCard(myDef(def), { compact: true, locked: used }), el('span', 'card-power', used ? 'spelad' : cardBadge(def, ai)));
    if (!used) wrap.addEventListener('click', async () => {
      let r;
      if (cardBusy) return;
      cardBusy = true;
      try { r = await net.cardsPlay(i); applyAcct(r.acct); } catch (e) { cardBusy = false; byId('cards-status').textContent = e.message; return; }
      const res = r.r;
      await showCardClash(res.round, res.score);
      cardBusy = false;
      if (res.over) {
        if (res.won) { celebrate('🃏 DU VANN KORTSPELET!', res.coins ? `+${res.coins} mynt!` : 'Bra spelat!', false); }
        renderCardGame(null);
        byId('cards-status').textContent = `${res.won ? '🏆 Du vann' : '😕 Datorn vann'} med ${res.score[0]}–${res.score[1]}!${res.coins ? ` +${res.coins} 🪙` : ''} Sista rundan: ${robotById[res.round.me].name} (⚡${res.round.mine}) mot ${robotById[res.round.ai].name} (⚡${res.round.theirs}).`;
        return;
      }
      renderCardGame(res.cards, res.round);
    });
    hand.append(wrap);
  });
  box.append(hand);
}
byId('btn-cards-back').addEventListener('click', showHub);

// ---------- Rymdhamnen: Raketen och månen ----------
// Raketen byggs en gång. Sedan flyger man till månen: ett gå-omkring-läge som Undervattensvärlden,
// med månmonster och Månedraken längst in. Vinster kan ge rymdrobotar (se finishMatch i shared.js).
function showRocket(message) {
  if (!game.acct) return;
  game.phase = 'rocket';
  showScreen('rocket');
  byId('rocket-status').textContent = message || '';
  const box = byId('rocket-body');
  box.replaceChildren();
  if (!game.acct.rocket) {
    box.append(el('p', 'hint', `Bygg en raket för ${Shared.ROCKET_PRICE} mynt och flyg till månen! Där bor månmonster — och längst in Månedraken. Slår du dem kan du få en av fyra rymdrobotar (Månens gudinna är gudomlig).`));
    box.append(worldButton(`🔧 Bygg raketen (${Shared.ROCKET_PRICE} 🪙)`, async () => {
      try { const r = await net.rocketBuild(); applyAcct(r.acct); } catch (e) { byId('rocket-status').textContent = e.message; return; }
      celebrate('🚀 RAKETEN ÄR KLAR!', 'Nu kan du flyga till månen!', false);
      showRocket();
    }, { disabled: (game.acct.coins || 0) < Shared.ROCKET_PRICE }));
    return;
  }
  box.append(el('p', 'rocket-art', '🚀'));
  box.append(el('p', 'hint', `Din raket står redo! På månen är tyngdkraften låg — du hoppar jättehögt. Varje vinst mot ett månmonster ger ${Math.round(Shared.MOON_ROBOT_CHANCE * 100)} % chans till en rymdrobot, och Månedraken ger ${Math.round(Shared.MOON_BOSS_CHANCE * 100)} % chans till en av de finaste.`));
  box.append(worldButton('🌙 Flyg till månen!', showMoon));
}
byId('btn-rocket-back').addEventListener('click', showHub);
function showMoon() {
  if (!game.acct || !game.acct.rocket) return;
  byId('btn-explore-back').hidden = false;
  byId('btn-travel').hidden = true;
  game.phase = 'monsters';
  game.arena = arenaById.manen;
  showArenaLabel(game.arena);
  const list = ROBOTS.filter((r) => r.moonMonster && !r.moonBoss);
  const boss = ROBOTS.find((r) => r.moonBoss);
  const player = new Fighter(applyEquipment(myDef(robotById[game.selectedId])), 60, 1);
  player.z = DEPTH * 0.6;
  heading = 0;
  const monsters = list.map((def, i) => {
    const m = new Fighter(def, 200 + (i * (W - 400)) / Math.max(1, list.length - 1), -1);
    m.z = [0.3, -0.4, 0.5][i % 3] * DEPTH;
    return m;
  });
  const drake = new Fighter(boss, W * 0.5, -1);
  drake.z = -DEPTH * 0.9;
  monsters.push(drake);
  game.explore = { player, monsters, near: null, attackHeld: true, moon: true };
  byId('explore-bar').hidden = false;
  byId('explore-hint').textContent = 'Du är på månen! Gå med WASD och hoppa högt. Månedraken väntar längst in.';
  showScreen(null);
}

// ---------- Robotolympiaden ----------
// Fyra grenar i rad. Servern håller reda på grenen och poängen (acct.olympics).
const OLYMPIC_NAMES = { race: '🏁 Robotrace', sumo: '🥋 Sumo', soccer: '⚽ Fotboll', flag: '🚩 Ta flaggan' };
function showOlympics(message) {
  if (!game.acct) return;
  game.phase = 'olympics';
  showScreen('olympics');
  byId('olympics-status').textContent = message || '';
  const box = byId('olympics-body');
  box.replaceChildren();
  const o = game.acct.olympics;
  const at = o ? o.at : 0;
  box.append(el('p', 'hint', 'Fyra grenar i rad! Vinst ger 3 poäng, förlust 1 poäng. Efter sista grenen: 🥇 guld (10+ poäng), 🥈 silver (8+) eller 🥉 brons (6+) — med mynt och lådor.'));
  if (o) box.append(el('p', 'xmas-count', `Poäng: ${o.points}`));
  const list = el('div', 'olympic-list');
  Shared.OLYMPICS.forEach((id, i) => {
    const res = o && o.results[i];
    const state = i < at ? (res ? '✅ vann (+3)' : '❌ förlorade (+1)') : i === at ? '👉 nästa gren' : '';
    list.append(el('p', i === at ? 'tclue' : 'hint', `${i + 1}. ${OLYMPIC_NAMES[id]} ${state}`));
  });
  box.append(list);
  const buttons = el('div', 'buttons');
  buttons.append(worldButton(o ? `▶ Spela ${OLYMPIC_NAMES[Shared.OLYMPICS[at]]}` : '🏅 Starta olympiaden!', () => startMatch('olympics')));
  if (o) buttons.append(worldButton('↺ Börja om', async () => {
    try { const r = await net.olympicsQuit(); applyAcct(r.acct); } catch (e) { byId('olympics-status').textContent = e.message; return; }
    showOlympics('Olympiaden börjar om från första grenen.');
  }, { secondary: true }));
  box.append(buttons);
}
byId('btn-olympics-back').addEventListener('click', showHub);
function olympicsText(r) {
  const o = r.olympics;
  if (!o) return '';
  if (!o.done) return ` 🏅 Olympiaden: ${o.points} poäng efter ${o.event + 1} av ${Shared.OLYMPICS.length} grenar.`;
  const m = Shared.OLYMPIC_MEDALS.find((x) => x.id === o.medal);
  if (!m) return ` 🏅 Olympiaden är slut: ${o.points} poäng — ingen medalj den här gången. Försök igen!`;
  celebrate(`${m.icon} ${m.name.toUpperCase()} I OLYMPIADEN!`, `${o.points} poäng! +${m.coins} mynt och ${m.boxes} ${m.boxes === 1 ? 'låda' : 'lådor'}`, m.id === 'guld');
  return ` ${m.icon} Olympiaden är slut: ${o.points} poäng — du tog ${m.name.toLowerCase()}! +${m.coins} mynt och ${m.boxes} ${m.boxes === 1 ? 'låda' : 'lådor'}.`;
}

// ---------- Kodmaskinen ----------
function showCodes(message) {
  if (!game.acct) return;
  game.phase = 'codes';
  showScreen('codes');
  byId('codes-status').textContent = message || '';
  const box = byId('codes-body');
  box.replaceChildren();
  box.append(el('p', 'hint', 'Har du en hemlig kod? Skriv in den här! Varje kod fungerar en gång.'));
  const input = el('input', 'code-input');
  input.type = 'text';
  input.maxLength = 30;
  input.placeholder = 'HEMLIG KOD';
  input.autocomplete = 'off';
  const go = async () => {
    let r;
    try { r = await net.redeemCode(input.value); applyAcct(r.acct); } catch (e) { byId('codes-status').textContent = `🔒 ${e.message}`; return; }
    if (r.r.robot) rewardItem('HEMLIG KOD!', robotById[r.r.robot], { isNew: invCount(r.r.robot) === 1, n: invCount(r.r.robot) });
    else celebrate('🔑 KODEN FUNGERADE!', `Du fick ${r.r.text}!`, false);
    showCodes(`🔓 Koden fungerade! Du fick ${r.r.text}.`);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); e.stopPropagation(); });
  box.append(input, worldButton('🔑 Lås upp', go));
  input.focus();
}
byId('btn-codes-back').addEventListener('click', showHub);

// ---------- Robotbanken ----------
function showBank(message) {
  if (!game.acct) return;
  game.phase = 'bank';
  showScreen('bank');
  byId('bank-status').textContent = message || '';
  const box = byId('bank-body');
  box.replaceChildren();
  const b = game.acct.bank;
  box.append(el('p', 'xmas-count', `🏦 På banken: ${b.coins} mynt · 👛 I fickan: ${game.acct.coins} mynt`));
  if (b.lastInterest) box.append(el('p', 'tclue', `Senaste räntan: +${b.lastInterest} mynt 🎉`));
  box.append(el('p', 'hint', `Pengar på banken växer med ${Math.round(Shared.BANK_RATE * 100)} % varje dag (högst ${Shared.BANK_MAX_INTEREST} mynt per dag). Ju mer du sparar, desto mer växer det!`));
  const input = el('input', 'code-input');
  input.type = 'number';
  input.min = '1';
  input.placeholder = 'Antal mynt';
  input.addEventListener('keydown', (e) => e.stopPropagation());
  const move = async (n) => {
    let r;
    try { r = await net.bankMove(n); applyAcct(r.acct); } catch (e) { byId('bank-status').textContent = e.message; return; }
    showBank(n > 0 ? `Du satte in ${n} mynt.` : `Du tog ut ${-n} mynt.`);
  };
  const amount = () => Math.floor(Number(input.value)) || 0;
  const buttons = el('div', 'buttons');
  buttons.append(
    worldButton('⬇ Sätt in', () => move(amount())),
    worldButton('⬆ Ta ut', () => move(-amount())),
    worldButton('Sätt in allt', () => move(game.acct.coins), { secondary: true, disabled: !game.acct.coins }),
    worldButton('Ta ut allt', () => move(-b.coins), { secondary: true, disabled: !b.coins }),
  );
  box.append(input, buttons);
}
byId('btn-bank-back').addEventListener('click', showHub);

// ---------- Robotzoot ----------
// Välj upp till ZOO_SIZE robotar att ställa ut. Inloggad kan man besöka andras zoo och ge stjärnor.
function showZoo(message) {
  if (!game.acct) return;
  game.phase = 'zoo';
  showScreen('zoo');
  byId('zoo-status').textContent = message || '';
  const box = byId('zoo-body');
  box.replaceChildren();
  const mine = game.acct.zoo || [];
  const stars = el('p', 'xmas-count', `🦁 Ditt zoo: ${mine.length} av ${Shared.ZOO_SIZE} robotar`);
  box.append(stars);
  if (net.username) net.zooVisit(net.username).then((z) => { stars.textContent += ` · ⭐ ${z.stars} stjärnor`; }).catch(() => {});
  const cage = el('div', 'xmas-robots');
  for (const id of mine) cage.append(createCard(myDef(robotById[id]), { compact: true }));
  if (!mine.length) cage.append(el('p', 'hint', 'Zoot är tomt — välj robotar nedanför!'));
  box.append(cage);
  box.append(el('p', 'quests-title', 'Välj robotar att ställa ut (klicka):'));
  const picks = el('div', 'zoo-picks');
  for (const def of ROBOTS) {
    if (def.monster || !invCount(def.id)) continue;
    const on = mine.includes(def.id);
    const chip = el('button', `gf-chip${on ? ' active' : ''}`, def.name);
    chip.type = 'button';
    chip.addEventListener('click', async () => {
      const ids = on ? mine.filter((x) => x !== def.id) : [...mine, def.id];
      if (ids.length > Shared.ZOO_SIZE) { byId('zoo-status').textContent = `Zoot har bara plats för ${Shared.ZOO_SIZE} robotar.`; return; }
      try { const r = await net.zooSet(ids); applyAcct(r.acct); } catch (e) { byId('zoo-status').textContent = e.message; return; }
      showZoo();
    });
    picks.append(chip);
  }
  box.append(picks);
  box.append(el('p', 'quests-title', 'Besök en kompis zoo:'));
  const input = el('input', 'code-input');
  input.placeholder = 'Användarnamn';
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') visit(); });
  const visitBox = el('div', '');
  const visit = async () => {
    let z;
    try { z = await net.zooVisit(input.value.trim()); } catch (e) { byId('zoo-status').textContent = e.message; return; }
    visitBox.replaceChildren(el('p', 'xmas-count', `🦁 ${z.name}s zoo · ⭐ ${z.stars} stjärnor`));
    const c = el('div', 'xmas-robots');
    for (const id of z.zoo) if (robotById[id]) c.append(createCard(robotById[id], { compact: true }));
    if (!z.zoo.length) c.append(el('p', 'hint', 'Det här zoot är tomt.'));
    visitBox.append(c, worldButton('⭐ Ge en stjärna', async () => {
      try { const r = await net.zooStar(z.name); byId('zoo-status').textContent = `⭐ Tack! ${z.name}s zoo har nu ${r.stars} stjärnor.`; } catch (e) { byId('zoo-status').textContent = e.message; }
    }));
  };
  box.append(input, worldButton('🚶 Besök', visit), visitBox);
}
byId('btn-zoo-back').addEventListener('click', showHub);

// ---------- Vädret i Robotstaden ----------
// Samma väder för alla (Shared.cityWeather byts var 20:e minut). Regn och snö faller i staden,
// åskan blixtrar, och väderroboten för vädret går omkring bland stadsrobotarna.
const CITY_WEATHER_FALL = {
  rain: { color: '#9ec8ff', size: 3, speed: 520 },
  thunder: { color: '#9ec8ff', size: 3, speed: 620 },
  snow: { color: '#ffffff', size: 6, speed: 50 },
};
const CITY_WEATHER_TEXT = {
  rain: '🌧 Det regnar i staden',
  snow: '❄ Det snöar i staden',
  thunder: '⛈ Åskväder i staden',
  sun: '☀ Hetta i staden',
};
function weatherHint() {
  const w = Shared.cityWeather(Date.now());
  if (!w) return '';
  const bot = Shared.weatherBotFor(Date.now());
  return ` ${CITY_WEATHER_TEXT[w]}${bot ? ` — ${robotById[bot].name} är ute! Hitta och besegra den!` : '.'}`;
}

// ---------- Husdjuren i staden ----------
// Ditt husdjur (acct.pet) följer efter dig i Robotstaden, och nosar upp skatter i närheten.
function updateHubPet(dt) {
  const hub = game.hub;
  const id = game.acct && game.acct.pet;
  if (!id || !PET_STATS[id]) { hub.pet = null; return; }
  const p = hub.player;
  if (!hub.pet || hub.pet.id !== id) hub.pet = { id, x: p.x - 50, y: FLOOR, z: p.z + 30, t: 0, cd: 0, facing: 1, moving: false };
  hub.pet.scale = Shared.PET_STAGES[Shared.petStage((game.acct.petXp || {})[id])].scale;
  const pet = hub.pet;
  const st = PET_STATS[id];
  pet.t += dt;
  const tx = p.x - p.facing * 55;
  const tz = p.z + 35;
  const dx = tx - pet.x;
  const dz = tz - pet.z;
  const dist = Math.hypot(dx, dz);
  pet.moving = dist > 10;
  if (pet.moving) {
    const step = Math.min(dist, Math.max(st.speed, p.def.speed * 1.2) * dt);
    pet.x += (dx / dist) * step;
    pet.z += (dz / dist) * step;
    if (Math.abs(dx) > 4) pet.facing = Math.sign(dx);
  }
  pet.y = st.fly ? FLOOR - 70 + Math.sin(pet.t * 4) * 8 : FLOOR;
  // Nosar: en ofunnen skattkista inom PET_SNIFF.
  pet.sniff = (game.acct.treasure || []).some((t) => !t.found && Math.hypot(t.x - p.x, t.z - p.z) < (id === 'uggla' ? PET_SNIFF * 2 : PET_SNIFF));
}
const PET_SNIFF = 400;

// ---------- Lyckohjulet ----------
function showWheel(message) {
  if (!game.acct) return;
  game.phase = 'wheel';
  showScreen('wheel');
  byId('wheel-status').textContent = message || '';
  const box = byId('wheel-body');
  box.replaceChildren();
  const cv = el('canvas', 'wheel-canvas');
  cv.width = 360;
  cv.height = 360;
  box.append(cv);
  drawWheel(cv, 0);
  box.append(el('p', 'hint', game.acct.wheelDone ? 'Du har snurrat i dag. Hjulet är redo igen i morgon!' : 'Ett snurr per dag — vad blir det i dag?'));
  box.append(worldButton('🎡 Snurra!', () => spinTheWheel(cv), { disabled: game.acct.wheelDone }));
}
const WHEEL_COLORS = ['#ff4d6d', '#ffb02a', '#ffe066', '#7fd94a', '#35d0ff', '#4a7aff', '#b388ff', '#ff5ad1', '#3ee8a0', '#ff7a1a'];
function drawWheel(cv, angle) {
  const c = cv.getContext('2d');
  const n = Shared.WHEEL.length;
  const R = 165;
  c.clearRect(0, 0, 360, 360);
  c.save();
  c.translate(180, 180);
  c.rotate(angle);
  Shared.WHEEL.forEach((w, i) => {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    c.fillStyle = WHEEL_COLORS[i % WHEEL_COLORS.length];
    c.beginPath();
    c.moveTo(0, 0);
    c.arc(0, 0, R, a0, a1);
    c.closePath();
    c.fill();
    c.strokeStyle = '#0b1424';
    c.lineWidth = 3;
    c.stroke();
    c.save();
    c.rotate((a0 + a1) / 2);
    c.textAlign = 'right';
    c.fillStyle = '#0b1424';
    c.font = 'bold 15px sans-serif';
    c.fillText(`${w.icon} ${w.name}`, R - 10, 5);
    c.restore();
  });
  c.restore();
  // Pilen överst.
  c.fillStyle = '#ffffff';
  c.beginPath();
  c.moveTo(180, 28);
  c.lineTo(166, 2);
  c.lineTo(194, 2);
  c.closePath();
  c.fill();
}
async function spinTheWheel(cv) {
  let r;
  try { r = await net.spinWheel(); applyAcct(r.acct); } catch (e) { byId('wheel-status').textContent = e.message; return; }
  for (const b of byId('wheel-body').querySelectorAll('button')) b.disabled = true;
  const n = Shared.WHEEL.length;
  // Fältet i ska hamna under pilen (vinkel -90°).
  const target = -Math.PI / 2 - ((r.r.i + 0.5) / n) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI * 2 / n) * 0.6;
  const end = target - Math.PI * 2 * 6;
  const t0 = performance.now();
  const dur = 4000;
  await new Promise((done) => {
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      drawWheel(cv, end * (1 - (1 - k) ** 3));
      if (k < 1) requestAnimationFrame(tick); else done();
    };
    requestAnimationFrame(tick);
  });
  const w = Shared.WHEEL[r.r.i];
  if (r.r.robot) rewardItem('LYCKOHJULET!', robotById[r.r.robot], { isNew: invCount(r.r.robot) === 1, n: invCount(r.r.robot) });
  else celebrate('🎡 LYCKOHJULET!', `Du vann ${w.name.toLowerCase()}!`, w.weight <= 4);
  byId('wheel-status').textContent = `${w.icon} Du vann ${w.name.toLowerCase()}${r.r.robot ? `: ${robotById[r.r.robot].name}` : ''}! Snurra igen i morgon.`;
}
byId('btn-wheel-back').addEventListener('click', showHub);

// ---------- Robotskolan ----------
let schoolRobot = null;
function showSchool(message) {
  if (!game.acct) return;
  game.phase = 'school';
  showScreen('school');
  byId('school-status').textContent = message || '';
  const box = byId('school-body');
  box.replaceChildren();
  if (!schoolRobot || !invCount(schoolRobot)) schoolRobot = game.selectedId;
  const def = robotById[schoolRobot];
  box.append(el('p', 'hint', `Skicka en robot på lektioner så blir den bättre för alltid! Varje ämne har ${Shared.SCHOOL_MAX} nivåer.`));
  const pick = el('select', 'school-pick');
  for (const r of ROBOTS) {
    if (r.monster || !invCount(r.id)) continue;
    const o = el('option', '', r.name);
    o.value = r.id;
    if (r.id === schoolRobot) o.selected = true;
    pick.append(o);
  }
  pick.addEventListener('change', () => { schoolRobot = pick.value; showSchool(); });
  box.append(pick);
  const wrap = el('div', 'card-slot');
  wrap.append(createCard(myDef(def), { compact: true }));
  box.append(wrap);
  const s = (game.acct.school || {})[schoolRobot] || { str: 0, spd: 0, hp: 0 };
  for (const sub of Shared.SCHOOL_SUBJECTS) {
    const lv = s[sub.id] || 0;
    const row = el('div', 'shop-item');
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${sub.icon} ${sub.name} ${'★'.repeat(lv)}${'☆'.repeat(Shared.SCHOOL_MAX - lv)}`), el('div', 'stats', sub.desc));
    const cost = Shared.schoolCost(lv);
    const btn = worldButton(lv >= Shared.SCHOOL_MAX ? 'Fullärd ✓' : `Lektion · ${cost} 🪙`, async () => {
      let r;
      try { r = await net.trainRobot(schoolRobot, sub.id); applyAcct(r.acct); } catch (e) { showSchool(e.message); return; }
      Sound.quest && Sound.quest();
      showSchool(`🎓 ${def.name} blev bättre på ${sub.name.toLowerCase()}!`);
    }, { disabled: lv >= Shared.SCHOOL_MAX || (game.acct.coins || 0) < cost });
    row.append(info, btn);
    box.append(row);
  }
}
byId('btn-school-back').addEventListener('click', showHub);

// ---------- Hemliga rum ----------
// Dörrarna (Shared.SECRET_ROOMS) syns bara när man står alldeles intill.
const SECRET_RANGE = 40;
const SECRET_SHOW = 90;
function secretNear(p) {
  for (const r of Shared.SECRET_ROOMS) if (Math.hypot(r.x - p.x, r.z - p.z) < SECRET_RANGE) return r;
  return null;
}
async function enterSecret(room) {
  let r;
  try { r = await net.secretRoom(room.id); applyAcct(r.acct); } catch (e) { byId('explore-hint').textContent = e.message; return; }
  game.phase = 'secret';
  showScreen('secret');
  const found = Shared.SECRET_ROOMS.filter((x) => game.acct.rooms[x.id]).length;
  const box = byId('secret-body');
  box.replaceChildren(
    el('p', 'rocket-art', room.icon),
    el('p', 'xmas-count', room.name),
    el('p', 'hint', room.text),
  );
  const res = r.r;
  if (res.first) celebrate('🚪 ETT HEMLIGT RUM!', `Du hittade ${room.name}! En låda${res.coins ? ` och ${res.coins} mynt` : ''}!`, true);
  byId('secret-status').textContent = `${res.first ? '🎁 Du fick en låda för att du hittade rummet! ' : ''}${res.coins ? `+${res.coins} 🪙 ` : 'Du har redan tagit dagens mynt här — kom tillbaka i morgon. '}Du har hittat ${found} av ${Shared.SECRET_ROOMS.length} hemliga rum.`;
}
byId('btn-secret-back').addEventListener('click', showHub);

// ---------- Evolutionslabbet ----------
// Tre likadana robotar → Super-form → Mega-form (Shared.evolveRobot). Visar före och efter.
function showEvolab(message) {
  if (!game.acct) return;
  game.phase = 'evolab';
  showScreen('evolab');
  byId('evolab-status').textContent = message || '';
  const box = byId('evolab-body');
  box.replaceChildren(el('p', 'hint', `Har du ${Shared.EVO_COPIES} likadana robotar? Slå ihop dem! Två kopior går åt och den sista blir en starkare form med nytt utseende och en kraftigare specialattack: först Super-, sedan Mega-.`));
  const list = el('div', 'evo-list');
  let any = false;
  for (const def of ROBOTS) {
    if (!Shared.canEvolve(def) || !invCount(def.id)) continue;
    const stage = (game.acct.evo || {})[def.id] || 0;
    if (stage === 0 && invCount(def.id) < 2) continue; // visa bara de man kan (eller nästan kan) utveckla
    any = true;
    const row = el('div', `evo-row${stage >= 2 ? ' maxed' : ''}`);
    const now = myDef(def);
    row.append(createCard(now, { compact: true }));
    if (stage < 2) {
      const nextDef = applyNextEvo(def, stage + 1);
      const next = Shared.EVO_STAGES[stage + 1];
      row.append(el('div', 'evo-arrow', '➜'), createCard(nextDef, { compact: true }));
      const info = el('div', 'evo-info');
      info.append(
        el('div', 'name', nextDef.name),
        el('div', 'stats', `❤ ${now.hp} → ${nextDef.hp} · 👊 ${now.punch} → ${nextDef.punch} · ✨ ${now.special.name}: ${now.special.dmg} → ${nextDef.special.dmg}`),
        el('div', 'stats', `Du har ${invCount(def.id)} st · kostar ${Shared.EVO_COPIES - 1} kopior + ${next.coins} 🪙`),
      );
      info.append(worldButton(`🧬 Utveckla!`, () => doEvolve(def), { disabled: invCount(def.id) < Shared.EVO_COPIES || (game.acct.coins || 0) < next.coins }));
      row.append(info);
    } else row.append(el('div', 'evo-info', '👑 Mäktigaste formen!'));
    list.append(row);
  }
  if (!any) list.append(el('p', 'hint', 'Du har inga dubbletter än. Öppna lådor och vinn robotar — när du har 3 likadana kan du utveckla dem!'));
  box.append(list);
}
function applyNextEvo(def, stage) {
  const acct = game.acct;
  const lv = acct.robotLv ? acct.robotLv[def.id] || 1 : 1;
  return Shared.schoolDef(Shared.evoDef(Shared.levelUpDef(def, lv), stage), acct.school && acct.school[def.id]);
}
async function doEvolve(def) {
  let r;
  try { r = await net.evolve(def.id); applyAcct(r.acct); } catch (e) { showEvolab(e.message); return; }
  const now = myDef(def);
  // Evolutionsljuset: kortet blinkar vitt och växer.
  const flash = el('div', 'evo-flash');
  flash.append(createCard(now, { reveal: true }));
  document.body.append(flash);
  Sound.fanfare && Sound.fanfare(true);
  setTimeout(() => flash.remove(), 2600);
  celebrate('🧬 EVOLUTION!', `${def.name} blev ${now.name}!`, true);
  showEvolab(`🧬 ${def.name} utvecklades till ${now.name}!`);
}
byId('btn-evolab-back').addEventListener('click', showHub);

// ---------- Robotsmedjan ----------
function showForge(message) {
  if (!game.acct) return;
  game.phase = 'forge';
  showScreen('forge');
  byId('forge-status').textContent = message || '';
  const box = byId('forge-body');
  box.replaceChildren();
  box.append(el('p', 'xmas-count', `🔩 Du har ${game.acct.scrap} skrot`));
  box.append(el('p', 'hint', 'Skrot får du när du besegrar monster (bossar ger mest) och när du skördar i trädgården. Du kan också smälta ner dubbletter av robotar.'));
  box.append(el('p', 'quests-title', '⚒ Smid utrustning'));
  const list = el('div', 'shop-list');
  for (const f of Shared.FORGE) {
    const e = Shared.EQUIPMENT.find((x) => x.id === f.id);
    const have = (game.acct.equipmentInv || {})[f.id] || 0;
    const row = el('div', `shop-item${e.royal ? ' royal' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${e.royal ? '👑 ' : '⚒ '}${e.name}${have ? ` (har ${have})` : ''}`), el('div', 'stats', e.desc));
    row.append(info, worldButton(`Smid · ${f.cost} 🔩`, async () => {
      let r;
      try { r = await net.forge(f.id); applyAcct(r.acct); } catch (err) { showForge(err.message); return; }
      forgeSparks();
      showForge(`⚒ Klang! Du smidde ${e.name}! Sätt på den under Utrustning.`);
    }, { disabled: game.acct.scrap < f.cost }));
    list.append(row);
  }
  box.append(list);
  box.append(el('p', 'quests-title', '🔥 Smält ner dubbletter'));
  const melt = el('div', 'zoo-picks');
  for (const def of ROBOTS) {
    if (def.monster || invCount(def.id) < 2 || !Shared.MELT_SCRAP[def.rarity]) continue;
    const b = el('button', 'gf-chip', `${def.name} ×${invCount(def.id)} → +${Shared.MELT_SCRAP[def.rarity]} 🔩`);
    b.type = 'button';
    b.addEventListener('click', async () => {
      let r;
      try { r = await net.melt(def.id); applyAcct(r.acct); } catch (err) { showForge(err.message); return; }
      forgeSparks();
      showForge(`🔥 En ${def.name} smältes ner till ${r.r.scrap} skrot.`);
    });
    melt.append(b);
  }
  if (!melt.children.length) melt.append(el('p', 'hint', 'Inga dubbletter att smälta just nu.'));
  box.append(melt);
}
function forgeSparks() {
  Sound.hit && Sound.hit();
  const s = el('div', 'forge-sparks', '⚒💥');
  document.body.append(s);
  setTimeout(() => s.remove(), 900);
}
byId('btn-forge-back').addEventListener('click', showHub);

// ---------- Tunnelbanan ----------
// En station i varje kvarter. Välj kvarter, så åker tåget genom tunneln och du kliver av där.
function showMetro() {
  if (!game.acct) return;
  game.phase = 'metro';
  showScreen('metro');
  byId('metro-status').textContent = '';
  const box = byId('metro-body');
  box.replaceChildren(el('p', 'hint', 'Vart vill du åka? Tåget går direkt!'));
  const here = DISTRICTS.find((d) => game.hub.player.x >= d.from && game.hub.player.x < d.to);
  const buttons = el('div', 'metro-lines');
  for (const d of DISTRICTS) {
    const b = worldButton(`🚇 ${d.name}${d === here ? ' (du är här)' : ''}`, () => rideMetro(d), { secondary: true, disabled: d === here });
    b.style.borderColor = d.color;
    b.title = d.desc;
    buttons.append(b);
  }
  box.append(buttons);
}
function rideMetro(dest) {
  const box = byId('metro-body');
  box.replaceChildren();
  const cv = el('canvas', 'metro-canvas');
  cv.width = 800;
  cv.height = 360;
  box.append(cv);
  const c = cv.getContext('2d');
  const t0 = performance.now();
  const DUR = 3200;
  Sound.dash && Sound.dash();
  const frame = (now) => {
    if (game.phase !== 'metro') return;
    const k = (now - t0) / DUR;
    // Fart: accelererar, susar, bromsar in.
    const speed = k < 0.25 ? k / 0.25 : k > 0.75 ? (1 - k) / 0.25 : 1;
    const pos = (now - t0) * 0.9 * (0.3 + speed);
    // Tunneln utanför fönstren: väggen, kablar, lampor och pelare som susar förbi.
    const wall = c.createLinearGradient(0, 40, 0, 290);
    wall.addColorStop(0, '#1a1f2c');
    wall.addColorStop(0.5, '#2a3042');
    wall.addColorStop(1, '#0c0f16');
    c.fillStyle = wall;
    c.fillRect(0, 0, 800, 360);
    c.fillStyle = '#05070b';
    for (const y of [120, 132, 140]) c.fillRect(0, y, 800, 3);
    for (let i = 0; i < 10; i++) {
      const x = ((i * 220 - pos) % 2200 + 2200) % 2200 - 200;
      c.fillStyle = `rgba(255,214,130,${0.6 + speed * 0.4})`;
      c.shadowColor = '#ffd682';
      c.shadowBlur = 18;
      c.fillRect(x, 80, 30 + speed * 140, 7);
      c.shadowBlur = 0;
      const px = ((i * 220 + 110 - pos * 1.6) % 2200 + 2200) % 2200 - 200; // pelare närmast, de rör sig snabbast
      c.fillStyle = 'rgba(6,8,12,0.85)';
      c.fillRect(px, 40, 26 + speed * 30, 250);
    }
    // Tågets egna strålkastare lyser på rälsen.
    c.fillStyle = 'rgba(120,160,255,0.12)';
    c.fillRect(0, 230, 800, 60);
    // Reflex i fönsterglaset.
    c.fillStyle = 'rgba(255,255,255,0.06)';
    c.beginPath(); c.moveTo(60, 40); c.lineTo(160, 40); c.lineTo(40, 290); c.lineTo(0, 290); c.closePath(); c.fill();
    // Inne i vagnen: fönsterram, stolpar och skylt.
    c.fillStyle = '#c8ccd6';
    c.fillRect(0, 0, 800, 40);
    c.fillRect(0, 290, 800, 70);
    for (const x of [0, 260, 520, 780]) c.fillRect(x, 40, 20, 250);
    c.fillStyle = '#ffd93d';
    for (const x of [130, 390, 650]) c.fillRect(x, 40, 6, 250);
    c.fillStyle = '#1b2a4a';
    c.fillRect(250, 300, 300, 46);
    c.fillStyle = dest.color;
    c.font = 'bold 24px system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText(k < 0.8 ? `Nästa: ${dest.name}` : `${dest.name} — kliv av!`, 400, 332);
    c.globalAlpha = Math.max(0, 1 - k * 5) + Math.max(0, (k - 0.9) * 10);
    c.fillStyle = '#000';
    c.fillRect(0, 0, 800, 360);
    c.globalAlpha = 1;
    if (k < 1) requestAnimationFrame(frame);
    else arriveMetro(dest);
  };
  requestAnimationFrame(frame);
}
function arriveMetro(dest) {
  const st = hubStations().find((s) => s.id === 'metro' && s.x >= dest.from && s.x < dest.to);
  const p = game.hub.player;
  p.x = st ? st.x : dest.x;
  p.z = 70;
  sparks(p.x, p.y - p.h / 2, dest.color, 30, p.z);
  showHub();
  celebrate(`🚇 ${dest.name}`, `Här finns ${dest.desc}.`, false);
}
byId('btn-metro-back').addEventListener('click', showHub);

// ---------- Labyrinten ----------
// Dagens labyrint (Shared.mazeFor): ta båda nycklarna för att öppna dörrarna kring skatten i
// mitten. Mynten på vägen är bara för poängen. Gå med WASD eller pilarna.
const MZ = 40;
let maze = null;
function showMaze(message) {
  if (!game.acct) return;
  game.phase = 'maze';
  showScreen('maze');
  byId('maze-status').textContent = message || '';
  const m = Shared.mazeFor(todayStr());
  const box = byId('maze-body');
  box.replaceChildren();
  const cv = el('canvas', 'maze-canvas');
  cv.width = Shared.MAZE_W * MZ;
  cv.height = Shared.MAZE_H * MZ + 36;
  box.append(cv);
  box.append(el('p', 'hint', game.acct.mazeDone ? 'Du har redan tagit dagens skatt — men du kan springa igen för skojs skull!' : `Hitta båda 🔑 nycklarna — då öppnas dörrarna till skatten i mitten! Skatten ger ${Shared.MAZE_COINS} mynt och en låda.`));
  cancelAnimationFrame(maze && maze.raf);
  maze = { m, cv, c: cv.getContext('2d'), x: m.start[0], y: m.start[1], px: m.start[0], py: m.start[1], keys: 0, keyLeft: m.keys.map((k) => [...k]), coinsLeft: m.coins.map((k) => [...k]), coins: 0, t0: performance.now(), done: false, moveT: 0, fx: [] };
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== 'maze' || !maze) return;
    stepMaze(Math.min(0.05, (now - last) / 1000));
    last = now;
    drawMaze();
    maze.raf = requestAnimationFrame(loop);
  };
  maze.raf = requestAnimationFrame(loop);
}
function todayStr() { return new Date(Date.now() + 3600 * 1000).toISOString().slice(0, 10); }
const mazeDoor = (x, y) => {
  const [cx, cy] = maze.m.treasure;
  return Math.abs(x - cx) + Math.abs(y - cy) === 1;
};
function stepMaze(dt) {
  const z = maze;
  z.px += (z.x - z.px) * Math.min(1, dt * 16);
  z.py += (z.y - z.py) * Math.min(1, dt * 16);
  for (const f of z.fx) f.t -= dt;
  z.fx = z.fx.filter((f) => f.t > 0);
  if (z.done) return;
  z.moveT -= dt;
  // Labyrinten ses uppifrån: tangenterna betyder alltid upp/ner/vänster/höger på skärmen.
  const dx = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const dy = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  if ((!dx && !dy) || z.moveT > 0) return;
  const nx = z.x + (dx || 0);
  const ny = dx ? z.y : z.y + dy;
  if (z.m.grid[ny][nx]) return;
  if (mazeDoor(nx, ny) && z.keys < 2) { byId('maze-status').textContent = `🔒 Dörren är låst! Du behöver ${2 - z.keys} ${2 - z.keys === 1 ? 'nyckel' : 'nycklar'} till.`; z.moveT = 0.3; return; }
  z.x = nx;
  z.y = ny;
  z.moveT = 0.11;
  const hit = (list) => list.findIndex(([a, b]) => a === nx && b === ny);
  let i = hit(z.keyLeft);
  if (i >= 0) { z.keyLeft.splice(i, 1); z.keys += 1; Sound.quest && Sound.quest(); z.fx.push({ x: nx, y: ny, s: '🔑', t: 1 }); byId('maze-status').textContent = z.keys === 2 ? '🔓 Båda nycklarna! Spring till skatten i mitten!' : '🔑 En nyckel! En till...'; }
  i = hit(z.coinsLeft);
  if (i >= 0) { z.coinsLeft.splice(i, 1); z.coins += 1; z.fx.push({ x: nx, y: ny, s: '+🪙', t: 0.8 }); }
  if (nx === z.m.treasure[0] && ny === z.m.treasure[1]) finishMaze();
}
async function finishMaze() {
  const z = maze;
  z.done = true;
  const secs = Math.round((performance.now() - z.t0) / 1000);
  if (game.acct.mazeDone) { byId('maze-status').textContent = `🏆 I mål på ${secs} sekunder! (Dagens skatt har du redan tagit.)`; return; }
  try {
    const r = await net.mazeClaim();
    applyAcct(r.acct);
    celebrate('🌀 LABYRINTEN KLARAD!', `${secs} sekunder! +${r.r.coins} mynt och en låda!`, true);
    byId('maze-status').textContent = `🏆 Du hittade skatten på ${secs} sekunder! +${r.r.coins} 🪙 och en låda.`;
  } catch (e) { byId('maze-status').textContent = e.message; }
}
function drawMaze() {
  const z = maze;
  const c = z.c;
  const g = z.m.grid;
  c.fillStyle = '#10141f';
  c.fillRect(0, 0, z.cv.width, z.cv.height);
  for (let y = 0; y < g.length; y++) {
    for (let x = 0; x < g[0].length; x++) {
      const px = x * MZ;
      const py = y * MZ + 36;
      if (g[y][x]) {
        c.fillStyle = '#3a2f5a';
        c.fillRect(px, py, MZ, MZ);
        c.fillStyle = '#5a4a8a';
        c.fillRect(px, py, MZ, 6);
        c.fillStyle = 'rgba(0,0,0,0.25)';
        c.fillRect(px, py + MZ - 4, MZ, 4);
      } else {
        c.fillStyle = (x + y) % 2 ? '#1c2233' : '#202740';
        c.fillRect(px, py, MZ, MZ);
        if (mazeDoor(x, y) && z.keys < 2) { c.fillStyle = '#8a5a2a'; c.fillRect(px + 4, py + 4, MZ - 8, MZ - 8); c.font = '18px sans-serif'; c.textAlign = 'center'; c.fillText('🔒', px + MZ / 2, py + MZ / 2 + 6); }
      }
    }
  }
  c.font = '24px sans-serif';
  c.textAlign = 'center';
  const t = performance.now() / 1000;
  for (const [x, y] of z.coinsLeft) c.fillText('🪙', x * MZ + MZ / 2, y * MZ + 36 + MZ / 2 + 8 + Math.sin(t * 4 + x) * 2);
  for (const [x, y] of z.keyLeft) c.fillText('🔑', x * MZ + MZ / 2, y * MZ + 36 + MZ / 2 + 8 + Math.sin(t * 3 + y) * 3);
  const [tx, ty] = z.m.treasure;
  c.shadowColor = '#ffd93d';
  c.shadowBlur = 20;
  c.font = '30px sans-serif';
  c.fillText(z.done ? '✨' : '💰', tx * MZ + MZ / 2, ty * MZ + 36 + MZ / 2 + 10);
  c.shadowBlur = 0;
  // Roboten: ett litet huvud i din robots färger.
  const def = myDef(robotById[game.selectedId]);
  const rx = z.px * MZ + 8;
  const ry = z.py * MZ + 36 + 8;
  c.fillStyle = def.color;
  c.fillRect(rx, ry, MZ - 16, MZ - 16);
  c.fillStyle = def.eye;
  c.shadowColor = def.eye;
  c.shadowBlur = 8;
  c.fillRect(rx + 4, ry + 8, MZ - 24, 5);
  c.shadowBlur = 0;
  for (const f of z.fx) { c.globalAlpha = f.t; c.font = 'bold 18px sans-serif'; c.fillText(f.s, f.x * MZ + MZ / 2, f.y * MZ + 36 - (1 - f.t) * 30); }
  c.globalAlpha = 1;
  c.fillStyle = '#ffffff';
  c.font = 'bold 18px system-ui, sans-serif';
  c.textAlign = 'left';
  const secs = Math.floor(((z.done ? z.endT || (z.endT = performance.now()) : performance.now()) - z.t0) / 1000);
  c.fillText(`🔑 ${z.keys}/2    🪙 ${z.coins}/${z.m.coins.length}    ⏱ ${secs} s`, 10, 25);
}
byId('btn-maze-back').addEventListener('click', () => { if (maze) cancelAnimationFrame(maze.raf); maze = null; showHub(); });

// ---------- Årstider ----------
// Robotstaden byter utseende efter årstiden (svensk tid): snö och julljus på vintern, blommor på
// våren, sol på sommaren och färgade löv på hösten (se ensureHubDeco i render3d.js).
function seasonNow() {
  const m = new Date(Date.now() + 3600 * 1000).getUTCMonth();
  return m === 11 || m <= 1 ? 'winter' : m <= 4 ? 'spring' : m <= 7 ? 'summer' : 'autumn';
}
const SEASON_FALL = {
  winter: { color: '#ffffff', size: 4, speed: 35 },
  spring: { color: '#ffb3d9', size: 5, speed: 30 },
  autumn: { color: '#ff9a3a', size: 6, speed: 45 },
};
const SEASON_TEXT = { winter: ' ❄ Det är vinter i Robotstaden.', spring: ' 🌸 Det är vår i Robotstaden.', summer: ' ☀ Det är sommar i Robotstaden.', autumn: ' 🍂 Det är höst i Robotstaden.' };

// ---------- Raid ----------
async function raidFriend(name) {
  Sound.challenge && Sound.challenge();
  await startMatch('raid', name);
}

// ---------- Vulkanön ----------
// Båten i Hamnen tar dig till Vulkanön: lavamonster, eldstormar och Vulkandraken. Vulkanöns
// robotar (volcano: true) finns bara här.
function showBoat() {
  if (!game.acct) return;
  game.phase = 'boat';
  showScreen('boat');
  byId('boat-status').textContent = '';
  const box = byId('boat-body');
  box.replaceChildren();
  box.append(el('p', 'rocket-art', '⛵🌋'));
  box.append(el('p', 'hint', `Kapten Rost seglar dig gratis till Vulkanön! Där bor lavamonster och den farliga Vulkandraken. Se upp: då och då kommer en eldstorm med glödande stenar. Varje vinst mot ett lavamonster ger ${Math.round(Shared.VOLCANO_ROBOT_CHANCE * 100)} % chans till en vulkanrobot, och Vulkandraken ${Math.round(Shared.VOLCANO_BOSS_CHANCE * 100)} % chans till Obsidianen eller den gudomliga Eldgudinnan!`));
  const picks = el('div', 'zoo-picks');
  for (const def of ROBOTS.filter((r) => r.volcano)) {
    const have = invCount(def.id) > 0;
    picks.append(el('span', `gf-chip${have ? ' on' : ''}`, `${have ? '✅' : '❔'} ${have ? def.name : '???'} (${Shared.RARITY[def.rarity].label})`));
  }
  box.append(picks);
  box.append(worldButton('⛵ Segla till Vulkanön!', showVolcano));
}
byId('btn-boat-back').addEventListener('click', showHub);
// Eldstormen: under en strid på Vulkanön regnar det glödande stenar på båda kämparna ibland.
function updateEruption(dt) {
  if (!game.volcanoFight || !game.player || !game.ai) return;
  game.eruptT = (game.eruptT === undefined ? 6 : game.eruptT) - dt;
  if (game.eruptT > 0) return;
  game.eruptT = 8;
  game.shake = Math.max(game.shake || 0, 0.35);
  for (let i = 0; i < 3; i++) {
    game.meteors.push({ owner: game.ai, t: -i * 0.35, delay: 1, x: 0, z: 0, dmg: 6, locked: false, boom: -1 });
    game.meteors.push({ owner: game.player, t: -i * 0.35 - 0.15, delay: 1, x: 0, z: 0, dmg: 6, locked: false, boom: -1 });
  }
}

// ---------- Husdjurshagen ----------
// Husdjuren växer: lek med dem (en gång var 20:e minut) och vinn matcher med dem.
const petNameOf = (id, xp) => Shared.PET_NAMES[id][Shared.petStage(xp)];
function petInfo(id) {
  const xp = (game.acct.petXp || {})[id] || 0;
  const stage = Shared.petStage(xp);
  return { xp, stage, st: Shared.PET_STAGES[stage], next: Shared.PET_STAGES[stage + 1], name: Shared.PET_NAMES[id][stage] };
}
function showPetHome(message) {
  if (!game.acct) return;
  game.phase = 'pethome';
  showScreen('pethome');
  byId('pethome-status').textContent = message || '';
  const box = byId('pethome-body');
  box.replaceChildren();
  const owned = game.acct.pets || [];
  if (!owned.length) { box.append(el('p', 'hint', 'Du har inga husdjur än. Köp ett i Butiken på Torget — sedan kan du leka med det här så att det växer!')); return; }
  box.append(el('p', 'hint', `Lek med ditt husdjur (+${Shared.PET_PLAY_XP} XP var 20:e minut) och vinn matcher med det (+1 XP). Vid ${Shared.PET_STAGES[1].xp} XP växer det, och vid ${Shared.PET_STAGES[2].xp} XP blir det sin största form — större, starkare och med nytt namn!`));
  for (const id of owned) {
    const d = Shared.petById[id];
    const inf = petInfo(id);
    const active = game.acct.pet === id;
    const row = el('div', `pet-row${active ? ' active' : ''}`);
    const pic = el('div', `pet-pic stage${inf.stage}`, d.icon);
    const info = el('div', 'evo-info');
    info.append(el('div', 'name', `${inf.name} ${'⭐'.repeat(inf.stage + 1)}`));
    const bar = el('div', 'pet-bar');
    const fill = el('div', 'pet-fill');
    fill.style.width = `${inf.next ? Math.round(((inf.xp - inf.st.xp) / (inf.next.xp - inf.st.xp)) * 100) : 100}%`;
    bar.append(fill);
    info.append(bar, el('div', 'stats', inf.next ? `${inf.xp} / ${inf.next.xp} XP till ${Shared.PET_NAMES[id][inf.stage + 1]}` : `${inf.xp} XP — största formen! Gör ${Math.round(inf.st.mul * 100)} % skada.`));
    const btns = el('div', 'buttons');
    if (!active) btns.append(worldButton('🐾 Ta med', async () => { try { applyAcct((await net.setPet(id)).acct); showPetHome(`${inf.name} följer med dig nu!`); } catch (e) { showPetHome(e.message); } }, { secondary: true }));
    const wait = (game.acct.petPlay && game.acct.petPlay[id] || 0) + Shared.PET_PLAY_MS - Date.now();
    btns.append(worldButton(wait > 0 ? `😴 Vilar (${Math.ceil(wait / 60000)} min)` : '🎾 Lek!', () => playWithPet(id, pic), { disabled: wait > 0 }));
    info.append(btns);
    row.append(pic, info);
    box.append(row);
  }
}
async function playWithPet(id, pic) {
  try {
    if (game.acct.pet !== id) applyAcct((await net.setPet(id)).acct);
    const r = await net.petPlay();
    applyAcct(r.acct);
    // Bollen studsar och husdjuret hoppar efter den.
    const ball = el('div', 'pet-ball', '🎾');
    pic.append(ball);
    pic.classList.add('playing');
    for (let i = 0; i < 6; i++) setTimeout(() => pic.append(Object.assign(el('span', 'pet-heart', '💖'), { style: `left:${20 + Math.random() * 60}%` })), i * 200);
    Sound.quest && Sound.quest();
    setTimeout(() => {
      if (r.r.grew) celebrate('🐾 DITT HUSDJUR VÄXTE!', `Det är nu ${r.r.grew}!`, true);
      showPetHome(r.r.grew ? `🎉 Wow! Det växte till ${r.r.grew}!` : `🎾 Så kul! +${Shared.PET_PLAY_XP} XP.`);
    }, 1600);
  } catch (e) { showPetHome(e.message); }
}
byId('btn-pethome-back').addEventListener('click', showHub);

// ---------- Robotens berättelse ----------
// Ett äventyr i kapitel: pratbubblor (en i taget, med skrivmaskinseffekt), ett val och en strid.
let sagaTyping = null;
function showSaga(message) {
  if (!game.acct) return;
  game.phase = 'saga';
  showScreen('saga');
  byId('saga-status').textContent = message || '';
  const box = byId('saga-body');
  box.replaceChildren();
  const ch = game.acct.saga || 1;
  const map = el('div', 'story-map');
  Shared.SAGA.forEach((c, i) => {
    const n = i + 1;
    const dot = el('span', `story-dot${n < ch ? ' done' : n === ch ? ' now' : ''}`, n < ch ? '✓' : c.boss ? '💀' : String(n));
    dot.title = c.title;
    map.append(dot);
  });
  box.append(map);
  if (ch > Shared.SAGA_TOP) {
    const last = Shared.SAGA[Shared.SAGA_TOP - 1];
    box.append(el('h3', 'saga-title', '🏆 Slut — du räddade Stjärnkristallen!'));
    box.append(el('p', 'saga-line', last.opts[0].after));
    box.append(worldButton('📖 Läs äventyret igen', async () => { try { applyAcct((await net.sagaRestart()).acct); showSaga(); } catch (e) { showSaga(e.message); } }));
    return;
  }
  const c = Shared.SAGA[ch - 1];
  box.append(el('h3', 'saga-title', `Kapitel ${ch}: ${c.title}`));
  const talk = el('div', 'saga-talk');
  box.append(talk);
  const next = worldButton('▶ Nästa', () => step());
  box.append(next);
  let i = 0;
  const step = () => {
    if (sagaTyping) { sagaTyping.finish(); return; }
    if (i >= c.lines.length) { next.remove(); showChoice(); return; }
    const [icon, who, text] = c.lines[i++];
    const bubble = el('div', `saga-bubble${who === 'Doktor Glitch' ? ' villain' : ''}`);
    const face = el('div', 'saga-face', icon);
    const body = el('div', 'saga-text');
    if (who) body.append(el('b', '', `${who}: `));
    const span = el('span', '');
    body.append(span);
    bubble.append(face, body);
    talk.append(bubble);
    let k = 0;
    const timer = setInterval(() => { k += 2; span.textContent = text.slice(0, k); if (k >= text.length) done(); }, 25);
    const done = () => { clearInterval(timer); span.textContent = text; sagaTyping = null; };
    sagaTyping = { finish: done };
    Sound.click && Sound.click();
  };
  const showChoice = () => {
    box.append(el('p', 'quests-title', `❓ ${c.q}`));
    const opts = el('div', 'saga-opts');
    c.opts.forEach((o, idx) => {
      const def = robotById[o.opp];
      const b = worldButton(`${o.label} — ⚔ ${c.boss ? '💀 ' : ''}${def.name} · +${o.coins} 🪙${o.boxes ? ` +${o.boxes} 🎁` : ''}`, () => startMatch('saga', idx), { secondary: c.opts.length > 1 && idx > 0 });
      opts.append(b);
    });
    box.append(opts);
  };
  step();
}
byId('btn-saga-back').addEventListener('click', showHub);
function sagaTier(saga) {
  const c = Shared.SAGA[saga.ch - 1];
  const t = towerTier(c.opts[saga.choice].tier);
  return c.boss ? { ...t, hpMul: t.hpMul * 1.8 } : t;
}

// ---------- Racerbanan ----------
// Robotbilar sedda uppifrån: tre varv mot tre datorbilar. Hopp över ramper (orange) och
// fartplattor (blå pilar). Styr med A/D eller pilarna, gasa med W/↑, bromsa med S/↓.
const CAR_W = 900;
const CAR_H = 540;
const CAR_N = 480;
const CAR_LAPS = 3;
const CAR_TRACK = Array.from({ length: CAR_N }, (_, i) => {
  const t = (i / CAR_N) * Math.PI * 2;
  return [450 + 340 * Math.cos(t) + 50 * Math.cos(3 * t), 270 + 195 * Math.sin(t) + 45 * Math.sin(2 * t)];
});
const CAR_RAMPS = [70, 300];
const CAR_BOOSTS = [150, 230, 400];
const CAR_HALF = 42; // halva vägbredden
let carRace = null;
function carNearest(x, y, hint) {
  let best = hint;
  let bd = Infinity;
  for (let k = -40; k <= 40; k++) {
    const i = ((hint + k) % CAR_N + CAR_N) % CAR_N;
    const [px, py] = CAR_TRACK[i];
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return { i: best, d: Math.sqrt(bd) };
}
function carDir(i) {
  const [ax, ay] = CAR_TRACK[i];
  const [bx, by] = CAR_TRACK[(i + 3) % CAR_N];
  return Math.atan2(by - ay, bx - ax);
}
function showCarRace(message) {
  if (!game.acct) return;
  game.phase = 'carRace';
  showScreen('carRace');
  byId('carRace-status').textContent = message || '';
  const box = byId('carRace-body');
  box.replaceChildren();
  box.append(el('p', 'hint', `Tre varv! Styr med A/D eller ←/→, gasa med W/↑ och bromsa med S/↓. Orange ramper = hopp, blå pilar = turbo${carUp().nitro ? ', MELLANSLAG = nitro' : ''}. Trimma bilen i 🔧 Bilverkstaden! ${game.acct.carDone ? 'Dagens mynt har du redan fått — kör för rekordet!' : `Första racet i dag ger mynt: ${Shared.CAR_COINS.join(' / ')} beroende på plats.`}${game.acct.carBest ? ` Ditt rekord: ${game.acct.carBest} s.` : ''}`));
  const cv = el('canvas', 'carRace-canvas');
  cv.width = CAR_W;
  cv.height = CAR_H;
  box.append(cv);
  const me = myDef(robotById[game.selectedId]);
  const rivals = ['blitz', 'volt', 'nova', 'falk', 'comet', 'frost'].filter((id) => id !== game.selectedId).slice(0, 3).map((id) => robotById[id]);
  const start = CAR_TRACK[0];
  const a0 = carDir(0);
  const side = (k) => [Math.cos(a0 + Math.PI / 2) * k, Math.sin(a0 + Math.PI / 2) * k];
  const mk = (def, k, back, ai) => {
    const [ox, oy] = side(k);
    return { def, ai, x: start[0] - Math.cos(a0) * back + ox, y: start[1] - Math.sin(a0) * back + oy, a: a0, v: 0, idx: 0, lap: 0, prog: 0, jump: 0, boost: 0, lane: k, top: ai ? 182 + Math.random() * 26 : 0, done: 0 };
  };
  const cars = [mk(me, -20, 40, false), ...rivals.map((d, i) => mk(d, [20, -20, 20][i], [40, 80, 80][i], true))];
  cars[0].nitro = [0, 2, 4][carUp().nitro]; // nitro från Bilverkstaden
  cars[0].nitroHeld = true;
  cancelAnimationFrame(carRace && carRace.raf);
  carRace = { cv, c: cv.getContext('2d'), cars, me: cars[0], t: -3, fx: [], over: false, skids: [] };
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== 'carRace' || !carRace) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    stepCarRace(dt);
    drawCarRace();
    carRace.raf = requestAnimationFrame(loop);
  };
  carRace.raf = requestAnimationFrame(loop);
}
function stepCarRace(dt) {
  const R = carRace;
  R.t += dt;
  for (const f of R.fx) f.t -= dt;
  R.fx = R.fx.filter((f) => f.t > 0);
  if (R.t < 0) return;
  for (const car of R.cars) {
    if (car.done) { car.v *= 0.97; }
    car.jump = Math.max(0, car.jump - dt);
    car.boost = Math.max(0, car.boost - dt);
    const near = carNearest(car.x, car.y, car.idx);
    if (car.ai && !car.done) {
      // Datorbilen siktar på en punkt längre fram på banan (i sin egen fil).
      const ti = (near.i + 14) % CAR_N;
      const ta = carDir(ti);
      const tx = CAR_TRACK[ti][0] + Math.cos(ta + Math.PI / 2) * car.lane;
      const ty = CAR_TRACK[ti][1] + Math.sin(ta + Math.PI / 2) * car.lane;
      let diff = Math.atan2(ty - car.y, tx - car.x) - car.a;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      car.a += clamp(diff, -3 * dt, 3 * dt);
      car.v += ((car.boost ? car.top * 1.35 : car.top) - car.v) * Math.min(1, dt * 1.5);
    } else if (!car.done) {
      const steer = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
      const gas = keys.KeyW || keys.ArrowUp;
      const brake = keys.KeyS || keys.ArrowDown;
      const up = carUp();
      if (!car.jump) car.a += steer * dt * (2.2 + 0.25 * up.tires + 1.2 * Math.min(1, car.v / 200));
      const nitroKey = keys.Space || keys.KeyJ;
      if (nitroKey && !car.nitroHeld && car.nitro > 0 && !car.boost) { car.nitro -= 1; car.boost = 1.4; R.fx.push({ x: car.x, y: car.y - 20, s: '🔥 NITRO!', t: 0.9, c: '#ff9a1a' }); Sound.dash && Sound.dash(); }
      car.nitroHeld = nitroKey;
      const top = (car.boost ? 300 : 225) * (1 + 0.07 * up.engine);
      if (gas) car.v += (top - car.v) * Math.min(1, dt * 1.6);
      else if (brake) car.v = Math.max(-60, car.v - 300 * dt);
      else car.v *= 1 - dt * 0.8;
      if (steer && car.v > 160 && !car.jump && Math.random() < 0.5) R.skids.push({ x: car.x, y: car.y, t: 2 });
    }
    // Utanför vägen: gräset bromsar (men inte i luften).
    if (!car.jump && near.d > CAR_HALF + 6) car.v *= 1 - dt * (car.ai ? 3 : 3 - 0.6 * carUp().tires);
    car.x += Math.cos(car.a) * car.v * dt;
    car.y += Math.sin(car.a) * car.v * dt;
    car.x = clamp(car.x, 10, CAR_W - 10);
    car.y = clamp(car.y, 10, CAR_H - 10);
    // Ramper och turboplattor.
    if (!car.jump && near.d < CAR_HALF) {
      if (CAR_RAMPS.some((r) => Math.abs(near.i - r) < 3) && car.v > 120) { car.jump = 0.7; if (!car.ai) R.fx.push({ x: car.x, y: car.y - 20, s: 'HOPP!', t: 0.8, c: '#ffb347' }); }
      if (CAR_BOOSTS.some((b) => Math.abs(near.i - b) < 4) && !car.boost) { car.boost = 1.2; if (!car.ai) R.fx.push({ x: car.x, y: car.y - 20, s: 'TURBO!', t: 0.8, c: '#3ee8ff' }); }
    }
    // Varv: när man passerar mållinjen framåt (index går från slutet till början).
    if (car.idx > CAR_N - 60 && near.i < 60) { car.lap += 1; if (!car.ai && car.lap < CAR_LAPS) R.fx.push({ x: CAR_W / 2, y: 60, s: `Varv ${car.lap + 1}!`, t: 1.2, c: '#ffffff' }); }
    else if (car.idx < 60 && near.i > CAR_N - 60) car.lap -= 1;
    car.idx = near.i;
    car.prog = car.lap * CAR_N + car.idx;
    if (car.lap >= CAR_LAPS && !car.done) car.done = R.t;
  }
  // Bilarna knuffar lite på varandra.
  for (let i = 0; i < R.cars.length; i++) for (let j = i + 1; j < R.cars.length; j++) {
    const a = R.cars[i];
    const b = R.cars[j];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d < 26 && d > 0 && !a.jump && !b.jump) { const push = (26 - d) / 2; const nx = (a.x - b.x) / d; const ny = (a.y - b.y) / d; a.x += nx * push; a.y += ny * push; b.x -= nx * push; b.y -= ny * push; }
  }
  for (const s of R.skids) s.t -= dt;
  R.skids = R.skids.filter((s) => s.t > 0).slice(-300);
  if (R.me.done && !R.over) finishCarRace();
}
async function finishCarRace() {
  const R = carRace;
  R.over = true;
  const place = 1 + R.cars.filter((c) => c.ai && c.done && c.done < R.me.done).length;
  const secs = Math.round(R.me.done * 10) / 10;
  try {
    const r = await net.carFinish(place, secs);
    applyAcct(r.acct);
    const medal = ['🥇', '🥈', '🥉', '4️⃣'][place - 1];
    if (place === 1) celebrate('🏎 DU VANN RACET!', `${secs} sekunder${r.r.coins ? ` · +${r.r.coins} mynt` : ''}`, true);
    byId('carRace-status').textContent = `${medal} Plats ${place} på ${secs} s!${r.r.best ? ' 🎉 Nytt rekord!' : ''}${r.r.coins ? ` +${r.r.coins} 🪙` : ''}`;
  } catch (e) { byId('carRace-status').textContent = e.message; }
  const again = worldButton('🔁 Kör igen', () => showCarRace());
  byId('carRace-body').append(again);
}
function drawCarTop(c, car, color, accent, eye) {
  c.save();
  const lift = car.jump ? Math.sin((car.jump / 0.7) * Math.PI) : 0;
  c.fillStyle = 'rgba(0,0,0,0.35)';
  c.beginPath();
  c.ellipse(car.x + 4 + lift * 10, car.y + 5 + lift * 14, 17, 10, car.a, 0, Math.PI * 2);
  c.fill();
  c.translate(car.x, car.y - lift * 14);
  c.rotate(car.a);
  c.scale(1 + lift * 0.35, 1 + lift * 0.35);
  if (car.boost) { c.fillStyle = 'rgba(62,232,255,0.7)'; c.beginPath(); c.moveTo(-16, -6); c.lineTo(-34 - Math.random() * 10, 0); c.lineTo(-16, 6); c.fill(); }
  c.fillStyle = '#111';
  for (const [x, y] of [[9, -11], [9, 11], [-10, -11], [-10, 11]]) c.fillRect(x - 5, y - 3, 10, 6);
  c.fillStyle = color;
  c.beginPath();
  c.roundRect ? c.roundRect(-17, -10, 34, 20, 6) : c.rect(-17, -10, 34, 20);
  c.fill();
  c.fillStyle = accent;
  c.fillRect(-17, -2, 34, 4);
  c.fillStyle = '#1b2433';
  c.fillRect(-3, -8, 9, 16);
  c.fillStyle = eye;
  c.beginPath();
  c.arc(-6, 0, 6, 0, Math.PI * 2);
  c.fill();
  c.restore();
}
function drawCarRace() {
  const R = carRace;
  const c = R.c;
  // Gräs med klippta ränder.
  for (let i = 0; i < 12; i++) { c.fillStyle = i % 2 ? '#2f8a3e' : '#349645'; c.fillRect(i * 75, 0, 75, CAR_H); }
  const path = () => { c.beginPath(); CAR_TRACK.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); };
  c.lineJoin = 'round';
  // Röd-vita kantstenar, asfalt och mittlinje.
  path(); c.strokeStyle = '#ffffff'; c.lineWidth = CAR_HALF * 2 + 14; c.stroke();
  path(); c.setLineDash([16, 16]); c.strokeStyle = '#e8333a'; c.lineWidth = CAR_HALF * 2 + 14; c.stroke(); c.setLineDash([]);
  path(); c.strokeStyle = '#3a3f4a'; c.lineWidth = CAR_HALF * 2; c.stroke();
  path(); c.setLineDash([18, 22]); c.strokeStyle = 'rgba(255,255,255,0.5)'; c.lineWidth = 2; c.stroke(); c.setLineDash([]);
  for (const s of R.skids) { c.fillStyle = `rgba(20,20,20,${s.t * 0.15})`; c.fillRect(s.x - 2, s.y - 2, 4, 4); }
  // Mållinjen (rutig).
  const a0 = carDir(0);
  c.save();
  c.translate(CAR_TRACK[0][0], CAR_TRACK[0][1]);
  c.rotate(a0);
  for (let k = -CAR_HALF; k < CAR_HALF; k += 7) for (let j = 0; j < 2; j++) { c.fillStyle = ((k / 7 + j) & 1) ? '#000' : '#fff'; c.fillRect(j * 7 - 7, k, 7, 7); }
  c.restore();
  // Ramper och turboplattor.
  for (const i of CAR_RAMPS) {
    c.save(); c.translate(...CAR_TRACK[i]); c.rotate(carDir(i));
    const g = c.createLinearGradient(-14, 0, 14, 0); g.addColorStop(0, '#a85a10'); g.addColorStop(1, '#ffb347');
    c.fillStyle = g; c.fillRect(-14, -CAR_HALF + 4, 28, CAR_HALF * 2 - 8);
    c.restore();
  }
  const pulse = 0.6 + Math.sin(performance.now() / 120) * 0.4;
  for (const i of CAR_BOOSTS) {
    c.save(); c.translate(...CAR_TRACK[i]); c.rotate(carDir(i));
    c.strokeStyle = `rgba(62,232,255,${pulse})`; c.lineWidth = 4;
    for (const o of [-10, 4]) { c.beginPath(); c.moveTo(o, -14); c.lineTo(o + 10, 0); c.lineTo(o, 14); c.stroke(); }
    c.restore();
  }
  // Läktare med publik runt om.
  c.fillStyle = '#5a6478'; c.fillRect(0, 0, CAR_W, 14);
  for (let x = 4; x < CAR_W; x += 9) { c.fillStyle = ['#ff5ad1', '#ffd93d', '#3ee8ff', '#ffffff'][(x * 7) % 4]; c.fillRect(x, 3 + ((x + Math.floor(performance.now() / 200)) % 3), 5, 5); }
  // Bilarna (de i luften ritas sist, ovanpå).
  for (const car of [...R.cars].sort((a, b) => a.jump - b.jump)) drawCarTop(c, car, car.ai ? car.def.color : carUp().color || car.def.color, car.def.accent, car.def.eye);
  for (const f of R.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = f.c; c.font = 'bold 22px system-ui, sans-serif'; c.textAlign = 'center'; c.fillText(f.s, f.x, f.y - (1 - f.t) * 20); }
  c.globalAlpha = 1;
  // Placering, varv och tid.
  const sorted = [...R.cars].sort((a, b) => (a.done && b.done ? a.done - b.done : a.done ? -1 : b.done ? 1 : b.prog - a.prog));
  const pos = sorted.indexOf(R.me) + 1;
  c.fillStyle = 'rgba(10,14,26,0.75)';
  c.fillRect(CAR_W / 2 - 170, 18, 340, 36);
  c.fillStyle = '#fff';
  c.font = 'bold 20px system-ui, sans-serif';
  c.textAlign = 'center';
  c.fillText(`Plats ${pos}/4   Varv ${Math.min(CAR_LAPS, Math.max(1, R.me.lap + 1))}/${CAR_LAPS}   ⏱ ${Math.max(0, R.me.done || R.t).toFixed(1)} s${R.me.nitro ? `   🔥×${R.me.nitro}` : ''}`, CAR_W / 2, 43);
  if (R.t < 0) { c.fillStyle = '#ffd93d'; c.font = 'bold 110px system-ui, sans-serif'; c.fillText(String(Math.ceil(-R.t)), CAR_W / 2, CAR_H / 2 + 40); }
  else if (R.t < 0.8) { c.fillStyle = '#7dff8a'; c.font = 'bold 110px system-ui, sans-serif'; c.fillText('KÖR!', CAR_W / 2, CAR_H / 2 + 40); }
}
byId('btn-carRace-back').addEventListener('click', () => { if (carRace) cancelAnimationFrame(carRace.raf); carRace = null; showHub(); });

// ---------- Vattenlandet ----------
// Vattenrutschkanan: åk nedför den slingrande kanan (A/D eller ←/→). Ta bubblor (+10), undvik
// badringarna (tre liv), och se upp för vågmaskinen som knuffar dig åt sidan.
const SLIDE_W = 600;
const SLIDE_H = 560;
const SLIDE_LEN = 9000;
const slideX = (y) => 300 + 140 * Math.sin(y / 280) + 55 * Math.sin(y / 97);
let slide = null;
function showWater(message) {
  if (!game.acct) return;
  game.phase = 'water';
  showScreen('water');
  byId('water-status').textContent = message || '';
  const box = byId('water-body');
  box.replaceChildren();
  box.append(el('p', 'hint', `Styr med A/D eller ←/→. Ta 🫧 bubblor, undvik 🛟 badringarna och se upp för vågorna! ${game.acct.waterDone ? 'Dagens mynt har du fått — åk för rekordet!' : `Första åket i dag ger mynt (upp till ${Shared.WATER_MAX_COINS}).`}${game.acct.waterBest ? ` Rekord: ${game.acct.waterBest} poäng.` : ''}`));
  const cv = el('canvas', 'water-canvas');
  cv.width = SLIDE_W;
  cv.height = SLIDE_H;
  box.append(cv);
  let s = 7;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const items = [];
  for (let y = 700; y < SLIDE_LEN - 300; y += 90 + rnd() * 80) items.push({ y, off: (rnd() * 2 - 1) * 50, kind: rnd() < 0.32 ? 'ring' : 'bubble', hit: false });
  cancelAnimationFrame(slide && slide.raf);
  slide = { cv, c: cv.getContext('2d'), y: 0, x: slideX(140), vx: 0, v: 240, lives: 3, score: 0, items, drops: [], t: 0, over: false, flash: 0, wave: 0 };
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== 'water' || !slide) return;
    stepSlide(Math.min(0.05, (now - last) / 1000));
    last = now;
    drawSlide();
    slide.raf = requestAnimationFrame(loop);
  };
  slide.raf = requestAnimationFrame(loop);
}
const SLIDE_PY = 150; // spelarens plats på skärmen (kanan rullar uppåt förbi)
function stepSlide(dt) {
  const S2 = slide;
  S2.t += dt;
  S2.flash = Math.max(0, S2.flash - dt);
  for (const d of S2.drops) { d.t -= dt; d.x += d.vx * dt; d.y += d.vy * dt; d.vy += 300 * dt; }
  S2.drops = S2.drops.filter((d) => d.t > 0);
  if (S2.over) return;
  const steer = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  // Vågmaskinen: var sjunde sekund en våg som knuffar dig åt sidan.
  S2.wave = Math.max(0, S2.wave - dt);
  if (S2.t % 7 < dt) S2.wave = 1.2;
  const push = S2.wave ? Math.sin(S2.t * 3) * 260 : 0;
  S2.vx += (steer * 520 - S2.vx * 2.5 + push) * dt;
  S2.x += S2.vx * dt;
  S2.v = Math.min(560, S2.v + 18 * dt);
  S2.y += S2.v * dt;
  const wy = S2.y + SLIDE_PY;
  const cx = slideX(wy);
  if (Math.abs(S2.x - cx) > 62) { // kanten: studsa tillbaka och tappa lite fart
    S2.x = cx + Math.sign(S2.x - cx) * 62;
    S2.vx = -S2.vx * 0.5;
    S2.v *= 0.97;
  }
  for (const it of S2.items) {
    if (it.hit || Math.abs(it.y - wy) > 22) continue;
    const ix = slideX(it.y) + it.off;
    if (Math.abs(ix - S2.x) > 30) continue;
    it.hit = true;
    if (it.kind === 'bubble') { S2.score += 10; Sound.coin && Sound.coin(); }
    else { S2.lives -= 1; S2.flash = 0.4; S2.v *= 0.7; Sound.hit && Sound.hit(); }
    for (let k = 0; k < 10; k++) S2.drops.push({ x: S2.x, y: SLIDE_PY, vx: (Math.random() * 2 - 1) * 160, vy: -Math.random() * 200, t: 0.8 });
  }
  if (Math.random() < 0.5) S2.drops.push({ x: S2.x + (Math.random() * 2 - 1) * 12, y: SLIDE_PY - 14, vx: (Math.random() * 2 - 1) * 40, vy: -60, t: 0.5 });
  if (S2.lives <= 0 || S2.y >= SLIDE_LEN) finishSlide();
}
async function finishSlide() {
  const S2 = slide;
  S2.over = true;
  if (S2.lives > 0) S2.score += 50 + S2.lives * 20; // i mål: bonus för varje liv kvar
  for (let k = 0; k < 40; k++) S2.drops.push({ x: S2.x, y: SLIDE_PY, vx: (Math.random() * 2 - 1) * 300, vy: -Math.random() * 400, t: 1.5 });
  try {
    const r = await net.waterFinish(S2.score);
    applyAcct(r.acct);
    byId('water-status').textContent = `${S2.lives > 0 ? '🌊 PLASK! I mål' : '💦 Du åkte ur kanan'} — ${r.r.score} poäng!${r.r.best ? ' 🎉 Nytt rekord!' : ''}${r.r.coins ? ` +${r.r.coins} 🪙` : ''}`;
  } catch (e) { byId('water-status').textContent = e.message; }
  byId('water-body').append(worldButton('🔁 Åk igen', () => showWater()));
}
function drawSlide() {
  const S2 = slide;
  const c = S2.c;
  // Kakel runt kanan.
  c.fillStyle = '#bfe8f4';
  c.fillRect(0, 0, SLIDE_W, SLIDE_H);
  c.strokeStyle = 'rgba(80,150,180,0.35)';
  c.lineWidth = 1;
  const off = S2.y % 40;
  for (let y = -off; y < SLIDE_H; y += 40) { c.beginPath(); c.moveTo(0, y); c.lineTo(SLIDE_W, y); c.stroke(); }
  for (let x = 0; x < SLIDE_W; x += 40) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, SLIDE_H); c.stroke(); }
  // Palmer på sidorna.
  for (let k = 0; k < 6; k++) {
    const y = ((k * 260 - S2.y * 0.9) % 1560 + 1560) % 1560 - 100;
    for (const x of [40, SLIDE_W - 40]) { c.font = '46px sans-serif'; c.textAlign = 'center'; c.fillText(k % 2 ? '🌴' : '⛱', x, y); }
  }
  // Kanan: vit kant, blått vatten, ljusa strömmar.
  const band = (half, color) => {
    c.beginPath();
    for (let y = 0; y <= SLIDE_H; y += 10) c.lineTo(slideX(S2.y + y) - half, y);
    for (let y = SLIDE_H; y >= 0; y -= 10) c.lineTo(slideX(S2.y + y) + half, y);
    c.closePath();
    c.fillStyle = color;
    c.fill();
  };
  band(84, '#ffffff');
  band(76, S2.wave ? '#2a8af0' : '#3aa0ff');
  band(40, 'rgba(255,255,255,0.12)');
  c.strokeStyle = 'rgba(255,255,255,0.45)';
  c.lineWidth = 2;
  for (let k = -2; k <= 2; k++) {
    c.beginPath();
    for (let y = 0; y <= SLIDE_H; y += 8) {
      const wy = S2.y + y;
      if (((wy + S2.t * 300) % 60) < 30) c.lineTo(slideX(wy) + k * 26 + Math.sin(wy / 30) * 4, y);
      else c.moveTo(slideX(wy) + k * 26, y);
    }
    c.stroke();
  }
  if (S2.wave) { c.fillStyle = 'rgba(255,255,255,0.8)'; c.font = 'bold 26px system-ui, sans-serif'; c.textAlign = 'center'; c.fillText('🌊 VÅG!', SLIDE_W / 2, SLIDE_H - 30); }
  // Bubblor och badringar.
  c.font = '30px sans-serif';
  c.textAlign = 'center';
  for (const it of S2.items) {
    const y = it.y - S2.y;
    if (it.hit || y < -30 || y > SLIDE_H + 30) continue;
    c.fillText(it.kind === 'bubble' ? '🫧' : '🛟', slideX(it.y) + it.off, y + 10);
  }
  // Mål: en stor pool.
  const fy = SLIDE_LEN + SLIDE_PY - S2.y;
  if (fy < SLIDE_H + 50) { c.fillStyle = '#2a7ad0'; c.fillRect(0, fy, SLIDE_W, SLIDE_H); c.fillStyle = '#fff'; c.font = 'bold 34px system-ui, sans-serif'; c.fillText('🏁 MÅL — PLASK!', SLIDE_W / 2, fy + 50); }
  // Roboten (uppifrån) på en badmadrass.
  const def = myDef(robotById[game.selectedId]);
  c.save();
  c.translate(S2.x, SLIDE_PY);
  c.rotate(S2.vx / 900);
  c.fillStyle = '#ff5a8a';
  c.fillRect(-16, -26, 32, 52);
  c.fillStyle = def.color;
  c.beginPath(); c.arc(0, 0, 14, 0, Math.PI * 2); c.fill();
  c.fillStyle = def.eye;
  c.fillRect(-9, 4, 18, 4);
  c.restore();
  for (const d of S2.drops) { c.fillStyle = `rgba(255,255,255,${d.t})`; c.beginPath(); c.arc(d.x, d.y, 3, 0, Math.PI * 2); c.fill(); }
  if (S2.flash) { c.fillStyle = `rgba(255,60,60,${S2.flash})`; c.fillRect(0, 0, SLIDE_W, SLIDE_H); }
  c.fillStyle = 'rgba(10,14,26,0.75)';
  c.fillRect(10, 10, 300, 34);
  c.fillStyle = '#fff';
  c.font = 'bold 18px system-ui, sans-serif';
  c.textAlign = 'left';
  c.fillText(`⭐ ${S2.score}   ${'❤'.repeat(Math.max(0, S2.lives))}   ${Math.min(100, Math.round((S2.y / SLIDE_LEN) * 100))} %`, 20, 33);
}
byId('btn-water-back').addEventListener('click', () => { if (slide) cancelAnimationFrame(slide.raf); slide = null; showHub(); });

// ---------- Rymdinvasionen ----------
// Under en invasion (Shared.invasionAt) står UFO:n i staden som portaler. Hela staden hjälps
// åt att jaga bort dem; game.invasion håller den senaste räkningen från servern.
game.invasion = null;
function ufoStations() {
  if (!game.acct) return [];
  const inv = Shared.invasionAt(Date.now());
  if (!inv.active) return [];
  const hits = Shared.ufoHits(game.acct, inv.slot);
  return inv.ufos.filter((u) => !hits.includes(u.i)).map((u) => ({ id: 'ufo', ufo: u.i, name: 'UFO!', emoji: '🛸', color: '#7dff8a', x: u.x, z: u.z, noPortal: true }));
}
async function pollInvasion() {
  const inv = Shared.invasionAt(Date.now());
  if (!inv.active || !net.invasion) { game.invasion = null; return; }
  try {
    game.invasion = await net.invasion();
    const a = game.acct;
    if (game.invasion.count >= game.invasion.goal && a.ufo && a.ufo.slot === inv.slot && a.ufo.hits.length && !a.ufo.claimed) {
      const r = await net.invasionClaim();
      applyAcct(r.acct);
      celebrate('🛸 STADEN ÄR RÄDDAD!', 'Alla UFO:n är bortjagade — här är en låda för hjälpen!', true);
    }
  } catch (e) { /* försök igen nästa gång */ }
}
function invasionHint() {
  const inv = Shared.invasionAt(Date.now());
  if (!inv.active) return ` 🛸 Nästa UFO-invasion om ${Math.max(1, Math.ceil(inv.startsIn / 60000))} min.`;
  const n = game.invasion ? ` Staden har jagat bort ${Math.min(game.invasion.count, game.invasion.goal)} av ${game.invasion.goal}!` : '';
  return ` 🛸 RYMDINVASION! UFO:n har landat i staden — jaga bort dem!${n}`;
}
function startUfo() {
  const p = game.hub.player;
  const st = ufoStations().sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
  if (st) startMatch('ufo', st.ufo);
}

// ---------- Helgmästerskapet ----------
game.statue = null;
let statueAt = 0;
async function loadStatue() {
  if (!net.champion || Date.now() - statueAt < 5 * 60 * 1000) return;
  statueAt = Date.now();
  try { const r = await net.champion(); game.statue = r.statue; } catch (e) { /* ingen staty just nu */ }
}
const STATUE_X = 2125;
async function showChamp(message) {
  if (!game.acct) return;
  game.phase = 'champ';
  showScreen('champ');
  byId('champ-status').textContent = message || '';
  const box = byId('champ-body');
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  let info;
  try { info = await net.champion(); } catch (e) { info = { active: Shared.champWeekend(Date.now()).active, top: [], statue: null }; }
  if (game.phase !== 'champ') return;
  game.statue = info.statue;
  box.replaceChildren();
  const w = Shared.champWeekend(Date.now());
  const st = Shared.champState(game.acct, w.key);
  box.append(el('p', 'hint', `Varje lördag och söndag: ${Shared.CHAMP_MATCHES} matcher mot allt svårare motståndare. Vinst = 3 poäng (+1 om du inte blir träffad) och ${Shared.CHAMP_COINS} mynt. Den som har flest poäng när helgen är slut blir en GULDSTATY på Torget hela nästa vecka!`));
  if (info.statue) box.append(el('p', 'xmas-count', `🏆 Statyn på Torget: ${info.statue.name} med ${(robotById[info.statue.robot] || {}).name || ''} (${info.statue.points} poäng)`));
  if (w.active) {
    box.append(el('p', 'xmas-count', `Du: ${st.points} poäng · ${st.played}/${Shared.CHAMP_MATCHES} matcher · ${st.wins} vinster`));
    if (st.played < Shared.CHAMP_MATCHES) {
      const opp = robotById[Shared.champOpponent(w.key, st.played)];
      box.append(worldButton(`⚔ Match ${st.played + 1}: mot ${opp ? opp.name : '???'}!`, () => startMatch('champ')));
    } else box.append(el('p', 'hint', '✅ Du har spelat alla helgens matcher. Håll tummarna!'));
  } else {
    box.append(el('p', 'xmas-count', `⏳ Nästa mästerskap börjar om ${Math.max(1, Math.ceil(w.nextIn / 86400000))} dagar (lördag).`));
  }
  box.append(el('p', 'quests-title', w.active ? '📋 Helgens topplista' : '📋 Förra helgens topplista'));
  if (info.local) box.append(el('p', 'hint', 'Logga in för att tävla mot alla andra spelare!'));
  if (!info.top.length) box.append(el('p', 'hint', 'Ingen har spelat än — bli först!'));
  info.top.forEach((t, i) => box.append(el('div', 'friend-row', `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} ${t.name} — ${t.points} poäng`)));
}
byId('btn-champ-back').addEventListener('click', showHub);

// ---------- Bilen i staden ----------
function toggleHubCar() {
  if (game.phase !== 'hub' || !game.hub) return;
  const p = game.hub.player;
  p.car = !p.car;
  Sound.dash && Sound.dash();
  byId('explore-hint').textContent = p.car ? '🏎 Brum brum! Du kör bil — dubbelt så snabbt. Tryck B för att kliva ur.' : '🚶 Du klev ur bilen.';
}

// ---------- Världsporten ----------
// Alla världar man reser till samlade på ett ställe, i stället för en portal var i staden.
const WORLD_LIST = [
  { id: 'titan', name: 'Jättebossen', icon: '🗿', bg: 'linear-gradient(135deg,#2a1a0a,#ff5a1a 60%,#7b5cff)', desc: 'Titanen — en jättelik boss i tre faser. Varje fas byter attack och bana!', flag: 'titan', go: () => startMatch('monster', 'titanen'), isNew: true },
  { id: 'monsters', name: 'Monstervärlden', icon: '👾', bg: 'linear-gradient(135deg,#3a1a0a,#ff7a1a)', desc: 'Monster, kungar och supervapen.', go: () => showMonsters() },
  { id: 'cave', name: 'Grottan', icon: '🕳', bg: 'linear-gradient(135deg,#1a140a,#8a6a3a)', desc: 'Rum för rum med kistor, fällor och en grottboss.', go: () => showCave() },
  { id: 'ocean', name: 'Havsdjupet', icon: '🌊', bg: 'linear-gradient(135deg,#02223a,#3ee8ff)', desc: 'Ubåten tar dig ner till Leviatan.', flag: 'sea', go: () => showOcean() },
  { id: 'moon', name: 'Månen', icon: '🌙', bg: 'linear-gradient(135deg,#0b0718,#7b5cff)', desc: 'Bygg raketen och hoppa jättehögt.', flag: 'moon', go: () => (game.acct.rocket ? showMoon() : showRocket()) },
  { id: 'volcano', name: 'Vulkanön', icon: '🌋', bg: 'linear-gradient(135deg,#3a0a04,#ff5a1a)', desc: 'Lavamonster, eldstormar och Vulkandraken.', flag: 'volcano', go: () => showVolcano() },
  { id: 'haunted', name: 'Spökslottet', icon: '👻', bg: 'linear-gradient(135deg,#0a0612,#9a6aff)', desc: 'Spöken släcker ljuset. Spökkungen väntar!', flag: 'haunted', go: () => showHaunted(), isNew: true },
  { id: 'jungle', name: 'Dinodjungeln', icon: '🦖', bg: 'linear-gradient(135deg,#0e2a14,#6ac83a)', desc: 'Dinosaurierobotar bland jätteträden — och T-Rexus!', flag: 'jungle', go: () => showExploreWorld('jungle'), isNew: true },
  { id: 'time', name: 'Tidsmaskinen', icon: '⏳', bg: 'linear-gradient(135deg,#2a1a3a,#3ee8ff)', desc: 'Res till riddartiden eller till framtiden!', go: () => showTimeMachine(), isNew: true },
  { id: 'island', name: 'Skattön', icon: '🏝', bg: 'linear-gradient(135deg,#1a6a8a,#e8c870)', desc: 'Piratkarta, skattgrävning och Kapten Järnskägg.', flag: 'pirate', go: () => showIsland(), isNew: true },
];
function showPortal() {
  if (!game.acct) return;
  game.phase = 'portal';
  showScreen('portal');
  byId('portal-status').textContent = '';
  const box = byId('portal-body');
  box.replaceChildren(el('p', 'hint', 'Kliv in i portalen och välj en värld! Varje värld har egna monster, en boss och egna robotar som bara finns där.'));
  const grid = el('div', 'portal-grid');
  for (const w of WORLD_LIST) {
    const card = el('button', 'portal-card');
    card.type = 'button';
    card.style.background = w.bg;
    const robots = w.flag ? ROBOTS.filter((r) => r[w.flag]) : [];
    const have = robots.filter((r) => invCount(r.id) > 0).length;
    card.append(el('div', 'portal-icon', w.icon), el('div', 'portal-name', `${w.name}${w.isNew ? ' 🆕' : ''}`), el('div', 'portal-desc', w.desc));
    if (robots.length) card.append(el('div', 'portal-have', `🤖 ${have}/${robots.length} robotar`));
    card.addEventListener('click', () => { game.fromPortal = true; w.go(); });
    grid.append(card);
  }
  box.append(grid);
}
byId('btn-portal-back').addEventListener('click', showHub);

// En värld att gå omkring i (som Vulkanön): världens monster utspridda och bossen längst in.
const EXPLORE_WORLDS = {
  volcano: { arena: 'vulkanon', monster: 'volcanoMonster', boss: 'volcanoBoss', icon: '🌋', intro: 'Välkommen till Vulkanön! Marken är het. Vulkandraken väntar längst in.', fall: { color: '#ff7a1a', size: 5, speed: -45 } },
  haunted: { arena: 'spokslottet', monster: 'hauntedMonster', boss: 'hauntedBoss', icon: '👻', intro: 'Dörren slår igen bakom dig ... Välkommen till Spökslottet. Spökkungen sitter på sin tron längst in.', fall: { color: '#b388ff', size: 4, speed: 25 } },
  jungle: { arena: 'djungeln', monster: 'jungleMonster', boss: 'jungleBoss', icon: '🦖', intro: 'Marken skakar ... Välkommen till Dinodjungeln! T-Rexus väntar längst in. Leta också efter glittrande ben 🦴 — de hör hemma i Robotmuseet!', fall: { color: '#7dff8a', size: 5, speed: 30 } },
  past: { arena: 'riddarborgen', monster: 'pastMonster', boss: 'pastBoss', icon: '🏰', intro: 'Tidsmaskinen landar med en smäll ... Du är i Riddartiden! Svarta riddaren väntar längst in i borgen.', fall: { color: '#ffd93d', size: 3, speed: 20 } },
  future: { arena: 'framtidsstaden', monster: 'futureMonster', boss: 'futureBoss', icon: '🌆', intro: 'Bzzzt! Välkommen till Framtidsstaden. Omega-AI styr allt härifrån — stoppa den!', fall: { color: '#3ee8ff', size: 3, speed: -60 } },
  pirate: { arena: 'skatton', monster: 'pirateMonster', boss: 'pirateBoss', icon: '🏴‍☠️', intro: 'Piraterna har sett dig! Besegra dem — Kapten Järnskägg väntar vid sitt skepp.', fall: null },
};
const worldOf = (def) => Object.keys(EXPLORE_WORLDS).find((k) => def && def[EXPLORE_WORLDS[k].monster]) || null;
function showExploreWorld(key) {
  const w = EXPLORE_WORLDS[key];
  if (!game.acct) return;
  byId('btn-explore-back').hidden = false;
  byId('btn-travel').hidden = true;
  game.phase = 'monsters';
  game.arena = arenaById[w.arena];
  showArenaLabel(game.arena);
  const list = ROBOTS.filter((r) => r[w.monster] && !r[w.boss]);
  const boss = ROBOTS.find((r) => r[w.boss]);
  const player = new Fighter(applyEquipment(myDef(robotById[game.selectedId])), 60, 1);
  player.z = DEPTH * 0.6;
  heading = 0;
  const monsters = list.map((def, i) => {
    const m = new Fighter(def, 230 + (i * (W - 460)) / Math.max(1, list.length - 1), -1);
    m.z = [0.3, -0.45, 0.4][i % 3] * DEPTH;
    return m;
  });
  const b = new Fighter(boss, W * 0.75, -1);
  b.z = -DEPTH * 0.85;
  monsters.push(b);
  game.explore = { player, monsters, near: null, attackHeld: true, world: key, volcano: key === 'volcano' };
  byId('explore-bar').hidden = false;
  byId('explore-hint').textContent = w.intro;
  showScreen(null);
}
function showVolcano() { showExploreWorld('volcano'); }
function showHaunted() { showExploreWorld('haunted'); }
function showPirates() { showExploreWorld('pirate'); }

// Spökslottet: spökena släcker ljuset en stund då och då under striden.
function updateHaunt(dt) {
  const ov = byId('haunt-overlay');
  if (game.worldFight !== 'haunted' || !game.player) { if (ov) ov.hidden = true; return; }
  game.hauntT = (game.hauntT === undefined ? 7 : game.hauntT) - dt;
  if (game.hauntT < -1.6) game.hauntT = 8 + Math.random() * 3;
  const dark = game.hauntT < 0;
  ov.hidden = !dark;
  if (dark) ov.style.opacity = String(0.78 + Math.sin(performance.now() / 60) * 0.12);
}

// ---------- Skattön ----------
// Piratkartan (Shared.islandFor): följ ledtråden från dödskallen och gräv. Tre spadtag per dag.
function showIsland(message) {
  if (!game.acct) return;
  game.phase = 'island';
  showScreen('island');
  byId('island-status').textContent = message || '';
  const box = byId('island-body');
  box.replaceChildren();
  const map = Shared.islandFor(todayStr());
  const dig = game.acct.dig || { holes: [], found: false };
  box.append(el('p', 'map-clue', `📜 ${map.clue}`));
  const cv = el('canvas', 'island-canvas');
  const C = 64;
  cv.width = Shared.ISLAND_W * C;
  cv.height = Shared.ISLAND_H * C;
  box.append(cv);
  const c = cv.getContext('2d');
  // Pergament, havet runt ön, sanden och rutnätet.
  c.fillStyle = '#e8d6a8';
  c.fillRect(0, 0, cv.width, cv.height);
  c.fillStyle = '#7ab8c8';
  c.fillRect(0, 0, cv.width, cv.height);
  c.fillStyle = '#e8cf8a';
  c.beginPath();
  c.ellipse(cv.width / 2, cv.height / 2, cv.width / 2 - 8, cv.height / 2 - 8, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#7fbf5a';
  c.beginPath();
  c.ellipse(cv.width / 2, cv.height / 2, cv.width / 2 - 60, cv.height / 2 - 50, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = 'rgba(90,60,20,0.25)';
  for (let x = 0; x <= Shared.ISLAND_W; x++) { c.beginPath(); c.moveTo(x * C, 0); c.lineTo(x * C, cv.height); c.stroke(); }
  for (let y = 0; y <= Shared.ISLAND_H; y++) { c.beginPath(); c.moveTo(0, y * C); c.lineTo(cv.width, y * C); c.stroke(); }
  c.font = '34px sans-serif';
  c.textAlign = 'center';
  const at = ([x, y], s) => c.fillText(s, x * C + C / 2, y * C + C / 2 + 12);
  at(map.skull, '💀');
  at(map.palm, '🌴');
  at([0, Shared.ISLAND_H - 1], '⛵');
  // Kompassrosen.
  c.font = 'bold 14px system-ui, sans-serif';
  c.fillStyle = '#5a3a10';
  c.fillText('N ↑   Ö →', cv.width - 60, cv.height - 10);
  for (const [x, y] of dig.holes) {
    const hit = dig.found && x === map.treasure[0] && y === map.treasure[1];
    c.font = '34px sans-serif';
    at([x, y], hit ? '💰' : '🕳');
  }
  const left = Shared.DIG_TRIES - dig.holes.length;
  box.append(el('p', 'hint', dig.found ? '🏆 Du har hittat dagens skatt! En ny karta kommer i morgon.' : `Klicka på rutan där du vill gräva. Du har ${left} spadtag kvar i dag. Skatten ger ${Shared.DIG_COINS} mynt och en låda!`));
  cv.addEventListener('click', async (e) => {
    const r = cv.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * Shared.ISLAND_W);
    const y = Math.floor(((e.clientY - r.top) / r.height) * Shared.ISLAND_H);
    try {
      const res = await net.dig(x, y);
      applyAcct(res.acct);
      Sound.hit && Sound.hit();
      if (res.r.found) { celebrate('💰 SKATTEN!', `+${res.r.coins} mynt och en låda!`, true); showIsland('💰 Du hittade piraternas skatt!'); }
      else showIsland(`🕳 Ingen skatt här ... ${res.r.hint} (${res.r.left} spadtag kvar)`);
    } catch (err) { byId('island-status').textContent = err.message; }
  });
  box.append(worldButton('🏴‍☠️ Slåss mot piraterna', () => { game.fromPortal = true; showPirates(); }));
}
byId('btn-island-back').addEventListener('click', () => (game.fromPortal ? showPortal() : showHub()));

// ---------- Drakäggen ----------
// Dagens ägg (Shared.eggsFor) ligger på trottoarerna i staden. De syns som ägg (se render3d).
function eggStations() {
  if (!game.acct) return [];
  const found = game.acct.eggFound || [];
  return Shared.eggsFor(todayStr()).filter((i) => !found.includes(i)).map((i) => ({ id: 'egg', egg: i, name: 'Drakägg!', emoji: '🥚', color: '#ffe066', x: Shared.EGG_SPOTS[i][0], z: Shared.EGG_SPOTS[i][1], noPortal: true }));
}
async function takeEgg() {
  byId('explore-bar').hidden = false;
  const p = game.hub.player;
  const st = eggStations().sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
  if (!st) return;
  try {
    const r = await net.eggFind(st.egg);
    applyAcct(r.acct);
    sparks(st.x, FLOOR - 30, '#ffe066', 24, st.z);
    Sound.quest && Sound.quest();
    celebrate('🥚 DRAKÄGG!', `Du har ${r.r.eggs} ägg. ${r.r.eggs >= Shared.EGGS_TO_HATCH ? 'Gå till Kläckeriet!' : `Hitta ${Shared.EGGS_TO_HATCH - r.r.eggs} till!`}`, false);
  } catch (e) { byId('explore-hint').textContent = e.message; }
}

// ---------- Kläckeriet ----------
let hatchTimer = 0;
function showHatchery(message) {
  if (!game.acct) return;
  game.phase = 'hatchery';
  showScreen('hatchery');
  byId('hatchery-status').textContent = message || '';
  clearInterval(hatchTimer);
  const box = byId('hatchery-body');
  box.replaceChildren();
  const a = game.acct;
  const left = Shared.eggsFor(todayStr()).length - (a.eggFound || []).length;
  box.append(el('p', 'hint', `Varje dag ligger ${Shared.EGGS_PER_DAY} drakägg gömda på trottoarerna i staden (${left} kvar i dag). Lägg ${Shared.EGGS_TO_HATCH} ägg i kläckmaskinen — efter ${Shared.HATCH_MS / 60000} minuter kläcks en drake: Smaragddraken, Safirdraken eller den sällsynta Rubindraken!`));
  box.append(el('p', 'xmas-count', `🥚 Du har ${a.eggs} ${a.eggs === 1 ? 'ägg' : 'ägg'}`));
  const machine = el('div', `incubator${a.hatch ? ' on' : ''}`);
  const egg = el('div', 'incubator-egg', a.hatch ? '🥚' : '');
  const bar = el('div', 'pet-bar');
  const fill = el('div', 'pet-fill');
  bar.append(fill);
  machine.append(el('div', 'incubator-glass'), egg);
  box.append(machine);
  if (a.hatch) {
    const label = el('p', 'hint', '');
    box.append(bar, label);
    const btn = worldButton('🐣 Kläck!', claimEgg, { disabled: true });
    box.append(btn);
    const tick = () => {
      const t = Math.min(1, (Date.now() - a.hatch.at) / Shared.HATCH_MS);
      fill.style.width = `${Math.round(t * 100)}%`;
      egg.classList.toggle('wobble', t > 0.5);
      const ms = a.hatch.at + Shared.HATCH_MS - Date.now();
      label.textContent = ms > 0 ? `Ägget värms ... kläcks om ${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}` : '💥 Det knakar i ägget! Tryck på Kläck!';
      btn.disabled = ms > 0;
      if (game.phase !== 'hatchery') clearInterval(hatchTimer);
    };
    tick();
    hatchTimer = setInterval(tick, 500);
  } else {
    box.append(worldButton(`🔥 Lägg ${Shared.EGGS_TO_HATCH} ägg i maskinen`, async () => {
      try { applyAcct((await net.hatchStart()).acct); showHatchery('🔥 Kläckmaskinen värmer äggen!'); } catch (e) { showHatchery(e.message); }
    }, { disabled: a.eggs < Shared.EGGS_TO_HATCH }));
  }
}
async function claimEgg() {
  let r;
  try { r = await net.hatchClaim(); applyAcct(r.acct); } catch (e) { showHatchery(e.message); return; }
  const egg = document.querySelector('.incubator-egg');
  if (egg) { egg.textContent = '💥'; egg.classList.add('crack'); }
  Sound.fanfare && Sound.fanfare(true);
  setTimeout(() => {
    const def = robotById[r.r.robot];
    rewardItem(`${def.name.toUpperCase()} KLÄCKTES!`, def, { isNew: invCount(def.id) === 1, n: invCount(def.id) });
    showHatchery(`🐲 ${def.name} kläcktes ur ägget!`);
  }, 900);
}
byId('btn-hatchery-back').addEventListener('click', () => { clearInterval(hatchTimer); showHub(); });

// ---------- Robotcirkusen ----------
// Studsmatta och trapets: roboten studsar av sig själv. Styr med ←/→ så att du landar på mattan,
// tryck MELLANSLAG i luften för att göra volter (varje hel volt ger poäng), men landa på fötterna!
// Rör du trapetsen högst upp får du bonus. 60 sekunder eller tre plums.
const CIRCUS_W = 800;
const CIRCUS_H = 560;
const CIRCUS_FLOOR = 500;
let circus = null;
function showCircus(message) {
  if (!game.acct) return;
  game.phase = 'circus';
  showScreen('circus');
  byId('circus-status').textContent = message || '';
  const box = byId('circus-body');
  box.replaceChildren();
  const best = (game.acct.games.circus || {}).best || 0;
  box.append(el('p', 'hint', `Styr med ←/→ så att du landar på studsmattan. Håll MELLANSLAG i luften för att snurra — varje hel volt ger poäng, men landa rakt! Nudda trapetsen högst upp för bonus. ${best ? `Rekord: ${best}.` : ''}`));
  const cv = el('canvas', 'circus-canvas');
  cv.width = CIRCUS_W;
  cv.height = CIRCUS_H;
  box.append(cv);
  cancelAnimationFrame(circus && circus.raf);
  circus = { cv, c: cv.getContext('2d'), x: 400, y: 300, vx: 0, vy: 0, rot: 0, spin: 0, flips: 0, power: 620, score: 0, combo: 0, lives: 3, t: 0, end: 60, over: false, fx: [], trap: 0, crowd: 0 };
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== 'circus' || !circus) return;
    stepCircus(Math.min(0.05, (now - last) / 1000));
    last = now;
    drawCircus();
    circus.raf = requestAnimationFrame(loop);
  };
  circus.raf = requestAnimationFrame(loop);
}
function stepCircus(dt) {
  const k = circus;
  k.t += dt;
  k.crowd = Math.max(0, k.crowd - dt);
  for (const f of k.fx) f.t -= dt;
  k.fx = k.fx.filter((f) => f.t > 0);
  if (k.over) return;
  const steer = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  k.vx += (steer * 420 - k.vx * 2) * dt;
  k.x = clamp(k.x + k.vx * dt, 40, CIRCUS_W - 40);
  k.vy += 900 * dt;
  k.y += k.vy * dt;
  const air = k.y < CIRCUS_FLOOR - 40;
  const holding = (keys.Space || keys.KeyJ) && air;
  if (holding) {
    k.spin = Math.min(k.spin + dt * 30, 13);
    k.rot += k.spin * dt;
  } else {
    // Släpper man rätar roboten upp sig: avslutar volten om den är mer än halvvägs, annars tillbaka.
    k.spin = 0;
    const target = k.rot > Math.PI ? Math.PI * 2 : 0;
    k.rot += (target - k.rot) * Math.min(1, dt * 7);
    if (Math.abs(target - k.rot) < 0.02) k.rot = target;
  }
  while (k.rot >= Math.PI * 2) { k.rot -= Math.PI * 2; k.flips += 1; }
  // Trapetsen: en gungande stång högst upp.
  const tx = 400 + Math.sin(k.t * 1.3) * 220;
  k.trap = Math.max(0, k.trap - dt);
  if (!k.trap && Math.abs(k.x - tx) < 60 && k.y < 110) {
    k.trap = 1.5;
    k.score += 50;
    k.crowd = 1;
    k.fx.push({ x: k.x, y: k.y + 30, s: 'TRAPETS! +50', t: 1, c: '#ffd93d' });
    Sound.coin && Sound.coin();
  }
  // Landning på studsmattan (eller bredvid).
  if (k.y >= CIRCUS_FLOOR - 40 && k.vy > 0) {
    const onMat = Math.abs(k.x - 400) < 150;
    const tilt = Math.abs(Math.atan2(Math.sin(k.rot), Math.cos(k.rot)));
    if (onMat && tilt < 0.9) {
      const pts = k.flips * 20 * Math.min(3, 1 + k.combo * 0.25); // kombo, högst tre gånger
      if (k.flips) { k.combo += 1; k.crowd = 1; k.fx.push({ x: k.x, y: k.y - 60, s: `${k.flips === 1 ? 'VOLT' : `${k.flips}× VOLT`}! +${Math.round(pts)}`, t: 1.2, c: '#7dff8a' }); }
      k.score += Math.round(pts);
      k.y = CIRCUS_FLOOR - 40;
      k.power = Math.min(900, k.power + 25);
      k.vy = -k.power;
    } else {
      k.lives -= 1;
      k.combo = 0;
      k.power = 620;
      k.fx.push({ x: k.x, y: k.y - 60, s: onMat ? 'PLUMS! Landa rakt!' : 'PLUMS! Missade mattan!', t: 1.2, c: '#ff5a5a' });
      Sound.hit && Sound.hit();
      k.x = 400; k.y = CIRCUS_FLOOR - 40; k.vx = 0; k.vy = -620;
    }
    k.rot = 0; k.spin = 0; k.flips = 0;
  }
  if (k.lives <= 0 || k.t >= k.end) finishCircus();
}
async function finishCircus() {
  const k = circus;
  k.over = true;
  try {
    const r = await net.scoreGame('circus', k.score);
    applyAcct(r.acct);
    if (r.r.best) celebrate('🎪 NYTT CIRKUSREKORD!', `${r.r.score} poäng!`, false);
    byId('circus-status').textContent = `🎪 Föreställningen är slut — ${r.r.score} poäng!${r.r.coins ? ` +${r.r.coins} 🪙` : ''}`;
  } catch (e) { byId('circus-status').textContent = e.message; }
  byId('circus-body').append(worldButton('🔁 En föreställning till', () => showCircus()));
}
function drawCircus() {
  const k = circus;
  const c = k.c;
  // Tältduken: röda och vita ränder och en mörk kupol.
  for (let i = 0; i < 16; i++) { c.fillStyle = i % 2 ? '#c81e2a' : '#f4efe6'; c.fillRect(i * 50, 0, 50, CIRCUS_H); }
  const g = c.createRadialGradient(400, 0, 60, 400, 120, 700);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(10,5,20,0.75)');
  c.fillStyle = g;
  c.fillRect(0, 0, CIRCUS_W, CIRCUS_H);
  // Strålkastare som följer roboten.
  c.fillStyle = 'rgba(255,240,180,0.18)';
  c.beginPath(); c.moveTo(80, 0); c.lineTo(k.x - 60, CIRCUS_FLOOR); c.lineTo(k.x + 60, CIRCUS_FLOOR); c.closePath(); c.fill();
  c.beginPath(); c.moveTo(720, 0); c.lineTo(k.x - 60, CIRCUS_FLOOR); c.lineTo(k.x + 60, CIRCUS_FLOOR); c.closePath(); c.fill();
  // Trapetsen.
  const tx = 400 + Math.sin(k.t * 1.3) * 220;
  c.strokeStyle = '#ddd'; c.lineWidth = 2;
  c.beginPath(); c.moveTo(400 - 30, 0); c.lineTo(tx - 50, 80); c.moveTo(400 + 30, 0); c.lineTo(tx + 50, 80); c.stroke();
  c.fillStyle = k.trap ? '#7dff8a' : '#ffd93d'; c.fillRect(tx - 55, 78, 110, 8);
  // Manegen och studsmattan.
  c.fillStyle = '#5a2a10'; c.fillRect(0, CIRCUS_FLOOR, CIRCUS_W, CIRCUS_H - CIRCUS_FLOOR);
  const sag = k.y > CIRCUS_FLOOR - 60 && k.vy < 0 ? 12 : 0;
  c.fillStyle = '#2a2a3a'; c.fillRect(240, CIRCUS_FLOOR - 4, 10, 30); c.fillRect(550, CIRCUS_FLOOR - 4, 10, 30);
  c.strokeStyle = '#3ea8ff'; c.lineWidth = 8;
  c.beginPath(); c.moveTo(245, CIRCUS_FLOOR - 4); c.quadraticCurveTo(400, CIRCUS_FLOOR - 4 + sag * 2, 555, CIRCUS_FLOOR - 4); c.stroke();
  // Publiken längst ner.
  for (let x = 10; x < CIRCUS_W; x += 26) {
    const jump = k.crowd ? Math.abs(Math.sin(k.t * 14 + x)) * 8 : 0;
    c.fillStyle = ['#ffb347', '#7fd8ff', '#ff8ac0', '#c8f07a'][(x / 26) % 4 | 0];
    c.beginPath(); c.arc(x, CIRCUS_H - 14 - jump, 10, 0, Math.PI * 2); c.fill();
  }
  // Roboten.
  const def = myDef(robotById[game.selectedId]);
  c.save();
  c.translate(k.x, k.y);
  c.rotate(k.rot);
  c.fillStyle = def.color; c.fillRect(-16, -26, 32, 34);
  c.fillStyle = def.accent; c.fillRect(-12, 8, 9, 22); c.fillRect(3, 8, 9, 22);
  c.fillStyle = def.color; c.fillRect(-13, -50, 26, 22);
  c.fillStyle = def.eye; c.shadowColor = def.eye; c.shadowBlur = 10; c.fillRect(-9, -42, 18, 5); c.shadowBlur = 0;
  c.restore();
  for (const f of k.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = f.c; c.font = 'bold 24px system-ui, sans-serif'; c.textAlign = 'center'; c.fillText(f.s, f.x, f.y - (1.2 - f.t) * 30); }
  c.globalAlpha = 1;
  c.fillStyle = 'rgba(10,14,26,0.8)'; c.fillRect(10, 10, 360, 36);
  c.fillStyle = '#fff'; c.font = 'bold 20px system-ui, sans-serif'; c.textAlign = 'left';
  c.fillText(`⭐ ${k.score}   ${'❤'.repeat(Math.max(0, k.lives))}   ⏱ ${Math.max(0, Math.ceil(k.end - k.t))} s${k.combo > 1 ? `   🔥×${k.combo}` : ''}`, 20, 35);
}
byId('btn-circus-back').addEventListener('click', () => { if (circus) cancelAnimationFrame(circus.raf); circus = null; showHub(); });

// ---------- Robotlabbet ----------
function showLab(message) {
  if (!game.acct) return;
  game.phase = 'lab';
  showScreen('lab');
  byId('lab-status').textContent = message || '';
  const box = byId('lab-body');
  box.replaceChildren();
  box.append(el('div', 'cauldron', '⚗'));
  box.append(el('p', 'hint', 'Brygg trolldrycker! Välj en dryck med "Drick i nästa match" — den dricks automatiskt i början av din nästa strid och ger roboten en superkraft hela matchen.'));
  const list = el('div', 'shop-list');
  for (const p of Shared.POTIONS) {
    const n = (game.acct.potions || {})[p.id] || 0;
    const on = game.acct.potionOn === p.id;
    const row = el('div', `shop-item${on ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${p.icon} ${p.name}${n ? ` ×${n}` : ''}${on ? ' — dricks i nästa match!' : ''}`), el('div', 'stats', p.desc));
    const btns = el('div', 'buttons');
    btns.append(worldButton(`⚗ Brygg · ${p.price} 🪙`, async () => {
      try {
        applyAcct((await net.potionBrew(p.id)).acct);
        const cd = document.querySelector('.cauldron');
        if (cd) { cd.classList.remove('brew'); void cd.offsetWidth; cd.classList.add('brew'); }
        Sound.quest && Sound.quest();
        setTimeout(() => showLab(`${p.icon} Bubbel bubbel ... du bryggde ${p.name}!`), 900);
      } catch (e) { showLab(e.message); }
    }, { disabled: (game.acct.coins || 0) < p.price }));
    if (n) btns.append(worldButton(on ? '✖ Drick inte' : '🥤 Drick i nästa match', async () => {
      try { applyAcct((await net.potionSet(on ? null : p.id)).acct); showLab(on ? 'Ingen dryck vald.' : `${p.icon} ${p.name} dricks i nästa match!`); } catch (e) { showLab(e.message); }
    }, { secondary: true }));
    row.append(info, btns);
    list.append(row);
  }
  box.append(list);
}
byId('btn-lab-back').addEventListener('click', showHub);
// Dryckens effekt på roboten i en match (se startMatch).
function potionDef(def, id) {
  if (id === 'jatte') return { ...def, hp: Math.round(def.hp * 1.3), scale: def.scale * 1.35 };
  if (id === 'blixt') return { ...def, speed: Math.round(def.speed * 1.4) };
  if (id === 'kraft') return { ...def, punch: def.punch * 1.5 };
  if (id === 'osynlig') return { ...def, skin: { ...(def.skin || {}), mat: { crystal: true } } };
  return def;
}

// ---------- Helikoptern ----------
// Flyg över staden (sedd uppifrån) och hitta dagens kistor på taken. Över en kista: MELLANSLAG
// sänker vinschen. 90 sekunder bränsle.
const HELI_VW = 900;
const HELI_VH = 470;
let heli = null;
function showHeli(message) {
  if (!game.acct) return;
  game.phase = 'heli';
  showScreen('heli');
  byId('heli-status').textContent = message || '';
  const box = byId('heli-body');
  box.replaceChildren();
  const found = game.acct.heliFound || [];
  box.append(el('p', 'hint', `Flyg med WASD eller pilarna. Hitta dagens ${Shared.HELI_CHESTS} kistor på hustaken (${found.length} hittade) — över en kista: MELLANSLAG för att vinscha upp den! Varje kista ger ${Shared.HELI_COINS} mynt, och alla fem en låda.`));
  const cv = el('canvas', 'heli-canvas');
  cv.width = HELI_VW;
  cv.height = HELI_VH;
  box.append(cv);
  // Hus på båda sidor om gatan (samma varje gång), i kvarterets färg.
  let s = 11;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const houses = [];
  for (let x = 20; x < HUB_W; x += 70 + rnd() * 50) {
    for (const top of [true, false]) {
      const w = 50 + rnd() * 50;
      const h = 60 + rnd() * 70;
      houses.push({ x, y: top ? 20 + rnd() * 30 : 470 - 20 - h - rnd() * 30, w, h, d: DISTRICTS.find((d) => x >= d.from && x < d.to) || DISTRICTS[0], roof: rnd() });
    }
  }
  cancelAnimationFrame(heli && heli.raf);
  heli = { cv, c: cv.getContext('2d'), x: game.hub ? game.hub.player.x : 400, y: 235, vx: 0, vy: 0, fuel: 90, chests: Shared.heliFor(todayStr()), houses, winch: 0, busy: false, fx: [], over: false, t: 0, clouds: Array.from({ length: 14 }, () => ({ x: rnd() * HUB_W, y: rnd() * 470, r: 30 + rnd() * 40 })) };
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== 'heli' || !heli) return;
    stepHeli(Math.min(0.05, (now - last) / 1000));
    last = now;
    drawHeli();
    heli.raf = requestAnimationFrame(loop);
  };
  heli.raf = requestAnimationFrame(loop);
}
function stepHeli(dt) {
  const h = heli;
  h.t += dt;
  for (const f of h.fx) f.t -= dt;
  h.fx = h.fx.filter((f) => f.t > 0);
  if (h.over) return;
  h.fuel -= dt;
  const ax = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const ay = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  h.vx += (ax * 520 - h.vx * 1.6) * dt;
  h.vy += (ay * 420 - h.vy * 1.6) * dt;
  h.x = clamp(h.x + h.vx * dt, 30, HUB_W - 30);
  h.y = clamp(h.y + h.vy * dt, 30, 440);
  h.winch = Math.max(0, h.winch - dt);
  if ((keys.Space || keys.KeyJ) && !h.winch && !h.busy) {
    h.winch = 0.8;
    const found = game.acct.heliFound || [];
    const ch = h.chests.find((c) => !found.includes(c.i) && Math.hypot(c.x - h.x, c.y - h.y) < 40);
    if (ch) {
      h.busy = true;
      net.heliChest(ch.i).then((r) => {
        applyAcct(r.acct);
        h.fx.push({ x: ch.x, y: ch.y, s: `+${r.r.coins} 🪙`, t: 1.2 });
        Sound.coin && Sound.coin();
        if (r.r.all) celebrate('🚁 ALLA KISTOR!', 'Du hittade alla fem — här är en låda!', true);
      }).catch((e) => { byId('heli-status').textContent = e.message; }).finally(() => { h.busy = false; });
    } else h.fx.push({ x: h.x, y: h.y + 30, s: 'Ingen kista här ...', t: 0.8 });
  }
  if (h.fuel <= 0) {
    h.over = true;
    byId('heli-status').textContent = '⛽ Bränslet är slut — helikoptern landar. Flyg igen när du vill!';
    byId('heli-body').append(worldButton('🔁 Flyg igen', () => showHeli()));
  }
}
function drawHeli() {
  const h = heli;
  const c = h.c;
  const cam = clamp(h.x - HELI_VW / 2, 0, HUB_W - HELI_VW);
  c.save();
  c.translate(-cam, 0);
  // Mark: gräs, trottoarer och gatan med mittlinje.
  c.fillStyle = '#3a6a3a'; c.fillRect(cam, 0, HELI_VW, HELI_VH);
  c.fillStyle = '#8a8f98'; c.fillRect(cam, 170, HELI_VW, 130);
  c.fillStyle = '#2a2e36'; c.fillRect(cam, 185, HELI_VW, 100);
  c.fillStyle = '#e8e8e0';
  for (let x = Math.floor(cam / 80) * 80; x < cam + HELI_VW; x += 80) c.fillRect(x, 233, 40, 4);
  // Kvarterens namn i gatan.
  c.font = 'bold 26px system-ui, sans-serif'; c.textAlign = 'center';
  for (const d of DISTRICTS) { c.fillStyle = d.color; c.globalAlpha = 0.6; c.fillText(d.name, d.x, 222); }
  c.globalAlpha = 1;
  // Husen: skugga, tak och takfönster.
  for (const ho of h.houses) {
    if (ho.x + ho.w < cam || ho.x > cam + HELI_VW) continue;
    c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(ho.x + 8, ho.y + 8, ho.w, ho.h);
    c.fillStyle = shade(ho.d.color, Math.round(-70 + ho.roof * 50)); c.fillRect(ho.x, ho.y, ho.w, ho.h);
    c.fillStyle = 'rgba(255,255,255,0.12)'; c.fillRect(ho.x + 6, ho.y + 6, ho.w - 12, 6);
    if (ho.roof > 0.6) { c.fillStyle = '#3a4a5a'; c.fillRect(ho.x + ho.w / 2 - 8, ho.y + ho.h / 2 - 8, 16, 16); }
  }
  // Kistorna (blinkar svagt så att man kan se dem).
  const found = game.acct.heliFound || [];
  c.font = '30px sans-serif';
  for (const ch of h.chests) {
    if (found.includes(ch.i)) continue;
    c.globalAlpha = 0.75 + Math.sin(h.t * 5 + ch.i) * 0.25;
    c.fillText('🧰', ch.x, ch.y + 10);
  }
  c.globalAlpha = 1;
  // Vinschen.
  if (h.winch > 0) { c.strokeStyle = '#ddd'; c.lineWidth = 2; c.beginPath(); c.moveTo(h.x, h.y); c.lineTo(h.x, h.y + 30 * (1 - Math.abs(h.winch - 0.4) / 0.4)); c.stroke(); }
  // Helikoptern: skugga, kropp, stjärt och snurrande rotor.
  const def = myDef(robotById[game.selectedId]);
  c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(h.x + 30, h.y + 40, 26, 14, 0, 0, Math.PI * 2); c.fill();
  c.save();
  c.translate(h.x, h.y);
  c.rotate(clamp(h.vx / 1200, -0.4, 0.4));
  c.fillStyle = def.accent; c.fillRect(-46, -4, 34, 8);
  c.fillStyle = def.color; c.beginPath(); c.ellipse(0, 0, 24, 15, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = 'rgba(160,220,255,0.8)'; c.beginPath(); c.ellipse(10, 0, 10, 10, 0, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(30,30,30,0.7)'; c.lineWidth = 4;
  const a = h.t * 30;
  for (const k of [0, Math.PI / 2]) { c.beginPath(); c.moveTo(Math.cos(a + k) * 40, Math.sin(a + k) * 40); c.lineTo(-Math.cos(a + k) * 40, -Math.sin(a + k) * 40); c.stroke(); }
  c.restore();
  // Moln ovanför allt.
  for (const cl of h.clouds) { c.fillStyle = 'rgba(255,255,255,0.35)'; c.beginPath(); c.arc((cl.x + h.t * 15) % HUB_W, cl.y, cl.r, 0, Math.PI * 2); c.fill(); }
  for (const f of h.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = '#ffd93d'; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(f.s, f.x, f.y - (1.2 - f.t) * 30); }
  c.globalAlpha = 1;
  c.restore();
  // Bränsle och karta över hela staden.
  c.fillStyle = 'rgba(10,14,26,0.8)'; c.fillRect(10, 10, 300, 34);
  c.fillStyle = '#fff'; c.font = 'bold 18px system-ui, sans-serif'; c.textAlign = 'left';
  c.fillText(`⛽ ${Math.max(0, Math.ceil(h.fuel))} s   🧰 ${found.length}/${Shared.HELI_CHESTS}`, 20, 33);
  const mw = 260;
  c.fillStyle = 'rgba(10,14,26,0.8)'; c.fillRect(HELI_VW - mw - 14, 10, mw + 4, 34);
  for (const d of DISTRICTS) { c.fillStyle = d.color; c.fillRect(HELI_VW - mw - 12 + (d.from / HUB_W) * mw, 30, ((d.to - d.from) / HUB_W) * mw - 1, 8); }
  c.fillStyle = '#fff'; c.fillRect(HELI_VW - mw - 12 + (h.x / HUB_W) * mw - 2, 14, 4, 26);
}
byId('btn-heli-back').addEventListener('click', () => { if (heli) cancelAnimationFrame(heli.raf); heli = null; showHub(); });

// ---------- Nattmarknaden ----------
function showNightMarket(message) {
  if (!game.acct) return;
  game.phase = 'nightmarket';
  showScreen('nightmarket');
  byId('nightmarket-status').textContent = message || '';
  const box = byId('nightmarket-body');
  box.replaceChildren();
  const now = Date.now();
  box.append(el('div', 'lanterns', '🏮 🏮 🌙 🏮 🏮'));
  if (!Shared.isNight(now)) {
    box.append(el('p', 'xmas-count', '🔒 Stängt! Nattmarknaden öppnar klockan 20 och stänger klockan 6.'));
    box.append(el('p', 'hint', 'På natten säljer Månhandlaren hemliga saker — drakägg, guldlådor och trolldrycker — och du kan utmana honom i tärning!'));
    return;
  }
  const key = Shared.nightKey(now);
  const st = Shared.nightState(game.acct, key);
  box.append(el('p', 'hint', 'Månhandlaren viskar: "Psst ... i natt har jag något speciellt." Varje sak kan köpas en gång per natt.'));
  const list = el('div', 'shop-list');
  for (const id of Shared.nightOffers(key)) {
    const it = Shared.NIGHT_ITEMS.find((x) => x.id === id);
    const done = st.bought.includes(id);
    const row = el('div', `shop-item${done ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${it.icon} ${it.name}${done ? ' — köpt!' : ''}`));
    row.append(info, worldButton(done ? '✅' : `Köp · ${it.price} 🪙`, async () => {
      try {
        const r = await net.nightBuy(id);
        applyAcct(r.acct);
        Sound.coin && Sound.coin();
        showNightMarket(`${it.icon} Du köpte ${it.name.toLowerCase()}!${r.r.got && r.r.got.length ? ` (${r.r.got.map((p) => Shared.potionById[p].name).join(' och ')})` : ''}`);
      } catch (e) { showNightMarket(e.message); }
    }, { disabled: done || (game.acct.coins || 0) < it.price }));
    list.append(row);
  }
  box.append(list);
  box.append(el('p', 'quests-title', `🎲 Tärning mot Månhandlaren (${Shared.NIGHT_ROLLS - st.rolls} kast kvar i natt)`));
  box.append(el('p', 'hint', 'Ni slår två tärningar var. Högst summa vinner insatsen — lika blir oavgjort.'));
  const dice = el('div', 'dice-table');
  const mine = el('div', 'dice-row', '🎲 🎲');
  const his = el('div', 'dice-row', '🎲 🎲');
  dice.append(el('div', 'hint', 'Du'), mine, el('div', 'hint', 'Månhandlaren'), his);
  box.append(dice);
  const bets = el('div', 'buttons');
  const face = (n) => '⚀⚁⚂⚃⚄⚅'[n - 1];
  for (const bet of [10, 25, 50]) {
    bets.append(worldButton(`Satsa ${bet} 🪙`, async () => {
      let r;
      try { r = await net.nightDice(bet); } catch (e) { byId('nightmarket-status').textContent = e.message; return; }
      // Tärningarna rullar en stund innan de stannar.
      let k = 0;
      const roll = setInterval(() => {
        mine.textContent = `${face(1 + (k % 6))} ${face(1 + ((k * 5) % 6))}`;
        his.textContent = `${face(1 + ((k * 2) % 6))} ${face(1 + ((k * 3) % 6))}`;
        if (++k > 12) {
          clearInterval(roll);
          applyAcct(r.acct);
          showNightMarket(r.r.win > 0 ? `🎉 ${r.r.me[0] + r.r.me[1]} mot ${r.r.him[0] + r.r.him[1]} — du vann ${r.r.win} mynt!` : r.r.win < 0 ? `😅 ${r.r.me[0] + r.r.me[1]} mot ${r.r.him[0] + r.r.him[1]} — Månhandlaren vann ${-r.r.win} mynt.` : `🤝 ${r.r.me[0] + r.r.me[1]} mot ${r.r.him[0] + r.r.him[1]} — oavgjort!`);
          const rows = document.querySelectorAll('.dice-row');
          if (rows[0]) rows[0].textContent = `${face(r.r.me[0])} ${face(r.r.me[1])}`;
          if (rows[1]) rows[1].textContent = `${face(r.r.him[0])} ${face(r.r.him[1])}`;
        }
      }, 70);
    }, { disabled: st.rolls >= Shared.NIGHT_ROLLS || (game.acct.coins || 0) < bet, secondary: true }));
  }
  box.append(bets);
}
byId('btn-nightmarket-back').addEventListener('click', showHub);

// ---------- Husen i staden ----------
// Ett hus samlar flera stationer: man går in och väljer rum.
function showHall(id) {
  const hall = STATIONS.find((x) => x.id === id);
  game.phase = 'hall';
  showScreen('hall');
  byId('hall-title').textContent = `${hall.emoji} ${hall.name}`;
  byId('hall-msg').textContent = 'Välj ett rum!';
  const box = byId('hall-body');
  box.replaceChildren();
  const grid = el('div', 'portal-grid');
  for (const room of STATIONS.filter((x) => x.hall === id)) {
    const card = el('button', 'portal-card');
    card.type = 'button';
    card.style.background = `linear-gradient(160deg, ${shade(room.color, -90)}, ${shade(room.color, -30)})`;
    card.append(el('div', 'portal-icon', room.emoji), el('div', 'portal-name', `${room.name}${room.isNew ? ' 🆕' : ''}`), el('div', 'portal-desc', STATION_HINT[room.id] || ''));
    card.addEventListener('click', () => {
      game.phase = 'hub';
      showScreen(null);
      byId('explore-bar').hidden = false;
      game.stationBlocked = false;
      enterStation(room.id);
      // Låst rum (t.ex. tornet på för låg nivå): stanna i huset och visa varför.
      if (game.stationBlocked) { showHall(id); byId('hall-msg').textContent = byId('explore-hint').textContent; }
    });
    grid.append(card);
  }
  box.append(grid);
}
byId('btn-hall-back').addEventListener('click', () => { game.phase = 'hub'; byId('explore-bar').hidden = false; showScreen(null); });

// ---------- Gemensamt för canvas-minispelen ----------
// Startar en spelloop som bara körs medan game.phase är phase. Returnerar ett stopp.
function canvasLoop(phase, step, draw) {
  let raf = 0;
  let last = performance.now();
  const loop = (now) => {
    if (game.phase !== phase) return;
    step(Math.min(0.05, (now - last) / 1000));
    last = now;
    draw();
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(raf);
}
function hudText(c, text, x = 10, w = 420) {
  c.fillStyle = 'rgba(10,14,26,0.8)';
  c.fillRect(x, 10, w, 34);
  c.fillStyle = '#fff';
  c.font = 'bold 19px system-ui, sans-serif';
  c.textAlign = 'left';
  c.fillText(text, x + 10, 34);
}
function bigText(c, W, H, text, sub) {
  c.fillStyle = 'rgba(0,0,0,0.55)';
  c.fillRect(0, H / 2 - 60, W, 110);
  c.fillStyle = '#ffd93d';
  c.font = 'bold 46px system-ui, sans-serif';
  c.textAlign = 'center';
  c.fillText(text, W / 2, H / 2);
  if (sub) { c.fillStyle = '#fff'; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(sub, W / 2, H / 2 + 34); }
}
async function reportScore(id, score, statusId, label) {
  try {
    const r = await net.scoreGame(id, score);
    applyAcct(r.acct);
    byId(statusId).textContent = `${label} ${r.r.score} poäng${r.r.best ? ' — NYTT REKORD!' : ''}${r.r.coins ? ` +${r.r.coins} 🪙` : ' (mynt får man första gången varje dag)'}`;
    if (r.r.best && r.r.score > 0) celebrate('🏅 NYTT REKORD!', `${r.r.score} poäng!`, false);
  } catch (e) { byId(statusId).textContent = e.message; }
}
const gameBest = (id) => ((game.acct.games || {})[id] || {}).best || 0;

// ---------- Robotfotboll ----------
// Uppifrån: din robot mot en datorrobot. WASD/pilar springer, MELLANSLAG skjuter, SHIFT/K tacklar
// (en kort rusning som tar bollen). Du anfaller åt höger. Två minuter.
const FB_W = 900;
const FB_H = 520;
const FB_GOAL = [190, 330];
let fb = null;
function showFootball(message) {
  if (!game.acct) return;
  game.phase = 'football';
  showScreen('football');
  byId('football-status').textContent = message || '';
  const box = byId('football-body');
  box.replaceChildren(el('p', 'hint', `Spring med WASD/pilarna och dribbla bollen. MELLANSLAG skjuter, SHIFT tacklar. Gör mål i det högra målet! ${gameBest('football') ? `Rekord: ${gameBest('football')} poäng.` : ''}`));
  const cv = el('canvas', 'mini-canvas');
  cv.width = FB_W;
  cv.height = FB_H;
  box.append(cv);
  const me = myDef(robotById[game.selectedId]);
  const pool = ROBOTS.filter((r) => !Shared.isLimited(r) && !r.monster && r.id !== me.id);
  const foe = pool[Math.floor(Math.random() * pool.length)];
  if (fb) fb.stop();
  fb = { c: cv.getContext('2d'), me: { x: 300, y: 260, vx: 0, vy: 0, fx: 1, fy: 0, def: me, dash: 0, cd: 0 }, ai: { x: 600, y: 260, vx: 0, vy: 0, def: foe, dash: 0, cd: 0, kick: 0 }, ball: { x: 450, y: 260, vx: 0, vy: 0 }, goals: [0, 0], t: 0, end: 120, pause: 1.5, msg: 'AVSPARK!', over: false, kickHeld: true };
  fb.stop = canvasLoop('football', stepFootball, drawFootball);
}
function fbKickoff(msg) {
  Object.assign(fb.me, { x: 300, y: 260, vx: 0, vy: 0 });
  Object.assign(fb.ai, { x: 600, y: 260, vx: 0, vy: 0 });
  Object.assign(fb.ball, { x: 450, y: 260, vx: 0, vy: 0 });
  fb.pause = 1.6;
  fb.msg = msg;
}
function stepFootball(dt) {
  const { me, ai, ball } = fb;
  if (fb.over) return;
  if (fb.pause > 0) { fb.pause -= dt; return; }
  fb.t += dt;
  // Spelaren.
  const ax = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const ay = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  if (ax || ay) { const l = Math.hypot(ax, ay); me.fx = ax / l; me.fy = ay / l; }
  const sp = me.dash > 0 ? 520 : 250;
  me.cd -= dt;
  me.vx += ((ax ? me.fx : 0) * sp - me.vx) * Math.min(1, dt * 10);
  me.vy += ((ay ? me.fy : 0) * sp - me.vy) * Math.min(1, dt * 10);
  if ((keys.ShiftLeft || keys.ShiftRight || keys.KeyK) && me.cd <= 0) { me.dash = 0.22; me.cd = 1.2; }
  const kick = keys.Space || keys.KeyJ;
  if (kick && !fb.kickHeld && Math.hypot(ball.x - me.x, ball.y - me.y) < 42) {
    // Skottet går dit man tittar, lite mot målet.
    const gx = FB_W - 10 - ball.x;
    const gy = 260 - ball.y;
    const gl = Math.hypot(gx, gy);
    const dx = me.fx * 0.65 + (gx / gl) * 0.35;
    const dy = me.fy * 0.65 + (gy / gl) * 0.35;
    const l = Math.hypot(dx, dy);
    ball.vx = (dx / l) * 760;
    ball.vy = (dy / l) * 760;
    Sound.hit && Sound.hit();
  }
  fb.kickHeld = kick;
  // Datorroboten: ställer sig bakom bollen (sett från ditt mål) och skjuter mot ditt mål.
  const aimX = ball.x + 24;
  const aimY = ball.y + (ball.y - 260) * 0.15;
  const toBall = Math.hypot(ball.x - ai.x, ball.y - ai.y);
  const behind = ai.x > ball.x - 5;
  const tx = behind ? ball.x : aimX + 30;
  const ty = behind ? ball.y : aimY + (ai.y < ball.y ? -30 : 30);
  const dxA = tx - ai.x;
  const dyA = ty - ai.y;
  const lA = Math.hypot(dxA, dyA) || 1;
  const aiSp = (ai.dash > 0 ? 440 : 185 + Math.min(35, fb.t / 3));
  ai.vx += ((dxA / lA) * aiSp - ai.vx) * Math.min(1, dt * 6);
  ai.vy += ((dyA / lA) * aiSp - ai.vy) * Math.min(1, dt * 6);
  ai.cd -= dt;
  if (toBall < 120 && ai.cd <= 0 && Math.random() < dt * 0.6) { ai.dash = 0.2; ai.cd = 2.5; }
  ai.kick -= dt;
  if (toBall < 40 && behind && ai.kick <= 0) {
    const gx = 10 - ball.x;
    const gy = 260 + (Math.random() - 0.5) * 120 - ball.y;
    const gl = Math.hypot(gx, gy);
    const power = ball.x < 450 ? 600 : 460;
    ball.vx = (gx / gl) * power;
    ball.vy = (gy / gl) * power;
    ai.kick = 0.9;
  }
  for (const p of [me, ai]) {
    p.dash -= dt;
    p.x = clamp(p.x + p.vx * dt, 24, FB_W - 24);
    p.y = clamp(p.y + p.vy * dt, 24, FB_H - 24);
    // Bollen: knuffas framför den som springer in i den (dribbling).
    const dx = ball.x - p.x;
    const dy = ball.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 32) {
      const nx = dx / (d || 1);
      const ny = dy / (d || 1);
      ball.x = p.x + nx * 32;
      ball.y = p.y + ny * 32;
      const push = Math.max(0, p.vx * nx + p.vy * ny);
      ball.vx = nx * (push * 1.15 + 40) + p.vx * 0.3;
      ball.vy = ny * (push * 1.15 + 40) + p.vy * 0.3;
    }
  }
  // Robotarna krockar.
  const rx = ai.x - me.x;
  const ry = ai.y - me.y;
  const rd = Math.hypot(rx, ry);
  if (rd < 44 && rd > 0) { const push = (44 - rd) / 2; me.x -= (rx / rd) * push; me.y -= (ry / rd) * push; ai.x += (rx / rd) * push; ai.y += (ry / rd) * push; }
  // Bollen rullar och studsar mot kanterna, utom i målen.
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;
  const f = Math.pow(0.35, dt);
  ball.vx *= f;
  ball.vy *= f;
  if (ball.y < 12) { ball.y = 12; ball.vy = Math.abs(ball.vy) * 0.8; }
  if (ball.y > FB_H - 12) { ball.y = FB_H - 12; ball.vy = -Math.abs(ball.vy) * 0.8; }
  const inMouth = ball.y > FB_GOAL[0] && ball.y < FB_GOAL[1];
  if (ball.x < 12) {
    if (inMouth) { fb.goals[1] += 1; Sound.hit && Sound.hit(); fbKickoff(`⚽ ${ai.def.name} gjorde mål!`); return; }
    ball.x = 12; ball.vx = Math.abs(ball.vx) * 0.8;
  }
  if (ball.x > FB_W - 12) {
    if (inMouth) { fb.goals[0] += 1; Sound.fanfare && Sound.fanfare(true); fbKickoff('⚽ MÅÅÅL!'); return; }
    ball.x = FB_W - 12; ball.vx = -Math.abs(ball.vx) * 0.8;
  }
  if (fb.t >= fb.end) {
    fb.over = true;
    const [a, b] = fb.goals;
    fb.msg = a > b ? '🏆 DU VANN!' : a === b ? '🤝 OAVGJORT' : 'Du förlorade';
    reportScore('football', a * 50 + (a > b ? 100 : a === b ? 30 : 0), 'football-status', `⚽ ${a}–${b}!`);
    byId('football-body').append(worldButton('🔁 En match till', () => showFootball()));
  }
}
function drawRobotTop(c, x, y, def, r = 20) {
  c.fillStyle = 'rgba(0,0,0,0.3)';
  c.beginPath(); c.ellipse(x + 4, y + 6, r, r * 0.8, 0, 0, Math.PI * 2); c.fill();
  c.fillStyle = def.color;
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  c.strokeStyle = def.accent; c.lineWidth = 4; c.stroke();
  c.fillStyle = def.eye; c.shadowColor = def.eye; c.shadowBlur = 8;
  c.fillRect(x - r * 0.5, y - 3, r, 6);
  c.shadowBlur = 0;
}
function drawFootball() {
  const { c, me, ai, ball } = fb;
  for (let i = 0; i < 9; i++) { c.fillStyle = i % 2 ? '#2f8a3a' : '#35963f'; c.fillRect(i * 100, 0, 100, FB_H); }
  c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = 3;
  c.strokeRect(6, 6, FB_W - 12, FB_H - 12);
  c.beginPath(); c.moveTo(450, 6); c.lineTo(450, FB_H - 6); c.stroke();
  c.beginPath(); c.arc(450, 260, 70, 0, Math.PI * 2); c.stroke();
  c.strokeRect(6, 140, 110, 240); c.strokeRect(FB_W - 116, 140, 110, 240);
  // Målen med nät.
  for (const gx of [0, FB_W - 14]) {
    c.fillStyle = 'rgba(255,255,255,0.25)'; c.fillRect(gx, FB_GOAL[0], 14, FB_GOAL[1] - FB_GOAL[0]);
    c.strokeStyle = '#fff'; c.lineWidth = 5; c.strokeRect(gx, FB_GOAL[0], 14, FB_GOAL[1] - FB_GOAL[0]);
  }
  drawRobotTop(c, ai.x, ai.y, ai.def);
  drawRobotTop(c, me.x, me.y, me.def);
  c.fillStyle = '#ffd93d'; c.beginPath(); c.moveTo(me.x, me.y - 34); c.lineTo(me.x - 7, me.y - 44); c.lineTo(me.x + 7, me.y - 44); c.fill();
  c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.arc(ball.x + 3, ball.y + 4, 10, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#fff'; c.beginPath(); c.arc(ball.x, ball.y, 10, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#222'; c.beginPath(); c.arc(ball.x, ball.y, 4, 0, Math.PI * 2); c.fill();
  hudText(c, `⚽ Du ${fb.goals[0]} – ${fb.goals[1]} ${ai.def.name}   ⏱ ${Math.max(0, Math.ceil(fb.end - fb.t))} s`, 10, 470);
  if (fb.pause > 0 || fb.over) bigText(c, FB_W, FB_H, fb.msg, fb.over ? `${fb.goals[0]} – ${fb.goals[1]}` : '');
}
byId('btn-football-back').addEventListener('click', () => { if (fb) fb.stop(); fb = null; showHub(); });

// ---------- Polis och tjuv ----------
// Ett rutnät av gator. Som polis fångar du tjuvar, som tjuv tar du myntsäckar och smiter från polisen.
const PT_COLS = 30;
const PT_ROWS = 17;
const PT_TILE = 30;
const ptRoad = (cx, cy) => cx >= 0 && cy >= 0 && cx < PT_COLS && cy < PT_ROWS && (cy % 4 === 0 || cx % 5 === 0 || cx === PT_COLS - 1);
const PT_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
let pt = null;
function showPolice(message) {
  if (!game.acct) return;
  game.phase = 'police';
  showScreen('police');
  byId('police-status').textContent = message || '';
  if (pt) pt.stop();
  pt = null;
  const box = byId('police-body');
  box.replaceChildren(el('p', 'hint', 'Välj sida! Styr med WASD eller pilarna längs gatorna.'));
  const row = el('div', 'portal-grid');
  for (const [role, icon, name, desc, bg] of [
    ['police', '🚓', 'Polis', `Jaga tjuvarna och fånga så många du kan på 90 sekunder. Rekord: ${gameBest('police')}.`, 'linear-gradient(135deg,#0a2a6a,#3a7aff)'],
    ['thief', '🦹', 'Tjuv', `Ta myntsäckar och smit undan polisbilarna. Tre liv. Rekord: ${gameBest('thief')}.`, 'linear-gradient(135deg,#1a1a1a,#7a3aaa)'],
  ]) {
    const card = el('button', 'portal-card');
    card.type = 'button';
    card.style.background = bg;
    card.append(el('div', 'portal-icon', icon), el('div', 'portal-name', name), el('div', 'portal-desc', desc));
    card.addEventListener('click', () => startPolice(role));
    row.append(card);
  }
  box.append(row);
}
function ptMover(cx, cy, speed) { return { cx, cy, dx: 0, dy: 0, t: 0, speed, want: null }; }
const ptPos = (m) => [m.cx + m.dx * m.t, m.cy + m.dy * m.t];
function ptRandomRoad(far) {
  for (let k = 0; k < 200; k++) {
    const cx = Math.floor(Math.random() * PT_COLS);
    const cy = Math.floor(Math.random() * PT_ROWS);
    if (!ptRoad(cx, cy)) continue;
    if (far) { const [px, py] = ptPos(pt.me); if (Math.hypot(cx - px, cy - py) < 10) continue; }
    return [cx, cy];
  }
  return [0, 0];
}
function startPolice(role) {
  const box = byId('police-body');
  box.replaceChildren();
  const cv = el('canvas', 'mini-canvas');
  cv.width = PT_COLS * PT_TILE;
  cv.height = PT_ROWS * PT_TILE;
  box.append(cv);
  pt = { c: cv.getContext('2d'), role, me: ptMover(15, 8, role === 'police' ? 6.6 : 6.2), others: [], bags: [], score: 0, lives: 3, t: 0, end: 90, over: false, fx: [], inv: 0 };
  pt.me.cy = 8;
  if (role === 'police') {
    for (let i = 0; i < 3; i++) { const [cx, cy] = ptRandomRoad(true); pt.others.push(ptMover(cx, cy, 5)); }
  } else {
    for (const [cx, cy] of [[0, 0], [PT_COLS - 1, 0], [0, 16], [PT_COLS - 1, 16]].slice(0, 3)) pt.others.push(ptMover(cx, cy, 4.4));
    for (let i = 0; i < 6; i++) pt.bags.push(ptRandomRoad(false));
  }
  pt.stop = canvasLoop('police', stepPolice, drawPolice);
}
function ptStep(m, dt, choose) {
  if (!m.dx && !m.dy) { choose(m); if (!m.dx && !m.dy) return; }
  // Vänd direkt om man vill åt motsatt håll.
  if (m.want && m.want[0] === -m.dx && m.want[1] === -m.dy && (m.dx || m.dy)) { m.cx += m.dx; m.cy += m.dy; m.dx = -m.dx; m.dy = -m.dy; m.t = 1 - m.t; }
  m.t += m.speed * dt;
  while (m.t >= 1) {
    m.t -= 1;
    m.cx += m.dx;
    m.cy += m.dy;
    choose(m);
    if (!m.dx && !m.dy) { m.t = 0; break; }
  }
}
function ptChoosePlayer(m) {
  if (m.want && ptRoad(m.cx + m.want[0], m.cy + m.want[1])) { [m.dx, m.dy] = m.want; return; }
  if (!ptRoad(m.cx + m.dx, m.cy + m.dy)) { m.dx = 0; m.dy = 0; }
}
function ptChooseAI(target, flee) {
  return (m) => {
    let opts = PT_DIRS.filter(([dx, dy]) => ptRoad(m.cx + dx, m.cy + dy) && !(dx === -m.dx && dy === -m.dy && (m.dx || m.dy)));
    if (!opts.length) opts = PT_DIRS.filter(([dx, dy]) => ptRoad(m.cx + dx, m.cy + dy));
    const [tx, ty] = target();
    const score = ([dx, dy]) => Math.hypot(m.cx + dx - tx, m.cy + dy - ty) * (flee ? -1 : 1) + Math.random() * 3;
    const best = opts.sort((a, b) => score(a) - score(b))[0];
    if (best) [m.dx, m.dy] = best;
  };
}
function stepPolice(dt) {
  if (pt.over) return;
  pt.t += dt;
  pt.inv = Math.max(0, pt.inv - dt);
  for (const f of pt.fx) f.t -= dt;
  pt.fx = pt.fx.filter((f) => f.t > 0);
  const want = keys.KeyD || keys.ArrowRight ? [1, 0] : keys.KeyA || keys.ArrowLeft ? [-1, 0] : keys.KeyS || keys.ArrowDown ? [0, 1] : keys.KeyW || keys.ArrowUp ? [0, -1] : null;
  if (want) pt.me.want = want;
  ptStep(pt.me, dt, ptChoosePlayer);
  const mePos = () => ptPos(pt.me);
  const [px, py] = mePos();
  if (pt.role === 'police') {
    for (const th of pt.others) {
      ptStep(th, dt, ptChooseAI(mePos, true));
      const [x, y] = ptPos(th);
      if (Math.hypot(x - px, y - py) < 0.7) {
        pt.score += 60;
        pt.fx.push({ x, y, s: 'FÅNGAD! +60', t: 1 });
        Sound.coin && Sound.coin();
        const [cx, cy] = ptRandomRoad(true);
        Object.assign(th, ptMover(cx, cy, th.speed + 0.15));
      }
    }
  } else {
    for (const cop of pt.others) {
      cop.speed = 4.4 + pt.t * 0.015;
      ptStep(cop, dt, ptChooseAI(mePos, false));
      const [x, y] = ptPos(cop);
      if (!pt.inv && Math.hypot(x - px, y - py) < 0.7) {
        pt.lives -= 1;
        pt.inv = 2;
        pt.fx.push({ x: px, y: py, s: 'TAGEN! 🚨', t: 1.2 });
        Sound.hit && Sound.hit();
        Object.assign(pt.me, ptMover(15, 8, pt.me.speed));
        pt.others.forEach((o, i) => Object.assign(o, ptMover(i === 1 ? PT_COLS - 1 : 0, i === 2 ? 16 : 0, o.speed)));
      }
    }
    for (let i = 0; i < pt.bags.length; i++) {
      const [bx, by] = pt.bags[i];
      if (Math.hypot(bx - px, by - py) < 0.6) {
        pt.score += 30;
        pt.fx.push({ x: bx, y: by, s: '+30 💰', t: 0.9 });
        Sound.coin && Sound.coin();
        pt.bags[i] = ptRandomRoad(true);
      }
    }
  }
  if (pt.t >= pt.end || pt.lives <= 0) {
    pt.over = true;
    reportScore(pt.role, pt.score, 'police-status', pt.role === 'police' ? '🚓 Passet är slut —' : pt.lives <= 0 ? '🚨 Polisen tog dig —' : '🦹 Du kom undan —');
    byId('police-body').append(worldButton('🔁 Spela igen', () => showPolice()));
  }
}
function drawPolice() {
  const c = pt.c;
  const T = PT_TILE;
  c.fillStyle = '#2f5a2f';
  c.fillRect(0, 0, PT_COLS * T, PT_ROWS * T);
  // Kvarteren: hus med tak mellan gatorna.
  for (let by = 0; by < 4; by++) {
    for (let bx = 0; bx < 6; bx++) {
      const x = (bx * 5 + 1) * T;
      const y = (by * 4 + 1) * T;
      const w = (bx === 5 ? 3 : 4) * T;
      const d = DISTRICTS[(bx + by) % DISTRICTS.length];
      c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(x + 8, y + 8, w - 8, 3 * T - 8);
      c.fillStyle = shade(d.color, -60); c.fillRect(x + 4, y + 4, w - 8, 3 * T - 8);
      c.fillStyle = 'rgba(255,255,255,0.15)'; c.fillRect(x + 10, y + 10, w - 20, 6);
    }
  }
  c.fillStyle = '#30343c';
  for (let cy = 0; cy < PT_ROWS; cy++) for (let cx = 0; cx < PT_COLS; cx++) if (ptRoad(cx, cy)) c.fillRect(cx * T, cy * T, T, T);
  c.fillStyle = 'rgba(255,255,255,0.4)';
  for (let cy = 0; cy < PT_ROWS; cy += 4) for (let x = 0; x < PT_COLS * T; x += 30) c.fillRect(x + 6, cy * T + T / 2 - 1, 14, 2);
  c.font = '24px sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const [bx, by] of pt.bags) c.fillText('💰', bx * T + T / 2, by * T + T / 2);
  const flash = Math.floor(pt.t * 6) % 2;
  const drawCop = (m) => { const [x, y] = ptPos(m); c.fillText('🚓', x * T + T / 2, y * T + T / 2); c.fillStyle = flash ? '#ff3b3b' : '#3a7aff'; c.beginPath(); c.arc(x * T + T / 2, y * T + 2, 4, 0, Math.PI * 2); c.fill(); };
  const drawThief = (m) => { const [x, y] = ptPos(m); c.fillText('🦹', x * T + T / 2, y * T + T / 2); };
  if (pt.role === 'police') { pt.others.forEach(drawThief); drawCop(pt.me); } else { pt.others.forEach(drawCop); if (!pt.inv || flash) drawThief(pt.me); }
  const [mx, my] = ptPos(pt.me);
  c.strokeStyle = '#ffd93d'; c.lineWidth = 3; c.beginPath(); c.arc(mx * T + T / 2, my * T + T / 2, 19, 0, Math.PI * 2); c.stroke();
  c.textBaseline = 'alphabetic';
  for (const f of pt.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = '#ffd93d'; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(f.s, f.x * T + T / 2, f.y * T - (1 - f.t) * 30); }
  c.globalAlpha = 1;
  hudText(c, `${pt.role === 'police' ? '🚓' : `🦹 ${'❤'.repeat(Math.max(0, pt.lives))}`}   ⭐ ${pt.score}   ⏱ ${Math.max(0, Math.ceil(pt.end - pt.t))} s`, 10, 300);
}
byId('btn-police-back').addEventListener('click', () => { if (pt) pt.stop(); pt = null; showHub(); });

// ---------- Robotträdgården ----------
let gardenTimer = 0;
function showGarden(message) {
  if (!game.acct) return;
  game.phase = 'garden';
  showScreen('garden');
  byId('garden-status').textContent = message || '';
  clearInterval(gardenTimer);
  const box = byId('garden-body');
  box.replaceChildren(el('p', 'hint', 'Plantera frön i dina fyra lotter. De växer på riktigt, även när du inte spelar — kom tillbaka och skörda!'));
  const grid = el('div', 'garden-grid');
  const ticks = [];
  (game.acct.garden || []).forEach((p, i) => {
    const plot = el('div', 'garden-plot');
    if (!p) {
      plot.append(el('div', 'garden-plant', '🟫'), el('div', 'portal-desc', 'Tom lott — välj ett frö:'));
      for (const s of Shared.SEEDS) {
        const b = worldButton(`${s.icon} ${s.name} · ${s.price} 🪙`, async () => {
          try { applyAcct((await net.gardenPlant(i, s.id)).acct); Sound.quest && Sound.quest(); showGarden(`${s.icon} Du planterade ${s.name.toLowerCase()}!`); } catch (e) { showGarden(e.message); }
        }, { secondary: true, disabled: (game.acct.coins || 0) < s.price });
        b.title = s.desc;
        plot.append(b);
      }
    } else {
      const s = Shared.seedById[p.seed];
      const plant = el('div', 'garden-plant');
      const bar = el('div', 'pet-bar');
      const fill = el('div', 'pet-fill');
      bar.append(fill);
      const label = el('div', 'portal-desc');
      const btn = worldButton('🧺 Skörda!', async () => {
        let r;
        try { r = await net.gardenHarvest(i); applyAcct(r.acct); } catch (e) { showGarden(e.message); return; }
        const h = r.r;
        Sound.fanfare && Sound.fanfare(true);
        if (h.robot) {
          const def = robotById[h.robot];
          rewardItem(`${def.name.toUpperCase()} VÄXTE FRAM!`, def, { isNew: invCount(def.id) === 1, n: invCount(def.id) });
          showGarden(`🌱 Ur robotfröet växte ${def.name}!`);
        } else {
          showGarden(h.coins ? `🌼 Du skördade ${h.coins} mynt!` : h.potions.length ? `🫐 Du fick ${h.potions.map((x) => Shared.potionById[x].name).join(' och ')}!` : `📦 Fröet blev en låda och ${h.scrap} skrot.`);
        }
      });
      plot.append(plant, el('div', 'portal-name', s.name), bar, label, btn);
      ticks.push(() => {
        const t = Math.min(1, (Date.now() - p.at) / s.ms);
        fill.style.width = `${Math.round(t * 100)}%`;
        plant.textContent = t >= 1 ? s.icon : t > 0.6 ? '🌿' : t > 0.25 ? '🌱' : '🫘';
        plant.classList.toggle('ready', t >= 1);
        const ms = p.at + s.ms - Date.now();
        const h = Math.floor(ms / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        label.textContent = ms > 0 ? `Klar om ${h ? `${h} h ` : ''}${m} min ${h ? '' : `${Math.floor((ms % 60000) / 1000)} s`}` : 'Klar att skörda!';
        btn.disabled = ms > 0;
      });
    }
    grid.append(plot);
  });
  box.append(grid);
  const tick = () => { if (game.phase !== 'garden') { clearInterval(gardenTimer); return; } ticks.forEach((f) => f()); };
  tick();
  gardenTimer = setInterval(tick, 1000);
}
byId('btn-garden-back').addEventListener('click', () => { clearInterval(gardenTimer); showHub(); });

// ---------- Rymdstationen ----------
// Flyg rymdskeppet (WASD/pilar), det skjuter av sig självt. Skjut asteroider och rymdpirater,
// ta stjärnor och akta dig för piraternas skott. Tre liv, 90 sekunder.
const SP_W = 900;
const SP_H = 520;
let sp = null;
function showSpace(message) {
  if (!game.acct) return;
  game.phase = 'space';
  showScreen('space');
  byId('space-status').textContent = message || '';
  const box = byId('space-body');
  box.replaceChildren(el('p', 'hint', `Flyg med WASD/pilarna — skeppet skjuter själv. ☄ Asteroid 10 · 🛸 Rymdpirat 30 · ⭐ Stjärna 50. ${gameBest('space') ? `Rekord: ${gameBest('space')}.` : ''}`));
  const cv = el('canvas', 'mini-canvas');
  cv.width = SP_W;
  cv.height = SP_H;
  box.append(cv);
  if (sp) sp.stop();
  sp = { c: cv.getContext('2d'), def: myDef(robotById[game.selectedId]), x: 120, y: 260, shots: [], foes: [], bullets: [], stars: [], fx: [], bg: Array.from({ length: 90 }, () => ({ x: Math.random() * SP_W, y: Math.random() * SP_H, z: 0.2 + Math.random() })), score: 0, lives: 3, inv: 0, t: 0, end: 90, fire: 0, spawn: 0, over: false };
  sp.stop = canvasLoop('space', stepSpace, drawSpace);
}
function stepSpace(dt) {
  const s = sp;
  for (const b of s.bg) { b.x -= b.z * 160 * dt; if (b.x < 0) { b.x = SP_W; b.y = Math.random() * SP_H; } }
  for (const f of s.fx) f.t -= dt;
  s.fx = s.fx.filter((f) => f.t > 0);
  if (s.over) return;
  s.t += dt;
  s.inv = Math.max(0, s.inv - dt);
  const ax = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const ay = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  s.x = clamp(s.x + ax * 340 * dt, 30, SP_W - 200);
  s.y = clamp(s.y + ay * 340 * dt, 30, SP_H - 30);
  s.fire -= dt;
  if (s.fire <= 0) { s.fire = 0.16; s.shots.push({ x: s.x + 30, y: s.y - 6 }, { x: s.x + 30, y: s.y + 6 }); }
  // Fler fiender ju längre man håller ut.
  s.spawn -= dt;
  if (s.spawn <= 0) {
    s.spawn = Math.max(0.35, 1.1 - s.t / 90);
    const r = Math.random();
    if (r < 0.62) s.foes.push({ kind: 'rock', x: SP_W + 30, y: 30 + Math.random() * (SP_H - 60), vx: -(120 + Math.random() * 120 + s.t * 2), vy: (Math.random() - 0.5) * 60, hp: 2, r: 18 + Math.random() * 16, rot: 0, pts: 10 });
    else if (r < 0.9) s.foes.push({ kind: 'pirate', x: SP_W + 30, y: 40 + Math.random() * (SP_H - 80), vx: -110, vy: 0, hp: 3, r: 20, rot: 0, pts: 30, gun: 1 + Math.random(), wob: Math.random() * 6 });
    else s.stars.push({ x: SP_W + 20, y: 40 + Math.random() * (SP_H - 80) });
  }
  for (const sh of s.shots) sh.x += 760 * dt;
  s.shots = s.shots.filter((sh) => sh.x < SP_W + 20 && !sh.dead);
  for (const f of s.foes) {
    f.x += f.vx * dt;
    f.rot += dt * 2;
    if (f.kind === 'pirate') {
      f.y += Math.sin(s.t * 2 + f.wob) * 70 * dt;
      f.gun -= dt;
      if (f.gun <= 0 && f.x < SP_W - 40) {
        f.gun = 1.6;
        const dx = s.x - f.x;
        const dy = s.y - f.y;
        const l = Math.hypot(dx, dy);
        s.bullets.push({ x: f.x, y: f.y, vx: (dx / l) * 260, vy: (dy / l) * 260 });
      }
    } else f.y += f.vy * dt;
    for (const sh of s.shots) {
      if (!sh.dead && Math.hypot(sh.x - f.x, sh.y - f.y) < f.r + 4) {
        sh.dead = true;
        f.hp -= 1;
        if (f.hp <= 0) { f.dead = true; s.score += f.pts; s.fx.push({ x: f.x, y: f.y, s: `+${f.pts}`, t: 0.7, boom: true }); Sound.hit && Sound.hit(); }
      }
    }
    if (!f.dead && !s.inv && Math.hypot(s.x - f.x, s.y - f.y) < f.r + 16) { f.dead = true; spHit(); }
  }
  s.foes = s.foes.filter((f) => !f.dead && f.x > -60);
  for (const b of s.bullets) {
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (!s.inv && Math.hypot(b.x - s.x, b.y - s.y) < 16) { b.dead = true; spHit(); }
  }
  s.bullets = s.bullets.filter((b) => !b.dead && b.x > -20 && b.x < SP_W + 20 && b.y > -20 && b.y < SP_H + 20);
  for (const st of s.stars) {
    st.x -= 150 * dt;
    if (Math.hypot(st.x - s.x, st.y - s.y) < 30) { st.dead = true; s.score += 50; s.fx.push({ x: st.x, y: st.y, s: '+50 ⭐', t: 0.9 }); Sound.coin && Sound.coin(); }
  }
  s.stars = s.stars.filter((st) => !st.dead && st.x > -20);
  if (s.t >= s.end || s.lives <= 0) {
    s.over = true;
    reportScore('space', s.score, 'space-status', s.lives > 0 ? '🛰 Du klarade dig hela vägen —' : '💥 Skeppet sprängdes —');
    byId('space-body').append(worldButton('🔁 Flyg igen', () => showSpace()));
  }
}
function spHit() {
  sp.lives -= 1;
  sp.inv = 2;
  sp.fx.push({ x: sp.x, y: sp.y, s: '💥', t: 0.8, boom: true });
  Sound.hit && Sound.hit();
}
function drawSpace() {
  const s = sp;
  const c = s.c;
  const g = c.createLinearGradient(0, 0, SP_W, SP_H);
  g.addColorStop(0, '#05030f');
  g.addColorStop(1, '#1a0a3a');
  c.fillStyle = g;
  c.fillRect(0, 0, SP_W, SP_H);
  c.fillStyle = 'rgba(160,90,255,0.15)';
  c.beginPath(); c.arc(700, 120, 160, 0, Math.PI * 2); c.fill();
  for (const b of s.bg) { c.fillStyle = `rgba(255,255,255,${b.z * 0.8})`; c.fillRect(b.x, b.y, b.z * 3, b.z * 2); }
  c.fillStyle = '#7dfff0';
  for (const sh of s.shots) c.fillRect(sh.x, sh.y - 2, 16, 4);
  c.fillStyle = '#ff5a5a';
  for (const b of s.bullets) { c.beginPath(); c.arc(b.x, b.y, 5, 0, Math.PI * 2); c.fill(); }
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const f of s.foes) {
    c.save();
    c.translate(f.x, f.y);
    if (f.kind === 'rock') {
      c.rotate(f.rot);
      c.fillStyle = '#7a6a5a';
      c.beginPath();
      for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2; const rr = f.r * (0.8 + ((k * 37) % 5) / 20); c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
      c.closePath(); c.fill();
      c.fillStyle = '#5a4a3a'; c.beginPath(); c.arc(f.r * 0.3, -f.r * 0.2, f.r * 0.25, 0, Math.PI * 2); c.fill();
    } else {
      c.font = '38px sans-serif';
      c.fillText('🛸', 0, 0);
    }
    c.restore();
  }
  c.font = '30px sans-serif';
  for (const st of s.stars) c.fillText('⭐', st.x, st.y);
  // Skeppet i robotens färger, med flammande motor.
  if (!s.inv || Math.floor(s.t * 10) % 2) {
    c.save();
    c.translate(s.x, s.y);
    c.fillStyle = '#ff9a3a';
    c.beginPath(); c.moveTo(-22, -7); c.lineTo(-40 - Math.random() * 14, 0); c.lineTo(-22, 7); c.fill();
    c.fillStyle = s.def.color;
    c.beginPath(); c.moveTo(30, 0); c.lineTo(-22, -18); c.lineTo(-14, 0); c.lineTo(-22, 18); c.closePath(); c.fill();
    c.fillStyle = s.def.accent; c.fillRect(-16, -24, 14, 6); c.fillRect(-16, 18, 14, 6);
    c.fillStyle = s.def.eye; c.shadowColor = s.def.eye; c.shadowBlur = 10;
    c.beginPath(); c.ellipse(6, 0, 9, 5, 0, 0, Math.PI * 2); c.fill();
    c.shadowBlur = 0;
    c.restore();
  }
  for (const f of s.fx) {
    c.globalAlpha = Math.min(1, f.t * 2);
    if (f.boom) { c.fillStyle = '#ffb347'; c.beginPath(); c.arc(f.x, f.y, (0.8 - f.t) * 60, 0, Math.PI * 2); c.fill(); }
    c.fillStyle = '#ffd93d'; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(f.s, f.x, f.y - (1 - f.t) * 30);
  }
  c.globalAlpha = 1;
  c.textBaseline = 'alphabetic';
  hudText(c, `${'❤'.repeat(Math.max(0, s.lives))}   ⭐ ${s.score}   ⏱ ${Math.max(0, Math.ceil(s.end - s.t))} s`, 10, 320);
}
byId('btn-space-back').addEventListener('click', () => { if (sp) sp.stop(); sp = null; showHub(); });

// ---------- Robotdetektiven ----------
function showDetective(message) {
  if (!game.acct) return;
  game.phase = 'detective';
  showScreen('detective');
  byId('detective-status').textContent = message || '';
  const box = byId('detective-body');
  box.replaceChildren();
  const m = Shared.mysteryFor(todayStr());
  if (!m) { box.append(el('p', 'hint', 'Inget mysterium i dag.')); return; }
  const d = game.acct.detective || { tries: 0, solved: false };
  const done = d.solved || d.tries >= Shared.DETECTIVE_TRIES;
  box.append(el('p', 'map-clue', `🚨 Någon har stulit ${m.loot}! Fem robotar var ute i staden. Förhör vittnena och ta reda på vem tjuven är.`));
  box.append(el('p', 'quests-title', '🗣 Vittnen — klicka för att förhöra'));
  const clues = el('div', 'clue-list');
  for (const c of m.clues) {
    const b = el('button', 'clue', `${c.who}: ❓ ...`);
    b.type = 'button';
    b.addEventListener('click', () => { b.textContent = `${c.who}: "${c.text}"`; b.classList.add('open'); Sound.quest && Sound.quest(); });
    if (done) { b.textContent = `${c.who}: "${c.text}"`; b.classList.add('open'); }
    clues.append(b);
  }
  box.append(clues);
  box.append(el('p', 'quests-title', `🤖 De misstänkta ${done ? '' : `(${Shared.DETECTIVE_TRIES - d.tries} gissningar kvar)`}`));
  const list = el('div', 'royals-list suspects');
  for (const s of m.suspects) {
    const def = robotById[s.id];
    const card = createCard(def, {});
    card.append(el('div', 'stats', `📍 var vid ${s.place}`));
    if (done && s.id === m.culprit) card.classList.add('culprit');
    if (!done) {
      card.append(worldButton('🫵 Det var du!', async () => {
        let r;
        try { r = await net.detectiveGuess(s.id); applyAcct(r.acct); } catch (e) { showDetective(e.message); return; }
        if (r.r.right) {
          Sound.fanfare && Sound.fanfare(true);
          celebrate('🕵 FALLET LÖST!', `${def.name} var tjuven! +${r.r.coins} mynt och en låda.`, true);
          showDetective(`🕵 Rätt! ${def.name} stal ${m.loot}. Nytt mysterium i morgon!`);
        } else if (r.r.culprit) {
          showDetective(`❌ Fel ... Tjuven var ${robotById[r.r.culprit].name}. Nytt mysterium i morgon!`);
        } else showDetective(`❌ ${def.name} har ett alibi! Läs vittnena igen — du har en gissning kvar.`);
      }));
    }
    list.append(card);
  }
  box.append(list);
  if (d.solved) box.append(el('p', 'xmas-count', '✅ Dagens fall är löst! Nytt mysterium i morgon.'));
}
byId('btn-detective-back').addEventListener('click', showHub);

// ---------- Bilverkstaden ----------
const carUp = () => (game.acct && game.acct.car) || { engine: 0, tires: 0, nitro: 0, color: null };
function showCarShop(message) {
  if (!game.acct) return;
  game.phase = 'carshop';
  showScreen('carshop');
  byId('carshop-status').textContent = message || '';
  const box = byId('carshop-body');
  box.replaceChildren();
  const def = myDef(robotById[game.selectedId]);
  const car = carUp();
  // Bilen uppifrån, stor, i sin lack.
  const cv = el('canvas', 'carshop-canvas');
  cv.width = 360;
  cv.height = 180;
  const c = cv.getContext('2d');
  c.fillStyle = '#2a2e36'; c.fillRect(0, 0, 360, 180);
  c.strokeStyle = 'rgba(255,217,61,0.5)'; c.setLineDash([14, 10]); c.lineWidth = 3; c.strokeRect(40, 30, 280, 120); c.setLineDash([]);
  c.save(); c.translate(180, 90); c.scale(4, 4);
  drawCarTop(c, { x: 0, y: 0, a: 0, jump: 0, boost: car.nitro ? 1 : 0 }, car.color || def.color, def.accent, def.eye);
  c.restore();
  box.append(cv);
  box.append(el('p', 'hint', 'Trimma bilen så går den fortare på Racerbanan! Lacken syns också när du kör bil i staden (B).'));
  const list = el('div', 'shop-list');
  for (const part of Shared.CAR_PARTS) {
    const lvl = car[part.id];
    const max = part.costs.length;
    const row = el('div', `shop-item${lvl >= max ? ' owned' : ''}`);
    const info = el('div', 'shop-info');
    info.append(el('div', 'name', `${part.icon} ${part.name}  ${'■'.repeat(lvl)}${'□'.repeat(max - lvl)}`), el('div', 'stats', part.desc));
    row.append(info, worldButton(lvl >= max ? '✅ Max' : `Uppgradera · ${part.costs[lvl]} 🪙`, async () => {
      try { applyAcct((await net.carPart(part.id)).acct); Sound.quest && Sound.quest(); showCarShop(`🔧 ${part.name} nivå ${lvl + 1}! Brum brum!`); } catch (e) { showCarShop(e.message); }
    }, { disabled: lvl >= max || (game.acct.coins || 0) < part.costs[lvl] }));
    list.append(row);
  }
  box.append(list);
  box.append(el('p', 'quests-title', `🎨 Lacka om (${Shared.CAR_PAINT_COST} 🪙)`));
  const swatches = el('div', 'swatches');
  for (const color of Shared.CAR_COLORS) {
    const b = el('button', `swatch${car.color === color ? ' on' : ''}`);
    b.type = 'button';
    b.style.background = color;
    b.title = color;
    b.disabled = car.color === color || (game.acct.coins || 0) < Shared.CAR_PAINT_COST;
    b.addEventListener('click', async () => {
      try { applyAcct((await net.carPaint(color)).acct); Sound.coin && Sound.coin(); showCarShop('🎨 Ny lack — snyggt!'); } catch (e) { showCarShop(e.message); }
    });
    swatches.append(b);
  }
  box.append(swatches);
  box.append(worldButton('🏎 Provkör på Racerbanan', () => showCarRace()));
}
byId('btn-carshop-back').addEventListener('click', showHub);

// ---------- Kurragömma ----------
// Sex robotar gömmer sig bakom buskar runt om i staden. Hitta dem (gå fram och tryck MELLANSLAG)
// innan tiden tar slut. Varmt/kallt visar hur nära den närmaste är.
const HIDE_N = 6;
const HIDE_SECS = 120;
function startHide() {
  if (!game.hub) return;
  const pool = ROBOTS.filter((r) => !Shared.isLimited(r) && !r.monster && r.rarity !== 'divine');
  const spots = [];
  while (spots.length < HIDE_N) {
    const x = 120 + Math.random() * (HUB_W - 240);
    const z = (Math.random() < 0.5 ? -1 : 1) * (185 + Math.random() * 30);
    if (spots.some((s) => Math.abs(s.x - x) < 300)) continue;
    if (Math.abs(x - game.hub.player.x) < 400) continue;
    spots.push({ id: 'hider', hider: spots.length, name: 'Någon gömmer sig här ...', emoji: '👀', color: '#7dff8a', x, z, noPortal: true, def: pool[Math.floor(Math.random() * pool.length)], found: false });
  }
  game.hide = { spots, t: HIDE_SECS, found: 0, over: false };
  game.phase = 'hub';
  showScreen(null);
  byId('explore-bar').hidden = false;
  byId('hide-bar').hidden = false;
  celebrate('🙈 KURRAGÖMMA!', `${HIDE_N} robotar har gömt sig i staden. Leta bakom buskarna!`, false);
}
function hideStations() {
  return game.hide && !game.hide.over ? game.hide.spots.filter((s) => !s.found) : [];
}
function findHider() {
  byId('explore-bar').hidden = false;
  const h = game.hide;
  if (!h || h.over) return;
  const p = game.hub.player;
  const s = hideStations().sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
  if (!s) return;
  s.found = true;
  h.found += 1;
  sparks(s.x, FLOOR - 40, '#7dff8a', 26, s.z);
  Sound.coin && Sound.coin();
  byId('explore-hint').textContent = `🙈 Hittad! Det var ${s.def.name}. ${h.found < HIDE_N ? `${HIDE_N - h.found} kvar!` : ''}`;
  if (h.found >= HIDE_N) endHide();
}
function updateHide(dt) {
  const h = game.hide;
  if (!h || h.over) return;
  h.t -= dt;
  byId('hide-bar').hidden = false;
  const p = game.hub.player;
  const left = hideStations();
  const d = Math.min(...left.map((s) => Math.hypot(s.x - p.x, s.z - p.z)));
  const heat = d < 200 ? '🔥🔥 JÄTTEVARMT!' : d < 500 ? '🔥 Varmt' : d < 1100 ? '🌤 Ljummet' : '❄ Kallt';
  byId('hide-bar').textContent = `🙈 Kurragömma · ${h.found}/${HIDE_N} hittade · ⏱ ${Math.max(0, Math.ceil(h.t))} s · ${heat}`;
  if (h.t <= 0) endHide();
}
function endHide() {
  const h = game.hide;
  h.over = true;
  const all = h.found >= HIDE_N;
  const score = h.found * 100 + (all ? Math.round(Math.max(0, h.t)) * 10 : 0);
  byId('hide-bar').textContent = all ? `🎉 Alla hittade med ${Math.ceil(h.t)} s kvar!` : `⏱ Tiden är ute — du hittade ${h.found} av ${HIDE_N}.`;
  if (all) celebrate('🙈 ALLA HITTADE!', `${score} poäng!`, true);
  reportScore('hide', score, 'explore-hint', '🙈 Kurragömma:');
  setTimeout(() => { if (game.hide === h) { game.hide = null; byId('hide-bar').hidden = true; } }, 5000);
}

// ---------- Tidsmaskinen ----------
function showTimeMachine() {
  game.phase = 'portal';
  showScreen('portal');
  byId('portal-status').textContent = '';
  const box = byId('portal-body');
  box.replaceChildren(el('div', 'time-warp', '⏳'), el('p', 'hint', 'Tidsmaskinen surrar ... Vart vill du resa? Varje tid har egna monster, en boss och egna robotar. Tidsväktaren kan dyka upp i båda!'));
  const grid = el('div', 'portal-grid');
  for (const [key, icon, name, desc, flag, bg] of [
    ['past', '🏰', 'Riddartiden', 'Bågskyttar, katapulter och Svarta riddaren i borgen.', 'past', 'linear-gradient(135deg,#2a1a3a,#c8a040)'],
    ['future', '🌆', 'Framtidsstaden', 'Drönare, cyborger och Omega-AI. Lägre tyngdkraft!', 'future', 'linear-gradient(135deg,#02040e,#ff3ee8)'],
  ]) {
    const card = el('button', 'portal-card');
    card.type = 'button';
    card.style.background = bg;
    const robots = ROBOTS.filter((r) => r[flag]);
    card.append(el('div', 'portal-icon', icon), el('div', 'portal-name', name), el('div', 'portal-desc', desc), el('div', 'portal-have', `🤖 ${robots.filter((r) => invCount(r.id) > 0).length}/${robots.length} robotar`));
    card.addEventListener('click', () => { game.fromPortal = true; showExploreWorld(key); });
    grid.append(card);
  }
  box.append(grid, worldButton('🌀 Tillbaka till alla världar', showPortal, { secondary: true }));
}

// ---------- Fossilerna i Dinodjungeln ----------
function fossilSpots() {
  if (!game.explore || game.explore.world !== 'jungle' || !game.acct) return [];
  const dug = game.acct.fossilDug || [];
  return Shared.fossilsFor(todayStr()).filter((f) => !dug.includes(f.i)).map((f) => ({ ...f, x: f.fx * W, z: f.fz * DEPTH }));
}
async function digFossilSpot(spot) {
  try {
    const r = await net.fossilDig(spot.i);
    applyAcct(r.acct);
    sparks(spot.x, FLOOR - 10, '#e8e2c8', 24, spot.z);
    Sound.quest && Sound.quest();
    const part = Shared.BONE_PARTS.find((p) => p.id === r.r.part);
    const sk = Shared.SKELETONS.find((s) => s.id === r.r.skeleton);
    if (part) celebrate(`${part.icon} ${part.name.toUpperCase()}!`, r.r.ready ? `${sk.name} är klart — väck det i 🦴 Robotmuseet!` : `En bit till ${sk.name.toLowerCase()}. Ta den till Robotmuseet!`, !!r.r.ready);
    else byId('explore-hint').textContent = `🦴 Museet köpte benet för ${r.r.coins} mynt!`;
  } catch (e) { byId('explore-hint').textContent = e.message; }
}

// ---------- Robotmuseet ----------
function showMuseum(message) {
  if (!game.acct) return;
  game.phase = 'museum';
  showScreen('museum');
  byId('museum-status').textContent = message || '';
  const box = byId('museum-body');
  box.replaceChildren();
  const m = game.acct.museum || { bones: {}, woken: [], current: 'raptor' };
  const left = Shared.FOSSILS_PER_DAY - (game.acct.fossilDug || []).length;
  box.append(el('p', 'hint', `I 🦖 Dinodjungeln sticker ${Shared.FOSSILS_PER_DAY} ben upp ur marken varje dag (${left} kvar i dag). Gräv fram dem och bygg skeletten här — ett klart skelett kan väckas till liv!`));
  box.append(worldButton('🦖 Res till Dinodjungeln och gräv', () => { game.fromPortal = true; showExploreWorld('jungle'); }, { disabled: left <= 0 }));
  const grid = el('div', 'museum-grid');
  for (const sk of Shared.SKELETONS) {
    const woken = m.woken.includes(sk.id);
    const current = m.current === sk.id;
    const have = m.bones[sk.id] || [];
    const card = el('div', `museum-card${woken ? ' woken' : current ? ' current' : ' locked'}`);
    const def = robotById[sk.robot];
    card.append(el('div', 'portal-name', woken ? `✅ ${def.name}` : current || have.length ? sk.name : `🔒 ${sk.name}`));
    const bones = el('div', 'museum-bones');
    for (const p of Shared.BONE_PARTS) {
      const got = woken || have.includes(p.id);
      const b = el('div', `bone${got ? ' got' : ''}`, p.icon);
      b.title = p.name;
      bones.append(b);
    }
    card.append(bones);
    card.append(el('div', 'portal-desc', woken ? `${RARITY[def.rarity].label} — finns i garaget` : `${have.length}/${Shared.BONE_PARTS.length} delar · blir ${RARITY[def.rarity].label.toLowerCase()} robot`));
    if (current && have.length >= Shared.BONE_PARTS.length) {
      card.append(worldButton('⚡ Väck skelettet!', async () => {
        let r;
        try { r = await net.skeletonWake(sk.id); applyAcct(r.acct); } catch (e) { showMuseum(e.message); return; }
        card.classList.add('zap');
        Sound.fanfare && Sound.fanfare(true);
        setTimeout(() => {
          rewardItem(`${def.name.toUpperCase()} VAKNADE!`, def, { isNew: true, n: invCount(def.id) });
          showMuseum(`⚡ Blixten slog ner och ${def.name} vaknade till liv!`);
        }, 900);
      }));
    }
    grid.append(card);
  }
  box.append(grid);
}
byId('btn-museum-back').addEventListener('click', showHub);

// ---------- Drakflyget ----------
// Rid på din drake över staden (sidan). W/S eller ↑/↓ flyger, A/D bromsar och gasar, MELLANSLAG
// sprutar eld (eldmätaren laddas om). Bränn ballonger och drönare, flyg genom guldringar och akta
// dig för tornen. Tre liv, 90 sekunder.
const DF_W = 900;
const DF_H = 520;
const DRAGONS = ['rubindraken', 'safirdraken', 'smaragddraken'];
let df = null;
function myDragon() {
  const id = DRAGONS.find((d) => invCount(d) > 0);
  return id ? robotById[id] : null;
}
function showDragonFlight(message) {
  if (!game.acct) return;
  game.phase = 'dragon';
  showScreen('dragon');
  byId('dragon-status').textContent = message || '';
  const box = byId('dragon-body');
  box.replaceChildren();
  const own = myDragon();
  const def = own || { name: 'Kläckeriets lånedrake', color: '#8a8f98', accent: '#c8ccd4', eye: '#ffd93d' };
  const power = own ? (own.id === 'rubindraken' ? 1.4 : own.id === 'safirdraken' ? 1.2 : 1.1) : 1;
  box.append(el('p', 'hint', `${own ? `Du rider på ${own.name}!` : 'Du har ingen egen drake än, så du lånar Kläckeriets drake (kläck en egen så sprutar den mer eld!).'} W/S flyger upp och ner, A/D saktar och gasar, MELLANSLAG sprutar eld. 🎈 10 · 🛸 30 · 💛 ring 25. Akta tornen! ${gameBest('dragon') ? `Rekord: ${gameBest('dragon')}.` : ''}`));
  const cv = el('canvas', 'mini-canvas');
  cv.width = DF_W;
  cv.height = DF_H;
  box.append(cv);
  if (df) df.stop();
  df = { c: cv.getContext('2d'), def, power, x: 160, y: 240, vy: 0, fuel: 1, fire: false, things: [], shots: [], fx: [], score: 0, lives: 3, inv: 0, t: 0, end: 90, spawn: 0, tower: 2, scroll: 0, over: false };
  df.stop = canvasLoop('dragon', stepDragon, drawDragon);
}
function stepDragon(dt) {
  const d = df;
  for (const f of d.fx) f.t -= dt;
  d.fx = d.fx.filter((f) => f.t > 0);
  if (d.over) return;
  d.t += dt;
  d.inv = Math.max(0, d.inv - dt);
  const ay = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  const ax = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  d.vy += (ay * 380 - d.vy) * Math.min(1, dt * 6);
  d.y = clamp(d.y + d.vy * dt, 40, DF_H - 70);
  d.x = clamp(d.x + ax * 220 * dt, 80, 420);
  const speed = 220 + d.t * 1.5;
  d.scroll += speed * dt;
  d.fire = (keys.Space || keys.KeyJ) && d.fuel > 0.05;
  d.fuel = clamp(d.fuel + (d.fire ? -0.32 : 0.4) * dt, 0, 1);
  // Nya saker kommer från höger.
  d.spawn -= dt;
  if (d.spawn <= 0) {
    d.spawn = Math.max(0.45, 1.1 - d.t / 120);
    const r = Math.random();
    const y = 50 + Math.random() * (DF_H - 180);
    if (r < 0.5) d.things.push({ kind: 'balloon', x: DF_W + 30, y, hp: 0.12, pts: 10, color: ['#ff3b3b', '#3ee8ff', '#ffd93d', '#ff5ad1', '#7dff8a'][Math.floor(Math.random() * 5)] });
    else if (r < 0.78) d.things.push({ kind: 'drone', x: DF_W + 30, y, hp: 0.3, pts: 30, gun: 1.5 + Math.random() });
    else d.things.push({ kind: 'ring', x: DF_W + 30, y, pts: 25 });
  }
  d.tower -= dt;
  if (d.tower <= 0) { d.tower = 2.4 + Math.random() * 1.5; d.things.push({ kind: 'tower', x: DF_W + 40, h: 140 + Math.random() * 170, w: 60 }); }
  const fireLen = 190 * d.power;
  for (const t of d.things) {
    t.x -= speed * dt * (t.kind === 'drone' ? 1.1 : 1);
    if (t.kind === 'balloon') t.y += Math.sin(d.t * 3 + t.x / 60) * 20 * dt;
    if (t.kind === 'drone') {
      t.gun -= dt;
      if (t.gun <= 0 && t.x < DF_W - 40 && t.x > d.x + 80) { t.gun = 2.6; const dx = d.x - t.x; const dy = d.y - t.y; const l = Math.hypot(dx, dy); d.shots.push({ x: t.x, y: t.y, vx: (dx / l) * 210, vy: (dy / l) * 210 }); }
    }
    // Elden: en kon framför draken.
    if (d.fire && (t.kind === 'balloon' || t.kind === 'drone') && !t.dead) {
      const dx = t.x - (d.x + 40);
      if (dx > 0 && dx < fireLen && Math.abs(t.y - d.y) < 24 + dx * 0.25) {
        t.hp -= dt * d.power;
        if (t.hp <= 0) { t.dead = true; d.score += t.pts; d.fx.push({ x: t.x, y: t.y, s: `+${t.pts}`, t: 0.8, boom: true }); Sound.hit && Sound.hit(); }
      }
    }
    if (t.kind === 'ring' && !t.dead && Math.abs(t.x - d.x) < 26 && Math.abs(t.y - d.y) < 34) { t.dead = true; d.score += t.pts; d.fx.push({ x: t.x, y: t.y, s: '+25 💛', t: 0.8 }); Sound.coin && Sound.coin(); }
    if (!d.inv && !t.dead) {
      const hitTower = t.kind === 'tower' && Math.abs(t.x + t.w / 2 - d.x) < t.w / 2 + 24 && d.y > DF_H - 40 - t.h - 18;
      const hitThing = (t.kind === 'balloon' || t.kind === 'drone') && Math.hypot(t.x - d.x, t.y - d.y) < 28;
      if (hitTower || hitThing) { if (hitThing) t.dead = true; dfHit(); }
    }
  }
  d.things = d.things.filter((t) => !t.dead && t.x > -120);
  for (const s of d.shots) { s.x += s.vx * dt; s.y += s.vy * dt; if (!d.inv && Math.hypot(s.x - d.x, s.y - d.y) < 18) { s.dead = true; dfHit(); } }
  d.shots = d.shots.filter((s) => !s.dead && s.x > -20 && s.x < DF_W + 20 && s.y > -20 && s.y < DF_H + 20);
  if (d.t >= d.end || d.lives <= 0) {
    d.over = true;
    reportScore('dragon', d.score, 'dragon-status', d.lives > 0 ? '🐉 Draken landade säkert —' : '💥 Draken fick nog —');
    byId('dragon-body').append(worldButton('🔁 Flyg igen', () => showDragonFlight()));
  }
}
function dfHit() {
  df.lives -= 1;
  df.inv = 2;
  df.fx.push({ x: df.x, y: df.y, s: 'AJ!', t: 0.8, boom: true });
  Sound.hit && Sound.hit();
}
function drawDragon() {
  const d = df;
  const c = d.c;
  // Himmel i skymning och staden i två lager som rör sig olika fort.
  const g = c.createLinearGradient(0, 0, 0, DF_H);
  g.addColorStop(0, '#1a1040');
  g.addColorStop(0.6, '#ff7a5a');
  g.addColorStop(1, '#ffb347');
  c.fillStyle = g;
  c.fillRect(0, 0, DF_W, DF_H);
  c.fillStyle = 'rgba(255,240,200,0.9)';
  c.beginPath(); c.arc(720, 120, 40, 0, Math.PI * 2); c.fill();
  for (const [speed, base, col] of [[0.2, 170, '#3a2a5a'], [0.5, 110, '#22183a']]) {
    c.fillStyle = col;
    const off = (d.scroll * speed) % 80;
    for (let x = -off, k = Math.floor((d.scroll * speed) / 80); x < DF_W; x += 80, k++) {
      const h = base + ((k * 53) % 90);
      c.fillRect(x, DF_H - h, 70, h);
      c.fillStyle = 'rgba(255,220,120,0.5)';
      for (let wy = DF_H - h + 12; wy < DF_H - 10; wy += 22) for (let wx = 8; wx < 62; wx += 18) if ((k + wy + wx) % 3) c.fillRect(x + wx, wy, 6, 8);
      c.fillStyle = col;
    }
  }
  for (const t of d.things) {
    if (t.kind === 'tower') {
      c.fillStyle = '#14101e'; c.fillRect(t.x, DF_H - t.h, t.w, t.h);
      c.fillStyle = '#ff3b3b'; c.beginPath(); c.arc(t.x + t.w / 2, DF_H - t.h - 6, 6, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#ff3b3b'; c.lineWidth = 2; c.strokeRect(t.x, DF_H - t.h, t.w, t.h);
    } else if (t.kind === 'balloon') {
      c.strokeStyle = '#ddd'; c.lineWidth = 1; c.beginPath(); c.moveTo(t.x, t.y + 18); c.lineTo(t.x, t.y + 40); c.stroke();
      c.fillStyle = t.color; c.beginPath(); c.ellipse(t.x, t.y, 15, 19, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.4)'; c.beginPath(); c.arc(t.x - 5, t.y - 6, 4, 0, Math.PI * 2); c.fill();
    } else if (t.kind === 'drone') {
      c.font = '34px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('🛸', t.x, t.y);
    } else if (t.kind === 'ring') {
      c.strokeStyle = '#ffd93d'; c.lineWidth = 7; c.shadowColor = '#ffd93d'; c.shadowBlur = 14;
      c.beginPath(); c.ellipse(t.x, t.y, 12, 34, 0, 0, Math.PI * 2); c.stroke(); c.shadowBlur = 0;
    }
  }
  c.fillStyle = '#ff5a5a';
  for (const s of d.shots) { c.beginPath(); c.arc(s.x, s.y, 5, 0, Math.PI * 2); c.fill(); }
  // Elden.
  if (d.fire) {
    const len = 190 * d.power;
    const fg = c.createLinearGradient(d.x + 40, 0, d.x + 40 + len, 0);
    fg.addColorStop(0, 'rgba(255,255,200,0.95)');
    fg.addColorStop(0.4, 'rgba(255,150,30,0.85)');
    fg.addColorStop(1, 'rgba(255,40,0,0)');
    c.fillStyle = fg;
    c.beginPath(); c.moveTo(d.x + 40, d.y - 4); c.lineTo(d.x + 40 + len, d.y - 24 - len * 0.2 + Math.random() * 10); c.lineTo(d.x + 40 + len, d.y + 24 + len * 0.2 - Math.random() * 10); c.closePath(); c.fill();
  }
  // Draken med flaxande vingar och roboten på ryggen.
  if (!d.inv || Math.floor(d.t * 10) % 2) {
    const flap = Math.sin(d.t * 12);
    c.save();
    c.translate(d.x, d.y);
    c.fillStyle = d.def.accent;
    c.beginPath(); c.moveTo(-10, -4); c.lineTo(-40, -30 - flap * 26); c.lineTo(14, -6); c.fill();
    c.fillStyle = d.def.color;
    c.beginPath(); c.ellipse(0, 0, 34, 15, 0, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.moveTo(-30, 0); c.lineTo(-62, -10 + flap * 4); c.lineTo(-30, 8); c.fill();
    c.beginPath(); c.ellipse(36, -8, 15, 10, -0.3, 0, Math.PI * 2); c.fill();
    c.fillStyle = d.def.eye; c.beginPath(); c.arc(41, -11, 3, 0, Math.PI * 2); c.fill();
    c.fillStyle = d.def.accent;
    c.beginPath(); c.moveTo(-10, 0); c.lineTo(-36, 26 + flap * 20); c.lineTo(14, 4); c.fill();
    const rider = myDef(robotById[game.selectedId]);
    c.fillStyle = rider.color; c.fillRect(-8, -30, 14, 18);
    c.fillStyle = rider.eye; c.fillRect(-6, -26, 10, 3);
    c.restore();
  }
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const f of d.fx) {
    c.globalAlpha = Math.min(1, f.t * 2);
    if (f.boom) { c.fillStyle = '#ffb347'; c.beginPath(); c.arc(f.x, f.y, (0.8 - f.t) * 50, 0, Math.PI * 2); c.fill(); }
    c.fillStyle = '#fff'; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(f.s, f.x, f.y - (1 - f.t) * 30);
  }
  c.globalAlpha = 1;
  c.textBaseline = 'alphabetic';
  hudText(c, `${'❤'.repeat(Math.max(0, d.lives))}   ⭐ ${d.score}   ⏱ ${Math.max(0, Math.ceil(d.end - d.t))} s`, 10, 300);
  c.fillStyle = 'rgba(10,14,26,0.8)'; c.fillRect(DF_W - 230, 10, 220, 34);
  c.fillStyle = '#ff9a1a'; c.fillRect(DF_W - 190, 20, 170 * d.fuel, 14);
  c.fillStyle = '#fff'; c.font = 'bold 16px system-ui'; c.textAlign = 'left'; c.fillText('🔥', DF_W - 222, 34);
}
byId('btn-dragon-back').addEventListener('click', () => { if (df) df.stop(); df = null; showHub(); });

// ---------- Bågskyttebanan ----------
// Tio pilar. W/S (eller musen) siktar, håll MELLANSLAG (eller musknappen) för att spänna bågen och
// släpp för att skjuta. Vinden knuffar pilen. Mitten = 50, sedan 30 och 10.
const AR_W = 900;
const AR_H = 480;
const AR_ARROWS = 10;
const AR_G = 420;
let ar = null;
function showArchery(message) {
  if (!game.acct) return;
  game.phase = 'archery';
  showScreen('archery');
  byId('archery-status').textContent = message || '';
  const box = byId('archery-body');
  box.replaceChildren(el('p', 'hint', `Sikta med W/S eller musen. Håll MELLANSLAG (eller musknappen) för att spänna bågen och släpp för att skjuta. Kolla vinden 🌬! ${gameBest('archery') ? `Rekord: ${gameBest('archery')}.` : ''}`));
  const cv = el('canvas', 'mini-canvas');
  cv.width = AR_W;
  cv.height = AR_H;
  box.append(cv);
  if (ar) ar.stop();
  ar = { c: cv.getContext('2d'), cv, angle: -0.25, power: 0, charging: false, held: false, mouse: false, arrow: null, stuck: [], left: AR_ARROWS, score: 0, wind: 0, t: 0, fx: [], over: false, targets: [
    { x: 520, y: 260, r: 34, vy: 60, min: 140, max: 380 },
    { x: 690, y: 200, r: 30, vy: -90, min: 110, max: 390 },
    { x: 840, y: 300, r: 26, vy: 120, min: 90, max: 400 },
  ] };
  arNewWind();
  const aim = (e) => {
    const b = cv.getBoundingClientRect();
    const mx = ((e.clientX - b.left) / b.width) * AR_W;
    const my = ((e.clientY - b.top) / b.height) * AR_H;
    ar.angle = clamp(Math.atan2(my - 380, mx - 70), -1.3, 0.5);
  };
  cv.addEventListener('mousemove', aim);
  cv.addEventListener('mousedown', (e) => { aim(e); ar.mouse = true; });
  window.addEventListener('mouseup', () => { if (ar) ar.mouse = false; });
  ar.stop = canvasLoop('archery', stepArchery, drawArchery);
}
function arNewWind() { ar.wind = Math.round((Math.random() * 2 - 1) * 60); }
function stepArchery(dt) {
  const a = ar;
  a.t += dt;
  for (const f of a.fx) f.t -= dt;
  a.fx = a.fx.filter((f) => f.t > 0);
  for (const t of a.targets) { t.y += t.vy * dt; if (t.y < t.min || t.y > t.max) { t.vy = -t.vy; t.y = clamp(t.y, t.min, t.max); } }
  for (const s of a.stuck) if (s.target) s.y = s.target.y + s.dy;
  if (a.over) return;
  const ay = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  a.angle = clamp(a.angle + ay * dt * 1.2, -1.3, 0.5);
  const hold = keys.Space || keys.KeyJ || a.mouse;
  if (!a.arrow && a.left > 0) {
    if (hold) { a.charging = true; a.power = Math.min(1, a.power + dt * 0.9); }
    else if (a.charging) {
      const v = 320 + a.power * 620;
      a.arrow = { x: 90, y: 370, vx: Math.cos(a.angle) * v, vy: Math.sin(a.angle) * v };
      a.left -= 1;
      a.charging = false;
      a.power = 0;
      Sound.dash && Sound.dash();
    }
  }
  const p = a.arrow;
  if (p) {
    const px = p.x;
    const py = p.y;
    p.vy += AR_G * dt;
    p.vx += a.wind * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    for (const t of a.targets) {
      // Passerade pilen tavlans linje under den här bildrutan? Var var den då?
      if ((px - t.x) * (p.x - t.x) > 0 || px === p.x) continue;
      const k = (t.x - px) / (p.x - px);
      const hy = py + (p.y - py) * k;
      if (Math.abs(hy - t.y) < t.r) {
        p.y = hy;
        const d = Math.abs(p.y - t.y) / t.r;
        const pts = d < 0.25 ? 50 : d < 0.6 ? 30 : 10;
        a.score += pts;
        a.stuck.push({ x: t.x, y: p.y, dy: p.y - t.y, target: t, a: Math.atan2(p.vy, p.vx) });
        a.fx.push({ x: t.x, y: t.y - t.r - 12, s: pts === 50 ? '🎯 MITT I! +50' : `+${pts}`, t: 1, c: pts === 50 ? '#ffd93d' : '#fff' });
        if (pts === 50) Sound.fanfare && Sound.fanfare(false); else Sound.coin && Sound.coin();
        a.arrow = null;
        arNewWind();
        break;
      }
    }
    if (a.arrow && (p.y > AR_H - 30 || p.x > AR_W + 20)) {
      if (p.y > AR_H - 30) a.stuck.push({ x: p.x, y: AR_H - 30, a: Math.atan2(p.vy, p.vx) });
      a.fx.push({ x: clamp(p.x, 60, AR_W - 60), y: AR_H - 60, s: 'Miss!', t: 0.8, c: '#ff8a8a' });
      a.arrow = null;
      arNewWind();
    }
  }
  if (!a.arrow && a.left <= 0 && !a.charging) {
    a.over = true;
    reportScore('archery', a.score, 'archery-status', '🎯 Tio pilar skjutna —');
    byId('archery-body').append(worldButton('🔁 Tio pilar till', () => showArchery()));
  }
}
function drawArchery() {
  const a = ar;
  const c = a.c;
  const g = c.createLinearGradient(0, 0, 0, AR_H);
  g.addColorStop(0, '#7fc8ff');
  g.addColorStop(1, '#dff2ff');
  c.fillStyle = g;
  c.fillRect(0, 0, AR_W, AR_H);
  // Moln som driver med vinden.
  c.fillStyle = 'rgba(255,255,255,0.8)';
  for (let k = 0; k < 5; k++) { const x = ((k * 230 + a.t * a.wind * 0.8) % (AR_W + 200) + AR_W + 200) % (AR_W + 200) - 100; c.beginPath(); c.arc(x, 60 + k * 18, 26, 0, Math.PI * 2); c.arc(x + 28, 56 + k * 18, 20, 0, Math.PI * 2); c.fill(); }
  c.fillStyle = '#4a9a3a'; c.fillRect(0, AR_H - 30, AR_W, 30);
  // Måltavlorna på stolpar.
  for (const t of a.targets) {
    c.fillStyle = '#7a5a3a'; c.fillRect(t.x - 3, t.y, 6, AR_H - 30 - t.y);
    for (const [r, col] of [[1, '#ffffff'], [0.6, '#3a6aff'], [0.25, '#ff3b3b']]) {
      c.fillStyle = col; c.beginPath(); c.ellipse(t.x, t.y, t.r * 0.35, t.r * r, 0, 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = '#ffd93d'; c.beginPath(); c.ellipse(t.x, t.y, t.r * 0.12, t.r * 0.1, 0, 0, Math.PI * 2); c.fill();
  }
  const drawArrow = (x, y, ang) => {
    c.save(); c.translate(x, y); c.rotate(ang);
    c.strokeStyle = '#5a3a1a'; c.lineWidth = 3; c.beginPath(); c.moveTo(-30, 0); c.lineTo(0, 0); c.stroke();
    c.fillStyle = '#aaa'; c.beginPath(); c.moveTo(0, -4); c.lineTo(8, 0); c.lineTo(0, 4); c.fill();
    c.fillStyle = '#ff3b3b'; c.fillRect(-32, -4, 7, 3); c.fillRect(-32, 1, 7, 3);
    c.restore();
  };
  for (const s of a.stuck) drawArrow(s.x, s.y, s.a);
  if (a.arrow) drawArrow(a.arrow.x, a.arrow.y, Math.atan2(a.arrow.vy, a.arrow.vx));
  // Skytten: din robot med bågen och en siktlinje.
  const def = myDef(robotById[game.selectedId]);
  c.fillStyle = def.color; c.fillRect(46, 360, 30, 40); c.fillRect(49, 334, 24, 22);
  c.fillStyle = def.eye; c.fillRect(54, 342, 14, 4);
  c.fillStyle = def.accent; c.fillRect(48, 400, 10, 20); c.fillRect(64, 400, 10, 20);
  c.save(); c.translate(80, 370); c.rotate(a.angle);
  c.strokeStyle = '#7a4a1a'; c.lineWidth = 4; c.beginPath(); c.arc(0, 0, 26, -1.2, 1.2); c.stroke();
  c.strokeStyle = '#ddd'; c.lineWidth = 1; c.beginPath(); c.moveTo(Math.cos(-1.2) * 26 - a.power * 14, Math.sin(-1.2) * 26); c.lineTo(-a.power * 14, 0); c.lineTo(Math.cos(1.2) * 26 - a.power * 14, Math.sin(1.2) * 26); c.stroke();
  c.setLineDash([6, 8]); c.strokeStyle = 'rgba(255,255,255,0.7)'; c.lineWidth = 2; c.beginPath(); c.moveTo(30, 0); c.lineTo(110, 0); c.stroke(); c.setLineDash([]);
  c.restore();
  // Kraftmätare, vind och poäng.
  if (a.charging) { c.fillStyle = 'rgba(0,0,0,0.4)'; c.fillRect(30, 440, 120, 12); c.fillStyle = a.power > 0.85 ? '#ff3b3b' : '#ffd93d'; c.fillRect(30, 440, 120 * a.power, 12); }
  hudText(c, `🏹 ${'➶'.repeat(a.left)}   ⭐ ${a.score}`, 10, 300);
  c.fillStyle = 'rgba(10,14,26,0.8)'; c.fillRect(AR_W - 230, 10, 220, 34);
  c.fillStyle = '#fff'; c.font = 'bold 18px system-ui'; c.textAlign = 'center';
  c.fillText(`🌬 ${a.wind === 0 ? 'Ingen vind' : `${Math.abs(a.wind)} ${a.wind > 0 ? '→→' : '←←'}`}`, AR_W - 120, 33);
  for (const f of a.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = f.c; c.font = 'bold 22px system-ui'; c.fillText(f.s, f.x, f.y - (1 - f.t) * 24); }
  c.globalAlpha = 1;
}
byId('btn-archery-back').addEventListener('click', () => { if (ar) ar.stop(); ar = null; showHub(); });

// ---------- Tomtens verkstad ----------
// Steg 1: slå in julklappar efter barnens önskelistor. Steg 2: kör ut dem med släden och släpp
// dem ner i skorstenarna på husen som har en stjärna. På julafton öppnar man sin egen julklapp.
const SANTA_PAPERS = [['#d81b3a', 'rött'], ['#2a9a4a', 'grönt'], ['#3a6aff', 'blått'], ['#e8b820', 'guldfärgat']];
const SANTA_RIBBONS = [['#ffffff', 'vitt'], ['#ffd93d', 'guldfärgat'], ['#d81b3a', 'rött']];
const SANTA_TOYS = [['🧸', 'en nalle'], ['🚂', 'ett tåg'], ['⚽', 'en boll'], ['🎸', 'en gitarr'], ['🤖', 'en robot'], ['🪁', 'en drake'], ['🛹', 'en skateboard'], ['🎨', 'färger']];
const SANTA_KIDS = ['Lisa', 'Omar', 'Elsa', 'Noah', 'Maja', 'Ali', 'Wilma', 'Leo', 'Saga', 'Hugo', 'Alva', 'Liam'];
const SANTA_WRAP_SECS = 45;
let santa = null;
function santaPick(list) { return Math.floor(Math.random() * list.length); }
function showSanta(message) {
  if (!game.acct) return;
  game.phase = 'santa';
  showScreen('santa');
  byId('santa-status').textContent = message || '';
  clearInterval(santa && santa.timer);
  if (santa && santa.stop) santa.stop();
  santa = null;
  const box = byId('santa-body');
  box.replaceChildren();
  const today = todayStr();
  if (!Shared.isSantaSeason(today)) { box.append(el('p', 'xmas-count', '🔒 Tomtens verkstad är stängd. Den öppnar igen i december!')); return; }
  const st = game.acct.santa || { delivered: 0, todayN: 0, opened: false };
  box.append(el('p', 'hint', 'Ho ho ho! Tomten behöver hjälp. Slå in julklapparna precis som barnen önskat sig, och kör sedan ut dem med släden — släpp dem ner i skorstenarna på husen med en ⭐.'));
  box.append(el('p', 'xmas-count', `🎁 Du har delat ut ${st.delivered} julklappar i år · i dag ${st.todayN}/${Shared.SANTA_DAY_MAX}`));
  if (Shared.isChristmasEve(today)) {
    if (!st.opened) {
      const gift = el('button', 'santa-gift', '🎁');
      gift.type = 'button';
      gift.title = 'Öppna din julklapp!';
      gift.addEventListener('click', async () => {
        let r;
        try { r = await net.santaOpen(); applyAcct(r.acct); } catch (e) { showSanta(e.message); return; }
        gift.classList.add('open');
        Sound.fanfare && Sound.fanfare(true);
        setTimeout(() => {
          if (r.r.robot) {
            const def = robotById[r.r.robot];
            rewardItem(`GOD JUL! ${def.name.toUpperCase()}!`, def, { isNew: invCount(def.id) === 1, n: invCount(def.id) });
          } else celebrate('🎄 GOD JUL!', `${r.r.coins} mynt och en guldlåda! (Dela ut minst 5 julklappar nästa år så får du en julrobot också!)`, true);
          showSanta(`🎄 God jul! Du fick ${r.r.coins} mynt, en guldlåda${r.r.robot ? ` och ${robotById[r.r.robot].name}` : ''}!`);
        }, 900);
      });
      box.append(el('p', 'quests-title', '🎄 DET ÄR JUL! Tryck på paketet och öppna din julklapp!'), gift);
    } else box.append(el('p', 'hint', '🎄 Du har öppnat din julklapp i år. God jul!'));
  } else box.append(el('p', 'hint', `🎄 På julafton får du öppna en egen julklapp här. Delar du ut minst 5 julklappar innan dess ligger det en julrobot i den — ju fler, desto större chans på Julstjärnan!`));
  box.append(worldButton('🎀 Börja slå in julklappar', startWrap, { disabled: st.todayN >= Shared.SANTA_DAY_MAX }));
}
function startWrap() {
  santa = { sack: 0, t: SANTA_WRAP_SECS, wish: null, pick: { paper: null, ribbon: null, toy: null }, over: false };
  santaNewWish();
  santa.timer = setInterval(() => {
    if (game.phase !== 'santa' || !santa || santa.over) { clearInterval(santa && santa.timer); return; }
    santa.t -= 1;
    const tl = byId('santa-time');
    if (tl) tl.textContent = `⏱ ${Math.max(0, santa.t)} s · 🛷 ${santa.sack}/${Shared.SANTA_RUN_MAX}`;
    if (santa.t <= 0) endWrap();
  }, 1000);
  renderWrap();
}
function santaNewWish() {
  santa.wish = { kid: SANTA_KIDS[santaPick(SANTA_KIDS)], paper: santaPick(SANTA_PAPERS), ribbon: santaPick(SANTA_RIBBONS), toy: santaPick(SANTA_TOYS) };
  santa.pick = { paper: null, ribbon: null, toy: null };
}
function renderWrap(msg) {
  const box = byId('santa-body');
  box.replaceChildren();
  const w = santa.wish;
  box.append(el('p', 'xmas-count', '', ));
  box.lastChild.id = 'santa-time';
  box.lastChild.textContent = `⏱ ${Math.max(0, santa.t)} s · 🛷 ${santa.sack}/${Shared.SANTA_RUN_MAX}`;
  box.append(el('p', 'map-clue', `📜 Önskelista från ${w.kid}: "Jag vill ha ${SANTA_TOYS[w.toy][1]} ${SANTA_TOYS[w.toy][0]} i ${SANTA_PAPERS[w.paper][1]} papper med ${SANTA_RIBBONS[w.ribbon][1]} snöre!"`));
  // Paketet som det ser ut just nu.
  const p = santa.pick;
  const gift = el('div', 'wrap-gift', p.toy === null ? '❔' : SANTA_TOYS[p.toy][0]);
  if (p.paper !== null) { gift.style.background = SANTA_PAPERS[p.paper][0]; gift.textContent = ''; }
  if (p.ribbon !== null) gift.style.setProperty('--ribbon', SANTA_RIBBONS[p.ribbon][0]);
  gift.classList.toggle('ribbon', p.ribbon !== null);
  box.append(gift);
  const row = (label, list, key, render) => {
    const r = el('div', 'wrap-row');
    r.append(el('span', 'wrap-label', label));
    list.forEach((it, i) => {
      const b = el('button', `wrap-pick${p[key] === i ? ' on' : ''}`);
      b.type = 'button';
      render(b, it);
      b.disabled = (key !== 'toy' && p.toy === null) || (key === 'ribbon' && p.paper === null);
      b.addEventListener('click', () => { p[key] = i; renderWrap(); });
      r.append(b);
    });
    box.append(r);
  };
  row('1. Leksak', SANTA_TOYS, 'toy', (b, [e]) => { b.textContent = e; });
  row('2. Papper', SANTA_PAPERS, 'paper', (b, [c]) => { b.style.background = c; });
  row('3. Snöre', SANTA_RIBBONS, 'ribbon', (b, [c]) => { b.style.background = `linear-gradient(90deg, transparent 40%, ${c} 40%, ${c} 60%, transparent 60%), #556`; });
  box.append(worldButton('📦 Slå in!', () => {
    const ok = p.toy === w.toy && p.paper === w.paper && p.ribbon === w.ribbon;
    if (ok) {
      santa.sack += 1;
      Sound.coin && Sound.coin();
      santaNewWish();
      if (santa.sack >= Shared.SANTA_RUN_MAX) { endWrap(); return; }
      renderWrap(`🎁 Perfekt! ${santa.sack} paket i säcken.`);
    } else { Sound.hit && Sound.hit(); renderWrap(`😕 Det var inte riktigt vad ${w.kid} önskade sig — läs listan igen!`); }
  }, { disabled: p.toy === null || p.paper === null || p.ribbon === null }));
  if (santa.sack) box.append(worldButton(`🛷 Kör ut ${santa.sack} julklappar nu`, endWrap, { secondary: true }));
  byId('santa-status').textContent = msg || '';
}
function endWrap() {
  santa.over = true;
  clearInterval(santa.timer);
  if (!santa.sack) { showSanta('⏱ Tiden tog slut innan du hann slå in något. Försök igen!'); return; }
  startSleigh(santa.sack);
}
// Släden: sidovy över hustaken på natten.
const SL_W = 900;
const SL_H = 480;
function startSleigh(n) {
  const box = byId('santa-body');
  box.replaceChildren(el('p', 'hint', `🛷 ${n} julklappar i säcken! W/S flyger upp och ner, MELLANSLAG släpper ett paket. Sikta på skorstenarna på husen med en ⭐!`));
  const cv = el('canvas', 'mini-canvas');
  cv.width = SL_W;
  cv.height = SL_H;
  box.append(cv);
  const houses = [];
  let x = 500;
  for (let i = 0; i < 26; i++) {
    const w = 120 + Math.random() * 80;
    const h = 90 + Math.random() * 110;
    houses.push({ x, w, h, cx: x + 20 + Math.random() * (w - 60), want: Math.random() < 0.65, color: ['#5a2a2a', '#2a3a5a', '#3a4a2a', '#4a3a5a'][i % 4] });
    x += w + 40 + Math.random() * 80;
  }
  const s = { c: cv.getContext('2d'), y: 120, vy: 0, sack: n, delivered: 0, gifts: [], houses, scroll: 0, end: x - 200, t: 0, fx: [], held: true, over: false, snow: Array.from({ length: 80 }, () => ({ x: Math.random() * SL_W, y: Math.random() * SL_H, r: 1 + Math.random() * 2 })) };
  santa.sleigh = s;
  santa.stop = canvasLoop('santa', stepSleigh, drawSleigh);
}
function stepSleigh(dt) {
  const s = santa.sleigh;
  s.t += dt;
  for (const f of s.fx) f.t -= dt;
  s.fx = s.fx.filter((f) => f.t > 0);
  for (const fl of s.snow) { fl.y += 40 * dt * fl.r; fl.x -= 60 * dt; if (fl.y > SL_H) fl.y = 0; if (fl.x < 0) fl.x = SL_W; }
  if (s.over) return;
  const ay = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  s.vy += (ay * 260 - s.vy) * Math.min(1, dt * 6);
  s.y = clamp(s.y + s.vy * dt, 50, 200);
  s.scroll += 190 * dt;
  const drop = keys.Space || keys.KeyJ;
  if (drop && !s.held && s.sack > 0) { s.sack -= 1; s.gifts.push({ x: 230, y: s.y + 20, vy: 0, color: SANTA_PAPERS[Math.floor(Math.random() * 4)][0] }); }
  s.held = drop;
  for (const g of s.gifts) {
    g.vy += 600 * dt;
    g.y += g.vy * dt;
    for (const hs of s.houses) {
      const sx = hs.x - s.scroll;
      const chimX = hs.cx - s.scroll;
      const roof = SL_H - hs.h;
      if (g.y >= roof - 30 && Math.abs(g.x - (chimX + 12)) < 22 && !g.done) {
        g.done = true;
        if (hs.want) { hs.want = false; s.delivered += 1; s.fx.push({ x: chimX + 12, y: roof - 50, s: '🎁 Tack tomten!', t: 1.2, c: '#7dff8a' }); Sound.coin && Sound.coin(); }
        else s.fx.push({ x: chimX + 12, y: roof - 50, s: 'Fel hus!', t: 1, c: '#ff8a8a' });
      } else if (!g.done && g.y >= roof && g.x > sx && g.x < sx + hs.w) { g.done = true; s.fx.push({ x: g.x, y: roof - 20, s: 'Plums på taket!', t: 0.9, c: '#ffd93d' }); }
    }
    if (g.y > SL_H) g.done = true;
  }
  s.gifts = s.gifts.filter((g) => !g.done);
  if ((s.sack === 0 && !s.gifts.length) || s.scroll > s.end) {
    s.over = true;
    net.santaDeliver(s.delivered).then((r) => {
      applyAcct(r.acct);
      byId('santa-status').textContent = `🎅 Du delade ut ${r.r.delivered} julklappar! +${r.r.coins} 🪙 · totalt ${r.r.total} i år.`;
      if (r.r.delivered >= 5) celebrate('🎅 HO HO HO!', `${r.r.delivered} glada barn!`, true);
    }).catch((e) => { byId('santa-status').textContent = e.message; });
    byId('santa-body').append(worldButton('🎀 Slå in fler', startWrap), worldButton('🏠 Tillbaka till verkstaden', () => showSanta(), { secondary: true }));
  }
}
function drawSleigh() {
  const s = santa.sleigh;
  const c = s.c;
  const g = c.createLinearGradient(0, 0, 0, SL_H);
  g.addColorStop(0, '#05081e');
  g.addColorStop(1, '#1a2a5a');
  c.fillStyle = g;
  c.fillRect(0, 0, SL_W, SL_H);
  c.fillStyle = '#fff6d0';
  c.beginPath(); c.arc(760, 80, 34, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#e8eef8';
  c.fillRect(0, SL_H - 14, SL_W, 14);
  for (const hs of s.houses) {
    const x = hs.x - s.scroll;
    if (x > SL_W || x + hs.w < 0) continue;
    const roof = SL_H - hs.h;
    c.fillStyle = hs.color; c.fillRect(x, roof, hs.w, hs.h);
    c.fillStyle = '#f4f8ff'; c.fillRect(x - 6, roof - 8, hs.w + 12, 10);
    c.fillStyle = 'rgba(255,220,120,0.85)';
    for (let wy = roof + 24; wy < SL_H - 30; wy += 40) for (let wx = x + 16; wx < x + hs.w - 24; wx += 44) c.fillRect(wx, wy, 18, 22);
    const cx = hs.cx - s.scroll;
    c.fillStyle = '#6a2a1a'; c.fillRect(cx, roof - 36, 24, 36);
    c.fillStyle = '#f4f8ff'; c.fillRect(cx - 3, roof - 40, 30, 6);
    if (hs.want) { c.font = '26px sans-serif'; c.textAlign = 'center'; c.fillText('⭐', cx + 12, roof - 54 + Math.sin(s.t * 4 + hs.x) * 4); }
  }
  for (const gf of s.gifts) { c.fillStyle = gf.color; c.fillRect(gf.x - 10, gf.y - 10, 20, 20); c.fillStyle = '#ffd93d'; c.fillRect(gf.x - 2, gf.y - 10, 4, 20); c.fillRect(gf.x - 10, gf.y - 2, 20, 4); }
  // Renarna och släden.
  c.font = '34px sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const bob = Math.sin(s.t * 5) * 3;
  c.fillText('🦌', 330, s.y + bob - 4);
  c.fillText('🦌', 290, s.y - bob);
  c.strokeStyle = '#c8a040'; c.lineWidth = 2; c.beginPath(); c.moveTo(270, s.y + 6); c.lineTo(248, s.y + 14); c.stroke();
  c.font = '46px sans-serif';
  c.fillText('🛷', 220, s.y + 14);
  const def = myDef(robotById[game.selectedId]);
  c.fillStyle = def.color; c.fillRect(210, s.y - 18, 16, 20);
  c.fillStyle = '#d81b3a'; c.beginPath(); c.moveTo(208, s.y - 18); c.lineTo(228, s.y - 18); c.lineTo(222, s.y - 32); c.fill();
  c.fillStyle = '#fff'; c.beginPath(); c.arc(222, s.y - 32, 3, 0, Math.PI * 2); c.fill();
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#fff';
  for (const fl of s.snow) { c.globalAlpha = 0.8; c.beginPath(); c.arc(fl.x, fl.y, fl.r, 0, Math.PI * 2); c.fill(); }
  c.globalAlpha = 1;
  for (const f of s.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = f.c; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(f.s, f.x, f.y - (1.2 - f.t) * 24); }
  c.globalAlpha = 1;
  hudText(c, `🎁 ${s.sack} kvar   ✅ ${s.delivered} levererade`, 10, 330);
}
byId('btn-santa-back').addEventListener('click', () => { if (santa) { clearInterval(santa.timer); if (santa.stop) santa.stop(); } santa = null; showHub(); });

// ---------- Skidbacken ----------
// Uppifrån: åk nerför backen. ←/→ svänger, S bromsar. Åk mellan flaggorna i portarna, akta
// granarna, och i hoppen: ←/→ i luften snurrar (landa rakt!) och MELLANSLAG gör ett grab.
const SK_W = 600;
const SK_H = 560;
const SK_LEN = 7600;
let sk = null;
function showSki(message) {
  if (!game.acct) return;
  game.phase = 'ski';
  showScreen('ski');
  byId('ski-status').textContent = message || '';
  const box = byId('ski-body');
  box.replaceChildren(el('p', 'hint', `←/→ svänger, S bromsar. Åk mellan flaggorna (+20), akta granarna. I hoppen: ←/→ snurrar (+60 per varv, landa rakt!) och MELLANSLAG gör ett grab. Snabb åktid ger bonus. ${gameBest('ski') ? `Rekord: ${gameBest('ski')}.` : ''}`));
  const cv = el('canvas', 'mini-canvas');
  cv.width = SK_W;
  cv.height = SK_H;
  box.append(cv);
  const gates = [];
  const trees = [];
  const ramps = [];
  let gx = 300;
  for (let y = 600, i = 0; y < SK_LEN - 300; y += 360, i++) {
    gx = clamp(gx + (Math.random() - 0.5) * 260, 140, SK_W - 140);
    gates.push({ x: gx, y, w: 130 - Math.min(40, i * 2), red: i % 2 === 0 });
    if (i % 3 === 2) ramps.push({ x: gx + (Math.random() - 0.5) * 60, y: y + 180 });
  }
  for (let y = 400; y < SK_LEN; y += 70) {
    for (let k = 0; k < 2; k++) {
      const x = 20 + Math.random() * (SK_W - 40);
      const g = gates.find((q) => Math.abs(q.y - y) < 260);
      const lane = g ? g.x : 300;
      if (Math.abs(x - lane) < 120) continue;
      if (ramps.some((r) => Math.abs(r.y - y) < 120 && Math.abs(r.x - x) < 90)) continue;
      trees.push({ x, y, rock: Math.random() < 0.15 });
    }
  }
  if (sk) sk.stop();
  sk = { c: cv.getContext('2d'), def: myDef(robotById[game.selectedId]), x: 300, y: 0, speed: 0, ang: 0, air: 0, airMax: 0, spin: 0, grab: 0, crash: 0, gates, trees, ramps, score: 0, gatesOk: 0, t: 0, fx: [], tracks: [], over: false };
  sk.stop = canvasLoop('ski', stepSki, drawSki);
}
function stepSki(dt) {
  const s = sk;
  for (const f of s.fx) f.t -= dt;
  s.fx = s.fx.filter((f) => f.t > 0);
  if (s.over) return;
  s.t += dt;
  const steer = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const prevY = s.y;
  if (s.crash > 0) { s.crash -= dt; s.speed = 0; return; }
  if (s.air > 0) {
    s.air -= dt;
    s.spin += steer * 8 * dt;
    if (keys.Space || keys.KeyJ) s.grab += dt;
    if (s.air <= 0) {
      const off = Math.abs(Math.atan2(Math.sin(s.spin), Math.cos(s.spin)));
      const turns = Math.round(Math.abs(s.spin) / (Math.PI * 2));
      if (off > 0.7) { s.crash = 1.2; s.score = Math.max(0, s.score - 30); s.fx.push({ x: s.x, y: 150, s: '💥 KRASCH! Landa rakt!', t: 1.2, c: '#ff5a5a' }); Sound.hit && Sound.hit(); }
      else {
        const pts = turns * 60 + Math.min(40, Math.round(s.grab * 40));
        if (pts) { s.score += pts; s.fx.push({ x: s.x, y: 150, s: `${turns ? `${turns * 360}°` : ''}${s.grab > 0.2 ? ' GRAB' : ''}! +${pts}`, t: 1.2, c: '#ffd93d' }); Sound.coin && Sound.coin(); }
      }
      s.spin = 0;
      s.grab = 0;
    }
  } else {
    s.ang = clamp(s.ang + steer * 2.4 * dt, -1.25, 1.25);
    if (!steer) s.ang *= 1 - dt * 0.6;
    const brake = keys.KeyS || keys.ArrowDown;
    s.speed += (420 * Math.cos(s.ang) - s.speed * 0.55 - (brake ? 500 : 0)) * dt;
    s.speed = clamp(s.speed, 0, 560);
    if (Math.random() < 0.6) s.tracks.push({ x: s.x, y: s.y });
    if (s.tracks.length > 400) s.tracks.shift();
  }
  s.x = clamp(s.x + Math.sin(s.ang) * s.speed * dt, 16, SK_W - 16);
  s.y += Math.cos(s.ang) * s.speed * dt + (s.air > 0 ? s.speed * 0.15 * dt : 0);
  for (const gt of s.gates) {
    if (gt.done || !(prevY < gt.y && s.y >= gt.y)) continue;
    gt.done = true;
    if (Math.abs(s.x - gt.x) < gt.w / 2) { s.gatesOk += 1; s.score += 20; s.fx.push({ x: gt.x, y: 170, s: 'PORT! +20', t: 0.8, c: '#7dff8a' }); }
    else { s.score = Math.max(0, s.score - 10); s.fx.push({ x: gt.x, y: 170, s: 'Missad port −10', t: 0.9, c: '#ff8a8a' }); }
  }
  for (const r of s.ramps) {
    if (r.done || s.air > 0 || !(prevY < r.y && s.y >= r.y) || Math.abs(s.x - r.x) > 44) continue;
    r.done = true;
    s.air = s.airMax = 0.55 + s.speed / 900;
    s.fx.push({ x: s.x, y: 130, s: 'HOPP!', t: 0.7, c: '#3ee8ff' });
  }
  if (s.air <= 0) {
    for (const tr of s.trees) {
      if (Math.abs(tr.y - s.y) < 18 && Math.abs(tr.x - s.x) < 18) {
        s.crash = 1;
        s.score = Math.max(0, s.score - 20);
        s.fx.push({ x: s.x, y: 150, s: tr.rock ? '🪨 AJ!' : '🌲 PANG!', t: 1, c: '#ff5a5a' });
        Sound.hit && Sound.hit();
        s.y += 30;
        break;
      }
    }
  }
  if (s.y >= SK_LEN) {
    s.over = true;
    const bonus = Math.max(0, Math.round((75 - s.t) * 10));
    s.score += bonus;
    reportScore('ski', s.score, 'ski-status', `⛷ I mål på ${s.t.toFixed(1)} s (tidsbonus +${bonus}) —`);
    byId('ski-body').append(worldButton('🔁 Åk igen', () => showSki()));
  }
}
function drawSki() {
  const s = sk;
  const c = s.c;
  const view = (y) => y - s.y + 170;
  c.fillStyle = '#f4f8ff';
  c.fillRect(0, 0, SK_W, SK_H);
  c.fillStyle = 'rgba(160,190,230,0.25)';
  for (let k = 0; k < 12; k++) { const y = ((k * 97 - s.y * 0.5) % SK_H + SK_H) % SK_H; c.fillRect(0, y, SK_W, 2); }
  c.fillStyle = 'rgba(120,150,200,0.35)';
  for (const t of s.tracks) { const y = view(t.y); if (y > -10 && y < SK_H) c.fillRect(t.x - 5, y, 3, 3), c.fillRect(t.x + 3, y, 3, 3); }
  for (const r of s.ramps) {
    const y = view(r.y);
    if (y < -60 || y > SK_H + 60) continue;
    c.fillStyle = '#9ad8ff'; c.fillRect(r.x - 40, y - 30, 80, 30);
    c.fillStyle = '#5aa8e8'; c.fillRect(r.x - 40, y - 6, 80, 6);
    c.fillStyle = '#fff'; c.font = 'bold 16px system-ui'; c.textAlign = 'center'; c.fillText('▲ HOPP', r.x, y - 10);
  }
  for (const gt of s.gates) {
    const y = view(gt.y);
    if (y < -40 || y > SK_H + 40) continue;
    const col = gt.red ? '#e8333a' : '#3a6aff';
    for (const px of [gt.x - gt.w / 2, gt.x + gt.w / 2]) {
      c.fillStyle = '#333'; c.fillRect(px - 2, y - 30, 4, 32);
      c.fillStyle = col; c.beginPath(); c.moveTo(px, y - 30); c.lineTo(px + (px < gt.x ? 18 : -18), y - 22); c.lineTo(px, y - 14); c.fill();
    }
    if (gt.done) { c.fillStyle = 'rgba(0,0,0,0.15)'; c.fillRect(gt.x - gt.w / 2, y - 1, gt.w, 2); }
  }
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const tr of s.trees) {
    const y = view(tr.y);
    if (y < -40 || y > SK_H + 40) continue;
    c.font = tr.rock ? '26px sans-serif' : '34px sans-serif';
    c.fillText(tr.rock ? '🪨' : '🌲', tr.x, y - 8);
  }
  const fy = view(SK_LEN);
  if (fy < SK_H) { for (let x = 0; x < SK_W; x += 20) { c.fillStyle = (x / 20) % 2 ? '#111' : '#fff'; c.fillRect(x, fy, 20, 10); c.fillStyle = (x / 20) % 2 ? '#fff' : '#111'; c.fillRect(x, fy + 10, 20, 10); } c.fillStyle = '#e8333a'; c.font = 'bold 26px system-ui'; c.fillText('🏁 MÅL', SK_W / 2, fy - 24); }
  // Åkaren (större i luften).
  const lift = s.air > 0 ? Math.sin((1 - s.air / s.airMax) * Math.PI) : 0;
  c.fillStyle = 'rgba(0,0,0,0.2)'; c.beginPath(); c.ellipse(s.x + lift * 14, 172 + lift * 16, 14, 7, 0, 0, Math.PI * 2); c.fill();
  c.save();
  c.translate(s.x, 170 - lift * 10);
  c.scale(1 + lift * 0.4, 1 + lift * 0.4);
  c.rotate(-s.ang + s.spin);
  if (s.crash > 0) c.rotate(s.crash * 6);
  c.strokeStyle = '#ff9a1a'; c.lineWidth = 4;
  c.beginPath(); c.moveTo(-8, -18); c.lineTo(-8, 18); c.moveTo(8, -18); c.lineTo(8, 18); c.stroke();
  c.fillStyle = s.def.color; c.beginPath(); c.arc(0, 0, 11, 0, Math.PI * 2); c.fill();
  c.fillStyle = s.def.eye; c.fillRect(-6, 3, 12, 4);
  if (s.grab > 0 && s.air > 0) { c.fillStyle = s.def.accent; c.beginPath(); c.arc(-9, 10, 4, 0, Math.PI * 2); c.fill(); }
  c.restore();
  c.textBaseline = 'alphabetic';
  for (const f of s.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = f.c; c.font = 'bold 22px system-ui, sans-serif'; c.fillText(f.s, clamp(f.x, 110, SK_W - 110), f.y - (1.2 - f.t) * 30); }
  c.globalAlpha = 1;
  hudText(c, `⭐ ${s.score}   ⏱ ${s.t.toFixed(1)} s   🚩 ${s.gatesOk}`, 10, 330);
  c.fillStyle = 'rgba(10,14,26,0.6)'; c.fillRect(SK_W - 20, 60, 8, 420);
  c.fillStyle = '#3ee8ff'; c.fillRect(SK_W - 20, 60 + 420 * Math.min(1, s.y / SK_LEN) - 4, 8, 8);
}
byId('btn-ski-back').addEventListener('click', () => { if (sk) sk.stop(); sk = null; showHub(); });

// ---------- Flyktrummet ----------
let esc = null;
function showEscape(message) {
  if (!game.acct) return;
  game.phase = 'escape';
  showScreen('escape');
  byId('escape-status').textContent = message || '';
  clearInterval(esc && esc.timer);
  const room = Shared.escapeRoomFor(todayStr());
  const box = byId('escape-body');
  box.replaceChildren();
  const done = game.acct.escape && game.acct.escape.done;
  box.append(el('p', 'map-clue', `🧩 Veckans rum: ${room.theme.name}`));
  box.append(el('p', 'hint', `Du blir inlåst! Klicka på sakerna i rummet för att undersöka dem, hitta ledtrådar och ta dig ut. ${done ? `Du har redan klarat veckans rum (bästa tid ${game.acct.escape.best} s) — försök slå din tid!` : `Första gången du tar dig ut den här veckan får du ${Shared.ESCAPE_COINS} mynt och en låda.`} Nytt rum varje måndag.`));
  box.append(worldButton('🚪 Gå in i rummet', () => startEscape(room)));
}
function startEscape(room) {
  esc = { room, t0: Date.now(), penalty: 0, small: false, note: false, big: false, log: [], codeOpen: false, over: false };
  esc.timer = setInterval(() => {
    if (game.phase !== 'escape' || !esc || esc.over) { clearInterval(esc && esc.timer); return; }
    const tl = byId('escape-time');
    if (tl) tl.textContent = `⏱ ${escSecs()} s`;
  }, 500);
  escSay(`Dörren slår igen bakom dig ... klick! Du är inlåst i ${room.theme.name.toLowerCase()}.`);
}
const escSecs = () => Math.round((Date.now() - esc.t0) / 1000) + esc.penalty;
function escSay(text) {
  esc.log.unshift(text);
  esc.log = esc.log.slice(0, 5);
  renderEscape();
}
function renderEscape() {
  const { room } = esc;
  const th = room.theme;
  const box = byId('escape-body');
  box.replaceChildren();
  const top = el('div', 'escape-top');
  top.append(el('span', 'xmas-count', `⏱ ${escSecs()} s`), el('span', 'escape-inv', `Ryggsäck: ${esc.small ? '🔑' : ''}${esc.note ? '📜' : ''}${esc.big ? '🗝' : ''}${!esc.small && !esc.note && !esc.big ? 'tom' : ''}`));
  top.firstChild.id = 'escape-time';
  box.append(top);
  const scene = el('div', 'escape-room');
  scene.style.background = th.bg;
  const obj = (icon, name, fn, cls = '') => {
    const b = el('button', `escape-obj ${cls}`);
    b.type = 'button';
    b.append(el('span', 'escape-icon', icon), el('span', 'escape-name', name));
    b.addEventListener('click', () => { if (!esc.over) fn(); });
    scene.append(b);
  };
  obj(th.count[0], th.count[1], () => escSay(`${th.count[1]}: du räknar till ${room.digits.count} ${th.count[2]}.`));
  obj(th.time[0], th.time[1], () => escSay(`${th.time[1]} visar siffran ${room.digits.time}.`));
  obj(th.look[0], th.look[1], () => escSay(`Du tittar ut genom ${th.look[1].toLowerCase()} och ser ${room.digits.look} ${th.look[2]}.`));
  const decoys = ['Här finns bara damm.', 'Inget här ... men det luktar konstigt.', 'Tomt! Bara en gammal strumpa.', 'Du hittar en smula. Mums?'];
  th.hides.forEach(([icon, name], i) => obj(icon, name, () => {
    if (i === room.keyIn && !esc.small) { esc.small = true; Sound.coin && Sound.coin(); escSay(`🔑 ${name}: du hittade en liten nyckel!`); }
    else escSay(`${name}: ${decoys[i]}`);
  }));
  const label = { count: `antalet ${th.count[2]} (${th.count[1].toLowerCase()})`, time: `siffran på ${th.time[1].toLowerCase()}`, look: `hur många ${th.look[2]} du ser genom ${th.look[1].toLowerCase()}` };
  obj(th.drawer[0], th.drawer[1], () => {
    if (!esc.small) { escSay(`${th.drawer[1]} är låst. Det behövs en liten nyckel.`); return; }
    if (!esc.note) { esc.note = true; Sound.quest && Sound.quest(); }
    escSay(`📜 Lappen: "Koden har tre siffror. Först ${label[room.order[0]]}, sedan ${label[room.order[1]]}, sist ${label[room.order[2]]}."`);
  }, esc.small ? 'unlocked' : '');
  obj(th.chest[0], th.chest[1], () => {
    if (esc.big) { escSay(`${th.chest[1]} är redan öppen och tom.`); return; }
    esc.codeOpen = true;
    renderEscape();
  });
  obj(th.door[0], th.door[1], () => {
    if (!esc.big) { escSay(`${th.door[1]} är låst med ett stort lås. Det behövs en stor nyckel.`); return; }
    finishEscape();
  }, 'door');
  box.append(scene);
  if (esc.codeOpen && !esc.big) {
    const lock = el('div', 'escape-lock');
    const input = el('input', 'code-input');
    input.maxLength = 3;
    input.inputMode = 'numeric';
    input.placeholder = '???';
    const tryCode = () => {
      if (input.value === room.code) { esc.big = true; esc.codeOpen = false; Sound.fanfare && Sound.fanfare(false); escSay(`🗝 Klick! ${th.chest[1]} öppnas — där ligger en stor nyckel!`); }
      else { esc.penalty += 10; Sound.hit && Sound.hit(); escSay('❌ Fel kod! Klonk. (+10 s)'); esc.codeOpen = true; renderEscape(); }
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') tryCode(); });
    lock.append(el('span', 'escape-name', `🔢 ${th.chest[1]} har ett kodlås:`), input, worldButton('Öppna', tryCode), worldButton('Stäng', () => { esc.codeOpen = false; renderEscape(); }, { secondary: true }));
    box.append(lock);
    setTimeout(() => input.focus(), 0);
  }
  const log = el('div', 'escape-log');
  esc.log.forEach((t, i) => log.append(el('p', i ? 'old' : '', t)));
  box.append(log);
  box.append(worldButton('💡 Tips (+30 s)', () => {
    esc.penalty += 30;
    escSay(!esc.small ? `💡 Tips: den lilla nyckeln är gömd i något av sakerna — kolla ${th.hides.map((h) => h[1].toLowerCase()).join(', ')}.` : !esc.note ? `💡 Tips: använd den lilla nyckeln på ${th.drawer[1].toLowerCase()}.` : !esc.big ? '💡 Tips: titta på de tre sakerna lappen pratar om, skriv siffrorna i rätt ordning i kodlåset.' : `💡 Tips: gå till ${th.door[1].toLowerCase()} med den stora nyckeln!`);
  }, { secondary: true }));
}
async function finishEscape() {
  esc.over = true;
  clearInterval(esc.timer);
  const secs = escSecs();
  Sound.fanfare && Sound.fanfare(true);
  try {
    const r = await net.escapeFinish(secs);
    applyAcct(r.acct);
    celebrate('🧩 DU TOG DIG UT!', `${secs} sekunder${r.r.first ? ` · +${r.r.coins} mynt och en låda` : r.r.best ? ' · nytt rekord!' : ''}`, true);
    showEscape(`🚪 Fri! Du tog dig ut på ${secs} s.${r.r.best ? ' 🎉 Bästa tiden!' : ''}`);
  } catch (e) { showEscape(e.message); }
}
byId('btn-escape-back').addEventListener('click', () => { if (esc) clearInterval(esc.timer); esc = null; showHub(); });

// ---------- Ninjaskolan ----------
// Plattformsbanor (Shared.ninjaCourse). A/D eller ←/→ springer, W/↑/MELLANSLAG hoppar — ett
// extra hopp i luften. Mot en vägg: håll mot den och hoppa för att klättra, eller hoppa ifrån. Spikar och gropar skickar
// tillbaka till senaste flaggan.
const NJ_W = 900;
const NJ_H = 500;
const NJ_PW = 26;
const NJ_PH = 40;
let nj = null;
function showNinja(message) {
  if (!game.acct) return;
  game.phase = 'ninja';
  showScreen('ninja');
  byId('ninja-status').textContent = message || '';
  if (nj) nj.stop();
  nj = null;
  const box = byId('ninja-body');
  box.replaceChildren();
  const have = game.acct.ninja || 0;
  box.append(el('p', 'hint', 'Välkommen till Ninjaskolan! Klara banorna en efter en och ta alla fem bälten. A/D springer, W eller MELLANSLAG hoppar — du kan hoppa en gång till i luften. Klättra uppför väggar: håll mot väggen och tryck hopp om och om igen! Svart bälte ger Ninjamästaren.'));
  const grid = el('div', 'portal-grid');
  Shared.NINJA_BELTS.forEach((b, i) => {
    const card = el('button', 'portal-card ninja-card');
    card.type = 'button';
    card.style.background = `linear-gradient(135deg, #2a1a10, ${b.color === '#1a1a22' ? '#444' : b.color})`;
    const best = (game.acct.ninjaBest || {})[i];
    card.append(el('div', 'portal-icon', i < have ? '🥋' : i === have ? '🥷' : '🔒'), el('div', 'portal-name', b.name), el('div', 'portal-desc', i < have ? `Klar!${best ? ` Bästa tid ${best} s` : ''}` : i === have ? `Ta bältet! +${b.coins} 🪙${b.robot ? ' + Ninjamästaren' : ''}` : 'Ta de lättare bältena först'));
    card.disabled = i > have;
    card.addEventListener('click', () => startNinja(i));
    grid.append(card);
  });
  box.append(grid);
}
function startNinja(belt) {
  const box = byId('ninja-body');
  box.replaceChildren();
  const cv = el('canvas', 'mini-canvas');
  cv.width = NJ_W;
  cv.height = NJ_H;
  box.append(cv);
  const course = Shared.ninjaCourse(belt);
  nj = { c: cv.getContext('2d'), belt, course, def: myDef(robotById[game.selectedId]), x: 60, y: Shared.NINJA_GROUND - NJ_PH, vx: 0, vy: 0, ground: false, coyote: 0, airJumps: 1, wall: 0, wallLock: 0, held: true, facing: 1, cp: { x: 60 }, cpHit: 0, t: 0, fx: [], falls: 0, over: false, cam: 0, scarf: [] };
  nj.stop = canvasLoop('ninja', stepNinja, drawNinja);
}
function njHits(x, y, list) { return list.some((s) => x < s.x + s.w && x + NJ_PW > s.x && y < s.y + s.h && y + NJ_PH > s.y); }
function njRespawn(text) {
  nj.x = nj.cp.x;
  nj.y = Shared.NINJA_GROUND - NJ_PH - 2;
  nj.vx = 0;
  nj.vy = 0;
  nj.falls += 1;
  nj.fx.push({ x: nj.x + 13, y: nj.y - 20, s: text, t: 1, c: '#ff8a8a' });
  Sound.hit && Sound.hit();
}
function stepNinja(dt) {
  const n = nj;
  const { solids, spikes, checkpoints, goal } = n.course;
  for (const f of n.fx) f.t -= dt;
  n.fx = n.fx.filter((f) => f.t > 0);
  if (n.over) return;
  n.t += dt;
  const ax = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const jump = keys.KeyW || keys.ArrowUp || keys.Space || keys.KeyJ;
  const jumpPressed = jump && !n.held;
  n.held = jump;
  if (ax) n.facing = ax;
  n.wallLock = Math.max(0, n.wallLock - dt);
  if (!n.wallLock) n.vx += (ax * Shared.NINJA_SPEED - n.vx) * Math.min(1, dt * (n.ground ? 14 : 7));
  // Hopp: från marken, väggsprång eller ett extra hopp i luften.
  if (jumpPressed) {
    if (n.ground || n.coyote > 0) { n.vy = -640; n.coyote = 0; }
    else if (n.wall && ax === n.wall) { n.vy = -520; n.airJumps = 1; n.fx.push({ x: n.x + 13 + n.wall * 14, y: n.y + 20, s: '✋', t: 0.35, c: '#fff' }); } // klättrar uppför väggen
    else if (n.wall) { n.vy = -600; n.vx = -n.wall * 360; n.wallLock = 0.25; n.facing = -n.wall; n.airJumps = 1; n.fx.push({ x: n.x + 13, y: n.y, s: '💨', t: 0.4, c: '#fff' }); }
    else if (n.airJumps > 0) { n.vy = -580; n.airJumps -= 1; n.fx.push({ x: n.x + 13, y: n.y + NJ_PH, s: '✦', t: 0.4, c: '#fff' }); }
    Sound.dash && Sound.dash();
  }
  n.vy += 1600 * dt;
  if (n.wall && ax === n.wall && n.vy > 130) n.vy = 130; // glider nerför väggen när man håller i den
  n.vy = Math.min(n.vy, 1100);
  // Rör sig i x, sedan i y, och stannar mot block.
  let nx = n.x + n.vx * dt;
  if (njHits(nx, n.y, solids)) { const s = solids.find((b) => nx < b.x + b.w && nx + NJ_PW > b.x && n.y < b.y + b.h && n.y + NJ_PH > b.y); nx = n.vx > 0 ? s.x - NJ_PW - 0.01 : s.x + s.w + 0.01; n.vx = 0; }
  n.x = Math.max(0, nx);
  let ny = n.y + n.vy * dt;
  n.ground = false;
  if (njHits(n.x, ny, solids)) {
    const s = solids.find((b) => n.x < b.x + b.w && n.x + NJ_PW > b.x && ny < b.y + b.h && ny + NJ_PH > b.y);
    if (n.vy > 0) { ny = s.y - NJ_PH - 0.01; n.ground = true; n.airJumps = 1; } else ny = s.y + s.h + 0.01;
    n.vy = 0;
  }
  n.y = ny;
  n.coyote = n.ground ? 0.1 : Math.max(0, n.coyote - dt);
  n.wall = !n.ground ? (njHits(n.x + 2, n.y, solids) ? 1 : njHits(n.x - 2, n.y, solids) ? -1 : 0) : 0;
  if (njHits(n.x, n.y, spikes)) njRespawn('AJ! Spikar!');
  else if (n.y > NJ_H + 80) njRespawn('Plums!');
  for (const cp of checkpoints) if (n.x > cp.x && n.cp.x < cp.x) { n.cp = { x: cp.x }; n.cpHit = 1; n.fx.push({ x: cp.x, y: cp.y - 90, s: '🚩 Flagga!', t: 1, c: '#7dff8a' }); Sound.coin && Sound.coin(); }
  n.scarf.unshift({ x: n.x + 13 - n.facing * 6, y: n.y + 10 });
  n.scarf = n.scarf.slice(0, 8);
  n.cam += (clamp(n.x - 320, 0, n.course.length - NJ_W) - n.cam) * Math.min(1, dt * 8);
  if (n.x > goal.x) {
    n.over = true;
    const secs = Math.round(n.t * 10) / 10;
    Sound.fanfare && Sound.fanfare(true);
    net.ninjaFinish(n.belt, secs).then((r) => {
      applyAcct(r.acct);
      const b = Shared.NINJA_BELTS[n.belt];
      if (r.r.newBelt) {
        if (r.r.robot) rewardItem('NINJAMÄSTAREN ÄR DIN!', robotById[r.r.robot], { isNew: true, n: invCount(r.r.robot) });
        else celebrate(`🥋 ${b.name.toUpperCase()}!`, `Du klarade banan på ${secs} s! +${r.r.coins} mynt`, true);
      }
      byId('ninja-status').textContent = `🥷 I mål på ${secs} s!${r.r.newBelt ? ` Du tog ${b.name.toLowerCase()}!` : r.r.best ? ' Nytt rekord!' : ''}`;
    }).catch((e) => { byId('ninja-status').textContent = e.message; });
    byId('ninja-body').append(worldButton('🥋 Till bältena', () => showNinja()), worldButton('🔁 Samma bana igen', () => startNinja(n.belt), { secondary: true }));
  }
}
function drawNinja() {
  const n = nj;
  const c = n.c;
  const { solids, spikes, checkpoints, goal } = n.course;
  const g = c.createLinearGradient(0, 0, 0, NJ_H);
  g.addColorStop(0, '#2a1440');
  g.addColorStop(0.55, '#d8583a');
  g.addColorStop(1, '#f8b060');
  c.fillStyle = g;
  c.fillRect(0, 0, NJ_W, NJ_H);
  c.fillStyle = 'rgba(255,240,200,0.85)';
  c.beginPath(); c.arc(700, 140, 50, 0, Math.PI * 2); c.fill();
  // Berg och pagoder långt bort (rör sig långsamt).
  c.fillStyle = '#3a1a3a';
  const off = n.cam * 0.2;
  for (let k = -1; k < 8; k++) {
    const x = k * 260 - (off % 260);
    c.beginPath(); c.moveTo(x, NJ_H); c.lineTo(x + 130, 250 + ((k + Math.floor(off / 260)) % 3) * 30); c.lineTo(x + 260, NJ_H); c.fill();
  }
  c.save();
  c.translate(-n.cam, 0);
  for (const s of solids) {
    if (s.x > n.cam + NJ_W || s.x + s.w < n.cam) continue;
    c.fillStyle = '#4a2e1a'; c.fillRect(s.x, s.y, s.w, s.h);
    c.fillStyle = '#7a4a2a'; c.fillRect(s.x, s.y, s.w, 10);
    c.fillStyle = 'rgba(0,0,0,0.18)';
    for (let yy = s.y + 30; yy < Math.min(s.y + s.h, NJ_H); yy += 30) c.fillRect(s.x, yy, s.w, 2);
  }
  c.fillStyle = '#d8d8e0';
  for (const sp of spikes) for (let x = sp.x; x < sp.x + sp.w; x += 14) { c.beginPath(); c.moveTo(x, sp.y + sp.h); c.lineTo(x + 7, sp.y); c.lineTo(x + 14, sp.y + sp.h); c.fill(); }
  for (const cp of checkpoints) {
    const on = n.cp.x >= cp.x;
    c.fillStyle = '#333'; c.fillRect(cp.x, cp.y - 80, 4, 80);
    c.fillStyle = on ? '#7dff8a' : '#e8333a'; c.beginPath(); c.moveTo(cp.x + 4, cp.y - 80); c.lineTo(cp.x + 34, cp.y - 70); c.lineTo(cp.x + 4, cp.y - 60); c.fill();
  }
  // Målet: en röd port.
  c.fillStyle = '#c8202a';
  c.fillRect(goal.x - 10, goal.y - 130, 12, 130); c.fillRect(goal.x + 80, goal.y - 130, 12, 130);
  c.fillRect(goal.x - 26, goal.y - 140, 134, 14); c.fillRect(goal.x - 10, goal.y - 110, 102, 8);
  // Halsduken och ninjan.
  const belt = Shared.NINJA_BELTS[n.belt];
  c.strokeStyle = '#d81b3a'; c.lineWidth = 5; c.beginPath();
  n.scarf.forEach((p, i) => (i ? c.lineTo(p.x - i * n.facing * 2, p.y + i) : c.moveTo(p.x, p.y)));
  c.stroke();
  c.fillStyle = n.def.color; c.fillRect(n.x, n.y + 12, NJ_PW, NJ_PH - 12);
  c.fillStyle = '#1a1a22'; c.fillRect(n.x + 2, n.y, NJ_PW - 4, 16);
  c.fillStyle = n.def.eye; c.fillRect(n.x + (n.facing > 0 ? 12 : 4), n.y + 6, 10, 4);
  c.fillStyle = belt.color; c.fillRect(n.x, n.y + 26, NJ_PW, 5);
  c.restore();
  c.textAlign = 'center';
  for (const f of n.fx) { c.globalAlpha = Math.min(1, f.t * 2); c.fillStyle = f.c; c.font = 'bold 20px system-ui, sans-serif'; c.fillText(f.s, f.x - n.cam, f.y - (1 - f.t) * 30); }
  c.globalAlpha = 1;
  hudText(c, `🥋 ${belt.name}   ⏱ ${n.t.toFixed(1)} s   🔄 ${n.falls}`, 10, 360);
  c.fillStyle = 'rgba(10,14,26,0.6)'; c.fillRect(NJ_W - 220, 18, 200, 8);
  c.fillStyle = belt.color === '#1a1a22' ? '#fff' : belt.color; c.fillRect(NJ_W - 220, 18, 200 * Math.min(1, n.x / goal.x), 8);
}
byId('btn-ninja-back').addEventListener('click', () => { if (nj) nj.stop(); nj = null; showHub(); });

// ---------- Fusionslabbet ----------
// Välj två robotar (minst två av varje) och smält ihop dem. Recepten hittar man genom att testa.
let fusionPick = { a: null, b: null };
function showFusion(message) {
  if (!game.acct) return;
  game.phase = 'fusion';
  showScreen('fusion');
  byId('fusion-status').textContent = message || '';
  const box = byId('fusion-body');
  box.replaceChildren(el('p', 'hint', `Lägg två robotar i fusionsmaskinen så smälter de ihop till en helt ny robot! Bara vissa kombinationer fungerar — testa dig fram. Du behöver minst två av varje robot (en blir alltid kvar), och det kostar ${Shared.FUSION_COST} 🪙.`));
  const owned = ROBOTS.filter((r) => !r.monster && r.id !== 'bygge' && invCount(r.id) >= 2).sort((x, y) => x.name.localeCompare(y.name, 'sv'));
  if (fusionPick.a && invCount(fusionPick.a) < 2) fusionPick.a = null;
  if (fusionPick.b && invCount(fusionPick.b) < 2) fusionPick.b = null;
  const machine = el('div', 'fusion-machine');
  const slot = (key) => {
    const s = el('div', 'fusion-slot');
    const sel = el('select', 'fusion-select');
    sel.append(new Option('— välj robot —', ''));
    for (const r of owned) sel.append(new Option(`${r.name} (${r.types.map((t) => Shared.TYPES[t].label).join('/')}) ×${invCount(r.id)}`, r.id, false, fusionPick[key] === r.id));
    sel.addEventListener('change', () => { fusionPick[key] = sel.value || null; showFusion(); });
    const def = fusionPick[key] && robotById[fusionPick[key]];
    s.append(def ? createCard(myDef(def), {}) : el('div', 'fusion-empty', '❔'), sel);
    return s;
  };
  machine.append(slot('a'), el('div', 'fusion-plus', '⚛️'), slot('b'));
  box.append(machine);
  if (owned.length < 2) box.append(el('p', 'hint', 'Du har inga dubbletter att smälta än — öppna fler lådor!'));
  const ready = fusionPick.a && fusionPick.b && fusionPick.a !== fusionPick.b;
  box.append(worldButton(`⚛️ Smält ihop! (${Shared.FUSION_COST} 🪙)`, async () => {
    machine.classList.add('fusing');
    Sound.special && Sound.special('burst', 'psykisk');
    let r;
    try { r = await net.fuseRobots(fusionPick.a, fusionPick.b); } catch (e) { machine.classList.remove('fusing'); showFusion(e.message); return; }
    applyAcct(r.acct);
    setTimeout(() => {
      const def = robotById[r.r.robot];
      rewardItem(r.r.isNew ? `NYTT RECEPT! ${def.name.toUpperCase()}!` : `${def.name.toUpperCase()}!`, def, { isNew: invCount(def.id) === 1, n: invCount(def.id) });
      fusionPick = { a: null, b: null };
      showFusion(`⚛️ Fusionen lyckades — du fick ${def.name}!`);
    }, 900);
  }, { disabled: !ready || game.acct.coins < Shared.FUSION_COST }));
  // Receptboken: hittade recept visas, de andra bara som en ledtråd.
  box.append(el('p', 'quests-title', `📕 Receptboken (${(game.acct.fusions || []).length}/${Shared.FUSIONS.length})`));
  for (const f of Shared.FUSIONS) {
    const found = (game.acct.fusions || []).includes(f.id);
    const row = el('div', 'quest');
    const what = f.divine ? 'Gudomlig + Gudomlig' : `${Shared.TYPES[f.a].label} + ${Shared.TYPES[f.b].label}`;
    row.append(el('span', 'qname', found ? `✅ ${what} = ${robotById[f.robot].name}` : `❓ ${f.hint}`), el('span', 'qprog', found ? RARITY[robotById[f.robot].rarity].label : '???'));
    box.append(row);
  }
}
byId('btn-fusion-back').addEventListener('click', () => showHub());

// ---------- Ligan ----------
function showLeague(message) {
  if (!game.acct) return;
  game.phase = 'league';
  showScreen('league');
  byId('league-status').textContent = message || '';
  const box = byId('league-body');
  box.replaceChildren();
  const lg = game.acct.league;
  const lw = game.acct.leagueWeek || { start: 0, div: 0, pending: null };
  box.append(el('p', 'hint', `Vinn matcher mot robotar i stan, i arenan, i tornet och mot kompisar så får du ligapoäng (+${Shared.LEAGUE_POINTS.win} per vinst, ${Shared.LEAGUE_POINTS.loss} per förlust). Varje vecka är en ligasäsong: när veckan är slut får du ett pris efter din division, och poängen sjunker lite — så spela varje vecka för att stanna kvar!`));
  if (lw.pending) {
    const L = Shared.LEAGUES[lw.pending.div];
    box.append(worldButton(`🎁 Hämta förra veckans ligapris (${L.emoji} ${L.name}): ${lw.pending.coins} 🪙${lw.pending.boxes ? ` + ${lw.pending.boxes} ${lw.pending.boxes === 1 ? 'låda' : 'lådor'}` : ''}${lw.pending.gold ? ' + guldlåda' : ''}`, async () => {
      try { const r = await net.leagueClaim(); applyAcct(r.acct); celebrate(`${r.r.emoji} LIGAPRIS!`, `${r.r.league}: ${r.r.coins} mynt${r.r.boxes ? ` och ${r.r.boxes} ${r.r.boxes === 1 ? 'låda' : 'lådor'}` : ''}`, true); showLeague(); } catch (e) { showLeague(e.message); }
    }));
  }
  const ladder = el('div', 'league-ladder');
  Shared.LEAGUES.slice().reverse().forEach((L) => {
    const i = Shared.LEAGUES.indexOf(L);
    const here = i === lw.div;
    const row = el('div', `league-step${here ? ' here' : ''}`);
    row.style.borderColor = L.color;
    const R = Shared.LEAGUE_WEEK_REWARDS[i];
    const move = here ? (lw.div > lw.start ? ' ⬆ upp den här veckan!' : lw.div < lw.start ? ' ⬇ ner den här veckan' : '') : '';
    row.append(el('span', 'league-name', `${L.emoji} ${L.name}${here ? ' ← DU' : ''}${move}`), el('span', 'league-min', `${L.min}+ p · veckopris ${R.coins} 🪙${R.boxes ? ` + ${R.boxes} 📦` : ''}${R.gold ? ' + 🟨' : ''}`));
    ladder.append(row);
  });
  box.append(ladder);
  if (lg) {
    const next = lg.next;
    box.append(el('p', 'xmas-count', `🎖 ${lg.lp} ligapoäng${next ? ` · ${next.min - lg.lp} kvar till ${next.emoji} ${next.name}` : ' · högsta divisionen!'}`));
    if (next) {
      const bar = el('div', 'league-bar');
      const cur = Shared.LEAGUES[lw.div] ? Shared.LEAGUES[lw.div].min : 0;
      const fill = el('div', 'league-fill');
      fill.style.width = `${Math.round(clamp((lg.lp - cur) / (next.min - cur), 0, 1) * 100)}%`;
      bar.append(fill);
      box.append(bar);
    }
  }
}
byId('btn-league-back').addEventListener('click', () => showHub());

// ---------- Kombo-attacker ----------
// Varje robot har en egen hemlig kombo: tre riktningar och sedan slag (tryckta inom 1,2 s).
// Man lär sig den när man vunnit en match med roboten (sparas i webbläsaren). Komboslaget
// rusar fram till motståndaren och slår ett superslag, högst en gång var 8:e sekund.
const COMBO_DIRS = ['→', '←', '↑', '↓'];
const COMBO_KEYS = { KeyD: '→', ArrowRight: '→', KeyA: '←', ArrowLeft: '←', KeyW: '↑', ArrowUp: '↑', KeyS: '↓', ArrowDown: '↓', Space: '👊', KeyJ: '👊' };
function comboFor(id) {
  let h = 0;
  for (const ch of `kombo-${id}`) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  const seq = [];
  for (let i = 0; i < 3; i++) { seq.push(COMBO_DIRS[h % 4]); h = Math.floor(h / 4) + i * 7; }
  if (seq[0] === seq[1] && seq[1] === seq[2]) seq[1] = COMBO_DIRS[(COMBO_DIRS.indexOf(seq[1]) + 1) % 4];
  return [...seq, '👊'];
}
const comboKnown = () => { try { return JSON.parse(localStorage.getItem('robotCombos') || '[]'); } catch (e) { return []; } };
function learnCombo(id) {
  const k = comboKnown();
  if (k.includes(id)) return false;
  k.push(id);
  try { localStorage.setItem('robotCombos', JSON.stringify(k)); } catch (e) { /* privat läge */ }
  return true;
}
let comboBuf = [];
function comboKey(code) {
  const t = COMBO_KEYS[code];
  const p = game.player;
  if (!t || game.phase !== 'fight' || !p || p.dead || game.online || game.mini) return;
  const now = performance.now();
  comboBuf.push({ t, at: now });
  comboBuf = comboBuf.filter((x) => now - x.at < 1200).slice(-4);
  const want = comboFor(game.playerComboId || '');
  if (comboBuf.length === 4 && comboBuf.every((x, i) => x.t === want[i])) {
    comboBuf = [];
    if ((game.comboCd || 0) > 0) { game.superBanner = { name: `💥 Kombon laddar (${Math.ceil(game.comboCd)} s)`, t: 0.8, mine: true }; return; }
    doCombo(p);
  }
}
function doCombo(p) {
  cheer(35);
  const foes = [game.ai, ...(game.foes || []).map((x) => x.f)].filter((f) => f && !f.dead);
  const o = foes.sort((a, b) => Math.hypot(a.x - p.x, (a.z || 0) - (p.z || 0)) - Math.hypot(b.x - p.x, (b.z || 0) - (p.z || 0)))[0];
  if (!o) return;
  game.comboCd = 8;
  const dir = Math.sign(o.x - p.x) || 1;
  sparks(p.x, p.y - p.h * 0.5, '#ffd93d', 18, p.z);
  p.x = clamp(o.x - dir * (o.w / 2 + p.w / 2 + 6), p.w / 2, AW() - p.w / 2);
  p.z = o.z || 0;
  p.facing = dir;
  const dmg = Math.round(14 + p.def.punch * 1.3);
  hurt(o, dmg, dir, 520, p);
  sparks(o.x, o.y - o.h * 0.6, '#ff5ad1', 34, o.z);
  game.shake = Math.max(game.shake, 0.6);
  game.slowMo = Math.max(game.slowMo || 0, 0.35);
  game.superBanner = { name: `💥 KOMBO! ${comboFor(game.playerComboId).join(' ')} — ${dmg} i skada!`, t: 1.6, mine: true };
  Sound.special && Sound.special('smash', p.def.types[0]);
}
window.addEventListener('keydown', (e) => { if (!e.repeat && !(e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))) comboKey(e.code); });

// ---------- Jättebossen ----------
// Titanen har tre faser: vid 2/3 och 1/3 liv kvar byter den bana och attack.
const TITAN_PHASES = [
  null,
  { arena: 'titan2', special: { type: 'firebreath', name: 'Titaneld', dmg: 24, desc: 'Sprutar eld över halva banan.' }, banner: '🔥 FAS 2 — TITANEN SÄTTER ELD PÅ MARKEN!' },
  { arena: 'titan3', special: { type: 'orbital', name: 'Titanblixt', dmg: 22, desc: 'Kallar ner blixtar från himlen.' }, banner: '⛈ FAS 3 — TITANEN KALLAR PÅ STORMEN!' },
];
function updateTitan() {
  const boss = game.ai;
  if (!game.titan || !boss || boss.hp <= 0) return;
  const want = boss.hp <= boss.maxHp / 3 ? 2 : boss.hp <= (boss.maxHp * 2) / 3 ? 1 : 0;
  if (want <= (game.titanPhase || 0)) return;
  game.titanPhase = want;
  const ph = TITAN_PHASES[want];
  game.arena = arenaById[ph.arena];
  showArenaLabel(game.arena);
  game.weather = game.arena.weather || null;
  game.thunderT = 1.5;
  game.mapEvent = null;
  game.gravityEvent = 1;
  game.mapEventT = 2;
  boss.def = { ...boss.def, special: ph.special };
  boss.energy = MAX_ENERGY;
  for (const f of [game.player, ...(game.allies || []).map((a) => a.f)]) {
    if (!f || f.dead) continue;
    f.kx = (Math.sign(f.x - boss.x) || 1) * 520;
    if (f.onGround) { f.vy = -380; f.onGround = false; }
  }
  game.shake = Math.max(game.shake, 0.9);
  game.slowMo = Math.max(game.slowMo || 0, 0.7);
  game.superBanner = { name: ph.banner, t: 2.6, mine: false };
  Sound.bossPhase();
}

// ---------- Klanflaggan ----------
// Klanen som vann förra veckans klankrig får sin flagga mitt i Robotstaden.
function warFlagStations() {
  const w = game.warWinner;
  return w ? [{ id: 'warflag', name: `Klanflaggan: ${w.name}`, emoji: '🚩', color: '#ffd93d', x: 3700, z: -120 }] : [];
}
function fetchWarWinner() {
  if (game.warFetched) return;
  game.warFetched = true;
  const api = worldApi();
  if (!api) return;
  api.clans().then((d) => { if (d && d.war && d.war.last) game.warWinner = d.war.last; }).catch(() => {});
}

// ---------- Stjärnor och mutationer ----------
// Gäller den egna roboten i matcher (se Shared.starsFor och Shared.MUTATIONS).
function robotStars(id) { return Shared.starsFor(((game.acct && game.acct.rw) || {})[id] || 0); }
function robotMutation(id) { const m = ((game.acct && game.acct.mut) || {})[id]; return m ? Shared.mutationById[m] : null; }
function growDef(def, id) {
  let d = def;
  const s = robotStars(id);
  if (s) {
    d = { ...d, hp: Math.round(d.hp * (1 + 0.03 * s)), punch: d.punch * (1 + 0.03 * s), name: `${d.name} ${'★'.repeat(s)}` };
    if (s >= 5) d = { ...d, accent: '#ffd93d', eye: '#fff6c0' }; // fem stjärnor: gyllene
  }
  if (hasSuperform(id)) {
    d = { ...d, name: `Super-${d.name}`, scale: d.scale * 1.12, hp: Math.round(d.hp * 1.15), punch: d.punch * 1.1, accent: '#ff5ad8', eye: '#ffffff',
      special: { ...d.special, name: `Super-${d.special.name}`, dmg: Math.round(d.special.dmg * 1.3) } };
  }
  const m = robotMutation(id);
  if (m) {
    d = { ...d, name: `${d.name} ${m.icon}` };
    if (m.id === 'arms') d = { ...d, punch: d.punch * 1.25 };
    if (m.id === 'rocket') d = { ...d, speed: Math.round(d.speed * 1.15) };
    if (m.id === 'armor') d = { ...d, hp: Math.round(d.hp * 1.2) };
    if (m.id === 'core') d = { ...d, special: { ...d.special, dmg: Math.round(d.special.dmg * 1.25) } };
    if (m.id === 'giant') d = { ...d, scale: d.scale * 1.2, hp: Math.round(d.hp * 1.15), punch: d.punch * 1.1, speed: Math.round(d.speed * 0.92) };
  }
  return d;
}
function growthText(id) {
  if (!game.acct || !invCount(id)) return '';
  const s = robotStars(id);
  const w = (game.acct.rw || {})[id] || 0;
  const next = Shared.STAR_WINS[s];
  const m = robotMutation(id);
  return `${s ? '★'.repeat(s) : '☆'}${next ? ` (${w}/${next} vinster)` : ' MAX'}${m ? ` · ${m.icon} ${m.name}` : ''}`;
}

// ---------- AI-tränaren ----------
// Fyra reglage som bestämmer hur roboten slåss på egen hand: när man tittar på den, och när en
// kompis raidar en.
const AI_STYLE_LABELS = {
  attack: ['🛡 Försiktig', '⚔ Anfaller hela tiden'],
  defend: ['😤 Struntar i att blockera', '🧱 Blockerar och hoppar undan'],
  special: ['👊 Mest slag', '✨ Specialattacker så fort det går'],
  range: ['🥊 Slåss på nära håll', '🎯 Håller avstånd och skjuter'],
};
function styleSkill(style) {
  const s = { ...Shared.AI_STYLE_DEFAULT, ...(style || {}) };
  return { think: [0.12, 0.26], attack: 0.35 + 0.6 * (s.attack / 100), dodge: 0.2 + 0.65 * (s.defend / 100), special: 0.15 + 0.75 * (s.special / 100), speed: 1.05, jitter: 0.03 };
}
function styleBrain(style) {
  const b = makeBrain(styleSkill(style));
  b.style = ((style && style.range) ?? 50) > 50 ? 'skytt' : 'fajter';
  return b;
}
function showAiCoach(message) {
  if (!game.acct) return;
  game.phase = 'aicoach';
  showScreen('aicoach');
  byId('aicoach-status').textContent = message || '';
  const box = byId('aicoach-body');
  box.replaceChildren(el('p', 'hint', 'Lär din robot hur den ska slåss när den slåss själv! Så slåss den när en kompis raidar dig — och du kan titta på när den slåss mot en motståndare.'));
  const style = { ...Shared.AI_STYLE_DEFAULT, ...(game.acct.aiStyle || {}) };
  for (const k of Shared.AI_STYLE_KEYS) {
    const row = el('div', 'ai-row');
    const input = el('input', 'ai-slider');
    input.type = 'range';
    input.min = 0;
    input.max = 100;
    input.value = style[k];
    input.addEventListener('input', () => { style[k] = Number(input.value); });
    row.append(el('span', 'ai-label', AI_STYLE_LABELS[k][0]), input, el('span', 'ai-label', AI_STYLE_LABELS[k][1]));
    box.append(row);
  }
  const save = async () => {
    try { const r = await net.setAiStyle(style); applyAcct(r.acct); return true; } catch (e) { showAiCoach(e.message); return false; }
  };
  box.append(worldButton('💾 Spara', async () => { if (await save()) showAiCoach('🧠 Sparat! Så här slåss din robot nu.'); }),
    worldButton(`▶ Titta när ${robotById[game.selectedId].name} slåss själv`, async () => { if (await save()) { game.wantAuto = true; showHub(); startMatch('normal'); } }, { secondary: true }));
}
byId('btn-aicoach-back').addEventListener('click', () => showHub());

// ---------- Söndagsfinalen ----------
const FINAL_NAMES = ['Blixten', 'Stålmamman', 'Robokungen', 'Turbo-Tim', 'Kugghjulet', 'Neonnina', 'Mekmaja', 'Skruvkalle'];
let finalNames = null;
async function loadFinalNames() {
  if (finalNames) return finalNames;
  finalNames = FINAL_NAMES;
  const api = worldApi();
  if (!api) return finalNames;
  try {
    const t = await api.tops();
    const names = ((t && t.league && t.league.top) || []).map((x) => x.name).filter((n) => n !== (game.acct && game.acct.name));
    if (names.length) finalNames = [...names, ...FINAL_NAMES].slice(0, 8);
  } catch (e) { /* utan server: påhittade finalister */ }
  return finalNames;
}
async function showFinal(message) {
  if (!game.acct) return;
  game.phase = 'final';
  showScreen('final');
  byId('final-status').textContent = message || '';
  const box = byId('final-body');
  box.replaceChildren(el('p', 'hint', 'Laddar ...'));
  const names = await loadFinalNames();
  if (game.phase !== 'final') return;
  box.replaceChildren();
  const sunday = Shared.isFinalDay(Date.now());
  const lg = game.acct.league;
  const ok = (game.acct.league ? game.acct.league.lp : 0) >= Shared.LEAGUES[Shared.FINAL_MIN_LEAGUE].min;
  box.append(el('p', 'hint', `Varje söndag möts ligans bästa i Söndagsfinalen: kvartsfinal, semifinal och final mot jättestarka robotar. Du måste vara i ${Shared.LEAGUES[Shared.FINAL_MIN_LEAGUE].emoji} ${Shared.LEAGUES[Shared.FINAL_MIN_LEAGUE].name} eller högre. Vinner du finalen får du ${Shared.FINAL_WIN_COINS} 🪙, en guldlåda, två lådor och en 🏆 pokal i ditt hem!`));
  box.append(el('p', 'xmas-count', `${lg ? `${lg.emoji} Du är i ${lg.name}` : ''} · 🏟 Söndagspokaler: ${game.acct.finalTrophies || 0}`));
  if (!sunday) { box.append(el('p', 'quests-title', '🔒 Finalen spelas på söndag. Klättra i ligan så länge!')); return; }
  if (!ok) { box.append(el('p', 'quests-title', `🔒 Du behöver nå ${Shared.LEAGUES[Shared.FINAL_MIN_LEAGUE].name} i ligan först.`)); return; }
  const f = game.acct.final && game.acct.final.week === Shared.weekOf(Date.now()) ? game.acct.final : null;
  const bracket = el('div', 'final-bracket');
  Shared.FINAL_ROUNDS.forEach((round, i) => {
    const opp = f ? robotById[f.field[i]] : null;
    const state = !f ? (i === 0 ? 'next' : 'wait') : f.won || f.round > i ? 'won' : f.out && f.round === i ? 'lost' : f.round === i ? 'next' : 'wait';
    const cell = el('div', `final-round ${state}`);
    cell.append(el('div', 'final-title', round), el('div', 'final-opp', opp ? `${names[(i * 3 + 1) % names.length]}s ${opp.name}` : `${names[(i * 3 + 1) % names.length]} väntar ...`), el('div', 'final-state', { won: '✅ Vunnen', lost: '❌ Utslagen', next: '⚔ Nästa match', wait: '🔒' }[state]));
    bracket.append(cell);
  });
  box.append(bracket);
  if (f && f.won) box.append(el('p', 'quests-title', '🏆 Du vann veckans Söndagsfinal! Grattis, mästare!'));
  else if (f && f.out) box.append(el('p', 'hint', 'Du åkte ut den här gången. Nästa söndag blir det en ny final!'));
  else box.append(worldButton(`⚔ Spela ${Shared.FINAL_ROUNDS[f ? f.round : 0].toLowerCase()}en`, () => startMatch('final')));
}
byId('btn-final-back').addEventListener('click', () => showHub());

// ---------- Världsbossen i staden ----------
// Under invasionen (Shared.bossInvasionAt) står veckans världsboss på Torget — dubbel skada!
const INVADER_X = 2300;
function syncInvader(hub) {
  const inv = Shared.bossInvasionAt(Date.now());
  if (!inv.open) { hub.invader = null; return; }
  const id = Shared.worldBossOf(Shared.weekOf(Date.now()));
  if (hub.invader && hub.invader.id === id) return;
  const def = robotById[id];
  if (!def) return;
  const f = new Fighter({ ...def, scale: def.scale * GIANT_SCALE }, INVADER_X, -1);
  f.z = -90;
  hub.invader = { id, f, invader: true };
}
function bossInvasionHint() {
  const inv = Shared.bossInvasionAt(Date.now());
  const min = (ms) => Math.max(1, Math.ceil(ms / 60000));
  return inv.open ? ` 🚨 VÄRLDSBOSSEN ÄR I STADEN i ${min(inv.endsInMs)} min till — DUBBEL SKADA!` : ` 🚨 Världsbossen invaderar staden om ${min(inv.startsInMs)} min.`;
}

// ---------- Typvapnen (Vapenkammaren) ----------
// Vapenmätaren laddas av skadan man gör; när den är full trycker man R (en gång per match).
const TW_CHARGE = 140;
function setupTypeWeapon() {
  const w = game.acct && !game.mini && !game.online && Shared.typeWeaponById[game.acct.twOn];
  game.tw = w ? { w, charge: 0, used: false } : null;
}
function useTypeWeapon() {
  const tw = game.tw;
  const p = game.player;
  const o = p && nearestEnemy(p);
  if (!tw || tw.used || tw.charge < TW_CHARGE || !o || p.dead) return;
  tw.used = true;
  const dir = Math.sign(o.x - p.x) || p.facing || 1;
  const color = (Shared.TYPES[tw.w.type] || {}).color || '#ffd93d';
  game.superBanner = { name: `${tw.w.icon} ${tw.w.name.toUpperCase()}!`, t: 1.6, mine: true };
  game.shake = Math.max(game.shake, 0.45);
  Sound.superPower();
  sparks(p.x + dir * 30, p.y - p.h * 0.5, color, 30, p.z);
  const hit = (dmg, knock = 260) => { if (hurt(o, dmg, dir, knock, p)) sparks(o.x, o.y - o.h * 0.5, color, 22, o.z); };
  switch (tw.w.id) {
    case 'eldhammare': hit(34, 420); burn(o, 4, 4, '#ff6b3d'); break;
    case 'isbage':
      for (let i = -1; i <= 1; i++) {
        game.projectiles.push({ owner: p, x: p.x + dir * 30, y: p.y - p.h * 0.55, z: p.z + i * 30, vx: dir * 900, vz: i * 60, vy: 0, dmg: 13, r: 12, color, knock: 80, freeze: true });
      }
      o.frozenT = Math.max(o.frozenT || 0, 1.4);
      break;
    case 'blixtsvard':
      p.x = clamp(o.x - dir * (o.w / 2 + p.w / 2 + 4), 40, W - 40);
      p.z = o.z;
      hit(30, 200);
      o.frozenT = Math.max(o.frozenT || 0, 1);
      break;
    case 'giftspjut': hit(18, 160); burn(o, 7, 4, '#9be15d'); break;
    case 'stenklubba': hit(32, 900); break;
    case 'skuggdolk': {
      p.x = clamp(o.x + dir * (o.w / 2 + p.w / 2 + 4), 40, W - 40);
      p.z = o.z;
      p.facing = -dir;
      const before = o.hp;
      if (hurt(o, 30, -dir, 200, p)) { p.hp = Math.min(p.maxHp, p.hp + (before - Math.max(0, o.hp)) * 0.5); sparks(o.x, o.y - o.h * 0.5, '#7a3aff', 22, o.z); }
      break;
    }
    case 'vattenstav': hit(24, 700); p.hp = Math.min(p.maxHp, p.hp + 20); break;
    case 'lovsabel':
      for (let i = 0; i < 4; i++) setTimeout(() => { if (game.phase === 'fight' && !o.dead) hit(9, 120); }, i * 160);
      break;
    default: hit(28);
  }
}

function showWeapons(message) {
  if (!game.acct) return;
  game.phase = 'weapons';
  showScreen('weapons');
  byId('weapons-status').textContent = message || '';
  const box = byId('weapons-body');
  const own = game.acct.tw || [];
  box.replaceChildren(el('p', 'hint', `Ett supervapen för varje typ! Mätaren laddas när du slår motståndaren — när den är full trycker du R för vapnets superslag (en gång per match). Vapnen kostar ${Shared.TYPE_WEAPON_PRICE} 🪙. Du har ${game.acct.coins} 🪙.`));
  const grid = el('div', 'tw-grid');
  for (const w of Shared.TYPE_WEAPONS) {
    const has = own.includes(w.id);
    const on = game.acct.twOn === w.id;
    const card = el('div', `tw-card${on ? ' on' : ''}${has ? '' : ' locked'}`);
    card.style.setProperty('--tw', (Shared.TYPES[w.type] || {}).color || '#ffd93d');
    card.append(el('div', 'tw-icon', w.icon), el('b', '', w.name), el('span', 'hint', `${w.type} · ${w.desc}`));
    const btn = has
      ? worldButton(on ? '✓ Bärs' : 'Bär det', async () => {
        try { applyAcct((await net.equipTypeWeapon(on ? '' : w.id)).acct); showWeapons(on ? 'Vapnet är avtaget.' : `${w.icon} Du bär ${w.name}. Tryck R i matchen när mätaren är full!`); } catch (e) { showWeapons(e.message); }
      }, { secondary: on })
      : worldButton(`Köp (${Shared.TYPE_WEAPON_PRICE} 🪙)`, async () => {
        try { applyAcct((await net.buyTypeWeapon(w.id)).acct); Sound.quest && Sound.quest(); showWeapons(`${w.icon} Du köpte ${w.name}! Tryck R i matchen när mätaren är full.`); } catch (e) { showWeapons(e.message); }
      }, { disabled: game.acct.coins < Shared.TYPE_WEAPON_PRICE });
    card.append(btn);
    grid.append(card);
  }
  box.append(grid);
}
byId('btn-weapons-back').addEventListener('click', () => showHub());

// ---------- Husdjurets superattack ----------
const PET_SUPER_CD = 12;
const PET_SUPERS = {
  hund: { name: 'Superbettet', color: '#ffffff' },
  katt: { name: 'Klösstormen', color: '#ffb86b' },
  drakunge: { name: 'Eldstormen', color: '#ff6b3d' },
  pingvin: { name: 'Isrutschen', color: '#bfe8ff' },
  uggla: { name: 'Fjäderregnet', color: '#d9c7a0' },
};
function petSuper(pet, st, e, p) {
  pet.superCd = PET_SUPER_CD;
  const sp = PET_SUPERS[pet.id] || { name: 'Superattacken', color: '#ffffff' };
  const dir = Math.sign(e.x - pet.x) || 1;
  pet.facing = dir;
  pet.x = clamp(e.x - dir * (e.w / 2 + 16), 30, W - 30);
  pet.z = e.z + 10;
  pet.bite = 0.35;
  const dmg = st.dmg * 3 * (pet.mul || 1);
  if (hurt(e, dmg, dir, 260, p)) {
    sparks(e.x, e.y - e.h * 0.5, sp.color, 24, e.z);
    if (pet.id === 'pingvin') e.frozenT = Math.max(e.frozenT || 0, 1.2);
    if (pet.id === 'drakunge') burn(e, 3, 3, '#ff6b3d');
  }
  const info = Shared.PETS.find((x) => x.id === pet.id);
  game.superBanner = { name: `${info ? info.icon : '🐾'} ${sp.name}!`, t: 1.2, mine: true };
}

// ---------- Kaosmatchen ----------
const CHAOS_EVERY = 15;
const CHAOS_RULES = [
  { id: 'giant', name: 'JÄTTESTORA ROBOTAR', on: (f) => { f.giantT = CHAOS_EVERY; } },
  { id: 'mini', name: 'PYTTESMÅ ROBOTAR', on: (f) => { f.miniT = CHAOS_EVERY; setMini(f, true); } },
  { id: 'float', name: 'INGEN TYNGDKRAFT', on: () => { game.gravityEvent = 0.35; } },
  { id: 'fast', name: 'DUBBEL FART', on: (f) => { f.buffT = CHAOS_EVERY; } },
  { id: 'power', name: 'DUBBEL SKADA', on: (f) => { f.powerT = CHAOS_EVERY; } },
  { id: 'special', name: 'BARA SPECIALATTACKER', tick: (f) => { f.energy = MAX_ENERGY; } },
];
function chaosOff(fighters) {
  game.gravityEvent = 1;
  for (const f of fighters) {
    if (!f) continue;
    if (f.miniT > 0) setMini(f, false);
    f.giantT = 0; f.buffT = 0; f.powerT = 0;
  }
}
function updateChaos(dt, fighters) {
  const c = game.chaos;
  if (!c) return;
  c.t += dt;
  if (!c.rule || c.t >= CHAOS_EVERY) {
    chaosOff(fighters);
    const pool = CHAOS_RULES.filter((r) => !c.rule || r.id !== c.rule.id);
    c.rule = pool[Math.floor(Math.random() * pool.length)];
    c.t = 0;
    c.n += 1;
    for (const f of fighters) if (f && !f.dead && c.rule.on) c.rule.on(f);
    game.superBanner = { name: `🌀 KAOS: ${c.rule.name}!`, t: 2, mine: true };
    Sound.bossPhase();
  }
  if (c.rule.tick) for (const f of fighters) if (f && !f.dead) c.rule.tick(f);
}
function showChaos() {
  if (!game.acct) return;
  game.phase = 'chaos';
  showScreen('chaos');
  byId('chaos-status').textContent = '';
  const box = byId('chaos-body');
  box.replaceChildren(
    el('p', 'hint', `I kaosmatchen ändras reglerna var ${CHAOS_EVERY}:e sekund! Vinner du får du ${Shared.CHAOS_COINS} 🪙 extra.`),
    ...CHAOS_RULES.map((r) => el('div', 'chaos-rule', `🌀 ${r.name}`)),
    worldButton(`🌀 Starta kaosmatch med ${myDef(robotById[game.selectedId]).name}`, () => { showHub(); startMatch('chaos'); }),
  );
}
byId('btn-chaos-back').addEventListener('click', () => showHub());

// ---------- Klanbossen ----------
async function showClanBoss(message) {
  if (!game.acct) return;
  game.phase = 'clanboss';
  showScreen('clanboss');
  byId('clanboss-status').textContent = message || '';
  const box = byId('clanboss-body');
  const api = worldApi();
  if (!api) { box.replaceChildren(el('p', 'hint', 'Logga in och gå med i en klan för att slåss mot klanbossen!')); return; }
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  let st;
  try { st = await api.clanBoss(); } catch (e) { box.replaceChildren(el('p', 'hint', e.message || 'Klanbossen går inte att hämta just nu.')); return; }
  if (game.phase !== 'clanboss') return;
  box.replaceChildren();
  if (!st.clan) {
    box.append(el('p', 'hint', 'Du är inte med i någon klan än. Klanbossen slåss man mot tillsammans med sin klan!'), worldButton('🛡 Till klanerna', () => showClan()));
    return;
  }
  const w = st.cur;
  const def = robotById[w.boss];
  box.append(el('p', 'xmas-count', `🛡 Klan ${st.clan}`), createCard(myDef(def), { compact: true }));
  box.append(el('p', 'xmas-count', w.dead ? `💀 Er klan fällde ${def.name}!` : `❤ ${w.hp.toLocaleString('sv-SE')} / ${w.maxHp.toLocaleString('sv-SE')} liv kvar`));
  const bar = el('div', 'league-bar');
  const fill = el('div', 'league-fill');
  fill.style.width = `${(100 * w.hp) / w.maxHp}%`;
  fill.style.background = '#b388ff';
  bar.append(fill);
  box.append(bar);
  box.append(el('p', 'hint', w.myDmg ? `Du har gjort ${w.myDmg} skada på klanbossen den här veckan.` : 'Du har inte slagit klanbossen än den här veckan.'));
  const buttons = el('div', 'buttons');
  if (!w.dead) buttons.append(worldButton(`⚔ Slåss mot ${def.name}`, () => { showHub(); startMatch('clanboss'); }));
  if ([w, st.last].some((x) => x && x.canClaim)) {
    buttons.append(worldButton(`🎁 Hämta priset (${Shared.CLANBOSS_COINS} mynt, en låda och en klanrobot)`, async () => {
      let r;
      try { r = await api.clanBossClaim(); applyAcct(r.acct); } catch (e) { showClanBoss(e.message); return; }
      const bot = robotById[r.r.robot];
      celebrate('👥 KLANBOSSEN BESEGRAD!', `Du fick ${Shared.CLANBOSS_COINS} mynt, en låda och ${bot.name}${bot.rarity === 'divine' ? ' — en GUDOMLIG klanrobot!' : '!'}`, true);
      showClanBoss('Priset är ditt!');
    }));
  }
  box.append(buttons);
  box.append(el('p', 'hint', `Bara din klan slåss mot den här bossen. Varje match drar av skadan du gör. När den fallit får alla i klanen som hjälpt till ${Shared.CLANBOSS_COINS} mynt, en låda och klanroboten Klanvakten (eller med lite tur den gudomliga Klanfursten). En ny klanboss kommer varje måndag.`));
  if (w.top.length) {
    box.append(el('p', 'quests-title', '🔥 Klanens hårdaste slag'));
    const list = el('ol', 'tops-list');
    for (const t of w.top) list.append(el('li', t.name === net.username ? 'me' : '', `${t.name} — ${t.dmg} skada`));
    box.append(list);
  }
}
byId('btn-clanboss-back').addEventListener('click', () => showHub());

// ---------- Robotbarnkammaren ----------
function showNursery(message) {
  if (!game.acct) return;
  game.phase = 'nursery';
  showScreen('nursery');
  byId('nursery-status').textContent = message || '';
  const box = byId('nursery-body');
  box.replaceChildren();
  const baby = game.acct.baby;
  if (baby) {
    const st = Shared.babyStage(baby.xp);
    const next = Shared.BABY_STAGES[st + 1];
    box.append(createCard(myDef(robotById.ungen), {}));
    box.append(el('p', 'xmas-count', `🍼 ${baby.name} är ${Shared.BABY_STAGES[st].name.toLowerCase()} · föräldrar: ${robotById[baby.a].name} och ${robotById[baby.b].name}`));
    box.append(el('p', 'hint', next ? `Vinn ${next.xp - baby.xp} matcher till med ${baby.name} så växer den till "${next.name}" och blir starkare!` : `${baby.name} är fullvuxen! 🎉`));
    box.append(worldButton(`⚔ Slåss med ${baby.name}`, () => { game.selectedId = 'ungen'; net.select('ungen').then((r) => applyAcct(r.acct)).catch(() => {}); showHub(); startMatch('normal'); }));
  }
  box.append(el('p', 'quests-title', baby ? '🔄 Byt robotunge' : '🍼 Få en robotunge'));
  box.append(el('p', 'hint', `Välj två av dina robotar. Ungen får huvud och ögon från den första, färgerna blandas, och den får en typ från var och en. Den börjar som bebis och växer när du vinner med den. Det kostar ${Shared.BABY_COST} 🪙${baby ? ' — och den gamla ungen flyttar hemifrån.' : '.'}`));
  const owned = ROBOTS.filter((r) => !r.monster && !r.boss && invCount(r.id) > 0).sort((x, y) => x.name.localeCompare(y.name, 'sv'));
  const pick = (label) => {
    const sel = el('select', 'nursery-pick');
    for (const r of owned) sel.append(new Option(`${r.name} (${RARITY[r.rarity].label})`, r.id));
    return [el('span', 'ai-label', label), sel];
  };
  const [la, a] = pick('Förälder 1');
  const [lb, b] = pick('Förälder 2');
  if (owned[1]) b.value = owned[1].id;
  const sp = el('select', 'nursery-pick');
  const name = el('input', 'nursery-name');
  name.placeholder = 'Ungens namn';
  name.maxLength = 16;
  const preview = el('div', 'nursery-preview');
  const refresh = () => {
    sp.replaceChildren(new Option(`Attack från ${robotById[a.value].name}: ${robotById[a.value].special.name}`, 'a'), new Option(`Attack från ${robotById[b.value].name}: ${robotById[b.value].special.name}`, 'b'));
    preview.replaceChildren();
    if (a.value !== b.value) preview.append(createCard(Shared.babyDef({ a: a.value, b: b.value, name: name.value || 'Robotungen', sp: sp.value, xp: 0 }), { compact: true }));
  };
  a.addEventListener('change', refresh);
  b.addEventListener('change', refresh);
  sp.addEventListener('change', () => { const v = sp.value; refresh(); sp.value = v; refresh(); sp.value = v; });
  name.addEventListener('keydown', (e) => e.stopPropagation());
  refresh();
  const row = el('div', 'nursery-row');
  row.append(la, a, lb, b);
  box.append(row, sp, name, preview, worldButton(`🍼 Få en robotunge (${Shared.BABY_COST} 🪙)`, async () => {
    if (a.value === b.value) { showNursery('Välj två olika robotar.'); return; }
    try {
      applyAcct((await net.makeBaby(a.value, b.value, name.value, sp.value)).acct);
      celebrate('🍼 EN ROBOTUNGE!', `${game.acct.baby.name} har kommit till världen! Den finns i ditt garage.`, true);
      showNursery();
    } catch (e) { showNursery(e.message); }
  }, { disabled: game.acct.coins < Shared.BABY_COST || owned.length < 2 }));
}
byId('btn-nursery-back').addEventListener('click', () => showHub());

// ---------- Pokalhyllan ----------
function shelfView(name, sh) {
  const room = el('div', 'shelf-room');
  room.append(el('h3', 'shelf-owner', name ? `🏆 ${name}s pokalhylla` : '🏆 Min pokalhylla'));
  const row = (cls) => { const r = el('div', `shelf-row ${cls}`); room.append(r); return r; };
  const cups = row('cups');
  const cup = (icon, n, label) => { const c = el('div', 'shelf-cup'); c.append(el('div', 'shelf-cup-icon', icon), el('b', '', String(n)), el('span', '', label)); cups.append(c); };
  cup('🏟', sh.finals, 'söndagsfinaler');
  cup('🏆', sh.trophies, 'turneringar');
  cup('🗼', Math.max(0, sh.tower - 1), 'våningar i tornet');
  cup('⭐', sh.level, 'nivå');
  const bots = row('bots');
  const best = [...new Set([...sh.robots, ...sh.stars.map((x) => x.id)])].filter((id) => robotById[id]).slice(0, 5);
  if (!best.length) bots.append(el('span', 'hint', 'Inga robotar på hyllan än.'));
  for (const id of best) {
    const s = sh.stars.find((x) => x.id === id);
    const slot = el('div', 'shelf-bot');
    slot.append(createCard(robotById[id], { compact: true }), el('span', 'shelf-stars', s && s.stars ? '★'.repeat(s.stars) : ''));
    bots.append(slot);
  }
  const medals = row('medals');
  for (const m of Shared.MEDALS) if (sh.medals.includes(m.id)) { const x = el('span', 'shelf-medal', m.icon); x.title = `${m.name}: ${m.desc}`; medals.append(x); }
  if (!sh.medals.length) medals.append(el('span', 'hint', 'Inga medaljer än.'));
  return room;
}
async function showShelf(message, visitName) {
  if (!game.acct) return;
  game.phase = 'shelf';
  showScreen('shelf');
  byId('shelf-status').textContent = message || '';
  const box = byId('shelf-body');
  box.replaceChildren();
  const api = worldApi();
  if (visitName && api) {
    try {
      const r = await api.shelfVisit(visitName);
      if (game.phase !== 'shelf') return;
      box.append(shelfView(r.name, r.shelf), worldButton('🏠 Tillbaka till min hylla', () => showShelf()));
    } catch (e) { showShelf(e.message); }
    return;
  }
  box.append(shelfView(null, Shared.shelfOf(game.acct)));
  if (!api) { box.append(el('p', 'hint', 'Logga in för att hälsa på kompisars pokalhyllor.')); return; }
  const input = el('input', 'nursery-name');
  input.placeholder = 'Kompisens namn';
  input.maxLength = 20;
  const go = () => { if (input.value.trim()) showShelf('', input.value.trim()); };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') go(); });
  const visit = el('div', 'nursery-row');
  visit.append(input, worldButton('👀 Hälsa på', go, { secondary: true }));
  box.append(el('p', 'quests-title', '👀 Titta på en kompis pokalhylla'), visit);
  try {
    const f = await api.friends();
    if (game.phase !== 'shelf') return;
    const list = el('div', 'buttons');
    for (const x of (f.friends || []).slice(0, 12)) list.append(worldButton(`🏆 ${x.name}`, () => showShelf('', x.name), { secondary: true }));
    if (list.childNodes.length) box.append(list);
  } catch (e) { /* utan vänlista går det ändå att skriva ett namn */ }
}
byId('btn-shelf-back').addEventListener('click', () => showHub());

// ---------- Publiken ----------
// Snygga slag, kombos och superattacker fyller publikmätaren. När den är full jublar publiken
// och kastar ner en kraftlåda bredvid en.
const CROWD_MAX = 100;
function cheer(n) {
  if (!game.player || game.mini || game.online || game.training || game.phase !== 'fight') return;
  game.crowd = Math.min(CROWD_MAX, (game.crowd || 0) + n);
  if (game.crowd < CROWD_MAX) return;
  game.crowd = 0;
  const kinds = Object.keys(POWERUPS).filter((k) => !POWERUPS[k].crystal);
  const kind = kinds[Math.floor(Math.random() * kinds.length)];
  const p = game.player;
  game.powerups.push({ kind, color: POWERUPS[kind].color, x: clamp(p.x + p.facing * 60, 40, W - 40), z: p.z, y: FLOOR - 520, vy: 0, t: 0 });
  game.superBanner = { name: '📣 PUBLIKEN JUBLAR! De kastar ner en kraftlåda till dig!', t: 1.8, mine: true };
  for (let i = 0; i < 4; i++) sparks(rand(60, W - 60), FLOOR - 300, ['#ffd93d', '#ff5ad8', '#3ee8ff', '#7ee2a8'][i], 10, rand(-DEPTH, DEPTH));
  Sound.quest && Sound.quest();
}

// ---------- Fyrverkerier (nyårsbanan) ----------
const FIREWORK_COLORS = ['#ff3b3b', '#ffd93d', '#3ee8ff', '#ff5ad8', '#7ee2a8', '#b388ff'];
function updateFireworks(ev, dt, fighters) {
  ev.rockets = ev.rockets || [];
  ev.tick -= dt;
  const alive = fighters.filter((f) => f && !f.dead && f !== game.ballF);
  if (ev.tick <= 0 && alive.length) {
    ev.tick = 0.75;
    const t = alive[Math.floor(Math.random() * alive.length)];
    ev.rockets.push({ x: clamp(t.x + rand(-40, 40), 30, W - 30), z: clamp(t.z + rand(-30, 30), -DEPTH, DEPTH), t: 0, color: FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)] });
  }
  for (const r of ev.rockets) {
    r.t += dt;
    if (Math.random() < 0.5) { // varningsringen på marken
      const a = Math.random() * Math.PI * 2;
      game.particles.push({ x: r.x + Math.cos(a) * 55, y: FLOOR - 4, z: r.z + Math.sin(a) * 55, vx: 0, vy: -20, vz: 0, life: 0.35, max: 0.35, color: r.color, float: true });
    }
    if (r.t >= 1) {
      r.done = true;
      sparks(r.x, FLOOR - 20, r.color, 26, r.z);
      sparks(r.x, FLOOR - 260, r.color, 18, r.z);
      game.shake = Math.max(game.shake, 0.18);
      for (const f of alive) if (Math.hypot(f.x - r.x, f.z - r.z) < 60 && f.y > FLOOR - 110) hurt(f, 7, Math.sign(f.x - r.x) || 1, 220, TRAP_SOURCE);
    }
  }
  ev.rockets = ev.rockets.filter((r) => !r.done);
}

// ---------- Nyårsstriden ----------
function showNewYear(message) {
  if (!game.acct) return;
  game.phase = 'newyear';
  showScreen('newyear');
  byId('newyear-status').textContent = message || '';
  const box = byId('newyear-body');
  const now = Date.now();
  const open = Shared.isNewYear(now);
  const midnight = Shared.isMidnightNY(now);
  box.replaceChildren(el('p', 'hint', 'Raketkungen har tagit över nyårsnatten! Slå honom på Nyårsbanan, där fyrverkerier slår ner hela tiden — titta efter de färgade ringarna på marken och spring därifrån.'));
  const prizes = el('div', 'buttons');
  for (const id of ['smallaren', 'konfettibot', 'raketkungen', 'tolvslaget']) prizes.append(createCard(robotById[id], { compact: true }));
  box.append(prizes);
  box.append(el('p', 'xmas-count', midnight ? '🎆 DET ÄR TOLVSLAGET! Nu kan du vinna den gudomliga Tolvslaget!' : open ? `🎆 Vinn så får du ${Shared.NEWYEAR_COINS} 🪙 och ofta en nyårsrobot. Den gudomliga Tolvslaget går bara att vinna på nyårsnatten mellan kl. 22 och 03.` : 'Nyårsstriden är över för i år. Den kommer tillbaka den 28 december!'));
  if (open) box.append(worldButton(`🎆 Slåss mot Raketkungen med ${myDef(robotById[game.selectedId]).name}`, () => { showHub(); startMatch('newyear'); }));
}
byId('btn-newyear-back').addEventListener('click', () => showHub());

// ---------- Bossjakten ----------
function showChain(message) {
  if (!game.acct) return;
  game.phase = 'chain';
  showScreen('chain');
  byId('chain-status').textContent = message || '';
  const box = byId('chain-body');
  const week = Shared.weekOf(Date.now());
  const c = game.acct.chain && game.acct.chain.week === week ? game.acct.chain : { at: 0, hp: 1, best: 0, done: false };
  const bosses = Shared.chainBosses(week);
  box.replaceChildren(el('p', 'hint', `Fem bossar i rad — och du läker inte mellan matcherna! Livet du har kvar följer med till nästa boss. Förlorar du börjar jakten om. Ju längre du kommer, desto finare pris, och den sista bossen är hemlig. Nya bossar varje måndag.`));
  const row = el('div', 'chain-row');
  bosses.forEach((id, i) => {
    const slot = el('div', `chain-slot${i < c.at ? ' done' : i === c.at && !c.done ? ' now' : ''}`);
    const secret = i === bosses.length - 1 && c.at < i;
    slot.append(el('div', 'chain-n', `${i + 1}`));
    if (secret) slot.append(el('div', 'chain-secret', '❓'), el('b', '', 'Hemlig boss'));
    else slot.append(createCard(robotById[id], { compact: true }));
    slot.append(el('span', 'hint', `${i < c.best ? '✓ ' : ''}${Shared.CHAIN_COINS[i]} 🪙${i === bosses.length - 1 ? ` + ${Shared.CHAIN_BOXES} lådor + Bossjägaren` : ''}`));
    row.append(slot);
  });
  box.append(row);
  if (c.done) {
    box.append(el('p', 'xmas-count', '🐉 Du klarade veckans bossjakt! En ny jakt börjar på måndag.'));
    return;
  }
  const bar = el('div', 'league-bar');
  const fill = el('div', 'league-fill');
  fill.style.width = `${Math.round(c.hp * 100)}%`;
  fill.style.background = c.hp > 0.5 ? '#7ee2a8' : c.hp > 0.25 ? '#ffd93d' : '#ff3b3b';
  bar.append(fill);
  box.append(el('p', 'xmas-count', c.at ? `❤ Du har ${Math.round(c.hp * 100)} % liv kvar · boss ${c.at + 1} av ${Shared.CHAIN_LEN}` : `Boss 1 av ${Shared.CHAIN_LEN} — fullt liv`), bar);
  box.append(worldButton(`⚔ Slåss mot boss ${c.at + 1} med ${myDef(robotById[game.selectedId]).name}`, () => { showHub(); startMatch('chain'); }));
}
byId('btn-chain-back').addEventListener('click', () => showHub());

// ---------- Superformen ----------
function hasSuperform(id) { return ((game.acct && game.acct.sf) || []).includes(id); }
function showSuperform(message) {
  if (!game.acct) return;
  game.phase = 'superform';
  showScreen('superform');
  byId('superform-status').textContent = message || '';
  const box = byId('superform-body');
  box.replaceChildren(el('p', 'hint', `När en robot har fem stjärnor (${Shared.STAR_WINS[4]} vinster) kan den låsa upp sin superform: större kropp, ny färg, 15 % mer liv och en superversion av sin specialattack. Det kostar ${Shared.SUPERFORM_COST} 🪙. Du har ${game.acct.coins} 🪙.`));
  const rw = game.acct.rw || {};
  const list = ROBOTS.filter((r) => !r.monster && invCount(r.id) > 0).map((r) => ({ r, w: rw[r.id] || 0 })).sort((a, b) => hasSuperform(b.r.id) - hasSuperform(a.r.id) || b.w - a.w).slice(0, 12);
  const grid = el('div', 'tw-grid');
  for (const { r, w } of list) {
    const ready = Shared.starsFor(w) >= 5;
    const has = hasSuperform(r.id);
    const card = el('div', `tw-card${has ? ' on' : ready ? '' : ' locked'}`);
    card.style.setProperty('--tw', has ? '#ff5ad8' : '#ffd93d');
    card.append(createCard(myDef(r), { compact: true }));
    if (has) card.append(el('b', '', '⚙️ Superform upplåst!'));
    else {
      card.append(el('span', 'hint', ready ? 'Redo för superform!' : `${w}/${Shared.STAR_WINS[4]} vinster`));
      const bar = el('div', 'league-bar');
      const fill = el('div', 'league-fill');
      fill.style.width = `${Math.min(100, (100 * w) / Shared.STAR_WINS[4])}%`;
      bar.append(fill);
      card.append(bar, worldButton(`⚙️ Lås upp (${Shared.SUPERFORM_COST} 🪙)`, async () => {
        try {
          applyAcct((await net.unlockSuperform(r.id)).acct);
          celebrate('⚙️ SUPERFORM!', `${r.name} har förvandlats till Super-${r.name}!`, true);
          showSuperform();
        } catch (e) { showSuperform(e.message); }
      }, { disabled: !ready || game.acct.coins < Shared.SUPERFORM_COST }));
    }
    grid.append(card);
  }
  if (!list.length) box.append(el('p', 'hint', 'Du har inga robotar än.'));
  box.append(grid);
}
byId('btn-superform-back').addEventListener('click', () => showHub());

// ---------- Arenakriget ----------
let arenaWarCache = null;
async function loadArenaWar(force) {
  const api = worldApi();
  if (!api) return null;
  if (!force && arenaWarCache && Date.now() - arenaWarCache.at < 60000) return arenaWarCache.data;
  try { const data = await api.arenaWar(); arenaWarCache = { at: Date.now(), data }; return data; } catch (e) { return null; }
}
async function announceArenaOwner() {
  const arena = game.arena;
  if (!arena || arena.monster || game.mini) return;
  const war = await loadArenaWar();
  const a = war && war.arenas.find((x) => x.id === arena.id);
  if (!a || !a.owner || game.arena !== arena) return;
  const mine = war.clan && a.owner === war.clan;
  hud.arena.textContent += mine ? ` · 🚩 Din klan äger banan! +${Shared.ARENA_OWNER_COINS} 🪙 per vinst` : ` · 🚩 Banan ägs av klan ${a.owner}`;
}
async function showArenaWar(message) {
  if (!game.acct) return;
  game.phase = 'arenawar';
  showScreen('arenawar');
  byId('arenawar-status').textContent = message || '';
  const box = byId('arenawar-body');
  if (!worldApi()) { box.replaceChildren(el('p', 'hint', 'Logga in och gå med i en klan för att vara med i arenakriget!')); return; }
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  const war = await loadArenaWar(true);
  if (game.phase !== 'arenawar') return;
  if (!war) { box.replaceChildren(el('p', 'hint', 'Arenakriget går inte att hämta just nu.')); return; }
  box.replaceChildren(el('p', 'hint', `Varje bana ägs av den klan som vunnit flest matcher där den här veckan. Vinner du på en bana som din klan äger får du ${Shared.ARENA_OWNER_COINS} 🪙 extra. Banan väljs när matchen börjar — vinn många matcher så tar din klan över fler banor! Nya krig varje måndag.`));
  if (!war.clan) box.append(el('p', 'xmas-count', 'Du är inte med i någon klan än.'), worldButton('🛡 Till klanerna', () => showClan()));
  else box.append(el('p', 'xmas-count', `🛡 Din klan ${war.clan} äger ${war.arenas.filter((a) => a.owner === war.clan).length} av ${war.arenas.length} banor`));
  const grid = el('div', 'arenawar-grid');
  for (const a of war.arenas) {
    const def = Shared.arenaById[a.id];
    const t = el('div', `arenawar-tile${a.owner && a.owner === war.clan ? ' mine' : a.owner ? ' taken' : ''}`);
    t.style.setProperty('--line', def.line || '#3ee8ff');
    t.append(el('b', '', a.name), el('span', '', a.owner ? `🚩 ${a.owner} (${a.wins} vinster)` : '🏳 Ingen ägare än'));
    grid.append(t);
  }
  box.append(grid);
}
byId('btn-arenawar-back').addEventListener('click', () => showHub());

// ---------- Robotlotteriet ----------
// Hjulet snurrar efter en vinst (servern har redan bestämt priset) och stannar på det.
function showLottoWheel(spin) {
  const items = Shared.LOTTO;
  const idx = Math.max(0, items.findIndex((x) => x.id === spin.id));
  const seg = 360 / items.length;
  const colors = ['#3ee8ff', '#ffd93d', '#ff8a3d', '#7ee2a8', '#ff5a5a', '#7ac8ff', '#ff5ad8'];
  const wrap = el('div', 'lotto-wrap');
  const wheel = el('div', 'lotto-wheel');
  wheel.style.background = `conic-gradient(${items.map((x, i) => `${colors[i % colors.length]} ${i * seg}deg ${(i + 1) * seg}deg`).join(', ')})`;
  items.forEach((x, i) => {
    const lab = el('span', 'lotto-label', x.icon);
    lab.style.transform = `rotate(${i * seg + seg / 2}deg) translateY(-92px) rotate(${-(i * seg + seg / 2)}deg)`;
    wheel.append(lab);
  });
  const prize = items[idx];
  const text = el('div', 'lotto-text', '🎲 Robotlotteriet snurrar...');
  wrap.append(el('div', 'lotto-pointer', '▼'), wheel, text);
  wrap.addEventListener('click', () => wrap.remove());
  document.body.append(wrap);
  // Pilen sitter högst upp: vrid hjulet så att prisets mitt hamnar där.
  const end = 360 * 5 + (360 - (idx * seg + seg / 2)) + (Math.random() * 0.6 - 0.3) * seg;
  requestAnimationFrame(() => requestAnimationFrame(() => { wheel.style.transform = `rotate(${end}deg)`; }));
  setTimeout(() => {
    const bot = spin.robot && robotById[spin.robot];
    text.textContent = `${prize.icon} ${bot ? `GUDOMLIG ROBOT: ${bot.name}!` : prize.name}${spin.left ? ` · ${spin.left} snurr kvar i dag` : ' · inga snurr kvar i dag'}`;
    if (bot) celebrate('🌟 LOTTERIETS STORVINST!', `${bot.name} är din!`, true);
    Sound.quest && Sound.quest();
  }, 3200);
  setTimeout(() => wrap.remove(), 6500);
}
const LOTTO_POWER_SECS = 14; // räcker genom introt och en bra bit in i matchen
function applyLottoPower(kind) {
  const p = game.player;
  const pu = POWERUPS[kind];
  if (!p || !pu) return;
  if (kind === 'fart') p.speedT = LOTTO_POWER_SECS;
  if (kind === 'kraft') p.powerT = LOTTO_POWER_SECS;
  if (kind === 'skold') { p.shieldT = 8; p.invuln = Math.max(p.invuln, 8); }
  hud.arena.textContent += ` · 🎲 Lotteriet: ${pu.icon} ${pu.name}!`;
}

// ---------- Kungen av kullen ----------
const HILL_R = 100;
function setupHill() {
  game.hill = { score: 0, t: 0, spawnT: 12, respawn: [] };
  game.team = 1;
  game.player.side = 'A';
  game.allies = [];
  game.ai.side = 'B';
  game.foes = [];
  hud.nameAi.textContent = `👑 KUNGEN AV KULLEN · stå i ringen i mitten!`;
}
function hillFoe() {
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !Shared.isLimited(r) && r.rarity !== 'divine' && r.id !== 'wildcard');
  const def = pool[Math.floor(Math.random() * pool.length)];
  const side = Math.random() < 0.5 ? 1 : -1;
  const f = new Fighter(def, side > 0 ? W * 0.92 : W * 0.08, -side);
  f.side = 'B';
  f.z = rand(-DEPTH * 0.6, DEPTH * 0.6);
  return { f, brain: makeBrain(skillForLevel(Math.min(SKILL_MAX_LEVEL, game.acct.level + 2))) };
}
function updateHill(dt) {
  const h = game.hill;
  const p = game.player;
  h.t += dt;
  const cx = W / 2;
  const on = !p.dead && Math.hypot(p.x - cx, p.z * 1.4) < HILL_R && p.y > FLOOR - 160;
  if (on) h.score += dt;
  h.on = on;
  // Ringen i mitten: guld när man står där, annars vit.
  for (let i = 0; i < 2; i++) {
    const a = Math.random() * Math.PI * 2;
    game.particles.push({ x: cx + Math.cos(a) * HILL_R, y: FLOOR - 3, z: (Math.sin(a) * HILL_R) / 1.4, vx: 0, vy: -30, vz: 0, life: 0.5, max: 0.5, color: on ? '#ffd93d' : '#ffffff', float: true });
  }
  // Fler och fler robotar: en till var 12:e sekund (högst fyra åt gången), och de som faller kommer tillbaka.
  h.spawnT -= dt;
  if (h.spawnT <= 0 && game.foes.length < 3) {
    h.spawnT = 12;
    game.foes.push(hillFoe());
    game.superBanner = { name: '👑 EN ROBOT TILL VILL HA KULLEN!', t: 1.4, mine: false };
  }
  if (game.ai.dead && !h.aiBack) h.aiBack = 3;
  if (h.aiBack != null) { h.aiBack -= dt; if (h.aiBack <= 0) { const n = hillFoe(); game.ai = n.f; game.brain = n.brain; h.aiBack = null; } }
  for (const x of game.foes) if (x.f.dead) x.gone = (x.gone || 0) + dt;
  game.foes = game.foes.filter((x) => !(x.gone > 2));
  const left = Math.max(0, Shared.HILL_TIME - h.t);
  hud.nameAi.textContent = `👑 KULLEN · ${Math.floor(h.score)} s på kullen${on ? ' 👑' : ''} · ${Math.ceil(left)} s kvar`;
  if (p.dead || left <= 0) endMatch();
}
function showHill() {
  if (!game.acct) return;
  game.phase = 'hill';
  showScreen('hill');
  byId('hill-status').textContent = '';
  byId('hill-body').replaceChildren(
    el('p', 'hint', `Stå i den gyllene ringen mitt på banan så länge du kan! Fler och fler robotar försöker knuffa bort dig. Matchen är ${Shared.HILL_TIME} sekunder — eller tills du faller. ${Shared.HILL_WIN} sekunder på kullen är en vinst, varje sekund ger ${Shared.HILL_COINS} 🪙 och ${Shared.HILL_BOX_AT} sekunder ger en låda.`),
    el('p', 'xmas-count', `👑 Ditt rekord: ${game.acct.hillBest || 0} sekunder`),
    worldButton(`👑 Spela med ${myDef(robotById[game.selectedId]).name}`, () => { showHub(); startMatch('hill'); }),
  );
}
byId('btn-hill-back').addEventListener('click', () => showHub());

// ---------- Månadens boss ----------
function showMonthBoss() {
  if (!game.acct) return;
  game.phase = 'monthboss';
  showScreen('monthboss');
  byId('monthboss-status').textContent = '';
  const mb = Shared.monthBossOf(Date.now());
  const def = robotById[mb.boss];
  const box = byId('monthboss-body');
  box.replaceChildren(
    el('p', 'xmas-count', `📅 Månadens boss i ${mb.name}: ${def.name}!`),
    createCard(def, {}),
    el('p', 'hint', `En ny jätteboss varje månad, på sin egen bana (${Shared.arenaById[mb.arena].name}). Vinn så får du ${Shared.MONTH_COINS} 🪙 — och ibland följer ${def.name} med dig hem. Mycket sällan kommer det gudomliga Årshjulet! Nästa månad kommer en ny boss.${invCount(mb.boss) ? ` ✓ Du har redan ${def.name}.` : ''}`),
    worldButton(`⚔ Slåss mot ${def.name} med ${myDef(robotById[game.selectedId]).name}`, () => { showHub(); startMatch('month'); }),
  );
}
byId('btn-monthboss-back').addEventListener('click', () => showHub());

// ---------- Golvet rasar ----------
// Banan är delad i plattor. En i taget blinkar rött och rasar sedan — den som står på ett hål
// ramlar ner och förlorar.
const FLOOR_COLS = 8;
const FLOOR_ROWS = 4;
function setupFloor() {
  const tw = (W - 40) / FLOOR_COLS;
  const td = (DEPTH * 2) / FLOOR_ROWS;
  const tiles = [];
  for (let c = 0; c < FLOOR_COLS; c++) for (let r = 0; r < FLOOR_ROWS; r++) {
    tiles.push({ x: 20 + tw * (c + 0.5), z: -DEPTH + td * (r + 0.5), w: tw - 6, d: td - 6, state: 'ok', t: 0 });
  }
  game.floor = { tiles, tw, td, nextT: 4, rate: 2.6 };
}
function tileAt(x, z) {
  const fl = game.floor;
  return fl && fl.tiles.find((t) => Math.abs(x - t.x) <= (t.w + 6) / 2 && Math.abs(z - t.z) <= (t.d + 6) / 2);
}
function updateFloor(dt, fighters) {
  const fl = game.floor;
  if (!fl) return;
  fl.nextT -= dt;
  const ok = fl.tiles.filter((t) => t.state === 'ok');
  if (fl.nextT <= 0 && ok.length > 4) {
    fl.rate = Math.max(1.2, fl.rate * 0.95); // det rasar allt snabbare
    fl.nextT = fl.rate;
    const t = ok[Math.floor(Math.random() * ok.length)];
    t.state = 'warn';
    t.t = 0;
  }
  for (const t of fl.tiles) {
    if (t.state !== 'warn') continue;
    t.t += dt;
    if (t.t >= 1.6) { t.state = 'gone'; sparks(t.x, FLOOR - 10, '#8a6a4a', 20, t.z); game.shake = Math.max(game.shake, 0.15); }
  }
  for (const f of fighters) {
    if (!f || f.dead || !f.onGround) continue;
    const t = tileAt(f.x, f.z);
    if (t && t.state === 'gone') {
      f.hp = 0;
      hurt(f, 999, 0, 0, TRAP_SOURCE);
      f.hp = 0;
      sparks(f.x, FLOOR - 20, '#ffffff', 24, f.z);
      game.superBanner = { name: f === game.player ? '😱 DU RAMLADE NER!' : `💥 ${f.def.name} RAMLADE NER!`, t: 2, mine: f !== game.player };
    }
  }
}
// AI:n kliver inte frivilligt ut på ett hål eller en blinkande platta: då hoppar den i stället.
function floorSafeInput(f, input) {
  if (!game.floor || !input || !input.dir) return input;
  const t = tileAt(f.x + input.dir * 45, f.z + (input.depth || 0) * 45);
  if (!t || t.state === 'ok') return input;
  const here = tileAt(f.x, f.z);
  if (here && here.state === 'ok' && t.state === 'gone') return { ...input, dir: 0, depth: -(input.depth || 0) || (f.z > 0 ? -1 : 1) };
  return { ...input, jump: true };
}
function showFloorGame() {
  if (!game.acct) return;
  game.phase = 'floorgame';
  showScreen('floorgame');
  byId('floorgame-status').textContent = '';
  byId('floorgame-body').replaceChildren(
    el('p', 'hint', `Banan är byggd av plattor — och de rasar en i taget! En platta blinkar rött innan den faller. Står du på ett hål ramlar du ner och förlorar. Knuffa ner motståndaren, eller slå den som vanligt! Vinner du får du ${Shared.FLOOR_COINS} 🪙 extra.`),
    worldButton(`🌋 Spela med ${myDef(robotById[game.selectedId]).name}`, () => { showHub(); startMatch('floor'); }),
  );
}
byId('btn-floorgame-back').addEventListener('click', () => showHub());

// ---------- Magneter ----------
function updateMagnetPulls(dt) {
  for (const m of game.magnetPulls) {
    m.t += dt;
    const f = m.owner;
    const o = m.target;
    if (o.dead || f.dead) { m.done = true; continue; }
    const tx = f.x + f.facing * (f.w / 2 + o.w / 2 + 6);
    const dx = tx - o.x;
    const dz = f.z - o.z;
    const d = Math.hypot(dx, dz);
    const step = Math.min(d, 900 * dt);
    if (d > 2) { o.x = clamp(o.x + (dx / d) * step, o.w / 2, AW() - o.w / 2); o.z = clamp(o.z + (dz / d) * step, -DEPTH, DEPTH); }
    if (Math.random() < 0.7) sparks(o.x + rand(-10, 10), o.y - o.h * 0.5, Math.random() < 0.5 ? '#ff3b5a' : '#3ee8ff', 2, o.z);
    if (d < 12 || m.t > 0.8) {
      m.done = true;
      if (hurt(o, m.dmg, f.facing, 160, f)) { o.frozenT = Math.max(o.frozenT || 0, 0.6); sparks(o.x, o.y - o.h * 0.5, '#3ee8ff', 18, o.z); }
    }
  }
  game.magnetPulls = game.magnetPulls.filter((m) => !m.done);
}
// Magnetfällor: två plattor på golvet drar till sig alla i närheten och ger stötar.
function updateMagnetTraps(ev, dt, fighters) {
  if (!ev.plates) ev.plates = [0.3, 0.7].map((k) => ({ x: W * k + rand(-60, 60), z: rand(-DEPTH * 0.6, DEPTH * 0.6), tick: 0 }));
  for (const pl of ev.plates) {
    pl.tick -= dt;
    for (const f of fighters) {
      if (!f || f.dead || f === game.ballF || f.passive === 'steadfast') continue;
      const dx = pl.x - f.x;
      const dz = pl.z - f.z;
      const d = Math.hypot(dx, dz);
      if (d < 260 && d > 4) { f.x = clamp(f.x + (dx / d) * 110 * dt, f.w / 2, AW() - f.w / 2); f.z = clamp(f.z + (dz / d) * 110 * dt, -DEPTH, DEPTH); }
      if (d < 50 && pl.tick <= 0 && f.onGround) hurt(f, 4, Math.sign(f.x - pl.x) || 1, 80, TRAP_SOURCE);
    }
    if (pl.tick <= 0) pl.tick = 0.6;
    if (Math.random() < 0.5) sparks(pl.x + rand(-40, 40), FLOOR - 4, Math.random() < 0.5 ? '#ff3b5a' : '#3ee8ff', 1, pl.z + rand(-30, 30));
  }
}

// ---------- Bossens hämnd ----------
// Den besegrade bossen kommer tillbaka arg, med en ny attack (samma för samma boss).
const REVENGE_X = 1100;
const REVENGE_SPECIALS = [
  { type: 'meteor', name: 'Hämndregn', dmg: 11, desc: 'Meteorer av ilska faller där du står!' },
  { type: 'magnet', name: 'Hämndmagnet', dmg: 26, desc: 'Drar in dig och slår till!' },
  { type: 'shockwave', name: 'Vredesvåg', dmg: 26, desc: 'Stötvågor åt båda hållen — hoppa!' },
  { type: 'dash', name: 'Hämndrusning', dmg: 32, desc: 'Rusar fram i raseri.' },
];
function revengeDef(def) {
  let h = 0;
  for (const ch of def.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const sp = REVENGE_SPECIALS[h % REVENGE_SPECIALS.length];
  return { ...def, name: `Arga ${def.name}`, eye: '#ff2020', accent: '#ff3b3b', special: { ...sp } };
}
function syncRevenge(hub) {
  const rv = game.acct && Shared.revengeOf(game.acct, Date.now());
  if (!rv || !rv.ready) { hub.revenge = null; return; }
  if (hub.revenge && hub.revenge.id === rv.id) return;
  const def = robotById[rv.id];
  const f = new Fighter({ ...revengeDef(def), scale: def.scale * 1.5 }, REVENGE_X, -1);
  f.z = 0;
  hub.revenge = { id: rv.id, f, revengeBoss: true };
}
function revengeHint() {
  const rv = game.acct && Shared.revengeOf(game.acct, Date.now());
  if (!rv) return '';
  return rv.ready ? ` 😤 ${robotById[rv.id].name} har kommit tillbaka för att HÄMNAS — den väntar på Torget!` : ` 😤 ${robotById[rv.id].name} samlar kraft för att hämnas...`;
}

// ---------- Tornadon (Tornadodalen) ----------
// En tornado vandrar över banan. Den som kommer för nära sugs upp, snurrar runt och kastas ut.
function updateTornado(ev, dt, fighters) {
  if (!ev.tor) ev.tor = { x: ev.side > 0 ? 80 : W - 80, z: 0, vx: -ev.side * 130, a: 0, caught: new Map() };
  const tor = ev.tor;
  tor.a += dt * 9;
  tor.x += tor.vx * dt;
  tor.z = Math.sin(ev.t * 0.9) * DEPTH * 0.6;
  if (tor.x < 60 || tor.x > W - 60) { tor.vx = -tor.vx; tor.x = clamp(tor.x, 60, W - 60); }
  for (let i = 0; i < 6; i++) { // virveln: partiklar i en spiral som blir bredare uppåt
    const h = Math.random();
    const r = 18 + h * 70;
    const ang = tor.a + Math.random() * Math.PI * 2;
    game.particles.push({ x: tor.x + Math.cos(ang) * r, y: FLOOR - h * 300, z: tor.z + Math.sin(ang) * r * 0.6, vx: -Math.sin(ang) * 160, vy: -60, vz: Math.cos(ang) * 100, life: 0.45, max: 0.45, color: Math.random() < 0.5 ? '#c8d0e0' : '#7a8296', float: true });
  }
  for (const f of fighters) {
    if (!f || f.dead || f === game.ballF) continue;
    const c = tor.caught.get(f);
    if (c) {
      c.t += dt;
      const ang = tor.a * 1.3 + c.off;
      f.x = clamp(tor.x + Math.cos(ang) * 40, f.w / 2, AW() - f.w / 2);
      f.z = clamp(tor.z + Math.sin(ang) * 25, -DEPTH, DEPTH);
      f.y = FLOOR - 60 - Math.min(1, c.t) * 140;
      f.vy = 0;
      f.onGround = false;
      if (c.t >= 1.3) {
        tor.caught.delete(f);
        c.free = 1.5;
        const dir = Math.random() < 0.5 ? -1 : 1;
        f.vy = -420;
        hurt(f, 8, dir, 760, TRAP_SOURCE);
        tor.cool = tor.cool || new Map();
        tor.cool.set(f, 1.5);
      }
      continue;
    }
    const cool = tor.cool && tor.cool.get(f);
    if (cool > 0) { tor.cool.set(f, cool - dt); continue; }
    if (Math.hypot(f.x - tor.x, (f.z - tor.z) * 1.3) < 60 && f.y > FLOOR - 120 && f.passive !== 'steadfast') {
      tor.caught.set(f, { t: 0, off: Math.random() * Math.PI * 2 });
      if (f === game.player) game.superBanner = { name: '🌪 TORNADON TOG DIG!', t: 1.2, mine: false };
    }
  }
}

// ---------- Frysstriden ----------
// Varje träff fryser motståndaren lite mer (långsammare). Vid fem träffar blir den ett
// isblock — nästa slag krossar isen och gör trippel skada.
const ICE_MAX = 5;
function freezeHit(target, source) {
  if (!game.freezeFight || !source || !source.def || source === target || target.dead) return 1;
  if (target.iceBlock) { // krossa isblocket
    target.iceBlock = false;
    target.frozenT = 0;
    target.ice = 0;
    sparks(target.x, target.y - target.h * 0.5, '#bfe8ff', 40, target.z);
    game.shake = Math.max(game.shake, 0.4);
    game.superBanner = { name: source === game.player ? '💥 ISEN KROSSAD! TRIPPEL SKADA!' : '💥 DU BLEV KROSSAD!', t: 1.4, mine: source === game.player };
    return 3;
  }
  target.ice = Math.min(ICE_MAX, (target.ice || 0) + 1);
  target.iceDecay = 4;
  sparks(target.x, target.y - target.h * 0.6, '#bfe8ff', 6, target.z);
  if (target.ice >= ICE_MAX) {
    target.iceBlock = true;
    target.frozenT = 3;
    game.superBanner = { name: target === game.player ? '🧊 DU ÄR ETT ISBLOCK!' : `🧊 ${target.def.name} ÄR ETT ISBLOCK — KROSSA DET!`, t: 1.4, mine: target !== game.player };
  }
  return 1;
}
function updateIce(dt, fighters) {
  if (!game.freezeFight) return;
  for (const f of fighters) {
    if (!f) continue;
    if (f.iceBlock && !(f.frozenT > 0)) { f.iceBlock = false; f.ice = 0; } // isen smälte av sig själv
    if (!f.iceBlock && f.ice > 0) { f.iceDecay -= dt; if (f.iceDecay <= 0) { f.ice -= 1; f.iceDecay = 4; } }
  }
}
const iceSlow = (f) => (game.freezeFight ? 1 - 0.12 * (f.ice || 0) : 1);

// ---------- Kristalljakten ----------
const CRYSTALS_NEEDED = 3;
function updateCrystals(dt, fighters) {
  const cj = game.crystal;
  if (!cj) return;
  cj.t -= dt;
  const onField = game.powerups.filter((pu) => pu.kind === 'kristall').length;
  if (cj.t <= 0 && onField < 2) {
    cj.t = rand(3.5, 5.5);
    game.powerups.push({ kind: 'kristall', color: POWERUPS.kristall.color, x: rand(W * 0.12, W * 0.88), z: rand(-DEPTH * 0.7, DEPTH * 0.7), y: FLOOR - 520, vy: 0, t: 0 });
  }
  for (const f of fighters) {
    if (!f || f.dead || (f.crystals || 0) < CRYSTALS_NEEDED) continue;
    f.crystals = 0;
    const o = f === game.player ? game.ai : game.player;
    game.superBanner = { name: f === game.player ? '💎 TRE KRISTALLER — SUPERATTACK!' : `💎 ${f.def.name} FICK TRE KRISTALLER!`, t: 1.6, mine: f === game.player };
    f.ultUsed = false;
    f.ult = 100;
    useUlt(f, o);
  }
}
// AI:n springer efter en kristall som ligger närmare än motståndaren.
function crystalSeekInput(f, input) {
  if (!(game.crystal || game.scrapRain) || !input) return input;
  const cr = game.powerups.filter((pu) => (pu.kind === 'kristall' || pu.kind === 'skrot') && pu.y >= FLOOR - 5)
    .sort((a, b) => Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z))[0];
  if (!cr) return input;
  const d = Math.hypot(cr.x - f.x, cr.z - f.z);
  const o = game.player;
  if (d > 380 || d > Math.hypot(o.x - f.x, o.z - f.z) * 1.2) return input;
  return { ...input, dir: Math.abs(cr.x - f.x) > 10 ? Math.sign(cr.x - f.x) : 0, depth: Math.abs(cr.z - f.z) > 10 ? Math.sign(cr.z - f.z) : 0, attack: false };
}

// ---------- Specialmatcherna ----------
const SPECIAL_LIST = [
  { id: 'masters', icon: '🏆', name: 'Mästarnas turnering', desc: 'Fem specialmatcher i rad mot allt starkare robotar. Stort pris!', go: () => showMTour() },
  { id: 'mirror', icon: '🪞', name: 'Spegelmatchen', desc: 'Möt en glasblank kopia av din egen robot — den härmar dina attacker!', go: () => startMatch('mirror') },
  { id: 'dice', icon: '🎲', name: 'Tärningsstriden', desc: 'En tärning kastas var tolfte sekund och kan bestämma vad som helst!', go: () => startMatch('dice') },
  { id: 'balls', icon: '⚽', name: 'Bollkriget', desc: 'Slå in stora studsbollar i motståndaren så ramlar den omkull.', go: () => startMatch('balls') },
  { id: 'castle', icon: '🏰', name: 'Borgstriden', desc: 'Slå sönder motståndarens borg innan den slår sönder din!', go: () => startMatch('castle') },
  { id: 'daynight', icon: '🌗', name: 'Dag och natt', desc: 'På natten blir mörka robotar starkare, på dagen eld, gräs, fe och el.', go: () => startMatch('daynight') },
  { id: 'scrap', icon: '🔩', name: 'Metallregnet', desc: 'Plocka skrot som regnar ner — roboten blir större och starkare.', go: () => startMatch('scrap') },
  { id: 'prank', icon: '🤡', name: 'Busmatchen', desc: 'Bananskal, fjädrar och tryckluftshorn överallt!', go: () => startMatch('prank') },
  { id: 'floor', icon: '🌋', name: 'Golvet rasar', desc: 'Plattorna rasar en i taget — ramla inte ner!', go: () => startMatch('floor') },
  { id: 'tornado', icon: '🌪', name: 'Tornadodalen', desc: 'En tornado vandrar över banan, suger upp robotar och kastar ut dem.', go: () => startMatch('tornado') },
  { id: 'freeze', icon: '🧊', name: 'Frysstriden', desc: 'Varje träff fryser lite mer. Fem träffar = isblock — krossa det för trippel skada!', go: () => startMatch('freeze') },
  { id: 'flood', icon: '🌊', name: 'Översvämningen', desc: 'Vattnet stiger! I vattnet går man långsamt, och till slut blir det elektriskt — klättra upp!', go: () => startMatch('flood') },
  { id: 'ghost', icon: '👻', name: 'Spökmatchen', desc: 'Då och då blir alla osynliga — bara fotspåren syns.', go: () => startMatch('ghost') },
  { id: 'vote', icon: '🎪', name: 'Publikens val', desc: 'Publiken röstar fram en galen regel före matchen.', go: () => showVote() },
  { id: 'zombie', icon: '🧟', name: 'Robotzombier', desc: 'Tre motståndare — de du slår ner reser sig som zombier på din sida!', go: () => startMatch('zombie') },
  { id: 'crystal', icon: '💎', name: 'Kristalljakten', desc: 'Samla tre kristaller före motståndaren så får du en superattack!', go: () => startMatch('crystal') },
  { id: 'chaos', icon: '🌀', name: 'Kaosmatchen', desc: 'Reglerna ändras var 15:e sekund!', go: () => startMatch('chaos') },
  { id: 'hill', icon: '👑', name: 'Kungen av kullen', desc: 'Stå i mitten så länge du kan medan fler och fler försöker knuffa bort dig.', go: () => showHill() },
];
function showSpecials() {
  if (!game.acct) return;
  game.phase = 'specials';
  showScreen('specials');
  byId('specials-status').textContent = '';
  const grid = el('div', 'tw-grid');
  for (const m of SPECIAL_LIST) {
    const card = el('div', 'tw-card');
    card.style.setProperty('--tw', '#ff8a3d');
    card.append(el('div', 'tw-icon', m.icon), el('b', '', m.name), el('span', 'hint', m.desc), worldButton('▶ Spela', () => { if (m.id !== 'hill' && m.id !== 'vote' && m.id !== 'masters') showHub(); m.go(); }));
    grid.append(card);
  }
  byId('specials-body').replaceChildren(el('p', 'hint', `Vanliga motståndare men helt andra regler! Vinner du får du ${Shared.FLOOR_COINS} 🪙 extra (kullen räknas för sig). Du spelar med ${myDef(robotById[game.selectedId]).name}.`), grid);
}
byId('btn-specials-back').addEventListener('click', () => showHub());

// ---------- Översvämningen ----------
// Vattnet stiger på banan. I vattnet går man långsamt, och när det blivit djupt blir det
// elektriskt — klättra upp på lådorna och pelarna!
const FLOOD_MAX = 50;     // högsta vattennivån (lådorna är 55 höga)
const FLOOD_RISE = 40;    // sekunder tills vattnet är som högst
const FLOOD_ZAP = 30;     // från den här nivån stöter vattnet
function inWater(f) { return game.flood && FLOOR - f.y < game.flood.level - 4; }
function updateFlood(dt, fighters) {
  const fl = game.flood;
  if (!fl) return;
  fl.t += dt;
  const was = fl.level;
  fl.level = Math.min(FLOOD_MAX, (fl.t / FLOOD_RISE) * FLOOD_MAX);
  if (was < FLOOD_ZAP && fl.level >= FLOOD_ZAP) game.superBanner = { name: '⚡ VATTNET ÄR ELEKTRISKT! Klättra upp!', t: 2, mine: true };
  fl.tick -= dt;
  for (const f of fighters) {
    if (!f || f.dead || !inWater(f)) continue;
    if (Math.random() < 0.15) game.particles.push({ x: f.x + rand(-20, 20), y: FLOOR - fl.level, z: f.z, vx: rand(-40, 40), vy: -80, vz: 0, life: 0.4, max: 0.4, color: '#7ac8ff', float: true });
    if (fl.level >= FLOOD_ZAP && fl.tick <= 0) { hurt(f, 3, 0, 0, TRAP_SOURCE); sparks(f.x, FLOOR - fl.level, '#fff36b', 4, f.z); }
  }
  if (fl.tick <= 0) fl.tick = 0.6;
}
const floodSlow = (f) => (inWater(f) ? 0.55 : 1);
// AI:n klättrar upp på närmaste torra låda när vattnet blivit elektriskt.
function floodSafeInput(f, input) {
  if (!game.flood || !input || game.flood.level < FLOOD_ZAP - 6 || !inWater(f)) return input;
  const dry = (game.arena.obstacles || []).filter((o) => o.h >= game.flood.level)
    .sort((a, b) => Math.abs(a.x - f.x) - Math.abs(b.x - f.x))[0];
  if (!dry) return input;
  const dx = dry.x - f.x;
  return { ...input, dir: Math.abs(dx) > 8 ? Math.sign(dx) : 0, depth: Math.abs(dry.z - f.z) > 20 ? Math.sign(dry.z - f.z) : 0, jump: Math.abs(dx) < dry.w / 2 + 60 };
}

// ---------- Spökmatchen ----------
// Var åttonde sekund blir båda robotarna osynliga i tre sekunder — bara fotspåren syns.
function updateGhost(dt, fighters) {
  const g = game.ghost;
  if (!g) return;
  g.t += dt;
  const phase = g.t % 8;
  const hidden = phase > 5;
  if (hidden && !g.hidden) game.superBanner = { name: '👻 ALLA BLEV OSYNLIGA! Titta efter fotspåren!', t: 1.4, mine: true };
  g.hidden = hidden;
  for (const f of fighters) {
    if (!f) continue;
    f.ghostT = hidden ? 1 : 0;
    if (hidden && f.onGround && Math.abs(f.vx || 0) + Math.abs(f.kx || 0) > 0 && Math.random() < 0.35) {
      game.particles.push({ x: f.x + rand(-6, 6), y: FLOOR - 2, z: f.z + rand(-6, 6), vx: 0, vy: 0, vz: 0, life: 1.2, max: 1.2, color: '#b388ff', float: true });
    }
  }
}

// ---------- Robotzombier ----------
// Tre motståndare. Den som slås ner reser sig igen efter en stund som zombie på din sida.
function setupZombies() {
  game.zombies = { rising: [] };
  game.team = 1;
  game.player.side = 'A';
  game.allies = [];
  game.ai.side = 'B';
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !Shared.isLimited(r) && r.rarity !== 'divine' && r.id !== 'wildcard');
  game.foes = makeTeamSide([0, 1].map(() => pool[Math.floor(Math.random() * pool.length)]), W * 0.9, -1, 'B');
  hud.nameAi.textContent = '🧟 ROBOTZOMBIER · slå ner dem så blir de dina!';
}
function zombieDef(def) {
  return { ...def, name: `Zombie-${def.name}`, color: '#5a7a4a', accent: '#2a3a20', eye: '#b6ff7a', hp: Math.round(def.hp * 0.6) };
}
function updateZombies(dt) {
  const z = game.zombies;
  if (!z) return;
  for (const f of teamB()) {
    if (f.dead && !f.zombied) { f.zombied = true; z.rising.push({ f, t: 1.4 }); }
  }
  for (const r of z.rising) {
    r.t -= dt;
    if (r.t > 0) { if (Math.random() < 0.4) sparks(r.f.x, FLOOR - 10, '#b6ff7a', 2, r.f.z); continue; }
    r.done = true;
    const zf = new Fighter(zombieDef(r.f.def), r.f.x, 1);
    zf.z = r.f.z;
    zf.side = 'A';
    game.allies.push({ f: zf, brain: makeBrain(skillForLevel(game.acct.level)) });
    sparks(zf.x, FLOOR - 40, '#b6ff7a', 26, zf.z);
    game.superBanner = { name: `🧟 ${zf.def.name} RESER SIG — PÅ DIN SIDA!`, t: 1.6, mine: true };
  }
  z.rising = z.rising.filter((r) => !r.done);
}

// ---------- Publikens val ----------
const VOTE_RULES = [
  { id: 'punch', icon: '👊', name: 'Bara slag', desc: 'Inga skott, specialattacker eller ultimata — bara nävarna!' },
  { id: 'bouncy', icon: '🏀', name: 'Studsiga robotar', desc: 'Låg tyngdkraft och dubbelt så långa knuffar.' },
  { id: 'giant', icon: '🦍', name: 'Jättar', desc: 'Båda robotarna är jättestora hela matchen.' },
  { id: 'mini', icon: '🐜', name: 'Pyttesmå', desc: 'Båda robotarna är pyttesmå hela matchen.' },
  { id: 'turbo', icon: '⚡', name: 'Turbo', desc: 'Alla springer supersnabbt.' },
  { id: 'power', icon: '💥', name: 'Dubbel skada', desc: 'Varje slag gör dubbelt så ont.' },
];
let pendingVote = null;
function voteRule() { return game.voteRule && VOTE_RULES.find((r) => r.id === game.voteRule); }
function updateVoteRule(fighters) {
  const r = game.voteRule;
  if (!r) return;
  if (r === 'bouncy') game.gravityEvent = 0.45;
  for (const f of fighters) {
    if (!f || f.dead) continue;
    if (r === 'giant') f.giantT = 1;
    if (r === 'mini') { if (!(f.miniT > 0)) setMini(f, true); f.miniT = 1; }
    if (r === 'turbo') f.buffT = 1;
    if (r === 'power') f.powerT = 1;
  }
}
function voteInput(input) {
  if (game.voteRule !== 'punch' || !input) return input;
  return { ...input, shoot: false, special: false, super: false, ult: false };
}
function showVote() {
  if (!game.acct) return;
  game.phase = 'vote';
  showScreen('vote');
  byId('vote-status').textContent = '';
  const box = byId('vote-body');
  const opts = [...VOTE_RULES].sort(() => Math.random() - 0.5).slice(0, 3);
  box.replaceChildren(el('p', 'hint', 'Publiken röstar fram en regel för matchen! Heja på den du vill ha — din hejarramsa gör att fler röstar på den, men publiken bestämmer till slut.'));
  const row = el('div', 'tw-grid vote-grid');
  const bars = [];
  let locked = false;
  opts.forEach((r) => {
    const card = el('div', 'tw-card');
    card.style.setProperty('--tw', '#ffd93d');
    const bar = el('div', 'league-bar');
    const fill = el('div', 'league-fill');
    fill.style.width = '0%';
    fill.style.transition = 'width 0.25s';
    bar.append(fill);
    const btn = worldButton('📣 Heja!', () => vote(r));
    card.append(el('div', 'tw-icon', r.icon), el('b', '', r.name), el('span', 'hint', r.desc), bar, btn);
    bars.push({ r, fill, card, n: 0 });
    row.append(card);
  });
  box.append(row);
  function vote(mine) {
    if (locked) return;
    locked = true;
    for (const b of bars) b.card.querySelector('button').disabled = true;
    let left = 30;
    const tick = setInterval(() => {
      // Varje tick röstar en i publiken: den man hejar på har större chans.
      const w = bars.map((b) => (b.r === mine ? 1.6 : 1));
      let x = Math.random() * w.reduce((a, c) => a + c, 0);
      const pick = bars.find((b, i) => (x -= w[i]) < 0) || bars[0];
      pick.n += 1;
      for (const b of bars) b.fill.style.width = `${(b.n / 30) * 100 * 1.6}%`;
      left -= 1;
      if (left > 0) return;
      clearInterval(tick);
      const win = [...bars].sort((a, b) => b.n - a.n)[0];
      win.card.classList.add('on');
      byId('vote-status').textContent = `🎪 Publiken valde: ${win.r.icon} ${win.r.name}!`;
      pendingVote = win.r.id;
      Sound.quest && Sound.quest();
      setTimeout(() => { if (game.phase === 'vote') { showHub(); startMatch('vote'); } }, 1400);
    }, 70);
  }
}
byId('btn-vote-back').addEventListener('click', () => showHub());

// ---------- Spegelmatchen ----------
// Du möter en glasblank kopia av din egen robot — och den härmar dina attacker en kort stund senare.
function mirrorDef(def) {
  return { ...def, name: `Spegel-${def.name}`, skin: { ...(def.skin || {}), mat: { crystal: true } } };
}
const mirrorLog = [];
function mirrorInput(input, pIn, dt) {
  if (!game.mirror || !input) return input;
  mirrorLog.push({ t: 0, shoot: !!(pIn && pIn.shoot), special: !!(pIn && pIn.special), attack: !!(pIn && pIn.attack) });
  for (const e of mirrorLog) e.t += dt;
  while (mirrorLog.length && mirrorLog[0].t > 0.35) {
    const e = mirrorLog.shift();
    if (e.shoot || e.special || e.attack) return { ...input, shoot: input.shoot || e.shoot, special: input.special || e.special, attack: input.attack || e.attack };
  }
  return input;
}

// ---------- Bollkriget ----------
// Stora studsbollar rullar på banan. Slå till en boll så flyger den — träffar den motståndaren
// blir den omkullknuffad.
const BIGBALL_R = 34;
function setupBalls() {
  game.bigBalls = [0, 1, 2].map((i) => ({ x: W * (0.3 + i * 0.2), z: rand(-DEPTH * 0.5, DEPTH * 0.5), vx: 0, vz: 0, spin: 0, by: null, color: ['#ff5a5a', '#ffd93d', '#3ee8ff'][i] }));
}
function updateBalls(dt, fighters) {
  if (!game.bigBalls) return;
  for (const b of game.bigBalls) {
    b.x += b.vx * dt;
    b.z += b.vz * dt;
    const fr = Math.exp(-1.2 * dt);
    b.vx *= fr; b.vz *= fr;
    b.spin += (b.vx * dt) / BIGBALL_R;
    if (b.x < BIGBALL_R || b.x > AW() - BIGBALL_R) { b.vx = -b.vx * 0.8; b.x = clamp(b.x, BIGBALL_R, AW() - BIGBALL_R); }
    if (b.z < -DEPTH || b.z > DEPTH) { b.vz = -b.vz * 0.8; b.z = clamp(b.z, -DEPTH, DEPTH); }
    const speed = Math.hypot(b.vx, b.vz);
    if (speed < 120) b.by = null;
    for (const f of fighters) {
      if (!f || f.dead || f === game.ballF) continue;
      const dx = b.x - f.x;
      const dz = b.z - (f.z || 0);
      if (Math.abs(dx) > f.w / 2 + BIGBALL_R || Math.abs(dz) > f.d / 2 + BIGBALL_R || f.y < FLOOR - 90) continue;
      if (speed > 330 && b.by && b.by !== f) { // en snabb boll träffar
        hurt(f, 12, Math.sign(b.vx) || 1, 700, b.by);
        f.vy = -320;
        f.onGround = false;
        sparks(f.x, f.y - f.h * 0.5, b.color, 18, f.z);
        b.vx = -b.vx * 0.4; b.vz *= 0.4; b.by = null;
        game.shake = Math.max(game.shake, 0.3);
        continue;
      }
      const hitting = f.act && f.act.kind !== 'special' && f.act.t < f.act.dur * 0.7;
      if (hitting && b.by !== f) { // ett slag skickar iväg bollen
        b.vx = f.facing * 950;
        b.vz = (dz / 60) * 250;
        b.by = f;
        sparks(b.x, FLOOR - BIGBALL_R, b.color, 12, b.z);
      } else if (!hitting && speed < 330) { // man knuffar bollen framför sig
        b.vx += Math.sign(dx || f.facing) * 260 * dt * 8;
        b.vz += Math.sign(dz || 1) * 80 * dt * 8;
      }
    }
  }
}

// ---------- Borgstriden ----------
// Båda har en borg vid sin kant. Slå sönder motståndarens borg (slag, sparkar, specialattacker)
// så vinner du direkt.
const CASTLE_HP = 160;
function setupCastles() {
  game.castles = [
    { side: 'A', owner: game.player, x: 70, hp: CASTLE_HP, hitT: 0 },
    { side: 'B', owner: game.ai, x: AW() - 70, hp: CASTLE_HP, hitT: 0 },
  ];
  game.castleAiT = 0;
  game.castleAiGo = false;
}
function updateCastles(dt, fighters) {
  if (!game.castles) return;
  for (const c of game.castles) {
    c.hitT = Math.max(0, c.hitT - dt);
    const attacker = c.owner === game.player ? game.ai : game.player;
    const a = attacker.act;
    if (!a || a._castle || attacker.dead || a.t < a.dur * 0.3 || Math.abs(attacker.x - c.x) > 110) continue;
    a._castle = true;
    const dmg = (a.kind === 'special' ? 22 : 9) * (attacker.powerT > 0 ? 1.5 : 1) * (attacker.giantT > 0 ? 1.6 : 1);
    c.hp = Math.max(0, c.hp - dmg);
    c.hitT = 0.2;
    sparks(c.x, FLOOR - 80, '#d8c8a0', 14, 0);
    game.shake = Math.max(game.shake, 0.2);
    if (c.hp <= 0) {
      game.superBanner = { name: c.owner === game.player ? '🏰 DIN BORG RASADE!' : '🏰 DU KROSSADE DERAS BORG!', t: 2, mine: c.owner !== game.player };
      for (let i = 0; i < 60; i++) sparks(c.x + rand(-50, 50), FLOOR - rand(0, 160), '#b09870', 1, rand(-60, 60));
      c.owner.hp = 0;
      c.owner.dead = true;
    }
  }
}
// AI:n går då och då och slår på din borg i stället för på dig.
function castleInput(f, input, dt) {
  if (!game.castles || !input) return input;
  game.castleAiT -= dt;
  if (game.castleAiT <= 0) { game.castleAiT = rand(4, 7); game.castleAiGo = Math.random() < 0.5; }
  if (!game.castleAiGo) return input;
  const c = game.castles[0];
  const dx = c.x - f.x;
  if (Math.abs(dx) > 70) return { ...input, dir: Math.sign(dx), attack: false, depth: Math.abs(f.z) > 20 ? -Math.sign(f.z) : 0 };
  f.facing = Math.sign(dx) || -1;
  return { ...input, dir: 0, attack: Math.random() < 0.15 };
}

// ---------- Dag och natt ----------
// Var tolfte sekund blir det natt eller dag. På natten är mörka robotar och spöken starkare,
// på dagen eld-, gräs-, fe- och elrobotar.
const DAY_TYPES = ['eld', 'gräs', 'fe', 'elektrisk', 'flygande'];
const NIGHT_TYPES = ['mörk', 'spöke', 'psykisk', 'gift'];
const DAYNIGHT_EVERY = 12;
function updateDayNight(dt) {
  const d = game.dayNight;
  if (!d) return;
  d.t += dt;
  const night = Math.floor(d.t / DAYNIGHT_EVERY) % 2 === 1;
  if (night !== d.night) {
    d.night = night;
    game.superBanner = { name: night ? '🌙 NATT — mörka robotar och spöken blir starkare!' : '☀ DAG — eld, gräs, fe och el blir starkare!', t: 1.8, mine: true };
  }
}
function dayNightMul(source) {
  const d = game.dayNight;
  if (!d || !source || !source.def || !source.def.types) return 1;
  const t = source.def.types;
  const strong = (d.night ? NIGHT_TYPES : DAY_TYPES).some((x) => t.includes(x));
  const weak = (d.night ? DAY_TYPES : NIGHT_TYPES).some((x) => t.includes(x));
  return strong && !weak ? 1.3 : weak && !strong ? 0.8 : 1;
}

// ---------- Metallregnet ----------
// Skrotbitar regnar ner. Varje bit gör din robot större, tyngre och starkare (men lite långsammare).
const SCRAP_MAX = 8;
function updateScrap(dt) {
  const sc = game.scrapRain;
  if (!sc) return;
  sc.t -= dt;
  if (sc.t <= 0 && game.powerups.filter((pu) => pu.kind === 'skrot').length < 4) {
    sc.t = rand(1.8, 3);
    game.powerups.push({ kind: 'skrot', color: POWERUPS.skrot.color, x: rand(W * 0.1, W * 0.9), z: rand(-DEPTH * 0.7, DEPTH * 0.7), y: FLOOR - 520, vy: 0, t: 0 });
  }
}
const scrapSize = (f) => 1 + 0.07 * (f.scrap || 0);

// ---------- Busmatchen ----------
// Båda robotarna lägger ut busfällor bakom sig: bananskal (halkar), fjädrar (flyger upp)
// och tryckluftshorn (en stöt bakåt). Fällorna tar bara den andra roboten.
const PRANKS = {
  banana: { icon: '🍌', name: 'BANANSKAL' },
  spring: { icon: '🌀', name: 'FJÄDER' },
  horn: { icon: '📯', name: 'TRYCKLUFTSHORN' },
};
function updatePranks(dt, fighters) {
  const pr = game.pranks;
  if (!pr) return;
  for (const f of fighters) {
    if (!f || f.dead) continue;
    f.prankT = (f.prankT ?? rand(1.5, 3)) - dt;
    if (f.prankT <= 0 && f.onGround) {
      f.prankT = rand(3.5, 5.5);
      const kinds = Object.keys(PRANKS);
      if (pr.traps.filter((t) => t.by === f).length >= 3) pr.traps.splice(pr.traps.findIndex((t) => t.by === f), 1);
      pr.traps.push({ kind: kinds[Math.floor(Math.random() * kinds.length)], by: f, x: clamp(f.x - f.facing * 50, 30, AW() - 30), z: f.z || 0, t: 0, arm: 0.8 });
    }
  }
  for (const t of pr.traps) {
    t.t += dt;
    if (t.t < t.arm) continue;
    const f = fighters.find((x) => x && !x.dead && x !== t.by && x.onGround && Math.abs(x.x - t.x) < 30 && Math.abs((x.z || 0) - t.z) < 30);
    if (!f) continue;
    t.done = true;
    if (t.kind === 'banana') { f.frozenT = Math.max(f.frozenT, 0.9); f.vy = -260; f.onGround = false; f.kx = f.facing * 500; hurt(f, 5, f.facing, 0, t.by); }
    if (t.kind === 'spring') { f.vy = -1000; f.onGround = false; sparks(t.x, FLOOR - 10, '#c0c8d8', 14, t.z); }
    if (t.kind === 'horn') { hurt(f, 7, Math.sign(f.x - t.x) || 1, 950, t.by); for (let i = 0; i < 16; i++) game.particles.push({ x: t.x, y: FLOOR - 30, z: t.z, vx: rand(-300, 300), vy: rand(-250, -50), vz: rand(-80, 80), life: 0.5, max: 0.5, color: '#ffffff', float: true }); }
    game.superBanner = { name: `${PRANKS[t.kind].icon} ${f === game.player ? 'DU' : f.def.name.toUpperCase()} GICK PÅ ETT ${PRANKS[t.kind].name}!`, t: 1.2, mine: f !== game.player };
    Sound.hit && Sound.hit();
  }
  pr.traps = pr.traps.filter((t) => !t.done && t.t < 14);
}

// ---------- Tärningsstriden ----------
// Var tolfte sekund kastas en stor tärning — och den kan bestämma nästan vad som helst.
const DICE_FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
const DICE_EVERY = 12;
const DICE_RULES = [
  { name: 'JÄTTESTORA ROBOTAR', on: (fs) => fs.forEach((f) => { f.giantT = DICE_EVERY; }) },
  { name: 'PYTTESMÅ ROBOTAR', on: (fs) => fs.forEach((f) => { f.miniT = DICE_EVERY; setMini(f, true); }) },
  { name: 'INGEN TYNGDKRAFT', on: () => { game.gravityEvent = 0.35; } },
  { name: 'DUBBEL FART', on: (fs) => fs.forEach((f) => { f.buffT = DICE_EVERY; }) },
  { name: 'DUBBEL SKADA', on: (fs) => fs.forEach((f) => { f.powerT = DICE_EVERY; }) },
  { name: 'ALLA FÅR LIV', on: (fs) => fs.forEach((f) => { f.hp = Math.min(f.maxHp, f.hp + f.maxHp * 0.25); sparks(f.x, f.y - f.h * 0.5, '#3ddc84', 20, f.z); }) },
  { name: 'SPÖKEN — ALLA BLIR OSYNLIGA', on: () => { game.ghost = { t: 5, hidden: false }; }, off: (fs) => { game.ghost = null; fs.forEach((f) => { f.ghostT = 0; }); } },
  { name: 'FRYSSTRID', on: () => { game.freezeFight = true; }, off: (fs) => { game.freezeFight = false; fs.forEach((f) => { f.ice = 0; f.iceBlock = false; }); } },
  { name: 'KRISTALLREGN', on: () => { game.crystal = { t: 0 }; }, off: () => { game.crystal = null; game.powerups = game.powerups.filter((p) => p.kind !== 'kristall'); } },
  { name: 'STUDSBOLLAR', on: () => setupBalls(), off: () => { game.bigBalls = null; } },
  { name: 'METALLREGN', on: () => { game.scrapRain = { t: 0 }; }, off: () => { game.scrapRain = null; } },
  { name: 'BUSFÄLLOR', on: () => { game.pranks = { traps: [] }; }, off: () => { game.pranks = null; } },
  { name: 'NATT — MÖRKA ROBOTAR STARKARE', on: () => { game.dayNight = { t: DAYNIGHT_EVERY, night: true }; }, off: () => { game.dayNight = null; } },
  { name: 'BYT PLATS', on: (fs) => { const [a, b] = fs; [a.x, b.x] = [b.x, a.x]; [a.z, b.z] = [b.z, a.z]; } },
  { name: 'EN TORNADO', on: () => { game.mapEvent = { kind: 'tornado', t: 0, ...MAP_EVENTS.tornado, side: Math.random() < 0.5 ? -1 : 1, tick: 0 }; } },
  { name: 'BARA SPECIALATTACKER', tick: (fs) => fs.forEach((f) => { f.energy = MAX_ENERGY; }) },
];
function updateDice(dt, fighters) {
  const d = game.dice;
  if (!d) return;
  const fs = fighters.filter((f) => f && !f.dead);
  d.t -= dt;
  if (d.t <= 0) {
    if (d.rule) { chaosOff(fighters); if (d.rule.off) d.rule.off(fighters); }
    const pool = DICE_RULES.filter((r) => r !== d.rule);
    d.rule = pool[Math.floor(Math.random() * pool.length)];
    d.face = DICE_FACES[Math.floor(Math.random() * 6)];
    d.t = DICE_EVERY;
    if (d.rule.on) d.rule.on(fs);
    game.superBanner = { name: `🎲 ${d.face} ${d.rule.name}!`, t: 2, mine: true };
    Sound.bossPhase();
  }
  if (d.rule && d.rule.tick) d.rule.tick(fs);
}

// ---------- Mästarnas turnering ----------
const MASTERS_INFO = {
  tornado: '🌪 Tornadodalen', freeze: '🧊 Frysstriden', balls: '⚽ Bollkriget', castle: '🏰 Borgstriden', zombie: '🧟 Robotzombier',
};
function showMTour() {
  if (!game.acct) return;
  game.phase = 'mtour';
  showScreen('mtour');
  const ms = game.acct.mtour || { stage: 0, wins: 0 };
  byId('mtour-status').textContent = '';
  const list = el('div', 'masters-list');
  Shared.MASTERS_MODES.forEach((m, i) => {
    const row = el('div', `masters-row${i < ms.stage ? ' done' : i === ms.stage ? ' now' : ''}`);
    row.append(el('b', '', `${i + 1}.`), el('span', '', MASTERS_INFO[m] || m), el('span', 'hint', i < ms.stage ? '✅ klar' : i === ms.stage ? '⬅ nästa' : ''));
    list.append(row);
  });
  byId('mtour-body').replaceChildren(
    el('p', 'hint', `Fem specialmatcher i rad mot allt starkare motståndare. Förlorar du börjar du om från början. Klarar du alla får du ${Shared.MASTERS_COINS} 🪙, ${Shared.MASTERS_BOXES} lådor och medaljen 🏆 Mästarnas mästare!`),
    list,
    el('p', 'hint', ms.wins ? `Du har vunnit turneringen ${ms.wins} ${ms.wins === 1 ? 'gång' : 'gånger'}.` : 'Ingen har vunnit den än på ditt konto — bli den första!'),
    worldButton(ms.stage ? `▶ Fortsätt — match ${ms.stage + 1}` : '▶ Starta turneringen', () => { showHub(); startMatch('masters'); }),
  );
}
byId('btn-mtour-back').addEventListener('click', () => showHub());

// ---------- Robotrace ----------
// Fyra robotar springer från vänster till mållinjen längst till höger. Lådor hoppar man över,
// höga väggar och pelare går man runt, studsmattor skjuter en högt och lava bränner. Slag gör
// ingen skada i racet men knuffar undan. Först i mål vinner (game.miniOver).
const RACE_W = 3600;
const RACE_FINISH = RACE_W - 140;
const RACE_LANES = [-150, -50, 50, 150];
const RACE_ARENA = {
  id: 'race', name: 'Racebanan', hint: 'Spring till mållinjen längst till höger! Hoppa över lådorna.', width: RACE_W,
  gravityMul: 1, speedMul: 1, dmgMul: 1, sky: '#0a1a2a', ground: '#06101a', line: '#ffd93d',
  obstacles: [
    { x: 450, z: -100, w: 50, d: 50, h: 55, kind: 'crate' },
    { x: 450, z: 100, w: 50, d: 50, h: 55, kind: 'crate' },
    { x: 800, z: 0, w: 50, d: 200, h: 55, kind: 'crate' },
    { x: 1150, z: -120, w: 28, d: 200, h: 140, kind: 'wall' },
    { x: 1500, z: 120, w: 28, d: 200, h: 140, kind: 'wall' },
    { x: 1850, z: -60, w: 50, d: 50, h: 55, kind: 'crate' },
    { x: 1850, z: 120, w: 50, d: 50, h: 55, kind: 'crate' },
    { x: 2250, z: 0, w: 60, d: 60, h: 200, kind: 'pillar' },
    { x: 2650, z: -150, w: 50, d: 120, h: 55, kind: 'crate' },
    { x: 2650, z: 100, w: 50, d: 120, h: 55, kind: 'crate' },
    { x: 3000, z: 0, w: 28, d: 260, h: 140, kind: 'wall' },
    // Målportens stolpar.
    { x: RACE_FINISH, z: -215, w: 18, d: 18, h: 220, kind: 'pillar' },
    { x: RACE_FINISH, z: 215, w: 18, d: 18, h: 220, kind: 'pillar' },
  ],
  traps: [
    { kind: 'spring', x: 620, z: -150, r: 30 },
    { kind: 'spring', x: 1330, z: 0, r: 34 },
    { kind: 'lava', x: 2000, z: 30, r: 55 },
    { kind: 'spring', x: 2450, z: 150, r: 30 },
    { kind: 'saw', x: 2820, z: 0, range: 160, speed: 1.6, phase: 0 },
  ],
};
const racers = () => [game.player, game.ai, ...game.foes.map((x) => x.f)];
const isRaceMini = () => game.mini === 'race' || game.mini === 'hinder';
const raceFinish = () => (game.mini === 'hinder' ? HINDER_W : RACE_W) - 140;

// ---------- Hinderbanan ----------
// Som racet men längre och mycket svårare: lavagölar med smala passager, sågar, höga väggar
// (studsmattorna tar en över) och flaggor (HINDER_CHECKPOINTS). Ramlar man i lavan åker man
// tillbaka till senaste flaggan man passerat.
const HINDER_W = 4400;
const HINDER_CHECKPOINTS = [1150, 2250, 3350];
const HINDER_ARENA = {
  id: 'hinder', name: 'Hinderbanan', hint: 'Spring till mål! Lava skickar dig tillbaka till senaste flaggan. Studsmattorna tar dig över väggarna.', width: HINDER_W,
  gravityMul: 1, speedMul: 1, dmgMul: 1, sky: '#1a0a0a', ground: '#140806', line: '#ff7a1a',
  obstacles: [
    { x: 420, z: -60, w: 50, d: 120, h: 55, kind: 'crate' },
    { x: 560, z: 80, w: 50, d: 120, h: 55, kind: 'crate' },
    { x: 900, z: -100, w: 28, d: 260, h: 140, kind: 'wall' },
    { x: 1800, z: 0, w: 50, d: 300, h: 55, kind: 'crate' },
    { x: 2050, z: 100, w: 28, d: 260, h: 140, kind: 'wall' },
    { x: 3100, z: 0, w: 60, d: 60, h: 200, kind: 'pillar' },
    { x: 3800, z: -110, w: 50, d: 100, h: 55, kind: 'crate' },
    { x: 3800, z: 110, w: 50, d: 100, h: 55, kind: 'crate' },
    // Flaggstolpar vid checkpointerna och målportens stolpar.
    ...HINDER_CHECKPOINTS.flatMap((x) => [{ x, z: -222, w: 10, d: 10, h: 150, kind: 'pillar' }, { x, z: 222, w: 10, d: 10, h: 150, kind: 'pillar' }]),
    { x: HINDER_W - 140, z: -215, w: 18, d: 18, h: 220, kind: 'pillar' },
    { x: HINDER_W - 140, z: 215, w: 18, d: 18, h: 220, kind: 'pillar' },
  ],
  traps: [
    { kind: 'spring', x: 820, z: -150, r: 32 },
    { kind: 'lava', x: 1300, z: 120, r: 70 },
    { kind: 'lava', x: 1300, z: -100, r: 70 },
    { kind: 'saw', x: 1600, z: 0, range: 180, speed: 2, phase: 0 },
    { kind: 'spring', x: 1970, z: 150, r: 32 },
    { kind: 'lava', x: 2500, z: -150, r: 50 },
    { kind: 'lava', x: 2500, z: 0, r: 50 },
    { kind: 'lava', x: 2500, z: 150, r: 50 },
    { kind: 'saw', x: 2800, z: 0, range: 170, speed: 1.8, phase: 0 },
    { kind: 'saw', x: 2950, z: 0, range: 170, speed: 1.8, phase: 1.6 },
    { kind: 'spring', x: 3440, z: 0, r: 34 },
    { kind: 'lava', x: 3560, z: 0, r: 90 },
    { kind: 'saw', x: 4000, z: 0, range: 190, speed: 2.4, phase: 0.5 },
  ],
};
function hinderLava(f) {
  const cp = f.checkpoint || 80;
  sparks(f.x, f.y - 6, '#ff5a1a', 20, f.z);
  f.x = cp + 40;
  f.z = rand(-60, 60);
  f.y = FLOOR;
  f.vy = 0;
  f.kx = 0;
  f.invuln = 0.8;
  if (f === game.player) { game.superBanner = { name: '🔥 LAVA! Tillbaka till flaggan', t: 1.2, mine: false }; Sound.hit && Sound.hit(); }
}
function setupRace() {
  const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !r.holiday && !r.night && r.rarity !== 'super' && r.id !== 'wildcard' && !r.mimic);
  const pick = () => pool[Math.floor(Math.random() * pool.length)];
  game.allies = [];
  game.foes = [pick(), pick()].map((def) => ({ f: new Fighter(def, 80, 1), brain: makeBrain(skillForLevel(game.acct.level)) }));
  racers().forEach((f, i) => { f.x = 80; f.z = RACE_LANES[i]; f.y = FLOOR; f.side = f === game.player ? 'A' : 'B'; });
  // En osynlig punkt bortom mål som robotarna "tittar mot" när ingen är nära.
  game.raceGoal = new Fighter(robotById.bolt, raceFinish() + 740, -1);
  for (const f of racers()) f.checkpoint = 80;
  game.raceGoal.invuln = 1e9;
  game.raceDone = [];
  hud.namePlayer.textContent = `DU · ${displayName(game.player.def, true)}`;
}
// Närmaste racer framför (eller bredvid) inom räckhåll, annars målet.
function raceTarget(f) {
  let best = null;
  for (const o of racers()) {
    if (o === f || o.dead) continue;
    const dx = o.x - f.x;
    if (dx > -30 && dx < 130 && Math.abs(o.z - f.z) < 60 && (!best || dx < best.x - f.x)) best = o;
  }
  return best || game.raceGoal;
}
function raceInput(f, dt) {
  const sp = brainOf(f).skill.speed * 0.9;
  f.raceT = (f.raceT || 0) - dt;
  const ahead = obstacleAt(f.x + 70, f.z, 1, 10);
  const low = ahead && ahead.h <= 60;
  const lava = (game.arena.traps || []).some((t) => t.kind === 'lava' && t.x - f.x > 0 && t.x - f.x < 110 && Math.abs(t.z - f.z) < t.r + 10);
  let depth = 0;
  if ((ahead && !low) || lava) {
    // Gå runt: välj den sida där det är fritt längre fram.
    if (!f.dodgeZ || f.raceT <= 0) {
      const free = [-140, 140].map((dz) => f.z + dz).filter((z) => Math.abs(z) < DEPTH - 20 && !obstacleAt(f.x + 70, z, 1, 10));
      f.dodgeZ = free.length ? free[Math.floor(Math.random() * free.length)] : -f.z;
      f.raceT = 0.8;
    }
  } else if (f.raceT <= 0) f.dodgeZ = null;
  if (f.dodgeZ != null) depth = Math.abs(f.dodgeZ - f.z) > 8 ? Math.sign(f.dodgeZ - f.z) * sp : 0;
  const t = raceTarget(f);
  const attack = t !== game.raceGoal && Math.random() < 1.5 * dt;
  return { ...IDLE, dir: (f.dodgeZ != null && ahead && !low) ? 0.3 * sp : sp, depth, jump: low && f.onGround, attack };
}
function stepRace(dt, fighting) {
  const { player } = game;
  player.step(dt, fighting ? { ...playerInput(), ult: false } : IDLE, raceTarget(player), fighting);
  for (const x of [game.ai, ...game.foes.map((y) => y.f)]) x.step(dt, fighting ? raceInput(x, dt) : IDLE, raceTarget(x), fighting);
  const all = racers();
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) separate(all[i], all[j]);
  for (const f of all) {
    if (f.dead) { f.dead = false; f.hp = f.maxHp; } // ingen kan "dö" i racet
    if (game.mini === 'hinder') {
      const cp = HINDER_CHECKPOINTS.filter((x) => f.x >= x).pop();
      if (cp && cp > (f.checkpoint || 80)) {
        f.checkpoint = cp;
        if (f === player) { game.superBanner = { name: '🚩 FLAGGA! Hit kommer du tillbaka om du ramlar i lavan', t: 1.4, mine: true }; Sound.quest && Sound.quest(); }
      }
    }
    if (fighting && f.x >= raceFinish() && !game.raceDone.includes(f)) {
      game.raceDone.push(f);
      sparks(f.x, f.y - f.h, '#ffd93d', 30, f.z);
      if (game.raceDone.length === 1) {
        game.miniOver = f === player ? 'A' : 'B';
        game.superBanner = { name: f === player ? '🏁 DU VANN RACET!' : `🏁 ${f.def.name} kom först!`, t: 2, mine: f === player };
      }
    }
  }
  const place = 1 + all.filter((f) => f !== player && f.x > player.x).length;
  game.racePlace = game.raceDone.includes(player) ? game.raceDone.indexOf(player) + 1 : place;
  hud.nameAi.textContent = `🏁 PLATS ${game.racePlace}/${all.length} · ${Math.max(0, Math.round((raceFinish() - player.x) / 10))} m kvar`;
}

// ---------- Grottäventyret ----------
// Sju rum i rad (se startCave i shared.js): strider mot grottmonster, kistor, ett fällrum och
// grottbossen längst in. Skärmen visar vägen genom grottan och vad som väntar i nästa rum.
const CAVE_ROOM = {
  fight: { icon: '👾', name: 'Grottmonster' },
  trap: { icon: '🔥', name: 'Fällrummet' },
  chest: { icon: '💰', name: 'Skattkista' },
  boss: { icon: '💀', name: 'Grottbossen' },
};
const caveTier = (at, room) => (room === 'boss'
  ? { skill: BOSS_TIERS.hard.skill, enrageMax: 2.5, enrageSeconds: 50, hpMul: 2.5 }
  : { skill: BOSS_TIERS.medium.skill, enrageMax: 1.5 + at * 0.2, enrageSeconds: 60, hpMul: 1 + at * 0.15 });
function showCave(message) {
  if (!game.acct) return;
  game.phase = 'cave';
  showScreen('cave');
  byId('cave-status').textContent = message || '';
  const box = byId('cave-body');
  box.replaceChildren();
  const c = game.acct.cave;
  if (!c) {
    box.append(el('p', 'hint', `Gå ner i den mörka grottan! ${Shared.CAVE_ROOMS} rum med grottmonster, skattkistor och fällor — och grottbossen längst in. Förlorar du en strid måste du ut, men du behåller allt du hittat. Grottbossen ger ${Shared.CAVE_BOSS_COINS} mynt och ${Shared.CAVE_BOSS_BOXES} lådor!`));
    box.append(worldButton('🕳 Gå in i grottan', async () => {
      try { const r = await net.caveStart(); applyAcct(r.acct); } catch (e) { showCave(e.message); return; }
      showCave('Du klev in i grottan... det är mörkt här!');
    }));
    return;
  }
  const path = el('div', 'cave-path');
  c.rooms.forEach((room, i) => {
    const R = CAVE_ROOM[room];
    const known = i <= c.at;
    const cell = el('div', `cave-room${i < c.at ? ' done' : i === c.at ? ' here' : ''}`, i < c.at ? '✓' : known ? R.icon : room === 'boss' ? '💀' : '❓');
    cell.title = known || room === 'boss' ? R.name : 'Okänt rum';
    path.append(cell);
  });
  box.append(path);
  const room = c.rooms[c.at];
  const R = CAVE_ROOM[room];
  box.append(el('p', 'xmas-count', `Rum ${c.at + 1} av ${c.rooms.length}: ${R.icon} ${R.name}`));
  const buttons = el('div', 'buttons');
  if (room === 'chest') {
    box.append(el('p', 'hint', 'En gammal skattkista står i hörnet. Vad finns i den?'));
    buttons.append(worldButton('💰 Öppna kistan', async () => {
      let r;
      try { r = await net.caveChest(); applyAcct(r.acct); } catch (e) { showCave(e.message); return; }
      Sound.quest && Sound.quest();
      showCave(r.prize.boxes ? `Kistan innehöll ${r.prize.boxes} låda! 🎁` : `Kistan innehöll ${r.prize.coins} mynt! 🪙`);
    }));
  } else {
    const opp = robotById[c.opps[c.at]];
    box.append(el('p', 'hint', room === 'boss' ? `${opp.name} vaktar grottans skatt. Den är mycket starkare än de andra!`
      : room === 'trap' ? `${opp.name} väntar i ett rum fullt av lava och sågklingor. Se var du går!`
      : `${opp.name} spärrar vägen!`));
    buttons.append(worldButton(`⚔ Slåss mot ${opp.name}`, () => startMatch('cave')));
  }
  buttons.append(worldButton('🚪 Gå ut ur grottan', async () => {
    try { const r = await net.caveLeave(); applyAcct(r.acct); } catch (e) { showCave(e.message); return; }
    showCave('Du gick ut ur grottan. Välkommen tillbaka när du vill!');
  }, { secondary: true }));
  box.append(buttons);
}
byId('btn-cave-back').addEventListener('click', showHub);

// ---------- Robotquizet ----------
// Frågor om robotarna. Rätt svar ger mynt (högst Shared.QUIZ_MAX rätt per dag).
async function showQuiz(message) {
  if (!game.acct) return;
  game.phase = 'quiz';
  showScreen('quiz');
  byId('quiz-status').textContent = message || '';
  const box = byId('quiz-body');
  box.replaceChildren(el('p', 'hint', `Svara rätt och få ${Shared.QUIZ_COINS} mynt! Du kan få mynt för ${game.acct.quizLeft} rätt svar till i dag.`));
  let r;
  try { r = await net.quizNew(); applyAcct(r.acct); } catch (e) { box.append(el('p', 'xmas-count', e.message)); return; }
  const q = r.quiz;
  box.append(el('p', 'quiz-q', `🧠 ${q.q}`));
  const opts = el('div', 'quiz-options');
  q.options.forEach((text, i) => {
    const b = el('button', 'quiz-option', text);
    b.type = 'button';
    b.addEventListener('click', async () => {
      for (const x of opts.children) x.disabled = true;
      let a;
      try { a = await net.quizAnswer(i); applyAcct(a.acct); } catch (e) { byId('quiz-status').textContent = e.message; return; }
      const ans = a.answer;
      opts.children[ans.answer].classList.add('right');
      if (!ans.right) b.classList.add('wrong');
      byId('quiz-status').textContent = ans.right ? `✅ Rätt!${ans.coins ? ` +${ans.coins} 🪙` : ''}` : `❌ Fel — rätt svar var "${q.options[ans.answer]}".`;
      if (ans.right && Sound.quest) Sound.quest();
      const next = worldButton('➡ Nästa fråga', () => showQuiz());
      box.append(next);
      next.focus();
    });
    opts.append(b);
  });
  box.append(opts);
}
byId('btn-quiz-back').addEventListener('click', showHub);

// ---------- Vänlistan ----------
// Lägg till kompisar med användarnamn, se vem som är inne och utmana dem direkt: en vänmatch
// skapas och kompisen får en ruta med "Gå med" (se pollWorld och api/world friend-invite).
async function showFriends(message) {
  if (!game.acct) return;
  game.phase = 'friends';
  showScreen('friends');
  byId('friends-status').textContent = message || '';
  const box = byId('friends-body');
  const api = worldApi();
  if (!api || net.kind !== 'remote') { box.replaceChildren(el('p', 'hint', 'Logga in för att ha en vänlista!')); return; }
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  let r;
  try { r = await api.friends(); } catch (e) { box.replaceChildren(el('p', 'hint', 'Vänlistan går inte att hämta just nu.')); return; }
  if (game.phase !== 'friends') return;
  renderFriends(r.friends);
}
function renderFriends(friends) {
  const box = byId('friends-body');
  box.replaceChildren();
  const add = el('div', 'buttons');
  const input = el('input');
  input.placeholder = 'Kompisens användarnamn';
  input.maxLength = 16;
  const doAdd = async () => {
    try { const r = await net.friendAdd(input.value); renderFriends(r.friends); byId('friends-status').textContent = `${input.value.trim()} är tillagd! 🎉`; } catch (e) { byId('friends-status').textContent = e.message; }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });
  add.append(input, worldButton('➕ Lägg till', doAdd));
  box.append(add);
  if (!friends.length) { box.append(el('p', 'hint', 'Du har inga kompisar i listan än. Skriv en kompis användarnamn ovanför!')); return; }
  const online = friends.filter((f) => f.online).length;
  box.append(el('p', 'hint', `🏴 Raida en kompis: slåss mot kompisens försvarare (roboten kompisen har vald) även när kompisen inte är inne. Vinst ger ${Shared.RAID_COINS} mynt — en gång per kompis och dag. Kompisen förlorar ingenting.`));
  const log = el('div', 'raid-log');
  box.append(log);
  net.raidLog().then((r) => {
    if (!r.log.length) return;
    log.append(el('p', 'quests-title', '🛡 Senaste raiderna mot dig'));
    for (const x of r.log.slice(0, 5)) log.append(el('p', 'hint', x.won ? `⚔ ${x.by} besegrade din försvarare med ${(robotById[x.robot] || {}).name || x.robot}` : `🛡 Din försvarare stoppade ${x.by}!`));
  }).catch(() => {});
  box.append(el('p', 'quests-title', `👫 Dina kompisar (${online} inne just nu)`));
  for (const f of friends) {
    const row = el('div', 'friend-row');
    const ago = f.lastSeen ? Math.round((Date.now() - f.lastSeen) / 60000) : null;
    row.append(el('span', `friend-dot${f.online ? ' on' : ''}`), el('b', '', f.name), el('span', 'hint', f.online ? `inne nu · nivå ${f.level}` : ago === null ? `nivå ${f.level}` : `sågs för ${ago < 60 ? `${ago} min` : ago < 1440 ? `${Math.round(ago / 60)} tim` : `${Math.round(ago / 1440)} dagar`} sedan · nivå ${f.level}`));
    const acts = el('span', 'friend-acts');
    if (f.online && roomCap) acts.append(worldButton('⚔ Utmana', () => inviteFriend(f.name)));
    acts.append(worldButton('🏴 Raida', () => raidFriend(f.name), { secondary: true }));
    acts.append(worldButton('✖', async () => {
      try { const r = await net.friendRemove(f.name); renderFriends(r.friends); } catch (e) { byId('friends-status').textContent = e.message; }
    }, { secondary: true }));
    row.append(acts);
    box.append(row);
  }
}
async function inviteFriend(name) {
  showFriend();
  await createFriendRoom();
  if (!friendRoom) return;
  const code = byId('friend-code-text').textContent.trim().toLowerCase();
  try {
    await net.friendInvite(name, code);
    friendMessage(`Väntar på att ${name} går med... (inbjudan gäller i en minut)`);
  } catch (e) {
    friendMessage(e.message);
  }
}
byId('btn-friends-back').addEventListener('click', showHub);

// En kompis bjuder in till en vänmatch: en ruta med "Gå med" / "Inte nu".
let inviteSeen = '';
function showFriendInvite(inv) {
  const id = `${inv.from}:${inv.at}`;
  if (inviteSeen === id) return;
  inviteSeen = id;
  let box = byId('invite-prompt');
  if (!box) {
    box = el('div', 'invite-prompt');
    box.id = 'invite-prompt';
    document.body.append(box);
  }
  box.replaceChildren(el('p', 'boss-title', `⚔ ${inv.from} vill spela med dig!`));
  const buttons = el('div', 'buttons');
  buttons.append(worldButton('Gå med', () => {
    box.hidden = true;
    showFriend();
    byId('friend-code-input').value = inv.room;
    joinFriendRoom();
  }), worldButton('Inte nu', () => { box.hidden = true; }, { secondary: true }));
  box.append(buttons);
  box.hidden = false;
  setTimeout(() => { if (inviteSeen === id) box.hidden = true; }, 45000);
}

// ---------- Världsbossen ----------
// Alla spelare slåss mot samma boss hela veckan; varje match drar av den skada man gjorde från
// bossens gemensamma liv (se WORLDBOSS_HP i shared.js och api/world worldboss). När den fallit
// hämtar alla som hjälpt till sitt pris.
const WORLD_TIER = { skill: ROYAL_TIERS.queen.skill, enrageMax: 2.5, enrageSeconds: 60, hpMul: 8 };
async function showWorldBoss(message) {
  if (!game.acct) return;
  game.phase = 'wboss';
  showScreen('wboss');
  byId('wboss-status').textContent = message || '';
  const box = byId('wboss-body');
  const api = worldApi();
  if (!api) { box.replaceChildren(el('p', 'hint', 'Logga in för att slåss mot världsbossen tillsammans med alla andra!')); return; }
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  let st;
  try { st = await api.worldBoss(); } catch (e) { box.replaceChildren(el('p', 'hint', 'Världsbossen går inte att hämta just nu.')); return; }
  if (game.phase !== 'wboss') return;
  box.replaceChildren();
  const w = st.cur;
  const def = robotById[w.boss];
  box.append(createCard(myDef(def), { compact: true }));
  box.append(el('p', 'xmas-count', w.dead ? `💀 ${def.name} har fallit!${w.killer ? ` Sista slaget: ${w.killer}` : ''}` : `❤ ${w.hp.toLocaleString('sv-SE')} / ${w.maxHp.toLocaleString('sv-SE')} liv kvar · ${st.daysLeft} ${st.daysLeft === 1 ? 'dag' : 'dagar'} kvar`));
  const bar = el('div', 'league-bar');
  const fill = el('div', 'league-fill');
  fill.style.width = `${(100 * w.hp) / w.maxHp}%`;
  fill.style.background = '#ff5a1f';
  bar.append(fill);
  box.append(bar);
  box.append(el('p', 'hint', w.myDmg ? `Du har gjort ${w.myDmg} skada den här veckan.` : 'Du har inte slagit världsbossen än den här veckan.'));
  const buttons = el('div', 'buttons');
  if (!w.dead) buttons.append(worldButton(`⚔ Slåss mot ${def.name}`, () => startMatch('worldboss')));
  const claim = [w, st.last].find((x) => x.canClaim);
  if (claim) {
    buttons.append(worldButton(`🎁 Hämta priset (${Shared.WORLDBOSS_COINS} mynt + ${Shared.WORLDBOSS_BOXES} lådor)`, async () => {
      try { const r = await api.worldBossClaim(); applyAcct(r.acct); } catch (e) { showWorldBoss(e.message); return; }
      celebrate('🌋 VÄRLDSBOSSEN BESEGRAD!', `Du fick ${Shared.WORLDBOSS_COINS} mynt och ${Shared.WORLDBOSS_BOXES} lådor för att du hjälpte till!`, true);
      showWorldBoss('Priset är ditt!');
    }));
  }
  box.append(buttons);
  box.append(el('p', 'hint', `Alla spelare slåss mot samma boss hela veckan. Varje match drar av skadan du gör (högst ${Shared.WORLDBOSS_FIGHT_MAX} per match). När bossen fallit får alla som hjälpt till ${Shared.WORLDBOSS_COINS} mynt och ${Shared.WORLDBOSS_BOXES} lådor. En ny boss kommer varje måndag.`));
  if (w.top.length) {
    box.append(el('p', 'quests-title', '🔥 Hårdast slag den här veckan'));
    const list = el('ol', 'tops-list');
    for (const t of w.top) list.append(el('li', t.name === net.username ? 'me' : '', `${t.name} — ${t.dmg} skada`));
    box.append(list);
  }
  if (st.last.top.length) {
    box.append(el('p', 'hint', `Förra veckan: ${robotById[st.last.boss].name} ${st.last.dead ? 'föll' : `klarade sig med ${st.last.hp} liv kvar`}.`));
  }
}
byId('btn-wboss-back').addEventListener('click', showHub);

// Eventpassets pris som text.
function passRewardText(r, h) {
  if (r.robot) return invCount(r.robot) > 0 ? `${robotById[r.robot].name} (gudomlig!)` : 'en hemlig gudomlig robot!';
  if (r.gifts) return `${h.art} ${h.gift}`;
  return seasonRewardText(r);
}

// Eventpasset: tolv steg, mätare till nästa och vad alla steg ger.
function renderPass(box, h) {
  const p = h.pass;
  box.append(el('p', 'quests-title', `🎟 ${h.name}-passet: steg ${p.level} av ${p.max}`));
  const row = el('div', 'quest');
  const bar = el('span', 'qbar');
  bar.append(el('i'));
  bar.firstChild.style.width = `${p.level >= p.max ? 100 : (100 * p.pts) / p.need}%`;
  row.append(el('span', 'qname', p.level >= p.max ? '🏆 Du har klarat hela passet!' : `Nästa steg ger ${passRewardText(p.steps[p.level], h)}`),
    el('span', 'qprog', p.level >= p.max ? 'MAX' : `${p.pts}/${p.need}`), bar);
  box.append(row);
  const ladder = el('div', 'league-ladder');
  p.steps.forEach((r, i) => {
    const step = el('span', `league-step${i < p.level ? ' here' : ''}`, `${i < p.level ? '✓' : i + 1}. ${passRewardText(r, h)}`);
    if (r.robot) step.style.borderColor = '#ffd93d';
    ladder.append(step);
  });
  box.append(ladder, el('p', 'hint', `Varje match under ${h.name} ger poäng: ${Shared.HPASS_POINTS.loss} för förlust, ${Shared.HPASS_POINTS.win} för vinst och ${Shared.HPASS_POINTS.boss} för vinst mot ${robotById[h.boss].name}.`));
}

// ---------- Eventen: olika saker olika tider på året ----------
// Drakfest, påsk, midsommar, sommarlov, halloween och jul (se HOLIDAYS i shared.js). Varje
// event har en egen plats i staden: en gåva om dagen, eventets boss att slåss mot (varje vinst =
// en gåva) och robotar som bara finns i eventets gåvor.
const plural = (n, h) => (n === 1 ? h.gift : h.gifts);
function showHoliday(message) {
  if (!game.acct) return;
  game.phase = 'xmas';
  showScreen('xmas');
  const h = holidayNow();
  byId('xmas-status').textContent = message || '';
  const box = byId('xmas-body');
  box.replaceChildren();
  if (!h) { byId('xmas-title').textContent = '🎉 Event'; byId('xmas-intro').textContent = ''; box.append(el('p', 'hint', 'Inget event just nu.')); return; }
  byId('xmas-title').textContent = `${h.emoji} ${h.place}`;
  byId('xmas-intro').textContent = h.intro;
  const boss = robotById[h.boss];
  let countdown = '';
  if (h.id === 'jul') { const day = new Date().getDate(); if (day <= 24) countdown = day === 24 ? ' · Det är julafton!' : ` · ${24 - day} dagar kvar till julafton`; }
  box.append(el('p', 'xmas-count', `${h.giftEmoji} Du har ${h.giftsHave} ${plural(h.giftsHave, h)}${countdown}`));
  const buttons = el('div', 'buttons');
  buttons.append(worldButton(h.dailyAvailable ? `${h.emoji} Hämta dagens ${h.gift}` : `✓ Dagens ${h.gift} hämtad`, async () => {
    try { const r = await net.claimAdvent(); applyAcct(r.acct); } catch (e) { showHoliday(e.message); return; }
    showHoliday(`Du fick dagens ${h.gift}! Öppna ${h.art === 'ett' ? 'det' : 'den'}!`);
  }, { disabled: !h.dailyAvailable }));
  buttons.append(worldButton(`${h.giftEmoji} Öppna ${h.gift} (${h.giftsHave})`, openGift, { disabled: !h.giftsHave }));
  box.append(buttons);
  const prize = el('div', 'xmas-prize');
  prize.id = 'xmas-prize';
  box.append(prize);
  box.append(el('p', 'quests-title', `${h.bossTitle.split(' ')[0]} ${boss.name}`));
  box.append(el('p', 'hint', `Varje vinst mot ${boss.name} ger ${h.art} ${h.gift} och ${h.coins} mynt — och ibland följer ${boss.name} med dig hem.`));
  box.append(worldButton(`⚔ Slåss mot ${boss.name}`, () => startMatch('holiday')));
  // Bara de eventrobotar man redan har visas — resten är en överraskning.
  const all = [...h.robots, { id: h.boss }];
  const mine = all.filter((r) => invCount(r.id) > 0);
  box.append(el('p', 'quests-title', `✨ ${h.name}-robotar: du har hittat ${mine.length} av ${all.length}`));
  const row = el('div', 'xmas-robots');
  for (const r of mine) row.append(createCard(myDef(robotById[r.id]), { compact: true, n: invCount(r.id) }));
  if (mine.length < all.length) row.append(el('p', 'hint', `${all.length - mine.length} ${all.length - mine.length === 1 ? 'robot' : 'robotar'} kvar att hitta! En av dem är gudomlig.`));
  box.append(row, el('p', 'hint', `Robotarna finns bara i ${h.gifts} — aldrig i vanliga lådor.`));
  renderPass(box, h);
  box.append(el('p', 'quests-title', '📅 Eventen under året'));
  const cal = el('div', 'league-ladder');
  const MON = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  for (const e of Shared.HOLIDAYS) {
    const step = el('span', `league-step${e.id === h.id ? ' here' : ''}`, `${e.emoji} ${e.name} · ${MON[e.months[0] - 1]}${e.months.length > 1 ? `–${MON[e.months[e.months.length - 1] - 1]}` : ''}`);
    step.style.borderColor = e.color;
    cal.append(step);
  }
  box.append(cal);
}

async function openGift() {
  const h = holidayNow();
  let r;
  try { r = await net.openGift(); applyAcct(r.acct); } catch (e) { showHoliday(e.message); return; }
  const g = r.gift;
  const what = h ? h.gift[0].toUpperCase() + h.gift.slice(1) : 'Gåvan';
  showHoliday(g.robot ? `${what} innehöll ${robotById[g.robot].name}!` : `${what} innehöll ${g.coins} mynt!`);
  const box = byId('xmas-prize');
  if (g.robot) box.append(createCard(myDef(robotById[g.robot]), { isNew: g.n === 1, reveal: true, n: g.n }));
  else box.append(el('p', 'xmas-coins', `🪙 +${g.coins} mynt`));
}

byId('btn-xmas-back').addEventListener('click', showHub);

function showTops() {
  game.phase = 'tops';
  showScreen('tops');
  let lgBox = byId('tops-league');
  if (!lgBox) { lgBox = el('div', 'clan-body'); lgBox.id = 'tops-league'; byId('tops-all').before(lgBox); }
  renderLeagueCard(lgBox);
  renderTops('tops-all', ['league', 'season', 'wins', 'trophies', 'tower', 'weekly']);
}

// Vilka topplistor som finns (se api/world tops): titel och vad siffran betyder.
const TOP_BOARDS = {
  tower: (r) => ['🗼 Högst i Utmaningstornet', r.tower, 'Våning'],
  weekly: (r) => [`📅 Veckans torn (${r.week})`, r.weekly, 'Våning'],
  trophies: (r) => ['🏆 Flest turneringsvinster', r.trophies, 'Pokaler'],
  wins: (r) => [`⚔ Flest vinster den här veckan (${r.week})`, r.wins, 'Vinster'],
  season: (r) => [`🌟 Högst säsongsnivå (${r.seasonName})`, r.season, 'Nivå'],
  league: (r) => ['🎖 Högst i ligan', r.league, 'Poäng'],
};

// boxId: var listorna ritas; boards: vilka av TOP_BOARDS (tornskärmen visar bara tornens).
async function renderTops(boxId = 'tower-tops', boards = ['tower', 'weekly']) {
  const box = byId(boxId);
  const api = worldApi();
  if (!api) {
    box.replaceChildren(el('p', 'hint', 'Logga in för att vara med på topplistan!'));
    return;
  }
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  let r;
  try {
    r = await api.tops();
  } catch (e) {
    box.replaceChildren(el('p', 'hint', 'Topplistan går inte att hämta just nu.'));
    return;
  }
  box.replaceChildren();
  const list = (title, t, unit) => {
    box.append(el('p', 'hint', title));
    if (!t.top.length) box.append(el('p', 'hint', 'Ingen än — bli först!'));
    t.top.forEach((row, i) => {
      const line = el('div', `quest${t.mine && t.mine.rank === i + 1 ? ' done' : ''}`);
      line.append(el('span', 'qname', `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} ${row.name}`), el('span', 'qprog', `${unit} ${row.floor}`));
      box.append(line);
    });
    if (t.mine && t.mine.rank > t.top.length) box.append(el('p', 'hint', `Du: plats ${t.mine.rank} (${unit.toLowerCase()} ${t.mine.floor})`));
  };
  for (const b of boards) if (r[b]) list(...TOP_BOARDS[b](r));
  if (!r.loggedIn) box.append(el('p', 'hint', 'Logga in för att vara med på topplistan!'));
}

// ---------- Stora festen ----------
// En stor text som flyger in, konfetti som regnar och en fanfar. big: prisvåningar och toppen.
// Flera fester på en gång (t.ex. en våning och en ny medalj) visas en i taget.
const celebrations = [];
function celebrate(title, sub, big) {
  celebrations.push([title, sub, big]);
  if (celebrations.length === 1) showCelebration();
}

function showCelebration() {
  const [title, sub, big] = celebrations[0];
  const box = el('div', `celebrate${big ? ' big' : ''}`);
  box.append(el('div', 'ctitle', title), el('div', 'csub', sub));
  const colors = ['#ffd93d', '#ff5ad1', '#3ee8ff', '#7fd94a', '#ff7a1a', '#ffffff'];
  for (let i = 0; i < (big ? 90 : 45); i++) {
    const c = el('i', 'confetti');
    c.style.left = `${Math.random() * 100}%`;
    c.style.background = colors[i % colors.length];
    c.style.animationDelay = `${Math.random() * 0.6}s`;
    c.style.animationDuration = `${1.6 + Math.random() * 1.2}s`;
    c.style.setProperty('--spin', `${(Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 720)}deg`);
    box.append(c);
  }
  document.body.append(box);
  Sound.fanfare(big);
  setTimeout(() => {
    box.remove();
    celebrations.shift();
    if (celebrations.length) showCelebration();
  }, 3200);
}

// fresh: namnen på uppdrag som just dök upp, de märks med NYTT.
function renderQuests(box = byId('quests'), fresh = []) {
  box.replaceChildren();
  const q = game.acct.quests;
  if (!q) return;
  box.append(el('p', 'quests-title', `📜 Uppdrag · nivå ${q.level}${q.streak > 1 ? ` · 🔥 ${q.streak} vinster i rad` : ''}`));
  for (const it of q.list) {
    const isNew = fresh.includes(it.name);
    const row = el('div', `quest${isNew ? ' new' : ''}`);
    const name = el('span', 'qname', it.name);
    if (isNew) name.prepend(el('b', 'qnew', 'NYTT'));
    const bar = el('span', 'qbar');
    bar.append(el('i'));
    bar.firstChild.style.width = `${(100 * it.prog) / it.goal}%`;
    row.append(name, el('span', 'qprog', `${it.prog}/${it.goal} · +${it.coins} 🪙`), bar);
    if (it.prog === 0 && it.staleIn <= 3) row.append(el('span', 'qstale', `byts om ${it.staleIn} ${it.staleIn === 1 ? 'match' : 'matcher'}`));
    box.append(row);
  }
  box.append(el('p', 'hint', `${q.done} uppdrag klarade. ${q.toBonus === 1 ? 'Nästa uppdrag' : `${q.toBonus} uppdrag till`} ger en bonuslåda! Nya uppdrag kommer hela tiden.`));
}

// ---------- Klaner ----------
// Gå med i (eller skapa) en klan. Varje vinst ger klanen poäng till topplistan, och klanens
// medlemmar får 3 extra mynt per vinst. Kräver konto (se api/world/[action].js).
async function showClan(message) {
  if (!game.acct) return;
  game.phase = 'clan';
  showScreen('clan');
  byId('clan-status').textContent = message || '';
  const box = byId('clan-body');
  box.replaceChildren(el('p', 'hint', 'Laddar...'));
  const api = worldApi();
  let data = null;
  try { data = api ? await api.clans() : null; } catch (e) { data = null; }
  if (game.phase !== 'clan') return;
  box.replaceChildren();
  if (!data) { box.append(el('p', 'hint', 'Klaner behöver sidans egen server.')); return; }
  if (data.clan) {
    const c = data.clan;
    box.append(el('p', 'clan-name', `🛡 ${c.name}`), el('p', 'hint', `${c.points} klanpoäng${c.rank ? ` · plats ${c.rank} på topplistan` : ''} · ${c.members.length} medlemmar`));
    const list = el('div', 'clan-members');
    for (const m of c.members) list.append(el('span', 'clan-member', `${m.owner ? '👑 ' : ''}${m.name}`));
    box.append(list, el('p', 'hint', 'Varje vinst ger klanen poäng (kung/drottning 10, boss 3, monster 2, annars 1) och dig 3 extra mynt.'));
    box.append(worldButton('Lämna klanen', async () => {
      try { await net.clanLeave(); } catch (e) { showClan(e.message); return; }
      showClan('Du lämnade klanen.');
    }, { secondary: true }));
  } else if (!data.loggedIn) {
    box.append(el('p', 'hint', 'Logga in för att skapa eller gå med i en klan.'));
  } else {
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 20;
    input.placeholder = 'Klanens namn';
    input.id = 'clan-name-input';
    const buttons = el('div', 'buttons');
    const act = (fn, done) => async () => {
      try { await fn(input.value); } catch (e) { byId('clan-status').textContent = e.message; return; }
      showClan(done);
    };
    buttons.append(worldButton('Skapa klan', act((n) => net.clanCreate(n), 'Klanen är skapad! Berätta namnet för dina kompisar.')),
      worldButton('Gå med', act((n) => net.clanJoin(n), 'Du är med i klanen!'), { secondary: true }));
    box.append(el('p', '', 'Du är inte med i någon klan än.'), input, buttons);
  }
  // Klankriget: veckans krig, den egna klanens plats och förra veckans vinnare.
  const war = data.war;
  if (war) {
    box.append(el('p', 'quests-title', `⚔ Klankrig — ${war.daysLeft} ${war.daysLeft === 1 ? 'dag' : 'dagar'} kvar den här veckan`));
    if (Shared.isWarWeekend(Date.now())) box.append(el('p', 'xmas-count', '🔥 HELGKRIG! Fredag till söndag ger varje vinst DUBBLA krigspoäng!'));
    box.append(el('p', 'hint', `Den vinnande klanen får sin flagga 🚩 mitt i Robotstaden hela nästa vecka. Varje vinst ger din klan krigspoäng. Klanen som har flest när veckan är slut vinner — alla som var med får ${Shared.CLANWAR_COINS} 🪙 och ${Shared.CLANWAR_BOXES} lådor!`));
    if (!war.top.length) box.append(el('p', 'hint', 'Ingen klan har fått krigspoäng den här veckan än — vinn en match!'));
    war.top.forEach((t, i) => {
      const row = el('div', 'quest');
      const me = data.clan && t.name === data.clan.name;
      row.append(el('span', 'qname', `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} ${t.name}${me ? ' (din klan)' : ''}`), el('span', 'qprog', `${t.points} krigspoäng`));
      box.append(row);
    });
    if (data.clan && war.mine && !(war.mine.rank && war.mine.rank <= 10)) box.append(el('p', 'hint', `Din klan: ${war.mine.points} krigspoäng${war.mine.rank ? ` · plats ${war.mine.rank}` : ''}.`));
    if (war.last) {
      box.append(el('p', 'hint', `👑 Förra veckans vinnare: ${war.last.name} (${war.last.points} krigspoäng).`));
      if (war.canClaim) {
        box.append(worldButton(`🎁 Hämta segerpriset: ${Shared.CLANWAR_COINS} 🪙 + ${Shared.CLANWAR_BOXES} lådor`, async () => {
          try {
            const r = await net.clanWarClaim();
            applyAcct(r.acct);
            celebrate('⚔ KLANKRIGET ÄR VUNNET!', `${Shared.CLANWAR_COINS} 🪙 + ${Shared.CLANWAR_BOXES} lådor`, true);
          } catch (e) { showClan(e.message); return; }
          showClan('Priset är ditt!');
        }));
      } else if (war.claimNote) box.append(el('p', 'hint', war.claimNote));
    }
  }
  box.append(el('p', 'quests-title', '🏆 Topplista (alla tider)'));
  if (!data.top.length) box.append(el('p', 'hint', 'Inga klaner än — skapa den första!'));
  data.top.forEach((t, i) => {
    const row = el('div', 'quest');
    row.append(el('span', 'qname', `${i + 1}. ${t.name}`), el('span', 'qprog', `${t.points} p · ${t.members} st`));
    if (!data.clan && data.loggedIn) {
      row.style.cursor = 'pointer';
      row.addEventListener('click', () => { const inp = byId('clan-name-input'); if (inp) inp.value = t.name; });
    }
    box.append(row);
  });
}

byId('btn-clan').addEventListener('click', () => { game.fromHub = false; showClan(); });
byId('btn-clan-back').addEventListener('click', () => (game.fromHub ? showHub() : showSelect()));
byId('btn-train-still').addEventListener('click', () => startTraining(false));
byId('btn-train-moving').addEventListener('click', () => startTraining(true));
byId('btn-train-attack').addEventListener('click', () => startTraining(true, true));

// ---------- Robotstaden: en värld att gå omkring i ----------
// I stället för en meny går man runt med sin robot bland portaler. Gå fram till en och tryck
// mellanslag/J för att gå in. Några AI-robotar vandrar omkring för att det ska kännas levande.
const HUB_RANGE = 80;
const HUB_W = 4150; // Robotstaden är mycket bredare än en bana — kameran följer med
// Fyra kvarter längs gatan, med gott om plats emellan.
// Robotstadens kvarter, från vänster till höger: from/to är var kvarteret börjar och slutar
// (där står en port med namnet), x är mitten. Färgen syns på marken, porten och kartan.
const DISTRICTS = [
  { name: '🏠 Hemma', x: 375, from: 0, to: 700, color: '#ffb86b', desc: 'garaget, lådor, utrustning, uppdrag och skolan' },
  { name: '⚔ Arenan', x: 1150, from: 700, to: 1600, color: '#35d0ff', desc: 'alla sorters matcher och utmaningar' },
  { name: '🛒 Torget', x: 1975, from: 1600, to: 2300, color: '#ffd93d', desc: 'butiken, handlaren, banken, klanen och lyckohjulet' },
  { name: '👾 Äventyr', x: 2675, from: 2300, to: 3000, color: '#b388ff', desc: 'monster, bossar, grottan och berättelsen' },
  { name: '🎪 Nöjesfältet', x: 3300, from: 3000, to: 3550, color: '#ff5ad1', desc: 'minispel, olympiaden, kortspelet och zoot' },
  { name: '⚓ Hamnen', x: 3850, from: 3550, to: 4150, color: '#3ee8ff', desc: 'fiske, ubåten, skattjakt, stadsförsvar och raketen' },
];
// Minispel som inte handlar om robotstrider är borttagna ur staden (koden finns kvar).
const REMOVED_STATIONS = new Set(['cards', 'fishing', 'quiz', 'wheel', 'maze', 'hide', 'space', 'circus', 'heli', 'racetrack', 'carshop', 'waterpark', 'football', 'police', 'dragon', 'archery', 'detective', 'treasure', 'defense']);
const STATIONS = [
  // 🏠 Hemma
  { id: 'garage', name: 'Garaget', emoji: '🤖', color: '#9fd8ff', x: 150, z: -120 },
  { id: 'boxes', name: 'Lådor', emoji: '🎁', color: '#ff8ac0', x: 150, z: 120 },
  { id: 'equipment', name: 'Utrustning', emoji: '🎒', color: '#5fd0ff', x: 300, z: -120, hall: 'hall-mine' },
  { id: 'album', name: 'Samlaralbum', emoji: '📖', color: '#ffd93d', x: 300, z: 120, hall: 'hall-mine' },
  { id: 'quests', name: 'Uppdragstavlan', emoji: '📜', color: '#e8d27a', x: 450, z: -120, hall: 'hall-mine' },
  { id: 'home', name: 'Mitt hem', emoji: '🏠', color: '#ffb86b', x: 450, z: 120 },
  { id: 'school', name: 'Robotskolan', emoji: '🎓', color: '#7ac8ff', x: 600, z: -120, hall: 'hall-mine' },
  { id: 'friends', name: 'Vänlistan', emoji: '👫', color: '#7ee2a8', x: 600, z: 120, hall: 'hall-mine' },
  // ⚔ Arenan
  { id: 'arena', name: 'Arenan', emoji: '⚔', color: '#35d0ff', x: 900, z: -120 },
  { id: 'friend', name: 'Vänmatch', emoji: '🤝', color: '#7ee2a8', x: 850, z: 120, hall: 'hall-compete' },
  { id: 'tourney', name: 'Turneringen', emoji: '🏆', color: '#ffd93d', x: 1000, z: -120, hall: 'hall-compete' },
  { id: 'tops', name: 'Topplistor', emoji: '📊', color: '#3ee8ff', x: 1000, z: 120, hall: 'hall-compete' },
  { id: 'tower', name: 'Utmaningstornet', emoji: '🗼', color: '#ff5ad1', x: 1150, z: -120, hall: 'hall-challenge' },
  { id: 'daily', name: 'Dagens utmaning', emoji: '📅', color: '#ff7ad9', x: 1150, z: 120, hall: 'hall-compete' },
  { id: 'masters', name: 'Typmästarna', emoji: '🥋', color: '#ff9a2a', x: 1300, z: -120, hall: 'hall-challenge' },
  { id: 'bossrush', name: 'Bossrush', emoji: '💀', color: '#ff3b3b', x: 1300, z: 120, hall: 'hall-challenge' },
  { id: 'survival', name: 'Överlevnad', emoji: '🌊', color: '#3ea8ff', x: 1450, z: -120, hall: 'hall-challenge' },
  { id: 'wchallenge', name: 'Veckans utmaning', emoji: '🎯', color: '#ff4f7a', x: 1450, z: 120, hall: 'hall-compete' },
  // 🛒 Torget
  { id: 'shop', name: 'Butiken', emoji: '🛒', color: '#9be15d', x: 1750, z: -120 },
  { id: 'clan', name: 'Klanhuset', emoji: '🛡', color: '#a07bff', x: 1750, z: 120, hall: 'hall-mine' },
  { id: 'trade', name: 'Handlaren', emoji: '🔁', color: '#ff9a2a', x: 1900, z: -120, hall: 'hall-market' },
  { id: 'holiday', name: 'Event', emoji: '🎉', color: '#3ddc84', x: 1750, z: 120, holiday: true },
  { id: 'wheel', name: 'Lyckohjulet', emoji: '🎡', color: '#ff5ad1', x: 2050, z: -120, hall: 'hall-market' },
  { id: 'codes', name: 'Kodmaskinen', emoji: '🔑', color: '#ff7a1a', x: 2050, z: 120, hall: 'hall-market' },
  { id: 'bank', name: 'Robotbanken', emoji: '🏦', color: '#3ee8a0', x: 2200, z: -120, hall: 'hall-market' },
  { id: 'quiz', name: 'Robotquizet', emoji: '🧠', color: '#c49bff', x: 2200, z: 120, hall: 'hall-market' },
  // 👾 Äventyr
  { id: 'royals', name: 'Kungastrider', emoji: '👑', color: '#ffd93d', x: 2450, z: 120, hall: 'hall-challenge' },
  { id: 'boss', name: 'Mystiska robotar', emoji: '❓', color: '#ff1744', x: 2600, z: -120, hall: 'hall-challenge' },
  { id: 'world', name: 'Världskartan', emoji: '🌍', color: '#3ddc84', x: 2600, z: 120, hall: 'hall-adventure' },
  { id: 'worldboss', name: 'Världsbossen', emoji: '🌋', color: '#ff5a1f', x: 2450, z: 120 },
  { id: 'story', name: 'Berättelsen', emoji: '📚', color: '#ffb347', x: 2900, z: -120, hall: 'hall-adventure' },
  // 🎪 Nöjesfältet
  { id: 'minigames', name: 'Minispel', emoji: '🎮', color: '#ffd93d', x: 3150, z: -120, hall: 'hall-games' },
  { id: 'editor', name: 'Banbyggaren', emoji: '🧱', color: '#ffb347', x: 3150, z: 120, hall: 'hall-games' },
  { id: 'olympics', name: 'Olympiaden', emoji: '🏅', color: '#ffd93d', x: 3300, z: -120, hall: 'hall-games' },
  { id: 'zoo', name: 'Robotzoot', emoji: '🦁', color: '#7fd94a', x: 3300, z: 120 },
  { id: 'cards', name: 'Kortspelet', emoji: '🃏', color: '#ff5ad1', x: 3450, z: -120, hall: 'hall-games' },
  // ⚓ Hamnen
  { id: 'fishing', name: 'Fiskesjön', emoji: '🎣', color: '#4da3ff', x: 3700, z: -120 },
  { id: 'defense', name: 'Stadsförsvaret', emoji: '🛡', color: '#ff9a2a', x: 3700, z: 120 },
  { id: 'treasure', name: 'Skattkartan', emoji: '🗺', color: '#e8d27a', x: 3850, z: 120, hall: 'hall-adventure' },
  // Nya platser.
  // Världsporten: alla världar man reser till (Monstervärlden, Grottan, havet, månen, Vulkanön,
  // Spökslottet och Skattön) samlade på ett ställe.
  { id: 'portal', name: 'Världsporten', emoji: '🌀', color: '#b388ff', x: 2450, z: -120 },
  { id: 'hatchery', name: 'Kläckeriet', emoji: '🥚', color: '#ffe066', x: 2750, z: -120, hall: 'hall-workshop' },
  { id: 'circus', name: 'Robotcirkusen', emoji: '🎪', color: '#ff3b5a', x: 3075, z: 0 },
  { id: 'lab', name: 'Robotlabbet', emoji: '🧪', color: '#7dff8a', x: 3700, z: 120, hall: 'hall-workshop' },
  { id: 'heli', name: 'Helikoptern', emoji: '🚁', color: '#9ad0ff', x: 4000, z: -120 },
  { id: 'nightmarket', name: 'Nattmarknaden', emoji: '🏮', color: '#ff9a3a', x: 3925, z: 0 },
  { id: 'pethome', name: 'Husdjurshagen', emoji: '🐾', color: '#ffb3d9', x: 225, z: 0 },
  { id: 'champ', name: 'Helgmästerskapet', emoji: '🏆', color: '#ffd93d', x: 1825, z: 0 },
  { id: 'saga', name: 'Äventyrsboken', emoji: '📖', color: '#c89bff', x: 2675, z: 0, hall: 'hall-adventure' },
  { id: 'racetrack', name: 'Racerbanan', emoji: '🏎', color: '#ff3b3b', x: 3225, z: 0 },
  { id: 'waterpark', name: 'Vattenlandet', emoji: '🌊', color: '#3aa0ff', x: 3375, z: 0 },
  { id: 'evolab', name: 'Evolutionslabbet', emoji: '🧬', color: '#7dff8a', x: 2900, z: 120, hall: 'hall-workshop' },
  { id: 'forge', name: 'Robotsmedjan', emoji: '⚒', color: '#ff7a1a', x: 4000, z: 120, hall: 'hall-workshop' },
  { id: 'maze', name: 'Labyrinten', emoji: '🌀', color: '#b388ff', x: 3450, z: 120, hall: 'hall-games' },
  // Tunnelbanan: en station i slutet av varje kvarter.
  ...[610, 1510, 2210, 2910, 3460, 4060].map((x) => ({ id: 'metro', name: 'Tunnelbanan', emoji: '🚇', color: '#4a7aff', x, z: 0 })),
  { id: 'dragon', name: 'Drakflyget', emoji: '🐉', color: '#ff5a3a', x: 4000, z: 120 },
  { id: 'museum', name: 'Robotmuseet', emoji: '🦴', color: '#e8e2c8', x: 2750, z: -120, hall: 'hall-adventure', isNew: true },
  { id: 'archery', name: 'Bågskyttebanan', emoji: '🎯', color: '#ff3b3b', x: 900, z: 120, hall: 'hall-compete', isNew: true },
  { id: 'fusion', name: 'Fusionslabbet', emoji: '⚛️', color: '#b388ff', x: 2750, z: 120, hall: 'hall-workshop' },
  { id: 'league', name: 'Ligan', emoji: '🎖', color: '#3ee8ff', x: 850, z: 120, hall: 'hall-compete' },
  { id: 'final', name: 'Söndagsfinalen', emoji: '🏟', color: '#ffd93d', x: 850, z: 120, hall: 'hall-compete' },
  { id: 'aicoach', name: 'AI-tränaren', emoji: '🧠', color: '#7ac8ff', x: 600, z: -120, hall: 'hall-mine' },
  { id: 'specials', name: 'Specialmatcherna', emoji: '🌪', color: '#ff8a3d', x: 850, z: 120, hall: 'hall-compete', isNew: true },
  { id: 'monthboss', name: 'Månadens boss', emoji: '📅', color: '#bfe8ff', x: 2750, z: 120, hall: 'hall-adventure', isNew: true },
  { id: 'newyear', name: 'Nyårsstriden', emoji: '🎆', color: '#ff5ad8', x: 2050, z: 120, newyearOnly: true, isNew: true },
  { id: 'chain', name: 'Bossjakten', emoji: '🐉', color: '#ff3b5a', x: 2750, z: 120, hall: 'hall-adventure', isNew: true },
  { id: 'superform', name: 'Superformen', emoji: '⚙️', color: '#ff5ad8', x: 2750, z: 120, hall: 'hall-workshop', isNew: true },
  { id: 'arenawar', name: 'Arenakriget', emoji: '🚩', color: '#ff8a3d', x: 850, z: 120, hall: 'hall-compete', isNew: true },
  { id: 'weapons', name: 'Vapenkammaren', emoji: '🔨', color: '#ff8a3d', x: 2750, z: 120, hall: 'hall-workshop' },
  { id: 'clanboss', name: 'Klanbossen', emoji: '👥', color: '#b388ff', x: 850, z: 120, hall: 'hall-compete' },
  { id: 'nursery', name: 'Robotbarnkammaren', emoji: '🍼', color: '#ff9ad8', x: 600, z: -120, hall: 'hall-mine' },
  { id: 'shelf', name: 'Pokalhyllan', emoji: '🏆', color: '#ffd93d', x: 600, z: -120, hall: 'hall-mine' },
  { id: 'santa', name: 'Tomtens verkstad', emoji: '🎅', color: '#d81b3a', x: 1300, z: 120, xmasOnly: true, isNew: true },
  { id: 'ski', name: 'Skidbacken', emoji: '⛷', color: '#bfe4ff', x: 3300, z: -120, hall: 'hall-games', isNew: true },
  { id: 'ninja', name: 'Ninjaskolan', emoji: '🥷', color: '#d81b3a', x: 3300, z: -120, hall: 'hall-games', isNew: true },
  { id: 'escape', name: 'Flyktrummet', emoji: '🧩', color: '#c8a86a', x: 2750, z: -120, hall: 'hall-adventure', isNew: true },
  { id: 'carshop', name: 'Bilverkstaden', emoji: '🔧', color: '#ff9a1a', x: 3150, z: 120 },
  { id: 'hide', name: 'Kurragömma', emoji: '🙈', color: '#7dff8a', x: 3300, z: -120, hall: 'hall-games', isNew: true },
  { id: 'garden', name: 'Robotträdgården', emoji: '🌻', color: '#7dff8a', x: 600, z: 120 },
  { id: 'football', name: 'Fotbollsplanen', emoji: '⚽', color: '#ffffff', x: 1300, z: 120 },
  { id: 'police', name: 'Polisstationen', emoji: '🚓', color: '#3a7aff', x: 2050, z: 120 },
  { id: 'detective', name: 'Detektivbyrån', emoji: '🕵', color: '#c8a86a', x: 2750, z: -120, hall: 'hall-adventure', isNew: true },
  { id: 'space', name: 'Rymdstationen', emoji: '🛰', color: '#b388ff', x: 3300, z: -120, hall: 'hall-games', isNew: true },
  // Husen: flera stationer samlade under ett tak, så att staden inte blir full av portaler.
  { id: 'hall-mine', name: 'Mina saker', emoji: '📋', color: '#ffb347', x: 450, z: -120 },
  { id: 'hall-compete', name: 'Tävlingshallen', emoji: '🏆', color: '#ffd93d', x: 900, z: 120 },
  { id: 'hall-challenge', name: 'Utmaningshallen', emoji: '🗼', color: '#ff5a5a', x: 1300, z: -120 },
  { id: 'hall-market', name: 'Torghallen', emoji: '🛍', color: '#7dff8a', x: 2050, z: -120 },
  { id: 'hall-adventure', name: 'Äventyrshuset', emoji: '📚', color: '#b388ff', x: 2750, z: -120 },
  { id: 'hall-workshop', name: 'Robotverkstan', emoji: '🧬', color: '#3ee8ff', x: 2750, z: 120 },
  { id: 'hall-games', name: 'Spelhallen', emoji: '🎮', color: '#ff3ee8', x: 3300, z: -120 },
].filter((x) => !REMOVED_STATIONS.has(x.id));
function hubStations() {
  const h = holidayNow();
  const st = STATIONS.find((x) => x.holiday);
  if (h) {
    Object.assign(st, { name: h.place, emoji: h.emoji, color: h.color });
    STATION_HINT.holiday = `${h.gifts} och ${robotById[h.boss].name}`;
  }
  return [...STATIONS.filter((x) => (!x.holiday || h) && !x.hall && (!x.xmasOnly || Shared.isSantaSeason(todayStr())) && (!x.newyearOnly || Shared.isNewYear(Date.now()))), ...ufoStations(), ...eggStations(), ...hideStations(), ...warFlagStations()];
}
const STATION_HINT = {
  final: 'varje söndag: kvartsfinal, semi och final mot ligans bästa',
  aicoach: 'lär din robot hur den ska slåss själv',
  weapons: 'supervapen för varje typ — tryck R i matchen',
  newyear: 'slå Raketkungen bland fyrverkerierna',
  monthboss: 'en ny jätteboss varje månad',
  floorgame: 'plattorna rasar — ramla inte ner!',
  specials: 'tornado, översvämning, spöken, zombier, frysstrid, kristaller och mer',
  hill: 'stå i mitten så länge du kan!',
  chain: 'fem bossar i rad utan att läka',
  superform: 'fem stjärnor? Lås upp robotens superform',
  arenawar: 'vilken klan äger vilken bana?',
  chaos: 'reglerna ändras var 15:e sekund!',
  clanboss: 'en jätteboss bara för din klan',
  nursery: 'två robotar får en robotunge som växer',
  shelf: 'dina pokaler — och kompisarnas',
  fusion: 'smält ihop två robotar till en helt ny',
  league: 'Brons, Silver, Guld, Diamant, Mästare — veckopris varje vecka',
  warflag: 'flaggan för klanen som vann förra veckans klankrig',
  santa: 'slå in julklappar, kör ut dem med släden och öppna din egen på julafton',
  ski: 'slalom, hopp och trick i skidbacken',
  ninja: 'parkour mot klockan — ta alla fem ninjabälten',
  escape: 'ta dig ut ur veckans flyktrum — nytt varje vecka',
  dragon: 'rid på din drake över staden och spruta eld',
  museum: 'bygg dinosaurieskelett av ben från Dinodjungeln — och väck dem!',
  archery: 'skjut pil på rörliga tavlor, se upp för vinden',
  carshop: 'trimma motorn, däcken och nitron — och lacka om bilen',
  hide: 'kurragömma — robotar gömmer sig i hela staden',
  hider: 'titta bakom busken',
  garden: 'plantera frön som växer på riktigt',
  football: 'fotboll mot en datorrobot',
  police: 'var polis eller tjuv i stadens gator',
  detective: 'lös dagens mysterium — vem är tjuven?',
  space: 'flyg rymdskepp och skjut asteroider',
  'hall-mine': 'AI-tränaren, utrustning, samlaralbum, uppdrag, robotskolan, vänner och klanen',
  'hall-compete': 'söndagsfinalen, ligan, vänmatch, turneringen, dagens och veckans utmaning, topplistor',
  'hall-challenge': 'utmaningstornet, typmästarna, bossrush, överlevnad, kungastrider, mystiska robotar',
  'hall-market': 'handlaren, kodmaskinen och robotbanken',
  'hall-adventure': 'flyktrummet, robotmuseet, berättelsen, äventyrsboken och världskartan',
  'hall-workshop': 'fusionslabbet, evolutionslabbet, smedjan, kläckeriet och robotlabbet',
  'hall-games': 'skidbacken, ninjaskolan, minispel, banbyggaren och olympiaden',
  arena: 'vanlig match, insatsmatch, lagstrid eller träning',
  garage: 'välj vilken robot du spelar med',
  boxes: 'öppna lådor och hämta den dagliga',
  quests: 'nya uppdrag hela tiden',
  album: 'alla robotar du kan samla — en hel sida ger ett pris',
  daily: 'en ny stark robot varje dag — vinn och den blir din',
  home: 'dina favoritrobotar, pokaler och medaljer',
  equipment: 'välj vad din robot bär',
  boss: 'möt en mystisk robot',
  monsters: 'res till Monstervärlden',
  world: 'världsdelarna och deras beskyddare',
  friend: 'spela mot eller tillsammans med en kompis',
  tower: `${Shared.TOWER_TOP} våningar med allt starkare robotar, från nivå ${Shared.TOWER_LEVEL}`,
  tourney: 'åtta robotar, tre matcher — vinn pokalen!',
  tops: 'se vem som är bäst: vinster, pokaler och tornen',
  shop: 'köp varor för mynt',
  trade: 'byt robotar med Handlaren',
  clan: 'gå med i en klan',
  royals: 'du och 4 robotar mot en kung eller drottningen',
  story: 'äventyret om Kraftkärnan — ett kapitel i taget',
  survival: 'vågor av robotar — hur länge klarar du dig?',
  minigames: 'sumo och robotfotboll',
  editor: 'bygg en egen bana och dela koden med en kompis',
  wchallenge: 'en ny knasig regel varje vecka — vinn och få ett fint pris',
  masters: 'en mästare för varje typ — samla alla märken!',
  bossrush: 'alla bossar i rad, utan att få tillbaka livet',
  worldboss: 'alla spelare mot samma jätteboss hela veckan',
  cave: 'sju rum med monster, kistor och fällor — och grottbossen',
  friends: 'dina kompisar: se vem som är inne och utmana dem',
  quiz: 'frågor om robotarna — rätt svar ger mynt',
  fishing: 'fiska robotfiskar — och kanske en havsrobot',
  ocean: 'dyk ner till havets botten: havsmonster och Leviatan',
  treasure: 'dagens ledtrådar till kistorna som är gömda i staden',
  defense: 'bygg robottorn och stoppa fienderna vid stadsporten',
  cards: 'kortspel med dina robotar mot datorn',
  rocket: 'bygg en raket och flyg till månen',
  wheel: 'snurra en gång om dagen och vinn priser',
  evolab: 'slå ihop tre likadana robotar till en starkare form',
  pethome: 'lek med ditt husdjur så att det växer',
  portal: 'res till Monstervärlden, Grottan, havet, månen, Vulkanön, Spökslottet och Skattön',
  hatchery: 'kläck drakägg till drakrobotar',
  circus: 'studsmatta, volter och trapets',
  lab: 'brygg trolldrycker som ger superkrafter',
  heli: 'flyg över staden och leta kistor på taken',
  nightmarket: 'hemliga varor och tärning — bara på natten',
  egg: 'ett drakägg! Ta det',
  champ: 'helgens mästerskap — vinnaren blir staty på Torget',
  saga: 'Robotens berättelse: ett äventyr med val och bossar',
  racetrack: 'kör robotbil mot datorbilar, tre varv',
  waterpark: 'vattenrutschkana och vågmaskin',
  boat: 'segla till Vulkanön — lavamonster och Vulkandraken',
  ufo: 'ett UFO har landat! Jaga bort det',
  forge: 'smid utrustning av skrot och smält ner dubbletter',
  maze: 'dagens labyrint — hitta nycklarna och skatten',
  metro: 'åk tunnelbana till ett annat kvarter',
  school: 'träna dina robotar så de blir bättre',
  olympics: 'fyra grenar i rad — ta guld, silver eller brons',
  zoo: 'ställ ut dina robotar — kompisar kan ge stjärnor',
  bank: 'spara mynt och få ränta varje dag',
  codes: 'skriv in hemliga koder och få priser',
};
const HUB_HINT = 'Gå med WASD eller piltangenterna. Gå fram till en portal och tryck MELLANSLAG/J.';

function showHub() {
  if (!game.acct) return;
  fetchWarWinner();
  if (friendRoom) leaveFriendRoom();
  game.training = null;
  game.explore = null;
  game.phase = 'hub';
  game.fromHub = true;
  game.arena = arenaById.hub;
  showArenaLabel(game.arena);
  const prev = game.hub;
  const player = new Fighter(applyEquipment(myDef(robotById[game.selectedId])), prev ? prev.player.x : 375, 1);
  player.z = prev ? prev.player.z : 0;
  player.car = !!(prev && prev.player.car);
  game.hub = { player, walkers: prev ? prev.walkers : [], near: null, attackHeld: true, syncT: 0 };
  game.fromPortal = false;
  loadStatue();
  if (!prev) heading = 0;
  syncWalkers(game.hub);
  byId('explore-bar').hidden = false;
  byId('btn-explore-back').hidden = true; // staden är "hemma" — inget att gå tillbaka till
  byId('btn-travel').hidden = false;
  byId('explore-hint').textContent = hubHint();
  showScreen(null);
  maybeShowGuide();
}

// Robotarna som går omkring är stadens utmanare (Shared.streetChallengers): de man redan vunnit
// går hem, och var tionde minut kommer ett nytt gäng. De som redan går kvar står kvar där de är.
// Elitrobotarna (från nivå 20) är lite större och lyser starkare.
// Jättebossen (Shared.eventWindow): står mitt på Torget när den är i staden och man
// inte redan besegrat den den här gången.
const GIANT_X = 1975;
const GIANT_SCALE = 2.4;
const GIANT_RANGE = 150; // den är stor, så man når den på längre håll

function syncGiant(hub) {
  const ev = Shared.eventWindow(Date.now());
  const id = ev.open && game.acct.eventBeaten !== ev.id ? Shared.eventBoss(ev.id) : null;
  if (!id) { hub.giant = null; return; }
  if (hub.giant && hub.giant.id === id) return;
  const def = robotById[id];
  const f = new Fighter({ ...def, scale: def.scale * GIANT_SCALE }, GIANT_X, -1);
  hub.giant = { id, f, giant: true };
}

// Tipsraden i staden när man inte står vid något: när jättebossen kommer eller hur länge den är kvar.
function hubHint() {
  const ev = Shared.eventWindow(Date.now());
  const min = (ms) => Math.max(1, Math.ceil(ms / 60000));
  const event = ev.open && game.acct.eventBeaten !== ev.id
    ? ` 👹 Jättebossen är i staden i ${min(ev.endsInMs)} min till — mitt på Torget!`
    : ` 👹 Jättebossen kommer om ${min(ev.startsInMs)} min.`;
  const night = Shared.isNight(Date.now()) ? ' 🌙 Det är natt — en nattrobot går omkring i staden. Hitta och besegra den!' : '';
  const pet = game.hub && game.hub.pet && game.hub.pet.sniff ? ' 🐾 Ditt husdjur nosar — det finns en skatt här i närheten!' : '';
  return HUB_HINT + event + revengeHint() + bossInvasionHint() + invasionHint() + night + weatherHint() + SEASON_TEXT[seasonNow()] + ' 🏎 Tryck B för att köra bil!' + pet;
}

function syncWalkers(hub) {
  syncGiant(hub);
  syncInvader(hub);
  syncRevenge(hub);
  const list = Shared.streetChallengers(game.acct, Date.now());
  hub.walkers = hub.walkers.filter((w) => list.some((r) => r.id === w.id));
  for (const r of list) {
    if (hub.walkers.some((w) => w.id === r.id)) continue;
    const def = robotById[r.id];
    const scale = r.champion ? 1.5 : r.elite ? 1.25 : 1;
    const f = new Fighter(scale > 1 ? { ...def, scale: def.scale * scale } : def, rand(100, HUB_W - 100), 1);
    f.z = rand(-50, 50);
    hub.walkers.push({ id: r.id, elite: r.elite, champion: r.champion, f, dir: 0, depth: 0, t: 0 });
  }
}

function updateHub(dt) {
  const hub = game.hub;
  if (!hub || guideStep >= 0) return;
  hub.syncT -= dt;
  if (hub.syncT <= 0) {
    hub.syncT = 2;
    syncWalkers(hub);
    hub.invT = (hub.invT || 0) - 2;
    if (hub.invT <= 0) { hub.invT = 15; pollInvasion(); }
  }
  const input = playerInput();
  const p = hub.player;
  p.time += dt;
  const carMul = p.car ? 2.2 : 1; // robotbilen (B)
  const walk = input.dir * p.def.speed * carMul;
  const walkZ = input.depth * p.def.speed * DEPTH_SPEED * carMul;
  p.moving = walk !== 0 || walkZ !== 0;
  if (p.moving) p.walkT += dt;
  if (input.dir) p.facing = Math.sign(input.dir);
  turnRobot(p, input, dt);
  p.x = clamp(p.x + walk * dt, p.w / 2, HUB_W - p.w / 2);
  p.z = clamp(p.z + walkZ * dt, -DEPTH, DEPTH);

  // De vandrande robotarna byter riktning då och då — men stannar och tittar på dig när du
  // kommer fram, redo att bli utmanade.
  for (const w of hub.walkers) {
    const f = w.f;
    f.time += dt;
    w.t -= dt;
    if (Math.hypot(f.x - p.x, f.z - p.z) < HUB_RANGE) {
      w.dir = 0;
      w.depth = 0;
      w.t = 0.5;
      f.facing = p.x < f.x ? -1 : 1;
    } else if (w.t <= 0) {
      w.t = rand(1, 3);
      w.dir = Math.random() < 0.3 ? 0 : Math.random() < 0.5 ? -1 : 1;
      w.depth = Math.random() < 0.5 ? 0 : Math.random() < 0.5 ? -1 : 1;
    }
    const sp = f.def.speed * 0.4;
    f.x = clamp(f.x + w.dir * sp * dt, f.w / 2, HUB_W - f.w / 2);
    // De håller sig på gatan mellan portalraderna, så de inte står i vägen.
    f.z = clamp(f.z + w.depth * sp * DEPTH_SPEED * dt, -50, 50);
    f.moving = w.dir !== 0 || w.depth !== 0;
    if (f.moving) f.walkT += dt;
    if (w.dir) f.facing = w.dir;
  }

  // Det närmaste av en portal och en vandrande robot.
  let near = null;
  let best = HUB_RANGE;
  for (const st of hubStations()) {
    const d = Math.hypot(st.x - p.x, st.z - p.z);
    if (d < best) { best = d; near = st; }
  }
  for (const w of hub.walkers) {
    const d = Math.hypot(w.f.x - p.x, w.f.z - p.z);
    if (d < best) { best = d; near = w; }
  }
  if (hub.giant && Math.hypot(hub.giant.f.x - p.x, hub.giant.f.z - p.z) < GIANT_RANGE) near = hub.giant;
  if (hub.invader && Math.hypot(hub.invader.f.x - p.x, hub.invader.f.z - p.z) < GIANT_RANGE) near = hub.invader;
  if (hub.revenge && Math.hypot(hub.revenge.f.x - p.x, hub.revenge.f.z - p.z) < 110) near = hub.revenge;
  if (!near) {
    const room = secretNear(p);
    if (room) near = { secret: room };
  }
  if (!near) {
    const t = treasureNear(p);
    if (t) near = hub.treasures && hub.treasures[t.treasure] ? hub.treasures[t.treasure] : ((hub.treasures = hub.treasures || {})[t.treasure] = t);
  }
  if (near && near.secret && hub.near && hub.near.secret === near.secret) near = hub.near;
  updateHubPet(dt);
  updateHide(dt);
  if (near !== hub.near) {
    const def = near && near.f && near.f.def;
    byId('explore-hint').textContent = near && near.secret ? `🚪 Psst... en HEMLIG DÖRR! MELLANSLAG/J: Gå in`
      : near && near.treasure !== undefined ? '💰 Det glittrar i marken här! MELLANSLAG/J: Gräv!'
      : def && near.revengeBoss
      ? `😤 ${def.name} HAR KOMMIT TILLBAKA FÖR ATT HÄMNAS — med en ny attack: ${def.special.name}! MELLANSLAG/J: Slåss! Vinner du: ${Shared.REVENGE_COINS} 🪙 + en låda.`
      : def && near.invader
      ? `🚨 VÄRLDSBOSSEN ${def.name} INVADERAR STADEN! Hela staden hjälps åt — nu gör du DUBBEL SKADA. MELLANSLAG/J: Anfall!`
      : def && near.giant
      ? `👹 JÄTTEBOSSEN ${def.name}! Du och fyra robotkompisar mot den. MELLANSLAG/J: Anfall! Vinner ni: ${Shared.EVENT_COINS} 🪙 + ${Shared.EVENT_BOXES} lådor.`
      : def && near.champion
      ? `👑 STADENS MÄSTARE ${def.name} (${RARITY[def.rarity].label}) — mycket liv och skarpast av alla! MELLANSLAG/J: Utmana. Vinner du får du roboten + 300 🪙 + 2 lådor.`
      : def && near.elite
      ? `⭐ ELITROBOT ${def.name} (${RARITY[def.rarity].label}) — slåss som en boss! MELLANSLAG/J: Utmana. Vinner du får du roboten + 100 🪙.`
      : def ? `⚔️ ${def.name} (${RARITY[def.rarity].label}) — MELLANSLAG/J: Utmana till match! Vinner du får du roboten.`
        : near ? `${near.emoji} ${near.name} — ${STATION_HINT[near.id]}${towerProgress(near.id)}. MELLANSLAG/J: Gå in` : hubHint();
  }
  hub.near = near;
  if (near && input.attack && !hub.attackHeld) {
    if (near.secret) {
      enterSecret(near.secret);
      hub.near = null;
    } else if (near.treasure !== undefined) {
      digTreasure(near.treasure);
      hub.near = null;
    } else if (near.f) {
      Sound.challenge();
      if (near.invader) startMatch('worldboss');
      else if (near.revengeBoss) startMatch('revenge');
      else if (near.giant) startMatch('event');
      else startMatch('street', near.id);
    } else {
      enterStation(near.id);
    }
  }
  hub.attackHeld = input.attack;
}

// Hur långt man kommit i Utmaningstornet, för tipsraden vid portalen.
function towerProgress(id) {
  if (id !== 'tower' || game.acct.level < Shared.TOWER_LEVEL) return '';
  return game.acct.tower > Shared.TOWER_TOP ? ' (klarat! 🏆)' : ` (du är på våning ${game.acct.tower})`;
}

function enterStation(id) {
  const blocked = (msg) => { byId('explore-hint').textContent = msg; game.stationBlocked = true; };
  if (id === 'friend' && !roomCap) { blocked('Vänmatcher går inte att spela här just nu.'); return; }
  if (id === 'tower' && game.acct.level < Shared.TOWER_LEVEL) {
    blocked(`🗼 Utmaningstornet öppnar på nivå ${Shared.TOWER_LEVEL} — du är nivå ${game.acct.level}.`);
    return;
  }
  if (id === 'tower' && game.acct.tower > Shared.TOWER_TOP) { blocked('🗼 Du har klarat hela Utmaningstornet! 🏆'); return; }
  byId('explore-bar').hidden = true;
  if (id.startsWith('hall-')) { showHall(id); return; }
  switch (id) {
    case 'arena': showArenaPick(); break;
    case 'boss': startMatch('boss'); break;
    case 'monsters': showMonsters(); break;
    case 'world': showWorld(); break;
    case 'friend': showFriend(); break;
    case 'shop': showShop(); break;
    case 'trade': showTrade(); break;
    case 'clan': showClan(); break;
    case 'tower': showTower(); break;
    case 'tourney': showTourney(); break;
    case 'tops': showTops(); break;
    case 'album': showAlbum(); break;
    case 'daily': showDaily(); break;
    case 'story': showStory(); break;
    case 'survival': showSurvival(); break;
    case 'minigames': showMinigames(); break;
    case 'editor': showEditor(); break;
    case 'worldboss': showWorldBoss(); break;
    case 'cave': showCave(); break;
    case 'friends': showFriends(); break;
    case 'quiz': showQuiz(); break;
    case 'fishing': showFishing(); break;
    case 'ocean': showOcean(); break;
    case 'treasure': showTreasureMap(); break;
    case 'defense': showDefense(); break;
    case 'cards': showCards(); break;
    case 'rocket': showRocket(); break;
    case 'wheel': showWheel(); break;
    case 'evolab': showEvolab(); break;
    case 'pethome': showPetHome(); break;
    case 'portal': showPortal(); break;
    case 'final': showFinal(); break;
    case 'aicoach': showAiCoach(); break;
    case 'weapons': showWeapons(); break;
    case 'newyear': showNewYear(); break;
    case 'monthboss': showMonthBoss(); break;
    case 'floorgame': showFloorGame(); break;
    case 'specials': showSpecials(); break;
    case 'hill': showHill(); break;
    case 'chain': showChain(); break;
    case 'superform': showSuperform(); break;
    case 'arenawar': showArenaWar(); break;
    case 'chaos': showChaos(); break;
    case 'clanboss': showClanBoss(); break;
    case 'nursery': showNursery(); break;
    case 'shelf': showShelf(); break;
    case 'fusion': showFusion(); break;
    case 'league': showLeague(); break;
    case 'warflag': game.fromHub = true; showClan(); break;
    case 'santa': showSanta(); break;
    case 'ski': showSki(); break;
    case 'ninja': showNinja(); break;
    case 'escape': showEscape(); break;
    case 'dragon': showDragonFlight(); break;
    case 'museum': showMuseum(); break;
    case 'archery': showArchery(); break;
    case 'carshop': showCarShop(); break;
    case 'hide': startHide(); break;
    case 'hider': findHider(); break;
    case 'garden': showGarden(); break;
    case 'football': showFootball(); break;
    case 'police': showPolice(); break;
    case 'detective': showDetective(); break;
    case 'space': showSpace(); break;
    case 'hatchery': showHatchery(); break;
    case 'circus': showCircus(); break;
    case 'lab': showLab(); break;
    case 'heli': showHeli(); break;
    case 'nightmarket': showNightMarket(); break;
    case 'egg': takeEgg(); break;
    case 'champ': showChamp(); break;
    case 'saga': showSaga(); break;
    case 'racetrack': showCarRace(); break;
    case 'waterpark': showWater(); break;
    case 'boat': showBoat(); break;
    case 'ufo': startUfo(); break;
    case 'forge': showForge(); break;
    case 'maze': showMaze(); break;
    case 'metro': showMetro(); break;
    case 'school': showSchool(); break;
    case 'olympics': showOlympics(); break;
    case 'zoo': showZoo(); break;
    case 'bank': showBank(); break;
    case 'codes': showCodes(); break;
    case 'wchallenge': showWChallenge(); break;
    case 'masters': showMasters(); break;
    case 'bossrush': showBossrush(); break;
    case 'home': showHome(); break;
    case 'garage': game.fromHub = true; showSelect(); break;
    case 'boxes':
      // Den dagliga lådan hämtas automatiskt när man går in i Lådor.
      game.fromHub = true;
      if (game.acct.dailyAvailable) net.claimDaily().then((r) => { applyAcct(r.acct); showBox(); }).catch(() => showBox());
      else showBox();
      break;
    case 'quests': showQuestBoard(); break;
    case 'holiday': showHoliday(); break;
    case 'royals': showRoyals(); break;
    case 'equipment':
      byId('explore-bar').hidden = false;
      renderEquipmentModal();
      byId('equipment-prompt').hidden = false;
      break;
    default:
  }
}

// ---------- Snabbresor ----------
// Tryck T (eller 🚀-knappen) i staden och välj vart du vill — du teleporteras dit direkt.
// Minikartan längst ner: kvarteren i sina färger, portalerna som prickar och du som en pil.
// Kvarteret du är i och portalen närmast lyser upp.
function drawMiniMap(hub) {
  const x0 = 30;
  const x1 = W - 30;
  const y = H - 30;
  const mx = (x) => x0 + (x / HUB_W) * (x1 - x0);
  const p = hub.player;
  ctx.save();
  ctx.fillStyle = 'rgba(5,8,18,0.72)';
  ctx.fillRect(x0 - 8, y - 22, x1 - x0 + 16, 42);
  for (const d of DISTRICTS) {
    const here = p.x >= d.from && p.x < d.to;
    ctx.globalAlpha = here ? 0.85 : 0.4;
    ctx.fillStyle = d.color;
    ctx.fillRect(mx(d.from) + 1, y - 4, mx(Math.min(d.to, HUB_W)) - mx(d.from) - 2, 10);
    ctx.globalAlpha = here ? 1 : 0.7;
    ctx.font = `${here ? 'bold ' : ''}12px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(d.name, mx(d.x), y - 9);
  }
  ctx.globalAlpha = 1;
  for (const st of hubStations()) {
    ctx.fillStyle = hub.near === st ? '#ffffff' : 'rgba(255,255,255,0.55)';
    ctx.fillRect(mx(st.x) - 1, y + (st.z < 0 ? -2 : 4), 2, 2);
  }
  if (hub.giant) { ctx.font = '14px sans-serif'; ctx.fillText('👹', mx(hub.giant.f.x), y + 18); }
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(mx(p.x), y + 2);
  ctx.lineTo(mx(p.x) - 6, y + 16);
  ctx.lineTo(mx(p.x) + 6, y + 16);
  ctx.closePath();
  ctx.fill();
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.fillText('T = karta och sök', x1, y + 16);
  ctx.restore();
}

function showTravel() {
  if (game.phase !== 'hub') return;
  game.phase = 'travel';
  byId('explore-bar').hidden = true;
  const box = byId('travel-list');
  box.replaceChildren();
  // Sök: skriv en del av namnet (eller vad man vill göra) så syns bara det som passar.
  const search = el('input', 'code-input travel-search');
  search.type = 'search';
  search.placeholder = '🔍 Sök, t.ex. fiske, butik, boss...';
  search.autocomplete = 'off';
  box.append(search);
  const p = game.hub.player;
  const items = [];
  for (const d of DISTRICTS) {
    const group = el('div', 'travel-group');
    group.style.borderLeft = `5px solid ${d.color}`;
    const here = p.x >= d.from && p.x < d.to;
    group.append(el('p', 'quests-title', `${d.name}${here ? ' — du är här' : ''}`), el('p', 'hint', d.desc));
    const buttons = el('div', 'buttons');
    for (const st of hubStations().filter((x) => x.x >= d.from && x.x < d.to && x.id !== 'metro' && x.id !== 'ufo' && x.id !== 'egg' && x.id !== 'hider')) {
      const b = worldButton(`${st.emoji} ${st.name}`, () => travelTo(st), { secondary: true });
      b.style.borderColor = st.color;
      b.title = STATION_HINT[st.id] || '';
      buttons.append(b);
      items.push({ b, group, text: `${st.name} ${STATION_HINT[st.id] || ''} ${d.name}`.toLowerCase() });
      for (const room of STATIONS.filter((x) => x.hall === st.id)) {
        const rb = worldButton(`${room.emoji} ${room.name}`, () => { travelTo(st); enterStation(room.id); }, { secondary: true });
        rb.classList.add('travel-room');
        rb.title = `i ${st.name}: ${STATION_HINT[room.id] || ''}`;
        buttons.append(rb);
        items.push({ b: rb, group, text: `${room.name} ${STATION_HINT[room.id] || ''} ${st.name} ${d.name}`.toLowerCase() });
      }
    }
    group.append(buttons);
    box.append(group);
  }
  search.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') closeTravel();
    if (e.key === 'Enter') { const first = items.find((x) => !x.b.hidden); if (first) first.b.click(); }
  });
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const it of items) it.b.hidden = !!q && !it.text.includes(q);
    for (const g of box.querySelectorAll('.travel-group')) g.hidden = !!q && ![...g.querySelectorAll('button')].some((b) => !b.hidden);
  });
  showScreen('travel');
  search.focus();
}

function closeTravel() {
  game.phase = 'hub';
  byId('explore-bar').hidden = false;
  showScreen(null);
}

function travelTo(st) {
  const p = game.hub.player;
  sparks(p.x, p.y - p.h / 2, '#3ee8ff', 22, p.z);
  p.x = st.x;
  p.z = st.z + (st.z > 0 ? -55 : 55); // precis framför portalen
  sparks(p.x, p.y - p.h / 2, '#3ee8ff', 30, p.z);
  game.phase = 'hub';
  byId('explore-bar').hidden = false;
  showScreen(null);
}

// ---------- Kungastrider ----------
function showRoyals() {
  game.phase = 'royals';
  const box = byId('royals-list');
  box.replaceChildren();
  for (const def of ROBOTS.filter((r) => r.royal)) {
    const card = createCard(def, {});
    const item = Shared.EQUIPMENT.find((e) => e.id === def.drop);
    card.append(el('div', 'stats', `Ger: ${item ? item.name : '?'} + en supervapendel + ${Shared.COINS.royalWin} mynt`));
    card.append(worldButton(`⚔ Utmana ${def.royal === 'queen' ? 'drottningen' : 'kungen'}`, () => startMatch('monster', def.id)));
    box.append(card);
  }
  showScreen('royals');
}

function drawHub() {
  const hub = game.hub;
  if (!hub) return;
  const stations = hubStations().map((st) => ({ ...st, near: hub.near === st }));
  if (r3d) {
    const fighters = hub.walkers.map((w) => ({ f: w.f, pose: { ...fighterPose(w.f), ready: w.elite } }));
    if (hub.giant) fighters.push({ f: hub.giant.f, pose: { ...fighterPose(hub.giant.f, hub.player), ready: true } });
    if (hub.invader) fighters.push({ f: hub.invader.f, pose: { ...fighterPose(hub.invader.f, hub.player), ready: true } });
    if (hub.revenge) fighters.push({ f: hub.revenge.f, pose: { ...fighterPose(hub.revenge.f, hub.player), ready: true } });
    fighters.push({ f: hub.player, pose: walkerPose(hub.player), isPlayer: true });
    r3d.render({ arena: game.arena, shake: 0, fighters, focus: [{ f: hub.player }], stations, hub: { districts: DISTRICTS, stations: hubStations(), width: HUB_W, season: seasonNow(), statue: game.statue && robotById[game.statue.robot] ? { ...game.statue, x: STATUE_X, z: 0, def: robotById[game.statue.robot] } : null }, night: Shared.isNight(Date.now()) || Shared.cityWeather(Date.now()) === 'thunder', pet: hub.pet, fall: CITY_WEATHER_FALL[Shared.cityWeather(Date.now())] || (holidayNow() && holidayNow().fall) || SEASON_FALL[seasonNow()], lookAt: following() ? headingTarget(hub.player) : null });
    ctx.clearRect(0, 0, W, H);
    ctx.textAlign = 'center';
    // Kvarterens och portalernas namn står på skyltar i 3D (se ensureHubDeco i render3d.js).
    // Jättebossen har alltid en stor skylt.
    if (hub.giant) {
      const g = hub.giant.f;
      const at = proj3d(g.x, FLOOR - 150 * g.def.scale, g.z);
      ctx.font = `bold ${hub.near === hub.giant ? 22 : 18}px ui-monospace, Menlo, monospace`;
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.fillStyle = '#ff5a3a';
      ctx.strokeText(`👹 JÄTTEBOSSEN ${g.def.name}`, at.x, at.y);
      ctx.fillText(`👹 JÄTTEBOSSEN ${g.def.name}`, at.x, at.y);
    }
    if (hub.invader) {
      const g = hub.invader.f;
      const at = proj3d(g.x, FLOOR - 150 * g.def.scale, g.z);
      ctx.font = `bold ${hub.near === hub.invader ? 22 : 18}px ui-monospace, Menlo, monospace`;
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.fillStyle = '#ff3b3b';
      ctx.strokeText(`🚨 VÄRLDSBOSSEN ${g.def.name}`, at.x, at.y);
      ctx.fillText(`🚨 VÄRLDSBOSSEN ${g.def.name}`, at.x, at.y);
    }
    if (hub.revenge) {
      const g = hub.revenge.f;
      const at = proj3d(g.x, FLOOR - 150 * g.def.scale, g.z);
      ctx.font = `bold ${hub.near === hub.revenge ? 22 : 18}px ui-monospace, Menlo, monospace`;
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.fillStyle = '#ff5a3b';
      ctx.strokeText(`😤 ${g.def.name}`, at.x, at.y);
      ctx.fillText(`😤 ${g.def.name}`, at.x, at.y);
    }
    // Åskan: ibland blixtrar det över hela staden.
    if (Shared.cityWeather(Date.now()) === 'thunder') {
      hub.flashT = (hub.flashT || 0) - 1 / 60;
      if (hub.flashT <= 0) hub.flashT = rand(3, 8);
      if (hub.flashT < 0.15) { ctx.fillStyle = `rgba(255,255,230,${hub.flashT * 4})`; ctx.fillRect(0, 0, W, H); }
    }
    // Hemliga dörrar: syns bara som ett svagt sken när man står nära.
    for (const r of Shared.SECRET_ROOMS) {
      const d = Math.hypot(r.x - hub.player.x, r.z - hub.player.z);
      if (d > SECRET_SHOW) continue;
      const at = proj3d(r.x, FLOOR - 40, r.z);
      ctx.globalAlpha = Math.min(1, (SECRET_SHOW - d) / 40);
      ctx.font = 'bold 34px sans-serif';
      ctx.fillText('🚪', at.x, at.y);
      ctx.globalAlpha = 1;
    }
    // Husdjuret: frågetecken när det nosar upp en skatt.
    if (hub.pet && hub.pet.sniff) {
      const at = proj3d(hub.pet.x, hub.pet.y - 50 - Math.abs(Math.sin(performance.now() / 200)) * 8, hub.pet.z);
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText('❗', at.x, at.y);
    }
    // Skattjakten: det glittrar där en kista ligger när man kommer nära.
    for (const t of game.acct.treasure || []) {
      if (t.found || Math.hypot(t.x - hub.player.x, t.z - hub.player.z) > 170) continue;
      const at = proj3d(t.x, FLOOR - 10 - Math.abs(Math.sin(performance.now() / 300)) * 12, t.z);
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText('✨', at.x, at.y);
    }
    drawMiniMap(hub);
    // Namnskyltar över stadsrobotarna: elitrobotarna alltid, de andra när man står nära.
    for (const w of hub.walkers) {
      if (!w.elite && hub.near !== w) continue;
      const at = proj3d(w.f.x, FLOOR - 150 * w.f.def.scale, w.f.z);
      ctx.font = `bold ${hub.near === w ? 16 : 13}px ui-monospace, Menlo, monospace`;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.fillStyle = w.champion ? '#ff5ad1' : w.elite ? '#ffd93d' : '#ffffff';
      const label = `${w.champion ? '👑 MÄSTARE ' : w.elite ? '⭐ ELIT ' : '⚔️ '}${w.f.def.name}`;
      ctx.strokeText(label, at.x, at.y);
      ctx.fillText(label, at.x, at.y);
    }
    // Bara portalen man står vid får en extra stor lysande namnskylt.
    for (const st of stations) {
      if (!st.near) continue;
      const at = proj3d(st.x, FLOOR - 120, st.z);
      ctx.font = `bold ${st.near ? 18 : 14}px ui-monospace, Menlo, monospace`;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.fillStyle = st.near ? '#ffffff' : st.color;
      ctx.strokeText(`${st.emoji} ${st.name}`, at.x, at.y);
      ctx.fillText(`${st.emoji} ${st.name}`, at.x, at.y);
    }
    return;
  }
  // Utan 3D: en enkel karta ovanifrån.
  ctx.fillStyle = '#0a1630';
  ctx.fillRect(0, 0, W, H);
  const toY = (z) => H / 2 + (z / DEPTH) * (H * 0.4);
  const toX = (x) => (x / HUB_W) * W;
  ctx.textAlign = 'center';
  for (const st of stations) {
    ctx.fillStyle = st.color;
    ctx.globalAlpha = st.near ? 1 : 0.6;
    ctx.beginPath(); ctx.arc(toX(st.x), toY(st.z), 22, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
    ctx.fillStyle = '#fff';
    ctx.fillText(`${st.emoji} ${st.name}`, toX(st.x), toY(st.z) - 28);
  }
  ctx.fillStyle = '#35d0ff';
  ctx.beginPath(); ctx.arc(toX(hub.player.x), toY(hub.player.z), 10, 0, Math.PI * 2); ctx.fill();
}

// ---------- Teleport ----------
// Alla sorters matcher (arenan, mystiska robotar, Monstervärlden, Världskartan, vänmatch)
// ligger bakom en egen skärm i stället för allt på robotvalet. showSelect() fyller i
// knapparnas texter och lägen; här byts bara vilken skärm som syns.
function showTeleport() {
  if (!game.acct) return;
  showSelect();
  game.phase = 'teleport';
  byId('teleport-who').textContent = `Vart vill du åka? Du slåss med ${displayName(myDef(robotById[game.selectedId]), true)}.`;
  showScreen('teleport');
}
// Tillbaka dit man kom ifrån: Teleport om man var där, annars robotvalet.
const backToTeleport = () => (game.acct ? showHub() : showSelect());

byId('btn-teleport').addEventListener('click', showHub);
byId('btn-teleport-back').addEventListener('click', () => showSelect());

// ---------- Monstervärlden ----------
// En helt egen VÄRLD, skild från robotarna: man går runt på en egen bana med sin VALDA robot
// (se game.selectedId) bland monster utplacerade i bilden, och utmanar det man går fram till
// (mellanslag/J) — precis som en vanlig match, men vinner man blir priset ett
// utrustningsföremål i stället för en låda/robot, se finishMatch i shared.js. Monster går
// aldrig att äga eller spela som, bara att utmana, om och om igen, precis som bossarna.
const EXPLORE_RANGE = 70; // hur nära man måste gå för att kunna utmana ett monster

function showMonsters() {
  if (!game.acct) return;
  byId('btn-explore-back').hidden = false;
  byId('btn-travel').hidden = true;
  game.phase = 'monsters';
  game.arena = arenaById.direworld;
  showArenaLabel(game.arena);

  const commonMonsters = ROBOTS.filter((r) => r.monster && !r.royal);
  const kings = ROBOTS.filter((r) => r.royal === 'king');
  const queen = ROBOTS.filter((r) => r.royal === 'queen');
  const royalMonsters = [kings[0], ...queen, ...kings.slice(1)].filter(Boolean);
  const margin = 90;
  // Spelaren börjar framme vid kameran, en bit från monstren, så att man själv väljer vem man
  // går fram till (förr stod man bredvid det första monstret och J-trycket från portalen
  // utmanade det direkt).
  const player = new Fighter(applyEquipment(myDef(robotById[game.selectedId])), 60, 1);
  player.z = DEPTH * 0.6;
  heading = 0;
  game.explore = {
    player,
    monsters: [
      ...commonMonsters.map((def, i) => {
        const m = new Fighter(def, margin + (i * (W - 2 * margin)) / Math.max(1, commonMonsters.length - 1), -1);
        m.z = [-0.2, 0.35, 0.85][i % 3] * DEPTH; // utspridda i djupled, så man får gå fram till dem
        return m;
      }),
      // Kungarna och drottningen står på rad längst in i världen, drottningen i mitten.
      ...royalMonsters.map((def, i) => {
        const m = new Fighter(def, W * (0.16 + i * 0.227), -1);
        m.z = -DEPTH * 0.92;
        return m;
      }),
    ],
    near: null,
    attackHeld: true, // ett nytt tryck krävs — inte samma som tog en in genom portalen
  };
  byId('explore-bar').hidden = false;
  byId('explore-hint').textContent = 'Gå med WASD eller piltangenterna.';
  showScreen(null);
}

function updateExplore(dt) {
  const ex = game.explore;
  if (!ex) return;
  const input = playerInput();
  const p = ex.player;
  p.time += dt;
  const walk = input.dir * p.def.speed;
  const walkZ = input.depth * p.def.speed * DEPTH_SPEED;
  p.moving = walk !== 0 || walkZ !== 0;
  if (p.moving) p.walkT += dt;
  if (input.dir) p.facing = Math.sign(input.dir);
  turnRobot(p, input, dt);
  p.x = clamp(p.x + walk * dt, p.w / 2, W - p.w / 2);
  p.z = clamp(p.z + walkZ * dt, -DEPTH, DEPTH);

  let near = null;
  let best = EXPLORE_RANGE;
  for (const m of ex.monsters) {
    m.time += dt;
    m.facing = m.x >= p.x ? -1 : 1;
    const d = Math.hypot(m.x - p.x, m.z - p.z);
    if (d < best) { best = d; near = m; }
  }
  // Fossilerna (Dinodjungeln) går före monstren när man står precis vid ett ben.
  const fossil = fossilSpots().find((f) => Math.hypot(f.x - p.x, f.z - p.z) < 60);
  ex.near = fossil ? null : near;
  if (fossil && input.attack && !ex.attackHeld) digFossilSpot(fossil);
  else if (!fossil && near && input.attack && !ex.attackHeld) startMatch('monster', near.def.id);
  ex.attackHeld = input.attack;
  if (fossil) { byId('explore-hint').textContent = '🦴 Ett ben sticker upp ur marken! MELLANSLAG/J: Gräv fram det'; return; }

  const nearWorld = near && worldOf(near.def);
  byId('explore-hint').textContent = nearWorld
    ? near.def[EXPLORE_WORLDS[nearWorld].boss] ? `${EXPLORE_WORLDS[nearWorld].icon} ${near.def.name.toUpperCase()}! MELLANSLAG/J: Utmana (kan ge de finaste robotarna!)` : `${EXPLORE_WORLDS[nearWorld].icon} MELLANSLAG/J: Utmana ${near.def.name}`
    : near && near.def.moonMonster
    ? near.def.moonBoss ? '🌙 MÅNEDRAKEN! MELLANSLAG/J: Utmana (kan ge en rymdrobot!)' : `🌙 MELLANSLAG/J: Utmana ${near.def.name}`
    : near && near.def.ocean
    ? near.def.oceanBoss ? `🌊 LEVIATAN, havets härskare! MELLANSLAG/J: Utmana (kan ge en havsrobot!)` : `🌊 MELLANSLAG/J: Utmana ${near.def.name}`
    : near
    ? near.def.royal
      ? `👑 ${near.def.royal === 'queen' ? 'DROTTNING' : 'KUNG'} — du och 4 robotar mot ${near.def.name}! MELLANSLAG/J: Utmana (ger: ${dropName(near.def)} + en supervapendel)`
      : isHuntTarget(near.def)
        ? `🎯 DAGENS JAKTBYTE: ${near.def.name}! MELLANSLAG/J: Utmana (ger: ${dropName(near.def)} + ${game.acct.hunt.coins} mynt + en supervapendel)`
        : `MELLANSLAG/J: Utmana ${near.def.name} (ger: ${dropName(near.def)})`
    : 'Gå med WASD eller piltangenterna.';
}

// Dagens jaktbyte (se huntFor i shared.js) — bara tills man fällt det idag.
const isHuntTarget = (def) => !!(game.acct && game.acct.hunt && !game.acct.hunt.done && game.acct.hunt.id === def.id);

// Man ska veta exakt vad ett monster ger INNAN man utmanar det — ingen slump i VILKET
// föremål, se finishMatch() i shared.js. Namnet på den bestämda biten, för hint-texter.
function dropName(monsterDef) {
  const item = Shared.EQUIPMENT.find((e) => e.id === monsterDef.drop);
  return item ? item.name : '?';
}

function drawExplore() {
  const ex = game.explore;
  if (!ex) return;
  if (r3d) {
    const fighters = ex.monsters.map((m) => ({ f: m, pose: fighterPose(m) }));
    fighters.push({ f: ex.player, pose: walkerPose(ex.player), isPlayer: true });
    r3d.render({ arena: game.arena, shake: 0, fighters, fall: ex.world ? EXPLORE_WORLDS[ex.world].fall : ex.ocean ? { color: '#bfe8ff', size: 5, speed: -30 } : holidayNow() && holidayNow().fall, lookAt: following() ? headingTarget(ex.player) : ex.near });
    ctx.clearRect(0, 0, W, H);
    ctx.textAlign = 'center';
    for (const m of ex.monsters) {
      const hunted = isHuntTarget(m.def);
      if (!m.def.royal && !hunted && ex.near !== m) continue;
      const at = proj3d(m.x, m.y - m.h - 14, m.z);
      ctx.font = `bold ${m.def.royal || hunted ? 15 : 16}px ui-monospace, Menlo, monospace`;
      ctx.fillStyle = hunted ? '#ff5a5a' : m.def.royal ? (ex.near === m ? '#fff3b0' : '#ffd93d') : '#ffd93d';
      ctx.fillText(hunted ? `🎯 ${m.def.name} — jaktbyte!` : m.def.royal ? `👑 ${m.def.name}` : m.def.name, at.x, at.y);
    }
    // Benen som sticker upp ur marken i Dinodjungeln (Robotmuseet).
    for (const f of fossilSpots()) {
      const at = proj3d(f.x, FLOOR - 8 - Math.abs(Math.sin(performance.now() / 300 + f.i)) * 8, f.z);
      ctx.font = '32px sans-serif';
      ctx.shadowColor = '#ffe066';
      ctx.shadowBlur = 18;
      ctx.fillText('🦴', at.x, at.y);
      ctx.shadowBlur = 0;
    }
    return;
  }
  const arenaId = game.arena.id;
  if (!backgroundCache[arenaId]) backgroundCache[arenaId] = buildBackground(game.arena);
  ctx.drawImage(backgroundCache[arenaId], 0, 0);
  for (const m of ex.monsters) {
    drawFighter(m, false, false);
    if (ex.near === m) {
      ctx.font = 'bold 16px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffd93d';
      ctx.fillText(m.def.name, m.x, m.y - m.h - 14);
    }
  }
  drawFighter(ex.player, true, false);
}

// ---- Utrustning (öppningsbar både från Monstervärlden och väljarskärmen, samma ruta) ----
function renderEquipmentModal() {
  const current = byId('equipment-current');
  if (game.acct.equippedItem) {
    const item = Shared.EQUIPMENT.find((e) => e.id === game.acct.equippedItem);
    current.textContent = item ? `Du bär: ${item.name} — ${item.desc}${item.power ? ` Superkraft (Q): ${item.power.name}.` : ''}` : '';
  } else {
    current.textContent = 'Du bär ingen utrustning just nu.';
  }
  byId('btn-unequip').hidden = !game.acct.equippedItem;

  // Supervapnen sätts ihop automatiskt av delar man ibland hittar efter en monstervinst —
  // visa alla, även de man inte har än, med hur nära man är och vilken superkraft de ger.
  const superBox = byId('equipment-mega-progress');
  superBox.replaceChildren();
  const head = document.createElement('p');
  head.className = 'boss-title';
  head.textContent = 'SUPERVAPEN';
  const info = document.createElement('p');
  info.className = 'hint';
  info.textContent = 'Varje supervapen har en egen superkraft (Q eller I, en gång per match). Delar hittar du ibland när du besegrar ett monster.';
  superBox.append(head, info);
  for (const w of Shared.SUPER_WEAPONS) {
    const owned = (game.acct.equipmentInv[w.id] || 0) > 0;
    const have = (game.acct.superPieces || {})[w.id] || 0;
    const row = document.createElement('div');
    row.className = `super-row${owned ? ' owned' : ''}`;
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = owned ? `⚡ ${w.name}` : `${w.name} — ${have}/${w.pieces} delar`;
    const desc = document.createElement('div');
    desc.className = 'stats';
    desc.textContent = `${w.power.name}: ${w.power.desc}`;
    row.append(name, desc);
    superBox.append(row);
  }
  // Set: äger man allt i ett set får man bonusen hela tiden.
  superBox.append(el('p', 'boss-title', 'SET'));
  for (const set of game.acct.sets || []) {
    const row = el('div', `super-row${set.done ? ' owned' : ''}`);
    row.append(el('div', 'name', `${set.done ? '✅' : '◻️'} ${set.name} — ${set.have}/${set.total}`), el('div', 'stats', `Bonus när du har alla: ${set.desc}`));
    superBox.append(row);
  }

  const list = byId('equipment-list');
  list.replaceChildren();
  const ownedIds = Object.keys(game.acct.equipmentInv).filter((id) => game.acct.equipmentInv[id] > 0);
  if (!ownedIds.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Du har ingen utrustning än — vinn en monsterstrid för att få ditt första föremål.';
    list.appendChild(p);
  }
  for (const id of ownedIds) {
    const item = Shared.EQUIPMENT.find((e) => e.id === id);
    if (!item) continue;
    const n = game.acct.equipmentInv[id];
    const equipped = game.acct.equippedItem === id;
    const card = document.createElement('div');
    card.className = `card compact${equipped ? ' selected' : ''}`;
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = `${item.name} ×${n}`;
    const desc = document.createElement('div');
    desc.className = 'stats';
    desc.textContent = item.power ? `${item.desc} Superkraft: ${item.power.name}.` : item.desc;
    card.append(name, desc);
    if (!equipped) {
      card.classList.add('pickable');
      card.addEventListener('click', () => reequip(id));
    }
    list.appendChild(card);
  }
}

// Byter utrustning och, om man råkar stå mitt i Monstervärlden just då, uppdaterar den egna
// robotens fart/liv där på en gång (annars skulle man behöva lämna och gå in igen).
async function reequip(id) {
  try {
    const r = await net.equipItem(id);
    applyAcct(r.acct);
  } catch (e) {
    // Inget att göra — kontot hann ändras. Rita bara om med det som faktiskt gäller nu.
  }
  renderEquipmentModal();
  if (game.explore) game.explore.player.def = applyEquipment(myDef(robotById[game.selectedId]));
}

byId('btn-explore-equipment').addEventListener('click', () => {
  renderEquipmentModal();
  byId('equipment-prompt').hidden = false;
});
byId('btn-equipment-close').addEventListener('click', () => {
  byId('equipment-prompt').hidden = true;
  if (game.phase === 'hub') showHub(); // roboten i staden ska bära det man just valt
});
byId('btn-unequip').addEventListener('click', () => reequip(null));
byId('btn-explore-back').addEventListener('click', () => {
  byId('explore-bar').hidden = true;
  const wasHub = game.phase === 'hub';
  game.explore = null;
  game.training = null;
  if (wasHub) showSelect(); else if (game.fromPortal) showPortal(); else showHub();
});
byId('btn-questboard-back').addEventListener('click', showHub);
byId('btn-tower-back').addEventListener('click', showHub);
byId('btn-team-back').addEventListener('click', showHub);
byId('btn-tourney-back').addEventListener('click', showHub);
byId('btn-tops-back').addEventListener('click', showHub);
byId('btn-album-back').addEventListener('click', showHub);
byId('btn-daily-back').addEventListener('click', showHub);
byId('btn-story-back').addEventListener('click', showHub);
byId('btn-survival-back').addEventListener('click', showHub);
byId('btn-survival-start').addEventListener('click', () => startMatch('survival'));
byId('btn-minigames-back').addEventListener('click', showHub);
byId('btn-editor-back').addEventListener('click', showHub);
byId('btn-editor-play').addEventListener('click', playEditor);
byId('editor-grid').addEventListener('click', editorClick);
byId('btn-editor-clear').addEventListener('click', () => { editor.items = []; showEditor(); });
byId('btn-editor-load').addEventListener('click', () => {
  const ok = loadEditorCode(byId('editor-input').value);
  showEditor();
  byId('editor-error').textContent = ok ? '✅ Banan är laddad!' : 'Den koden fungerar inte. Den ska se ut ungefär som 010-c42p81.';
});
byId('btn-story-fight').addEventListener('click', () => startMatch('story'));
byId('btn-story-restart').addEventListener('click', async () => {
  try { const r = await net.restartStory(); applyAcct(r.acct); } catch (e) { byId('story-text').textContent = e.message; return; }
  showStory();
});
byId('btn-wchallenge-back').addEventListener('click', showHub);
byId('btn-masters-back').addEventListener('click', showHub);
byId('btn-bossrush-back').addEventListener('click', showHub);
byId('btn-bossrush-start').addEventListener('click', () => startMatch('bossrush'));
byId('btn-wchallenge-fight').addEventListener('click', async () => {
  await startMatch('wchallenge');
  const err = byId('select-error').textContent;
  if (game.phase === 'wchallenge' && err) byId('wchallenge-error').textContent = err;
});
byId('btn-home-back').addEventListener('click', showHub);
byId('btn-bygge').addEventListener('click', showBygge);
byId('btn-bygge-back').addEventListener('click', showSelect);
byId('btn-bygge-save').addEventListener('click', saveBygge);
for (const id of ['bygge-head', 'bygge-body', 'bygge-special']) byId(id).addEventListener('change', renderBygge);
byId('bygge-name').addEventListener('input', renderBygge);
byId('btn-daily-fight').addEventListener('click', () => { const dc = game.acct.dailyChallenge; if (dc && !dc.won) startMatch('daily', dc.day); });
byId('btn-mimik').addEventListener('click', showMimik);
byId('btn-mimik-back').addEventListener('click', showSelect);
byId('btn-mimik-save').addEventListener('click', saveMimik);
byId('mimik-text').addEventListener('input', renderMimik);
byId('mimik-attack-text').addEventListener('input', renderMimik);
byId('btn-tourney-play').addEventListener('click', () => startMatch('tourney'));
byId('btn-team-3').addEventListener('click', () => startMatch('team', '3'));
byId('btn-arena-normal').addEventListener('click', () => { game.mode = 'normal'; startMatch(); });
byId('btn-arena-stake').addEventListener('click', () => { if (canStake()) { game.mode = 'stake'; startMatch(); } });
byId('btn-arena-train-still').addEventListener('click', () => startTraining(false));
byId('btn-arena-training').addEventListener('click', () => startTraining(true));
byId('btn-arena-train-attack').addEventListener('click', () => startTraining(true, true));
byId('btn-team-5').addEventListener('click', () => startMatch('team', '5'));
byId('btn-tower-climb').addEventListener('click', () => startMatch('tower'));
byId('btn-weekly-climb').addEventListener('click', () => startMatch('weekly'));
byId('btn-guide').addEventListener('click', (e) => { e.currentTarget.blur(); openGuide(); });
byId('guide-next').addEventListener('click', guideNext);
byId('guide-skip').addEventListener('click', closeGuide);
byId('btn-travel').addEventListener('click', showTravel);
byId('btn-travel-back').addEventListener('click', closeTravel);
byId('btn-royals-back').addEventListener('click', showHub);

async function importGuestCollection() {
  const guest = Backend.readGuestSave();
  if (!guest) return;
  byId('import-info').textContent = 'Importerar...';
  try {
    const r = await net.importGuest(guest.inv, guest.boxes);
    applyAcct(r.acct);
    Backend.clearGuestSave();
    showSelect();
    byId('import-info').textContent = 'Gästsamlingen har lagts till på kontot!';
  } catch (e) {
    byId('import-info').textContent = `Kunde inte importera: ${e.message}`;
  }
}

byId('btn-import-guest').addEventListener('click', importGuestCollection);

function rewardItem(caption, def, opts) {
  const wrap = document.createElement('div');
  wrap.className = 'reward-item';
  const head = document.createElement('div');
  head.className = 'reward-title';
  head.textContent = caption;
  wrap.append(head, createCard(def, opts));
  byId('reward').appendChild(wrap);
}

// Utrustning är inte en robot (ingen canvas/sprite att rita), så den får ett enklare kort —
// samma .card-utseende, bara utan bilden.
function rewardEquipment(caption, item) {
  const wrap = document.createElement('div');
  wrap.className = 'reward-item';
  const head = document.createElement('div');
  head.className = 'reward-title';
  head.textContent = caption;
  const card = document.createElement('div');
  card.className = 'card rare';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = item.name;
  const desc = document.createElement('div');
  desc.className = 'stats';
  desc.textContent = item.desc;
  card.append(name, desc);
  wrap.append(head, card);
  byId('reward').appendChild(wrap);
}

function showResult() {
  const r = game.result;
  const friend = !!r.friend;
  byId('result-title').textContent = r.won ? 'DU VANN!' : 'DU FÖRLORADE';
  // En låda varannan vinst: säg om man fick en nu eller får en nästa gång.
  const boxLine = (res) => res.box ? 'Du fick en låda!' : 'Vinn en match till så får du en låda!';
  byId('reward').replaceChildren();

  let text;
  if (r.coop && !r.error) {
    byId('result-title').textContent = r.won ? 'NI VANN!' : 'NI FÖRLORADE';
    text = r.won ? `🤝 Du och ${r.oppName} besegrade ${r.bossName} tillsammans! ${r.box ? 'Du fick en låda!' : 'Vinn en gång till så får du en låda!'}`
      : `${r.bossName} var för stark den här gången. Försök igen tillsammans!`;
  } else if (r.ranked && !r.error) {
    // En riktig match räknas som en vanlig match: låda och erfarenhet vid vinst.
    text = `${r.won ? `Du besegrade ${r.oppName} — en riktig spelare!` : `${r.oppName} vann — en riktig spelare.`} ${r.won ? boxLine(r) : 'Vinn två matcher för att få en låda.'}`;
  } else if (r.challenge) {
    const name = continentName(r.challenge.continent);
    const leader = r.challenge.role === 'leader';
    if (leader && r.won) { byId('result-title').textContent = 'DU FÖRSVARADE!'; text = `Du försvarade ${name} mot ${r.oppName}!`; }
    else if (leader) text = `${r.oppName} tog ${name} från dig. Utmana dem tillbaka!`;
    else if (r.won) { byId('result-title').textContent = 'NY BESKYDDARE!'; text = `Du besegrade ${r.oppName} och är nu beskyddare av ${name}!`; }
    else text = `${r.oppName} försvarade ${name}. Träna och försök igen!`;
  } else if (friend) {
    text = r.won ? `Du besegrade ${r.oppName}!` : `${r.oppName} vann den här gången.`;
  } else if (r.error) {
    text = `Kunde inte spara resultatet: ${r.error}`;
  } else if (game.cave) {
    const name = game.ai.def.name;
    if (r.caveDone) {
      byId('result-title').textContent = 'GROTTAN KLARAD!';
      text = `Du besegrade grottbossen ${name} och hittade grottans skatt: ${Shared.CAVE_BOSS_BOXES} lådor!`;
      celebrate('💀 GROTTBOSSEN BESEGRAD!', `${Shared.CAVE_BOSS_COINS} mynt och ${Shared.CAVE_BOSS_BOXES} lådor!`, true);
    } else if (r.won) text = `Du besegrade ${name}! Gå vidare till nästa rum i grottan.`;
    else text = `${name} var för stark — du fick fly ut ur grottan. Du behåller allt du hittat. Försök igen!`;
  } else if (game.worldboss) {
    const name = robotById[Shared.worldBossOf(game.worldboss)].name;
    byId('result-title').textContent = r.wbKilled ? 'VÄRLDSBOSSEN FÖLL!' : r.won ? 'WOW, DU VANN!' : 'BRA KÄMPAT!';
    text = r.wbDmg ? `Du gjorde ${r.wbDmg} skada på ${name}.` : `${name} har redan fallit den här veckan.`;
    if (r.wbKilled) text += ' Du gav världsbossen det sista slaget! Hämta priset vid Världsbossen i staden.';
  } else if (game.clanboss) {
    const name = robotById[Shared.clanBossOf(game.clanboss)].name;
    byId('result-title').textContent = r.cbKilled ? 'KLANBOSSEN FÖLL!' : r.won ? 'WOW, DU VANN!' : 'BRA KÄMPAT!';
    text = r.wbDmg ? `Du gjorde ${r.wbDmg} skada på klanbossen ${name}. Hela klanen hjälps åt!` : `Din klan har redan fällt ${name} den här veckan.`;
  } else if (game.revengeFight) {
    byId('result-title').textContent = r.won ? 'HÄMNDEN MISSLYCKADES!' : 'BOSSEN FICK SIN HÄMND!';
    text = r.won ? `😤 Du slog ${game.ai.def.name} igen! +${Shared.REVENGE_COINS} 🪙 och en låda.` : `😤 ${game.ai.def.name} var för arg! Den väntar kvar i staden — försök igen.`;
  } else if (game.month) {
    byId('result-title').textContent = r.won ? 'MÅNADENS BOSS BESEGRAD!' : 'BRA KÄMPAT!';
    text = r.won ? `📅 Du besegrade ${game.ai.def.name}! +${Shared.MONTH_COINS} 🪙.` : `${game.ai.def.name} var för stark. Försök igen!`;
    if (r.bossWon) {
      const bot = robotById[r.bossWon];
      text += ` Och ${bot.name} följer med dig hem!`;
      rewardItem(`${bot.name.toUpperCase()} ÄR DIN!`, bot, { isNew: invCount(r.bossWon) === 1, n: invCount(r.bossWon) });
    }
  } else if (game.hill) {
    byId('result-title').textContent = r.won ? 'KUNGEN AV KULLEN!' : 'KNUFFAD AV KULLEN!';
    text = `👑 Du stod ${r.hill || 0} sekunder på kullen! +${r.coins || 0} 🪙.${r.box ? ' Och en låda!' : ''}${r.hillBest ? ' 🏆 Nytt rekord!' : ''}${r.won ? '' : ` Stå ${Shared.HILL_WIN} sekunder för att vinna.`}`;
  } else if (game.newyear) {
    byId('result-title').textContent = r.won ? 'GOTT NYTT ÅR!' : 'BRA KÄMPAT!';
    text = r.won ? `🎆 Du besegrade Raketkungen! +${Shared.NEWYEAR_COINS} 🪙.` : 'Raketkungen var för stark. Försök igen — och se upp för fyrverkerierna!';
    if (r.bossWon) {
      const bot = robotById[r.bossWon];
      text += ` Och ${bot.name} följer med dig hem!`;
      rewardItem(`${bot.name.toUpperCase()} ÄR DIN!`, bot, { isNew: invCount(r.bossWon) === 1, n: invCount(r.bossWon) });
    }
  } else if (game.chain) {
    byId('result-title').textContent = r.chainDone ? 'BOSSJAKTEN KLAR!' : r.won ? `BOSS ${game.chain} BESEGRAD!` : 'JAKTEN ÄR SLUT!';
    if (r.chainDone) {
      text = `🐉 Du besegrade alla ${Shared.CHAIN_LEN} bossar, även den hemliga Skuggjägaren! +${r.coins || 0} 🪙 och ${Shared.CHAIN_BOXES} lådor.`;
      if (r.gained) rewardItem('BOSSJÄGAREN ÄR DIN!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
      celebrate('🐉 BOSSJAKTEN KLAR!', 'Alla fem bossar besegrade!', true);
    } else if (r.won) text = `🐉 Boss ${game.chain} av ${Shared.CHAIN_LEN} besegrad!${r.coins ? ` +${r.coins} 🪙.` : ''} Du har ${Math.round(Math.max(0, game.player.hp) / game.player.maxHp * 100)} % liv kvar till nästa boss.${game.chain === Shared.CHAIN_LEN - 1 ? ' Nästa boss är den HEMLIGA...' : ''}`;
    else text = `🐉 Du kom till boss ${game.chain} av ${Shared.CHAIN_LEN}. Jakten börjar om från början — försök igen!`;
  } else if (game.holiday) {
    const h = game.holiday;
    const boss = robotById[h.boss];
    if (r.won) {
      byId('result-title').textContent = h.win;
      text = `Du besegrade ${boss.name} och fick ${h.art} ${h.gift}! Öppna ${h.art === 'ett' ? 'det' : 'den'} vid ${h.place}.`;
      if (r.bossWon) {
        text += ` Och ${boss.name} följer med dig hem!`;
        rewardItem(`${boss.name.toUpperCase()} ÄR DIN!`, robotById[r.bossWon], { isNew: true, n: invCount(r.bossWon) });
      }
    } else {
      text = `${boss.name} var för stark. Försök igen!`;
    }
  } else if (game.boss) {
    if (r.bossWon) {
      byId('result-title').textContent = 'BOSSEN BESEGRAD!';
      text = `Den mystiska roboten är din! ${boxLine(r)}`;
      rewardItem('AVSLÖJAD!', robotById[r.bossWon], { isNew: true, n: invCount(r.bossWon) });
    } else {
      text = 'Den mystiska roboten var för stark den här gången. Den väntar kvar — försök igen.';
    }
  } else if (game.saga) {
    text = r.saga ? `📖 ${r.saga.after} +${r.saga.coins} 🪙${r.saga.boxes ? ` och ${r.saga.boxes} ${r.saga.boxes === 1 ? 'låda' : 'lådor'}` : ''}!` : `📖 ${game.ai.def.name} var för stark. Försök igen — eller välj den andra vägen!`;
    if (r.saga && r.saga.ch === Shared.SAGA_TOP) celebrate('📖 ÄVENTYRET KLART!', 'Du räddade Stjärnkristallen!', true);
  } else if (game.ufo) {
    text = r.won ? `🛸 Du jagade bort UFO:t! +${Shared.UFO_COINS} mynt. Hjälp till med fler — när staden jagat bort ${Shared.INVASION_GOAL} får alla som hjälpte en låda!` : '🛸 UFO:t var för starkt. Försök igen!';
    if (r.won) pollInvasion();
  } else if (game.champ) {
    text = r.champ ? `🏆 ${r.won ? `Vinst! +${r.champ.gained} poäng och ${Shared.CHAMP_COINS} mynt.` : 'Förlust — 0 poäng.'} Du har ${r.champ.points} poäng efter ${r.champ.played} av ${Shared.CHAMP_MATCHES} matcher.` : '🏆 Matchen är slut.';
  } else if (game.worldFight) {
    const opp = game.ai.def;
    const w = EXPLORE_WORLDS[game.worldFight];
    const place = arenaById[w.arena].name;
    if (r.won) {
      text = opp[w.boss] ? `${w.icon} Du besegrade ${opp.name}! ${place} är din!` : `${w.icon} Du besegrade ${opp.name}!`;
      if (r.bossWon) {
        text += ` Och ${robotById[r.bossWon].name} följer med dig hem från ${place}!`;
        rewardItem(`${robotById[r.bossWon].name.toUpperCase()} ÄR DIN!`, robotById[r.bossWon], { isNew: invCount(r.bossWon) === 1, n: invCount(r.bossWon) });
      }
    } else text = `${opp.name} var för stark. Försök igen!`;
  } else if (game.raid) {
    text = r.won ? `⚔ Du raidade ${game.raid} och besegrade försvararen ${game.ai.def.name}! +${Shared.RAID_COINS} mynt.` : `⚔ ${game.raid}s ${game.ai.def.name} försvarade sig. Försök med en annan kompis!`;
    if (r.won) celebrate('⚔ RAIDEN LYCKADES!', `+${Shared.RAID_COINS} mynt`, false);
  } else if (game.moonFight) {
    const opp = game.ai.def;
    if (r.won) {
      text = opp.moonBoss ? `🌙 Du besegrade ${opp.name}! Månen är räddad!` : `🌙 Du besegrade ${opp.name}!`;
      if (r.bossWon) {
        text += ` Och ${robotById[r.bossWon].name} följer med dig hem från månen!`;
        rewardItem(`${robotById[r.bossWon].name.toUpperCase()} ÄR DIN!`, robotById[r.bossWon], { isNew: invCount(r.bossWon) === 1, n: invCount(r.bossWon) });
      }
    } else text = `${opp.name} var för stark på månen. Försök igen!`;
  } else if (game.oceanFight) {
    const opp = game.ai.def;
    if (r.won) {
      text = opp.oceanBoss ? `🌊 Du besegrade ${opp.name}, havets härskare!` : `🌊 Du besegrade ${opp.name}!`;
      if (r.bossWon) {
        text += ` Och ${robotById[r.bossWon].name} följer med dig upp ur havet!`;
        rewardItem(`${robotById[r.bossWon].name.toUpperCase()} ÄR DIN!`, robotById[r.bossWon], { isNew: invCount(r.bossWon) === 1, n: invCount(r.bossWon) });
      } else if (opp.oceanBoss) text += ' Den här gången fanns ingen havsrobot i skatten — försök igen!';
      const w = r.superPiece && Shared.EQUIPMENT.find((e) => e.id === r.superPiece);
      if (w) text += r.superAssembled ? ` Du satte ihop supervapnet ${w.name}!` : ` Du hittade en del av supervapnet ${w.name} (${r.superPieces}/${w.pieces}).`;
    } else text = `${opp.name} var för stark under vattnet. Försök igen!`;
  } else if (game.monster) {
    if (r.itemWon) {
      const item = Shared.EQUIPMENT.find((e) => e.id === r.itemWon);
      const opp = robotById[game.matchToken && game.matchToken.opp];
      text = opp && opp.royal
        ? `Du besegrade ${opp.name}! Ett kungligt föremål är ditt!`
        : 'Du besegrade monstret och fick ett utrustningsföremål!';
      if (item) rewardEquipment('DU FICK ETT FÖREMÅL!', item);
      const w = r.superPiece && Shared.EQUIPMENT.find((e) => e.id === r.superPiece);
      if (w && r.superAssembled) {
        text += ` Och du hittade sista delen av ${w.name} — det är ihopsatt! Bär det och tryck Q för ${w.power.name}.`;
        rewardEquipment(`${w.name.toUpperCase()} ÄR IHOPSATT!`, w);
      } else if (w) {
        text += ` Du hittade dessutom en del av supervapnet ${w.name} (${r.superPieces}/${w.pieces}).`;
      }
    } else {
      const opp = robotById[game.matchToken && game.matchToken.opp];
      text = opp && opp.royal
        ? `${opp.name} var för stark. ${opp.royal === 'queen' ? 'Drottningen' : 'Kungen'} väntar kvar — bli starkare och försök igen.`
        : 'Monstret var för starkt den här gången. Det väntar kvar i Monstervärlden — försök igen.';
    }
  } else if (r.won && game.event) {
    text = r.eventWon
      ? `👹 Ni besegrade jättebossen! Du fick ${Shared.EVENT_COINS} 🪙 och ${Shared.EVENT_BOXES === 1 ? 'en extra låda' : `${Shared.EVENT_BOXES} extra lådor`}!`
      : '👹 Ni besegrade jättebossen igen!';
    if (r.eventWon) celebrate('👹 JÄTTEBOSSEN ÄR BESEGRAD!', `${Shared.EVENT_COINS} 🪙 + ${Shared.EVENT_BOXES === 1 ? 'en låda' : `${Shared.EVENT_BOXES} lådor`}!`, true);
  } else if (game.survival) {
    const w = r.survival || 0;
    text = w ? `🌊 Du klarade ${w} ${w === 1 ? 'våg' : 'vågor'}!${r.survivalBest ? ' Nytt rekord!' : ''}${r.survivalBoxes ? ` Du fick ${r.survivalBoxes === 1 ? 'en låda' : `${r.survivalBoxes} lådor`}!` : ''}`
      : '🌊 Den första vågen var för svår den här gången. Försök igen!';
    if (r.survivalBest) celebrate('🌊 NYTT REKORD!', `${w} ${w === 1 ? 'våg' : 'vågor'}!`, w >= 10);
  } else if (game.bossrush) {
    const n = r.bossrush || 0;
    const all = n >= Shared.BOSSRUSH.length;
    text = all ? `💀 Du besegrade ALLA ${n} bossar i rad! +${Shared.BOSSRUSH_TOP_BOXES} lådor${r.gained ? ` och ${robotById[r.gained].name}` : ''}!`
      : `💀 Du besegrade ${n} av ${Shared.BOSSRUSH.length} bossar.${r.rushBest ? ' Nytt rekord!' : ''} Försök igen!`;
    if (r.gained) rewardItem('BOSSRUSH!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
    if (all) celebrate('💀 BOSSRUSH KLARAD!', 'Alla bossar besegrade i rad!', true);
    else if (r.rushBest) celebrate('💀 NYTT REKORD!', `${n} bossar i rad`, false);
  } else if (game.mini) {
    const m = Shared.MINIGAMES.find((x) => x.id === game.mini);
    const score = (game.mini === 'soccer' || game.mini === 'flag') && game.score ? ` (${game.score[0]}–${game.score[1]})` : '';
    text = game.mini === 'flag' && game.miniOver === 'tie' ? `${m.icon} Oavgjort i ${m.name}${score} när tiden tog slut. Försök igen!`
      : isRaceMini() ? (r.won ? '🏁 Du kom först i mål!' : `🏁 Du kom på plats ${game.racePlace || 2}. Försök igen!`)
      : r.won ? `${m.icon} Du vann ${m.name}${score}!` : `${m.icon} Du förlorade ${m.name}${score} den här gången. Försök igen!`;
    text += olympicsText(r);
    if (r.won) celebrate(`${m.icon} DU VANN!`, m.name, false);
  } else if (r.won && r.story) {
    const c = Shared.STORY[r.story - 1];
    text = `📚 ${c.outro}`;
    if (r.story === Shared.STORY_TOP && r.gained) {
      text += ` Du fick ${robotById[r.gained].name} och ${Shared.STORY_TOP_BOXES} lådor!`;
      rewardItem('HJÄLTENS PRIS!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
      celebrate('🏆 DU RÄDDADE ROBOTSTAD!', `${robotById[r.gained].name} + ${Shared.STORY_TOP_BOXES} lådor!`, true);
    } else {
      celebrate(r.story === Shared.STORY_TOP ? '🏆 DU RÄDDADE ROBOTSTAD IGEN!' : `📚 KAPITEL ${r.story} KLART!`, r.story === Shared.STORY_TOP ? 'Rostkungen är besegrad!' : `Nästa: ${Shared.STORY[r.story].title}`, r.story === Shared.STORY_TOP);
    }
  } else if (r.won && r.master) {
    const label = Shared.TYPES[r.master].label;
    const n = (game.acct.masters || []).length;
    if (r.grandmaster) {
      text = `👑 Du har besegrat ALLA typmästare! Du är STORMÄSTARE och fick ${Shared.GRANDMASTER_COINS} 🪙 och ${Shared.GRANDMASTER_BOXES} lådor!`;
      celebrate('👑 STORMÄSTARE!', `Alla ${Shared.MASTERS.length} mästare besegrade!`, true);
    } else if (r.masterNew) {
      text = `🥋 Du besegrade ${label.toLowerCase()}mästaren och fick märket! ${n}/${Shared.MASTERS.length} märken. +${Shared.MASTER_COINS} 🪙 och en låda.`;
      celebrate(`🥋 ${label.toUpperCase()}MÄSTAREN BESEGRAD!`, `Märke ${n} av ${Shared.MASTERS.length}`, n % 6 === 0);
    } else {
      text = `🥋 Du besegrade ${label.toLowerCase()}mästaren igen! ${boxLine(r)}`;
    }
  } else if (r.won && r.wchallenge) {
    text = `🎯 Du klarade veckans utmaning! Du fick ${Shared.CHALLENGE_COINS} 🪙 och en låda.`;
    celebrate('🎯 VECKANS UTMANING KLARAD!', `${Shared.CHALLENGE_COINS} 🪙 + en låda!`, true);
  } else if (r.won && r.daily) {
    text = `📅 Du klarade dagens utmaning! ${robotById[r.gained].name} är din, och du fick ${Shared.DAILY_COINS} 🪙. ${boxLine(r)}`;
    rewardItem('DAGENS ROBOT!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
    celebrate('📅 DAGENS UTMANING KLARAD!', `${robotById[r.gained].name} + ${Shared.DAILY_COINS} 🪙`, true);
  } else if (r.won && r.tourney) {
    if (r.tourneyWon) {
      text = `🏆 Du vann turneringen! ${robotById[r.gained].name} är din, och du fick ${Shared.TOURNEY_WIN_COINS} 🪙 och ${Shared.TOURNEY_WIN_BOXES} extra lådor!`;
      rewardItem('POKALEN!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
      celebrate('🏆 TURNERINGSSEGRARE!', `Pokalen, ${robotById[r.gained].name} och ${Shared.TOURNEY_WIN_COINS} 🪙!`, true);
    } else {
      const next = Shared.TOURNEY_ROUNDS[r.tourney];
      text = `🏆 Du vann ${Shared.TOURNEY_ROUNDS[r.tourney - 1].toLowerCase()}en! Vidare till ${next.toLowerCase()}en.`;
      celebrate(`🏆 VIDARE TILL ${next.toUpperCase()}EN!`, `+${Shared.TOURNEY_COINS[r.tourney - 1]} 🪙`, false);
    }
  } else if (r.won && r.weekly) {
    const top = r.weekly === Shared.WEEKLY_TOP;
    text = top ? `👑 Du klarade veckans torn! ${robotById[r.gained].name} är din, och du fick ${Shared.WEEKLY_TOP_BOXES} extra lådor!`
      : `📅 Våning ${r.weekly} i veckans torn klar! Nästa: våning ${r.weekly + 1}.`;
    if (top) rewardItem('VECKANS TORN!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
    celebrate(top ? '👑 VECKANS TORN KLART!' : `📅 VÅNING ${r.weekly} KLAR!`,
      top ? `${robotById[r.gained].name} + ${Shared.WEEKLY_TOP_COINS} 🪙 + ${Shared.WEEKLY_TOP_BOXES} lådor!` : `Upp till våning ${r.weekly + 1} av ${Shared.WEEKLY_TOP}!`, top);
  } else if (r.won && r.tower) {
    text = r.tower === Shared.TOWER_TOP ? `🏆 Du klarade alla ${Shared.TOWER_TOP} våningar i Utmaningstornet!`
      : `🗼 Våning ${r.tower} klar! Nästa: våning ${r.tower + 1}.`;
    if (r.gained) {
      text += ` Var ${Shared.TOWER_PRIZE_EVERY}:e våning ger ett pris: ${robotById[r.gained].name} och en extra låda!`;
      rewardItem(`VÅNING ${r.tower}!`, robotById[r.gained], { isNew: true, n: invCount(r.gained) });
    }
    const top = r.tower === Shared.TOWER_TOP;
    celebrate(top ? '🏆 TORNET KLART!' : `🗼 VÅNING ${r.tower} KLAR!`,
      top ? `Alla ${Shared.TOWER_TOP} våningar — du är en legend!` : r.gained ? `Pris: ${robotById[r.gained].name} + en låda!` : `Upp till våning ${r.tower + 1}!`,
      top || !!r.gained);
  } else if (r.masters) {
    const n = Shared.MASTERS_MODES.length;
    text = r.mastersDone ? `🏆 Du vann Mästarnas turnering! Alla ${n} matcher — ${Shared.MASTERS_COINS} 🪙 och ${Shared.MASTERS_BOXES} lådor!`
      : r.won ? `🏆 Match ${r.masters} av ${n} klar! Nästa: ${MASTERS_INFO[Shared.MASTERS_MODES[r.masters]]}.`
      : `🏆 Turneringen är slut vid match ${r.masters} av ${n}. Försök igen från början!`;
    if (r.mastersDone) celebrate('🏆 MÄSTARNAS MÄSTARE!', `Alla ${n} specialmatcher i rad!`, true);
  } else if (r.won) {
    text = game.zombies ? `🧟 Alla tre besegrade — med hjälp av ${game.allies.length} ${game.allies.length === 1 ? 'zombie' : 'zombier'}! ${boxLine(r)}`
      : game.team ? `👥 Ditt lag vann ${game.team} mot ${game.team}! ${boxLine(r)}`
      : r.champion ? `👑 Du besegrade stadens mästare! ${robotById[r.gained].name} är din nu, och du fick ${Shared.CHAMPION_BOXES} lådor!`
      : r.elite ? `Du besegrade elitroboten! ${robotById[r.gained].name} är din nu!`
      : r.street ? `${robotById[r.gained].name} från staden är din nu!`
      : r.gained ? `Du vann motståndarens robot! ${boxLine(r)}` : boxLine(r);
    if (r.gained) rewardItem('DU VANN ROBOTEN!', robotById[r.gained], { isNew: true, n: invCount(r.gained) });
  } else if (r.lost) {
    text = 'Du tappade din insats.';
    rewardItem('FÖRLORAD ROBOT', robotById[r.lost], { n: invCount(r.lost) });
  } else if (game.event) {
    text = '👹 Jättebossen var för stark den här gången. Försök igen medan den är kvar i staden!';
  } else if (game.story) {
    text = `📚 ${Shared.STORY[game.story - 1].boss ? 'Rostkungen' : robotById[game.matchToken.opp].name} var för stark den här gången. Kapitlet väntar på dig — försök igen!`;
  } else if (game.master) {
    text = `🥋 ${Shared.TYPES[game.master].label}mästaren var för stark den här gången. Tips: välj en robot med typfördel!`;
  } else if (game.wchallenge) {
    text = '🎯 Veckans utmaning var för svår den här gången. Försök igen — den finns kvar hela veckan!';
  } else if (game.daily) {
    text = '📅 Dagens robot var för stark den här gången. Den finns kvar hela dagen — försök igen!';
  } else if (game.tourney) {
    text = `🏆 Du åkte ut i ${Shared.TOURNEY_ROUNDS[game.tourney - 1].toLowerCase()}en. Det går en ny turnering var femte minut — försök igen då!`;
  } else if (game.weekly) {
    text = `📅 Våning ${game.weekly} i veckans torn var för svår. Du står kvar där — försök igen!`;
  } else if (game.tower) {
    text = `🗼 Våning ${game.tower} var för svår den här gången. Du står kvar där — försök igen!`;
  } else {
    text = game.team ? `👥 Motståndarlaget vann den här gången. Försök igen — håll ihop med ditt lag!`
      : 'Vinn en match för att få en låda.';
  }
  if (r.coins) text += ` +${r.coins} 🪙 mynt.`;
  if (r.lp) text += ` ${r.lp > 0 ? '+' : ''}${r.lp} 🎖 (${leagueText(game.acct.league)}).`;
  if (r.won && !game.mini && game.playerComboId && learnCombo(game.playerComboId)) text += ` 💥 Ny hemlig kombo för ${robotById[game.playerComboId] ? robotById[game.playerComboId].name : 'roboten'}: ${comboFor(game.playerComboId).join(' ')} — tryck den snabbt i nästa match!`;
  if (r.star) text += ` 🌟 ${robotById[r.star.id].name} fick ${'★'.repeat(r.star.stars)} — ${r.star.stars} ${r.star.stars === 1 ? 'stjärna' : 'stjärnor'}!`;
  if (r.mutation) { const m = Shared.mutationById[r.mutation.mut]; text += ` 🧪 MUTATION! ${robotById[r.mutation.id].name} fick ${m.icon} ${m.name}: ${m.desc}`; celebrate('🧪 MUTATION!', `${m.icon} ${m.name} — ${m.desc}`, true); }
  if (r.petGrew) { text += ` 🐾 Ditt husdjur växte och blev ${r.petGrew}!`; celebrate('🐾 HUSDJURET VÄXTE!', `Nu är det ${r.petGrew} — och slåss ännu hårdare!`, true); }
  if (r.babyGrew) { text += ` 🍼 ${game.acct.baby ? game.acct.baby.name : 'Robotungen'} växte och är nu "${r.babyGrew}"!`; celebrate('🍼 UNGEN VÄXTE!', `Nu är den ${r.babyGrew.toLowerCase()} och starkare!`, true); }
  if (r.cbKilled) { text += ' 👥 Du gav klanbossen det sista slaget! Hämta priset i Klanbossens rum.'; celebrate('👥 KLANBOSSEN FÖLL!', 'Hämta priset i Klanbossens rum!', true); }
  if (r.revengeSoon) text += ` 😤 Men se upp... ${robotById[r.revengeSoon].name} lovar att komma tillbaka och hämnas!`;
  if (r.lotto) setTimeout(() => showLottoWheel(r.lotto), 900);
  if (r.arenaBonus) text += ` 🚩 Din klan äger banan: +${r.arenaBonus} 🪙.`;
  if (game.chaos && r.won) text += ` 🌀 Du överlevde kaoset! +${Shared.CHAOS_COINS} 🪙.`;
  if (r.finalWon) { text += ` 🏟 DU VANN SÖNDAGSFINALEN! +${Shared.FINAL_WIN_COINS} 🪙, en guldlåda och två lådor — och en pokal i ditt hem!`; celebrate('🏟 SÖNDAGSMÄSTARE!', 'Pokalen står i ditt hem!', true); }
  else if (r.final && r.won) text += ` 🏟 Du vann ${Shared.FINAL_ROUNDS[r.final - 1].toLowerCase()}en! Gå tillbaka till Söndagsfinalen för nästa match.`;
  else if (r.finalOut) text += ' 🏟 Du åkte ut ur Söndagsfinalen. Nästa söndag blir det en ny!';
  if (r.leagueUp) text += ` 🎉 NY LIGA: ${r.leagueUp.emoji} ${r.leagueUp.name}! Du fick ${r.leagueUp.boxes} lådor och ${r.leagueUp.coins} mynt!`;
  if (r.hero) text += ' ⭐ Dagens hjälte: dubbel XP!';
  if (r.xp) text += ` +${r.xp} XP (nivå ${game.acct.level}: ${game.acct.xp}/${game.acct.xpNeeded} XP).`;
  for (const up of r.levelUps || []) celebrate(`⬆️ NIVÅ ${up.level}!`, `Du fick ${robotById[up.prize].name} som pris!`, up.level % 5 === 0);
  for (const up of r.seasonUps || []) {
    text += ` 🌟 Säsongsnivå ${up.level}: ${seasonRewardText(up.reward)}!`;
    celebrate(`🌟 SÄSONGSNIVÅ ${up.level}!`, `Du fick ${seasonRewardText(up.reward)}!`, up.level === Shared.SEASON_LEVELS || up.level === 10);
  }
  for (const up of r.passUps || []) {
    const h = holidayNow();
    if (!h) break;
    text += ` 🎟 Passet steg ${up.level}: ${passRewardText(up.reward, h)}!`;
    celebrate(`🎟 ${h.name.toUpperCase()}-PASSET STEG ${up.level}!`, `Du fick ${passRewardText(up.reward, h)}!`, !!up.reward.robot);
  }
  if (r.clanPoints) text += ` Klanen fick ${r.clanPoints} poäng.`;
  for (const q of r.quests || []) text += ` 📜 Uppdrag klart: ${q.name}! +${q.coins} mynt.`;
  if ((r.quests || []).length) setTimeout(Sound.quest, 600);
  for (const id of r.medals || []) {
    const m = Shared.MEDALS.find((x) => x.id === id);
    if (!m) continue;
    text += ` 🏅 Ny medalj: ${m.name}!`;
    celebrate(`🏅 NY MEDALJ!`, `${m.icon} ${m.name} — ${m.desc}`, true);
  }
  for (const id of r.secrets || []) {
    text += ` 🔓 Hemlig robot upplåst: ${robotById[id].name}!`;
    rewardItem('HEMLIG ROBOT!', robotById[id], { isNew: true, n: invCount(id) });
    celebrate('🔓 HEMLIG ROBOT!', `${robotById[id].name} är din!`, true);
  }
  if (r.questBonus) text += ` Var tredje uppdrag ger en bonuslåda — du fick ${r.questBonus === 1 ? 'en' : r.questBonus}!`;
  for (const name of r.newQuests || []) text += ` ✨ Nytt uppdrag: ${name}.`;
  if (r.periodBonus) text += ` Alla vecko-/månadsuppdrag klara — ${r.periodBonus} bonuslådor!`;
  if (r.hunt) text += ` 🎯 Du fällde dagens jaktbyte! +${r.hunt} mynt.`;
  for (const up of r.levelUps || []) {
    rewardItem(`NIVÅ ${up.level}!`, robotById[up.prize], { isNew: true, n: invCount(up.prize) });
  }
  const gainedIds = [r.bossWon, r.gained, ...(r.levelUps || []).map((u) => u.prize)].filter(Boolean);
  if (gainedIds.includes('wildcard')) maybePromptWildcardName('wildcard');
  byId('result-text').textContent = text;
  if (friend) byId('result-quests').replaceChildren();
  else renderQuests(byId('result-quests'), r.newQuests);
  byId('btn-again').hidden = friend;
  // I tornet säger knappen vart man ska: uppåt efter en vinst, samma våning efter en förlust.
  const floor = game.acct.tower;
  const wf = weeklyFloorNow();
  const tr = game.acct.tourney;
  byId('btn-again').textContent = game.saga ? '📖 Tillbaka till äventyret (Enter)' : game.champ ? '🏆 Tillbaka till mästerskapet (Enter)' : game.ufo ? '🛸 Tillbaka till staden (Enter)' : game.worldFight ? `${EXPLORE_WORLDS[game.worldFight].icon} Tillbaka till ${arenaById[EXPLORE_WORLDS[game.worldFight].arena].name} (Enter)` : game.raid ? '👫 Tillbaka till vänlistan (Enter)' : game.moonFight ? '🌙 Tillbaka till månen (Enter)' : game.olympics ? '🏅 Tillbaka till olympiaden (Enter)' : game.oceanFight ? '🌊 Tillbaka till havet (Enter)' : game.event ? '👹 Tillbaka till staden (Enter)'
    : game.story ? ((game.acct.story || 1) > Shared.STORY_TOP ? '🏆 Tillbaka till staden (Enter)' : r.story ? `📚 Till kapitel ${game.acct.story} (Enter)` : '📚 Försök igen (Enter)')
    : game.master ? '🥋 Till mästarna (Enter)'
    : game.survival ? '🌊 Försök igen (Enter)'
    : game.bossrush ? '💀 Försök igen (Enter)'
    : game.mini ? '🎮 Spela igen (Enter)'
    : game.wchallenge ? (r.wchallenge ? '🏙 Tillbaka till staden (Enter)' : '🎯 Försök igen (Enter)')
    : game.tourney
    ? (tr ? `🏆 Till ${Shared.TOURNEY_ROUNDS[tr.round].toLowerCase()}en (Enter)` : '🏆 Till turneringen (Enter)')
    : game.weekly
    ? (wf > Shared.WEEKLY_TOP ? '📅 Till tornet (Enter)' : r.weekly ? `📅 Upp till våning ${wf} (Enter)` : `📅 Försök våning ${wf} igen (Enter)`)
    : !game.tower ? 'Kämpa igen (Enter)'
    : floor > Shared.TOWER_TOP ? '🏆 Tillbaka till staden (Enter)'
      : r.tower ? `🗼 Upp till våning ${floor} (Enter)` : `🗼 Försök våning ${floor} igen (Enter)`;
  byId('btn-open-result').hidden = friend || game.acct.boxes === 0;
  byId('btn-open-result').textContent = `Öppna låda (${game.acct.boxes})`;
  byId('btn-change').hidden = friend;
  byId('btn-rematch').hidden = !friend || !!r.challenge;
  byId('btn-leave-friend').hidden = !friend;
  byId('btn-leave-friend').textContent = r.challenge ? 'Till världskartan' : 'Lämna';
  showScreen('result');
}

// ---------- Lådor ----------
function renderBox(revealed) {
  const art = byId('box-art');
  const reveal = byId('box-reveal');
  const open = byId('btn-open');
  art.hidden = !!revealed;
  art.classList.remove('shake', 'burst');
  reveal.replaceChildren();
  if (revealed) {
    const rays = el('div', 'rays');
    rays.style.setProperty('--rc', rarityColor(revealed.def));
    reveal.append(rays);
    const head = document.createElement('div');
    head.className = 'reward-title';
    head.textContent = revealed.def.id === 'wildcard' ? 'JOKERN!'
      : revealed.def.rarity === 'super' ? 'SUPERPANSAR!'
      : revealed.def.rarity === 'divine' ? 'GUDOMLIG ROBOT!'
      : revealed.def.rarity === 'legendary' ? 'LEGENDARISK ROBOT!'
      : revealed.n === 1 ? 'NY ROBOT!' : `DUBBLETT! Du har nu ${revealed.n} st — uppgradera den i Garaget.`;
    reveal.append(head, createCard(myDef(revealed.def), { isNew: revealed.n === 1, reveal: true, n: revealed.n }));
  }
  open.hidden = game.acct.boxes === 0;
  open.textContent = revealed ? `Öppna nästa (${game.acct.boxes} kvar)` : `Öppna låda (${game.acct.boxes} kvar)`;
  const st = game.acct.streak;
  const streakText = st && st.reward
    ? `🔥 Streak: ${st.count} ${st.count === 1 ? 'dag' : 'dagar'} i rad! +${st.reward.coins} mynt${st.reward.milestone ? ` — och en extra belöning för ${st.reward.milestone} dagar!` : ''}`
    : '';
  byId('box-text').textContent = game.acct.boxes === 0 && !revealed
    ? `Du har inga lådor. Vinn matcher för att få fler. ${streakText}`
    : streakText;
}

function showBox() {
  game.phase = 'box';
  game.opening = false;
  renderBox(null);
  showScreen('box');
}

async function openBox() {
  if (game.acct.boxes <= 0 || game.opening) return;
  game.opening = true;
  let result;
  try {
    result = await net.openBox();
  } catch (e) {
    game.opening = false;
    return;
  }
  applyAcct(result.acct);

  // Animationen: lådan skakar allt hårdare och lyser i sällsynthetens färg, locket flyger av,
  // ljusstrålar snurrar och kortet snurrar fram. Legendariskt och gudomligt blinkar hela skärmen.
  const def = robotById[result.prize.id];
  const color = rarityColor(def);
  const art = byId('box-art');
  byId('box-reveal').replaceChildren();
  art.hidden = false;
  art.style.setProperty('--rc', color);
  art.classList.remove('burst');
  art.classList.add('shake');
  byId('btn-open').hidden = true;
  setTimeout(() => {
    art.classList.add('burst');
    Sound.box(rankOf(def));
  }, 1150);
  setTimeout(() => {
    game.opening = false;
    if (['legendary', 'divine', 'super', 'wildcard', 'mythic'].includes(def.rarity)) {
      const flash = el('div', 'box-flash');
      flash.style.setProperty('--rc', color);
      document.body.append(flash);
      setTimeout(() => flash.remove(), 700);
    }
    renderBox({ def, n: result.prize.n });
    maybePromptWildcardName(result.prize.id);
  }, 1450);
}

const RARITY_COLOR = { custom: '#ff9a2a', common: '#9aa7c7', rare: '#4da3ff', epic: '#b46bff', legendary: '#ffd93d', divine: '#3ee8ff', super: '#ff6a1a', wildcard: '#ff5fd2', mythic: '#c77dff', boss: '#ff1744', monster: '#ff7a1a' };
const rarityColor = (def) => RARITY_COLOR[def.rarity] || '#5b6bd6';

// isRename: true när man själv öppnar rutan igen för att byta namn (och därmed attack, se
// Shared.wildcardSpecialFor) på en joker man redan äger — false för förstagångs-prompten.
function openWildcardPrompt(isRename) {
  byId('wildcard-prompt-title').textContent = isRename ? 'DÖP OM JOKERROBOTEN' : 'DU FICK JOKERROBOTEN!';
  byId('wildcard-name-input').value = isRename ? (game.acct.wildcardName || '') : '';
  byId('wildcard-name-error').textContent = '';
  byId('wildcard-prompt').hidden = false;
}

// Visas första gången man får jokerroboten — den kräver ett eget namn innan den räknas som
// riktigt "upptäckt" i samlingen (annars heter den "???" tills man döper den själv).
function maybePromptWildcardName(acquiredId) {
  // Dubbelkollar faktiskt ägande (inte bara "inget namn satt än") — annars kan prompten visas
  // utan att man egentligen har en joker att döpa, vilket bara skulle ge ett förvirrande fel.
  if (acquiredId !== 'wildcard' || game.acct.wildcardName || invCount('wildcard') < 1) return;
  openWildcardPrompt(false);
}

async function saveWildcardName() {
  const err = byId('wildcard-name-error');
  err.textContent = '';
  try {
    const r = await net.nameWildcard(byId('wildcard-name-input').value);
    applyAcct(r.acct);
    byId('wildcard-prompt').hidden = true;
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) {
      // Inget att döpa (t.ex. om kontot hunnit ändras under tiden) — stäng i stället för att
      // fastna i en ruta som aldrig kan lyckas.
      byId('wildcard-prompt').hidden = true;
    } else {
      err.textContent = e.message;
    }
  }
}

byId('btn-save-wildcard-name').addEventListener('click', saveWildcardName);
byId('wildcard-name-input').addEventListener('keydown', (e) => { if (e.code === 'Enter') saveWildcardName(); });
byId('btn-rename-wildcard').addEventListener('click', () => openWildcardPrompt(true));

// Beskriv-jokerns-attack: man skriver fritt hur man vill att den ska fungera, och Claude (via
// artefaktens sample-funktion) tolkar det till en av de riktiga mekanikerna i spelet plus ett
// eget namn och en egen beskrivning — se Shared.customWildcardSpecial för hur svaret
// valideras/begränsas innan det någonsin kan påverka striden.
let wildcardAttackBusy = false;

const HEAD_LABELS = { box: 'Fyrkantigt', round: 'Runt', dome: 'Kupol', cyclops: 'Cyklop', hood: 'Huva', horn: 'Horn', crown: 'Krona', santa: 'Tomteluva', bunny: 'Haröron', pumpkin: 'Pumpa' };
const EXTRA_LABELS = {
  none: 'Inget', antenna: 'Antenn', shoulders: 'Axelskydd', fins: 'Fenor', cannon: 'Kanon',
  shield: 'Sköld', jet: 'Jetpack', cape: 'Cape', spikes: 'Taggar', question: 'Frågetecken (originalet)',
};

// Fylls bara en gång — själva alternativen ändras aldrig, bara vilket som är valt.
function populateWildcardAppearanceSelects() {
  const headSel = byId('wildcard-attack-head');
  const extraSel = byId('wildcard-attack-extra');
  const addOpt = (sel, value, label) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    sel.appendChild(o);
  };
  addOpt(headSel, '', 'Standard');
  for (const h of Shared.HEAD_SHAPES) addOpt(headSel, h, HEAD_LABELS[h] || h);
  addOpt(extraSel, '', 'Standard');
  for (const e of Shared.EXTRA_FEATURES) addOpt(extraSel, e, EXTRA_LABELS[e] || e);

  // Direktvalet (ingen AI inblandad) — bara jokerns ursprungliga tio attacker, inte alla ~34
  // mekaniker fritextläget kan välja bland, se chooseWildcardSpecial() i shared.js. Fungerar
  // överallt, även där Claude inte går att fråga (den riktiga webbsidan utan en API-nyckel).
  // Bara namnet i listan (inte hela beskrivningen) — en lång text i en <select> kan annars
  // tvinga undan knappen bredvid tills den blir osynlig, se renderWildcardPickDesc() för
  // beskrivningen i stället.
  const pickSel = byId('wildcard-attack-pick');
  addOpt(pickSel, 'auto', 'Styrs av namnet (som vanligt)');
  for (const s of Shared.WILDCARD_SPECIALS) addOpt(pickSel, s.type, s.name);
}
populateWildcardAppearanceSelects();

function renderWildcardPickDesc() {
  const v = byId('wildcard-attack-pick').value;
  const desc = byId('wildcard-attack-pick-desc');
  const special = Shared.WILDCARD_SPECIALS.find((s) => s.type === v);
  desc.textContent = special ? special.desc : 'Jokerns attack väljs som vanligt utifrån namnet den döptes till.';
}
byId('wildcard-attack-pick').addEventListener('change', renderWildcardPickDesc);

function renderWildcardAttackPanel() {
  const current = byId('wildcard-attack-current');
  const custom = game.acct.wildcardCustomSpecial;
  const typeLabel = (special) => (special.types || ['normal']).map((t) => Shared.TYPES[t].label).join('/');
  if (custom) {
    current.textContent = `Nuvarande (egen): ${custom.name} (${typeLabel(custom)}) — ${custom.desc}`;
  } else {
    const auto = Shared.wildcardSpecialFor(game.acct.wildcardName, game.acct.wildcardSpecialType);
    current.textContent = `Nuvarande (styrs av namnet): ${auto.name} (${typeLabel(auto)}) — ${auto.desc}`;
  }
  byId('btn-reset-wildcard-attack').hidden = !custom;
  byId('wildcard-attack-error').textContent = '';
  byId('wildcard-attack-color').value = game.acct.wildcardColor || robotById.wildcard.color;
  byId('wildcard-attack-dmg').value = custom && typeof custom.dmg === 'number' ? custom.dmg : '';
  byId('wildcard-attack-head').value = game.acct.wildcardHead || '';
  byId('wildcard-attack-extra').value = game.acct.wildcardExtra || '';
  // En egen AI-beskriven attack (custom) vinner alltid över ett direktval i hur den faktiskt
  // spelas (se wildcardSpecialFor) — så visa "auto" i direktvalet tills man uttryckligen
  // väljer något där, i stället för att visa ett värde som inte längre stämmer.
  byId('wildcard-attack-pick').value = (!custom && game.acct.wildcardSpecialType) ? game.acct.wildcardSpecialType : 'auto';
  renderWildcardPickDesc();
}

function wildcardAttackErrorText(code) {
  switch (code) {
    case 'not_granted': return 'Du har inte tillåtit att den här sidan frågar Claude.';
    case 'rate_limited': return 'För många förfrågningar just nu — försök igen om en liten stund.';
    case 'refused': return 'Claude avböjde den beskrivningen — försök skriva något annat.';
    case 'session_expired': return 'Din inloggning har gått ut — ladda om sidan.';
    case 'sampling_disabled': case 'not_declared': case 'capability_disabled': case 'capability_removed':
      return 'Den här funktionen är inte tillgänglig just nu.';
    default: return 'Något gick fel — försök igen.';
  }
}

async function generateWildcardAttack() {
  const err = byId('wildcard-attack-error');
  const text = byId('wildcard-attack-text').value.trim();
  err.textContent = '';
  if (!text) { err.textContent = 'Skriv först hur du vill att attacken ska fungera.'; return; }
  if (wildcardAttackBusy) return;
  wildcardAttackBusy = true;
  const btn = byId('btn-generate-wildcard-attack');
  btn.disabled = true;
  btn.textContent = 'Tänker...';
  try {
    if (!window.claude || typeof window.claude.use !== 'function') throw { code: 'not_declared' };
    const sample = await window.claude.use('sample');
    if (!sample) throw { code: 'not_declared' };
    const typeLines = Object.entries(Shared.TYPE_DEFAULTS).map(([t, s]) => `- ${t}: ${s.desc}`).join('\n');
    const elementNames = Object.keys(Shared.TYPES).join(', ');
    const prompt = `Du designar en specialattack för en robot i ett enkelt tvåspelar-fightingspel, utifrån hur en spelare beskriver den.\n\n`
      + `Spelarens beskrivning: "${text}"\n\n`
      + `Välj EN av dessa färdiga mekaniker som passar beskrivningen bäst (ange typens exakta namn i "type"):\n${typeLines}\n\n`
      + `Välj också 1-2 element som matchar attackens TEMA (ange i "types", en lista) bland exakt dessa namn: ${elementNames}.\n\n`
      + `Svara ENDAST med ett JSON-objekt på exakt denna form, inget annat:\n`
      + `{"type": "<en av mekanikerna ovan, exakt stavad>", "types": ["<ett eller två av elementen ovan, exakt stavade>"], "name": "<ett kort svenskt attacknamn, max 24 tecken>", "desc": "<en kort svensk beskrivning av attacken, max 140 tecken>", "dmg": <ett heltal 5-45, utelämna fältet helt om mekaniken inte gör direkt skada>, "heal": <ett heltal 5-30, utelämna fältet helt om mekaniken inte läker>}`;
    const data = await sample.json(prompt, { modelTier: 'quick' });
    if (!data || typeof data !== 'object' || !Shared.TYPE_DEFAULTS[data.type]) {
      err.textContent = 'Kunde inte tolka ett giltigt attackslag ur det svaret — försök beskriva på ett annat sätt.';
      return;
    }
    // Ditt eget siffervärde (om du fyllt i ett) vinner alltid över det Claude föreslog —
    // customWildcardSpecial klipper det ändå till ett säkert spann (5–45). Elementen
    // (data.types) rensas/valideras där också — ett ogiltigt förslag faller bara tillbaka på
    // Normal i stället för att krascha.
    const dmgField = byId('wildcard-attack-dmg').value.trim();
    const dmg = dmgField ? Number(dmgField) : data.dmg;
    const r = await net.setCustomWildcardAttack(data.type, data.name, data.desc, dmg, data.heal, data.types);
    applyAcct(r.acct);
    renderWildcardAttackPanel();
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) { byId('wildcard-attack-prompt').hidden = true; return; }
    err.textContent = wildcardAttackErrorText(e && e.code);
  } finally {
    wildcardAttackBusy = false;
    btn.disabled = false;
    btn.textContent = 'Skapa attack';
  }
}

async function resetWildcardAttack() {
  try {
    const r = await net.setCustomWildcardAttack(null);
    applyAcct(r.acct);
    renderWildcardAttackPanel();
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) byId('wildcard-attack-prompt').hidden = true;
  }
}

byId('btn-choose-wildcard-attack').addEventListener('click', () => {
  renderWildcardAttackPanel();
  byId('wildcard-attack-prompt').hidden = false;
});
byId('btn-wildcard-attack-close').addEventListener('click', () => { byId('wildcard-attack-prompt').hidden = true; });
byId('btn-generate-wildcard-attack').addEventListener('click', generateWildcardAttack);
byId('btn-reset-wildcard-attack').addEventListener('click', resetWildcardAttack);

// Direktvalet fungerar överallt (ingen AI inblandad) — ett bra alternativ där fritextläget
// inte går att använda (t.ex. den riktiga webbsidan utan en egen API-nyckel), men går lika
// bra att använda på Claude-sidan också.
byId('btn-pick-wildcard-type').addEventListener('click', async () => {
  const v = byId('wildcard-attack-pick').value;
  const err = byId('wildcard-attack-error');
  const btn = byId('btn-pick-wildcard-type');
  err.textContent = '';
  btn.disabled = true;
  const originalLabel = btn.textContent;
  btn.textContent = 'Sparar...';
  try {
    // Ett direktval ska alltid vinna över en tidigare AI-beskriven attack — annars skulle den
    // fortsätta synas/gälla (wildcardSpecialFor kollar den egna, AI-beskrivna attacken FÖRST).
    if (game.acct.wildcardCustomSpecial) {
      const r0 = await net.setCustomWildcardAttack(null);
      applyAcct(r0.acct);
    }
    const r = await net.chooseWildcardSpecial(v === 'auto' ? null : v);
    applyAcct(r.acct);
    renderWildcardAttackPanel();
    if (game.phase === 'select') showSelect();
    // Bekräftelsen ("Nuvarande: ...") står högst upp i rutan — man har precis scrollat ner
    // för att nå den här knappen, så utan att scrolla tillbaka ser det ut som att inget
    // hände alls. Rulla upp OCH visa en tydlig bekräftelse på själva knappen en kort stund.
    byId('wildcard-attack-prompt').scrollTo({ top: 0, behavior: 'smooth' });
    btn.textContent = '✓ Vald!';
    setTimeout(() => { btn.textContent = originalLabel; }, 1500);
  } catch (e) {
    if (invCount('wildcard') < 1) { byId('wildcard-attack-prompt').hidden = true; return; }
    err.textContent = (e && e.message) || 'Något gick fel — försök igen.';
    btn.textContent = originalLabel;
  } finally {
    btn.disabled = false;
  }
});

// Färgen sparas direkt när man väljer en ny, oberoende av "Skapa attack" — inget att tolka,
// så det finns ingen anledning att vänta.
byId('wildcard-attack-color').addEventListener('change', async () => {
  try {
    const r = await net.setWildcardColor(byId('wildcard-attack-color').value);
    applyAcct(r.acct);
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) byId('wildcard-attack-prompt').hidden = true;
  }
});
byId('btn-reset-wildcard-color').addEventListener('click', async () => {
  try {
    const r = await net.setWildcardColor(null);
    applyAcct(r.acct);
    renderWildcardAttackPanel();
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) byId('wildcard-attack-prompt').hidden = true;
  }
});

// Huvudform och extradetalj sparas precis som färgen: direkt när man väljer, oavsett
// "Skapa attack" — rent kosmetiskt, inget att tolka.
byId('wildcard-attack-head').addEventListener('change', async () => {
  const v = byId('wildcard-attack-head').value;
  try {
    const r = await net.setWildcardHead(v || null);
    applyAcct(r.acct);
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) byId('wildcard-attack-prompt').hidden = true;
  }
});
byId('wildcard-attack-extra').addEventListener('change', async () => {
  const v = byId('wildcard-attack-extra').value;
  try {
    const r = await net.setWildcardExtra(v || null);
    applyAcct(r.acct);
    if (game.phase === 'select') showSelect();
  } catch (e) {
    if (invCount('wildcard') < 1) byId('wildcard-attack-prompt').hidden = true;
  }
});

// ---------- Konto (inloggning) ----------
function showAuth() {
  byId('auth-error').textContent = '';
  byId('auth-username').value = '';
  byId('auth-password').value = '';
  game.phase = 'auth';
  showScreen('auth');
}

async function submitAuth(kind) {
  const username = byId('auth-username').value.trim();
  const password = byId('auth-password').value;
  const err = byId('auth-error');
  err.textContent = '';
  const remote = new Backend.RemoteBackend();
  try {
    const r = kind === 'login' ? await remote.login(username, password) : await remote.register(username, password);
    net = remote;
    applyAcct(r.acct);
    showSelect();
  } catch (e) {
    err.textContent = e.message;
  }
}

async function logout() {
  if (net.kind === 'remote') await net.logout().catch(() => {});
  leaveFriendRoom();
  net = new Backend.LocalBackend();
  const r = await net.load();
  applyAcct(r.acct);
  showSelect();
}

byId('btn-account').addEventListener('click', () => {
  if (net.kind === 'remote') logout();
  else showAuth();
});
byId('btn-login').addEventListener('click', () => submitAuth('login'));
byId('btn-register').addEventListener('click', () => submitAuth('register'));
byId('btn-auth-back').addEventListener('click', showSelect);
byId('auth-password').addEventListener('keydown', (e) => { if (e.code === 'Enter') submitAuth('login'); });

// ---------- Vänmatch (realtid via Claude-sidans "room"-förmåga) ----------
// Det finns ingen egen server i den här byggen — "rummet" är artefaktens egen
// realtidskanal (claude.use('room')) mellan alla som har sidan öppen just nu.
// Den som skapar rummet blir alltid "värd" och kör den riktiga fysiksimuleringen
// för BÅDA robotarna (sin egen + den mottagna indatan från gästen); gästen kör
// ingen egen fysik alls, bara det senaste tillstånd värden skickat — annars finns
// ingen gemensam sanning att hålla de två sidorna i otakt mot. Det gör lösningen
// okänslig för att meddelanden tappas bort (inget kräver att alla tickar kommer
// fram, bara att det SENASTE tillståndet gör det, och "rummet" lovar själv inget
// om leverans eller ordning).
let roomCap = null;        // claude.use('room') — null om vänmatcher inte går att spela i den här vyn
// Sant när roomCap kommer från den här sidans egna /api/room/*-frågning (Backend.connectPollRoom)
// i stället för en riktig websocket/claude.use('room') — den skickar långsammare för att inte
// svämma över med anrop, se updateFriendMatch().
let roomIsPolling = false;
let friendRoom = null;      // det gemensamma "rummet" (NamedRoom) just nu, eller null
let friendCoop = false;     // värden skapade ett rum för att spela TILLSAMMANS mot en boss
let friendUnsubs = [];       // avregistreringsfunktioner för rummets lyssnare, körs vid "Lämna"

function friendMessage(text) { byId('friend-status').textContent = text; }

function randomRoomCode() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// Robotens FAKTISKA utseende/attack/utrustning, precis som i en match mot AI — så
// att en jokerägares egen attack/färg/utrustning syns korrekt för motståndaren också,
// utan att behöva räknas ut på nytt av någon server.
function myFriendDef() { return applyEquipment(myDef(robotById[game.selectedId])); }
function myFriendName() { return net.username || 'Gäst'; }

function stopFriendListening() {
  for (const un of friendUnsubs) { try { un(); } catch (e) { /* redan avregistrerad */ } }
  friendUnsubs = [];
}

function leaveFriendRoom() {
  dropChallenge();
  dropRanked();
  stopFriendListening();
  if (friendRoom) { friendRoom.leave().catch(() => {}); friendRoom = null; }
  game.online = null;
}

function backToFriendLobby(message) {
  leaveFriendRoom();
  byId('friend-code').hidden = true;
  byId('friend-join').hidden = false;
  byId('friend-create').hidden = false;
  if (message) friendMessage(message);
  if (game.phase !== 'menu') { game.phase = 'friend'; showScreen('friend'); }
}

function friendPeerLeftMidMatch() {
  if (game.online && game.online.ranked && !game.online.ended) {
    // Motståndaren gav upp mitt i en riktig match: du vinner.
    game.online.ended = true;
    game.phase = 'over';
    game.winner = game.player;
    game.overT = 1.2;
    finishRanked(true);
    return;
  }
  if (ranked && !game.online) { // motståndaren försvann innan matchen hann börja
    leaveFriendRoom();
    startMatch(undefined, undefined, true);
    return;
  }
  if (challenge) {
    const ch = challenge;
    leaveFriendRoom();
    showWorld(ch.role === 'challenger'
      ? `${ch.oppName} lämnade matchen. ${continentName(ch.continent)} har kvar sin beskyddare.`
      : `${ch.oppName} lämnade matchen. Du är fortfarande beskyddare av ${continentName(ch.continent)}.`);
    return;
  }
  backToFriendLobby('Din vän lämnade matchen.');
}

function showFriend() {
  if (!roomCap) { showSelect(); return; }
  leaveFriendRoom();
  game.phase = 'friend';
  byId('friend-code').hidden = true;
  byId('friend-join').hidden = false;
  byId('friend-create').hidden = false;
  byId('friend-code-input').value = '';
  friendMessage('');
  showScreen('friend');
}

// Bevakar om motståndaren (värden eller gästen, beroende på vem som frågar) dyker
// upp eller försvinner, via rummets delade "vem är här"-lista — inte via ett eget
// "hej"-meddelande, som annars skulle kunna hinna missas av den som ansluter sist.
function watchForOpponent(room, opponentRole, onFound, onLost) {
  return room.onPeers(() => {
    const opp = room.peers().find((p) => !p.isMe && p.presence && p.presence.role === opponentRole && p.presence.def);
    if (!game.online) { if (opp) onFound(opp); }
    else if (!game.online.ended && !opp) onLost();
  });
}

function normalizeFriendInput(data) {
  if (!data || typeof data !== 'object') return { ...IDLE };
  return {
    dir: data.dir === 1 ? 1 : data.dir === -1 ? -1 : 0,
    depth: data.depth === 1 ? 1 : data.depth === -1 ? -1 : 0,
    jump: !!data.jump,
    attack: !!data.attack,
    special: !!data.special,
    super: !!data.super,
    block: !!data.block,
    dash: !!data.dash,
    shoot: !!data.shoot,
    ult: !!data.ult,
  };
}

// opts.challenge: en utmaning om en världsdel — rumskoden är då utmaningens id, och ingen kod visas.
async function createFriendRoom(opts = {}) {
  if (!roomCap) { friendMessage('Vänmatcher går inte att spela i den här vyn.'); return; }
  leaveFriendRoom();
  challenge = opts.challenge || null;
  ranked = opts.ranked || null;
  friendCoop = !!opts.coop;
  friendMessage('Skapar rum...');
  const code = opts.challenge ? opts.challenge.id : opts.ranked ? opts.ranked.room : randomRoomCode();
  let room;
  try {
    room = await roomCap.join(code);
  } catch (e) {
    friendMessage('Kunde inte skapa rummet. Försök igen.');
    return;
  }
  friendRoom = room;
  byId('friend-join').hidden = true;
  byId('friend-create').hidden = true;
  byId('friend-code').hidden = !!(challenge || ranked);
  byId('friend-code-text').textContent = code.toUpperCase();
  friendMessage(challenge
    ? `Väntar på att ${challenge.oppName} svarar på din utmaning om ${continentName(challenge.continent)}...`
    : friendCoop ? 'Väntar på att din vän går med... Sedan slåss ni tillsammans mot en boss! 🤝'
    : 'Väntar på att din vän går med...');
  // Lyssnarna måste finnas INNAN presence() sätts — annars kan gästen (eller värden,
  // vid en snabb anslutning) i teorin hinna svara innan den egna sidan ens lyssnar.
  friendUnsubs.push(watchForOpponent(room, 'guest', (guestPeer) => hostStartMatch(room, guestPeer), friendPeerLeftMidMatch));
  friendUnsubs.push(room.on('rematch', (msg) => {
    if (msg.isMe || !game.online || game.phase !== 'over') return;
    hostRestartMatch(room);
  }));
  friendUnsubs.push(room.on('input', (msg) => {
    if (msg.isMe || !game.online || !game.online.isHost) return;
    game.online.lastGuestInput = normalizeFriendInput(msg.data);
  }));
  await room.presence({ role: 'host', name: myFriendName(), def: myFriendDef() });
}

async function joinFriendRoom(opts = {}) {
  if (!roomCap) { friendMessage('Vänmatcher går inte att spela i den här vyn.'); return; }
  const code = opts.challenge ? opts.challenge.id : opts.ranked ? opts.ranked.room : byId('friend-code-input').value.trim().toLowerCase();
  if (!opts.challenge && !opts.ranked && !/^[a-z0-9]{4}$/.test(code)) { friendMessage('Ange den fyrtecken-koden du fick av din vän.'); return; }
  leaveFriendRoom();
  challenge = opts.challenge || null;
  ranked = opts.ranked || null;
  friendMessage('Ansluter...');
  let room;
  try {
    room = await roomCap.join(code);
  } catch (e) {
    friendMessage('Kunde inte ansluta. Kontrollera koden och försök igen.');
    return;
  }
  friendRoom = room;
  friendMessage('Väntar på värden...');
  // Samma sak här: registrera lyssnarna FÖRE presence(), så värden aldrig kan hinna
  // svara (t.ex. ett startmeddelande) innan den här sidan faktiskt lyssnar efter det.
  friendUnsubs.push(room.on('start', (msg) => { if (!msg.isMe) guestStartMatch(room, msg.data); }));
  friendUnsubs.push(room.on('state', (msg) => {
    if (msg.isMe || !game.online || game.online.isHost) return;
    applyFriendState(msg.data);
  }));
  friendUnsubs.push(room.on('end', (msg) => {
    if (msg.isMe || !game.online || game.online.isHost) return;
    guestEndMatch(msg.data);
  }));
  friendUnsubs.push(watchForOpponent(room, 'host', () => {}, friendPeerLeftMidMatch));
  await room.presence({ role: 'guest', name: myFriendName(), def: myFriendDef() });
}

function beginFriendMatch(isHost, payload) {
  game.friendLast = payload; // återanvänds av värden vid revansch
  game.arena = arenaById[payload.arenaId] || arenaById.classic;
  showArenaLabel(game.arena);
  const coop = payload.coop && robotById[payload.coop.boss] ? payload.coop : null;
  const mateName = isHost ? payload.guest.name : payload.host.name;
  game.allies = [];
  game.bossTier = null;
  game.bossPhases = false;
  game.wchallenge = null;
  game.master = null;
  game.bossrush = null;
  game.flags = null;
  game.miniOver = null;
  game.hero = false;
  game.story = 0;
  game.mini = null;
  game.weather = null;
  game.survival = null;
  game.drone = null;
  game.ball = null;
  if (coop) {
    // Tillsammans: värden och gästen bredvid varandra till vänster, bossen till höger.
    const base = robotById[coop.boss];
    const bossDef = { ...base, hp: Math.round(base.hp * COOP_TIER.hpMul), scale: (base.scale || 1) * 1.35 };
    const [hostDef] = mimicSpecials(payload.host.def, bossDef);
    const [guestDef] = mimicSpecials(payload.guest.def, bossDef);
    const hostF = new Fighter(hostDef, W * 0.2, 1);
    const guestF = new Fighter(guestDef, W * 0.3, 1);
    hostF.z = -0.4 * DEPTH;
    guestF.z = 0.4 * DEPTH;
    const bossF = new Fighter(bossDef, W * 0.78, -1);
    game.fighters = [hostF, guestF, bossF];
    game.player = isHost ? hostF : guestF;
    game.ai = bossF;
    game.allies = [{ f: isHost ? guestF : hostF, brain: null, label: `🤝 ${mateName}` }];
    game.bossTier = COOP_TIER;
    game.brain = makeBrain(COOP_TIER.skill);
  } else {
    const [hostDef, guestDef] = mimicSpecials(payload.host.def, payload.guest.def);
    const hostF = new Fighter(hostDef, W * 0.25, 1);
    const guestF = new Fighter(guestDef, W * 0.75, -1);
    game.fighters = [hostF, guestF];
    game.player = isHost ? hostF : guestF;
    game.ai = isHost ? guestF : hostF;
  }
  game.bossTime = 0;
  game.online = { isHost, oppName: challenge ? challenge.oppName : mateName, ended: false, frame: 0, lastGuestInput: { ...IDLE }, challenge, ranked, coop: !!coop, rankedToken: null };
  // En riktig match (och ett samarbete) ger låda och erfarenhet precis som mot AI — via samma matchbiljett.
  if (ranked || coop) {
    const om0 = game.online;
    net.startMatch(game.selectedId, 'normal')
      .then((r) => { if (game.online === om0) om0.rankedToken = r.match; })
      .catch(() => {});
  }
  game.projectiles = [];
  game.clones = [];
  game.waves = [];
  game.beams = [];
  game.strikes = [];
  game.mines = [];
  game.trails = [];
  game.clouds = [];
  game.halos = [];
  game.quakes = [];
  game.holes = [];
  game.wolves = [];
  game.roots = [];
  game.tethers = [];
  game.megabeams = [];
  game.bolts = [];
  game.superBanner = null;
  announceMimic(game.player, game.ai);
  game.clocks = [];
  game.meteors = [];
  game.magnetPulls = [];
  game.tides = [];
  game.particles = [];
  game.winner = null;
  game.result = null;
  game.mode = 'friend';
  game.foes = [];
  game.team = 0;
  game.training = null;
  game.stake = false;
  game.boss = false;
  game.monster = false;
  specialBuffer = 0;
  game.introT = 2.4;
  game.banner = 0;
  game.phase = 'intro';
  hud.namePlayer.textContent = `DU · ${displayName(game.player.def, true)}`;
  hud.nameAi.textContent = coop ? `🤝 BOSS · ${game.ai.def.name}` : `${game.ai.def.name} · ${game.online.oppName}`;
  if (coop) hud.namePlayer.textContent = `DU + ${mateName} · ${displayName(game.player.def, true)}`;
  setHudType(hud.typePlayer, game.player.def);
  setHudType(hud.typeAi, game.ai.def);
  showScreen(null);
}

function hostStartMatch(room, guestPeer) {
  const arena = Shared.pickArena(Math.random);
  const payload = {
    arenaId: arena.id,
    host: { name: myFriendName(), def: myFriendDef() },
    guest: { name: guestPeer.presence.name || 'Vän', def: guestPeer.presence.def },
  };
  if (friendCoop) payload.coop = { boss: pickCoopBoss() };
  room.emit('start', payload).catch(() => {});
  beginFriendMatch(true, payload);
}

function hostRestartMatch(room) {
  if (!game.friendLast) return;
  const arena = Shared.pickArena(Math.random);
  const payload = { ...game.friendLast, arenaId: arena.id };
  if (payload.coop) payload.coop = { boss: pickCoopBoss() }; // en ny boss varje gång
  room.emit('start', payload).catch(() => {});
  beginFriendMatch(true, payload);
}

function guestStartMatch(room, payload) {
  if (!payload) return;
  beginFriendMatch(false, payload);
}

function hostEndMatch(winnerIsHost) {
  game.slowMo = 1.2;
  game.phase = 'over';
  game.winner = winnerIsHost ? game.player : game.ai;
  game.overT = 1.6;
  game.result = { won: winnerIsHost, friend: true, coop: game.online.coop, oppName: game.online.oppName, bossName: game.ai.def.name };
  finishChallenge(winnerIsHost);
  finishRanked(winnerIsHost);
}

function guestEndMatch(data) {
  game.slowMo = 1.2;
  if (!game.online) return;
  game.online.ended = true;
  game.phase = 'over';
  const iWon = game.online.coop ? !!(data && data.winnerIsHost) : !(data && data.winnerIsHost); // tillsammans vinner båda
  game.winner = iWon ? game.player : game.ai;
  game.overT = 1.6;
  game.result = { won: iWon, friend: true, coop: game.online.coop, oppName: game.online.oppName, bossName: game.ai.def.name };
  finishChallenge(iWon);
  finishRanked(iWon);
}

function sanitizeNum(v, fallback) { return typeof v === 'number' && Number.isFinite(v) ? v : fallback; }

// Hela fighterns synliga tillstånd — "skicka absolut tillstånd", inte deltan, precis
// som rummets egen rekommendation: tappas ett meddelande bort spelar det ingen roll,
// nästa som kommer fram beskriver ändå hela sanningen på nytt.
function fighterSnapshot(f) {
  return {
    x: f.x, y: f.y, z: f.z, facing: f.facing, vy: f.vy, kx: f.kx, onGround: f.onGround,
    hp: f.hp, energy: f.energy, act: f.act, atkCd: f.atkCd, hurt: f.hurt, invuln: f.invuln,
    flash: f.flash, dashT: f.dashT, dodgeT: f.dodgeT || 0, dodgeX: f.dodgeX || 0, dodgeZ: f.dodgeZ || 0, buffT: f.buffT, shieldT: f.shieldT, reflectT: f.reflectT,
    frozenT: f.frozenT, jinxT: f.jinxT, rootT: f.rootT, vulnT: f.vulnT, dead: f.dead, moving: f.moving,
    time: f.time, walkT: f.walkT, enrage: f.enrage,
    dragonT: f.dragonT, mirrorT: f.mirrorT, floatT: f.floatT, reviveT: f.reviveT, superReady: f.superReady,
  };
}

// Gästens sida litar aldrig blint på nätverksdata — allt som inte är ett giltigt tal
// faller tillbaka till det gästen redan visade, i stället för att t.ex. rita en
// NaN-position eller krascha.
function applyFighterSnapshot(f, snap) {
  if (!snap || typeof snap !== 'object') return;
  const prevHp = f.hp;
  f.x = sanitizeNum(snap.x, f.x);
  f.y = sanitizeNum(snap.y, f.y);
  f.z = clamp(sanitizeNum(snap.z, f.z), -DEPTH, DEPTH);
  f.facing = snap.facing === -1 ? -1 : 1;
  f.vy = sanitizeNum(snap.vy, f.vy);
  f.kx = sanitizeNum(snap.kx, f.kx);
  f.onGround = !!snap.onGround;
  f.hp = clamp(sanitizeNum(snap.hp, f.hp), 0, f.maxHp);
  f.energy = clamp(sanitizeNum(snap.energy, f.energy), 0, MAX_ENERGY);
  f.act = snap.act && typeof snap.act === 'object' ? snap.act : null;
  f.atkCd = sanitizeNum(snap.atkCd, f.atkCd);
  f.hurt = sanitizeNum(snap.hurt, f.hurt);
  f.invuln = sanitizeNum(snap.invuln, f.invuln);
  f.flash = sanitizeNum(snap.flash, f.flash);
  f.dashT = sanitizeNum(snap.dashT, f.dashT);
  f.dodgeT = sanitizeNum(snap.dodgeT, f.dodgeT || 0);
  f.dodgeX = sanitizeNum(snap.dodgeX, f.dodgeX || 0);
  f.dodgeZ = sanitizeNum(snap.dodgeZ, f.dodgeZ || 0);
  f.buffT = sanitizeNum(snap.buffT, f.buffT);
  f.shieldT = sanitizeNum(snap.shieldT, f.shieldT);
  f.reflectT = sanitizeNum(snap.reflectT, f.reflectT);
  f.frozenT = sanitizeNum(snap.frozenT, f.frozenT);
  f.jinxT = sanitizeNum(snap.jinxT, f.jinxT);
  f.rootT = sanitizeNum(snap.rootT, f.rootT);
  f.vulnT = sanitizeNum(snap.vulnT, f.vulnT);
  f.dead = !!snap.dead;
  f.moving = !!snap.moving;
  f.time = sanitizeNum(snap.time, f.time);
  f.walkT = sanitizeNum(snap.walkT, f.walkT);
  f.enrage = sanitizeNum(snap.enrage, f.enrage);
  f.dragonT = sanitizeNum(snap.dragonT, f.dragonT);
  f.mirrorT = sanitizeNum(snap.mirrorT, f.mirrorT);
  f.floatT = sanitizeNum(snap.floatT, f.floatT);
  f.reviveT = sanitizeNum(snap.reviveT, f.reviveT);
  f.superReady = !!snap.superReady;
  if (f.hp < prevHp) { // enda sättet gästen vet att något träffade — inga egna fysikanrop att haka på
    popDamage(f, prevHp - f.hp, prevHp - f.hp >= 30);
    sparks(f.x, f.y - f.h * 0.6, f.def.color, prevHp - f.hp >= 15 ? 18 : 10, f.z);
    game.shake = Math.max(game.shake, prevHp - f.hp >= 15 ? 0.25 : 0.1);
  }
}

function applyFriendState(data) {
  if (!data || !game.fighters) return;
  const [f0, f1, f2] = game.fighters;
  applyFighterSnapshot(f0, data.f0);
  applyFighterSnapshot(f1, data.f1);
  if (f2) applyFighterSnapshot(f2, data.f2);
}

function sendFriendInput() {
  if (!friendRoom) return;
  friendRoom.emit('input', playerInput()).catch(() => {});
}

function sendFriendState() {
  if (!friendRoom) return;
  const [f0, f1, f2] = game.fighters;
  const state = { f0: fighterSnapshot(f0), f1: fighterSnapshot(f1) };
  if (f2) state.f2 = fighterSnapshot(f2);
  friendRoom.emit('state', state).catch(() => {});
}

// Ett steg i en pågående vänmatch. Bara värden kör den riktiga fysiken (för BÅDA
// robotarna) och sänder tillstånd ut regelbundet; gästen skickar bara sin egen indata
// (i samma takt) och ritar vad värden senast sa — ingen egen simulering alls, så de
// två sidorna kan aldrig råka hamna i otakt med varandra. Takten är lägre över den här
// sidans egen fråga-om-nytt-kanal (roomIsPolling) än över en riktig websocket/room-förmåga,
// annars svämmar den över med anrop.
function updateFriendMatch(dt) {
  const om = game.online;
  if (game.phase === 'intro') {
    game.introT -= dt;
    if (game.introT <= 0) { game.phase = 'fight'; game.banner = 0.7; }
  }
  game.banner = Math.max(0, game.banner - dt);
  const fighting = game.phase === 'fight';
  om.frame++;
  const everyN = roomIsPolling ? 8 : 3; // ~7,5 Hz pollat, ~20 Hz över en riktig realtidskanal
  const throttled = om.frame % everyN === 0;

  if (om.isHost) {
    const [f0, f1, boss] = game.fighters;
    if (boss) {
      // Tillsammans: bossen väljer vem den anfaller, de två spelarna slåss mot bossen.
      if (fighting) { chooseBossTarget(dt); updateBossEnrage(dt); }
      const target = boss.target || f0;
      f0.step(dt, fighting ? playerInput() : IDLE, boss, fighting);
      f1.step(dt, fighting ? om.lastGuestInput : IDLE, boss, fighting);
      boss.step(dt, fighting ? aiInput(boss, target, game.brain, dt) : IDLE, target, fighting);
    } else {
      f0.step(dt, fighting ? playerInput() : IDLE, f1, fighting);
      f1.step(dt, fighting ? om.lastGuestInput : IDLE, f0, fighting);
    }
    if (fighting) {
      separate(f0, f1);
      if (boss) { separate(f0, boss); separate(f1, boss); }
      updateProjectiles(dt);
      updateClones(dt);
      updateWaves(dt);
      updateBeams(dt);
      updateStrikes(dt);
      updateMines(dt);
      updateTrails(dt, game.fighters);
      updateClouds(dt);
      updateHalos(dt);
      updateQuakes(dt);
      updateHoles(dt);
      updateWolves(dt);
      updateRoots(dt);
      updateTethers(dt);
      updateClocks(dt);
      updateMeteors(dt);
      updateMagnetPulls(dt);
      updateEruption(dt);
      updateHaunt(dt);
      updateTides(dt);
      updateTraps(dt, game.fighters);
      updateSupers(dt);
      const over = boss ? boss.hp <= 0 || (f0.hp <= 0 && f1.hp <= 0) : f0.hp <= 0 || f1.hp <= 0;
      if (!om.ended && over) {
        om.ended = true;
        const winnerIsHost = boss ? boss.hp <= 0 : f0.hp > 0; // tillsammans: "värden vann" = laget vann
        if (friendRoom) friendRoom.emit('end', { winnerIsHost }).catch(() => {});
        hostEndMatch(winnerIsHost);
      }
    }
    if (throttled) sendFriendState();
  } else {
    if (fighting) game.trapT += dt; // bara för att sågklingorna ska röra sig även hos gästen
    if (throttled) sendFriendInput();
  }
}


// ---------- Riktiga motståndare ----------
// När tillräckligt många spelar (pvpInfo.pvp, se api/world/[action].js) ställer "Kämpa!" en i
// kö i stället för att starta en AI-match. Två i kö paras ihop i ett vänmatchsrum; kommer
// ingen i tid blir det en vanlig AI-match ändå.
const CLIENT_ID = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
let pvpInfo = null; // { online, pvp, pvpMin } från senaste pingen
let ranked = null;  // { room } medan man väntar på eller spelar en riktig match

function renderOnlineInfo() {
  const info = byId('online-info');
  if (!pvpInfo) { info.textContent = ''; return; }
  info.classList.toggle('pvp', pvpInfo.pvp);
  info.textContent = pvpInfo.pvp
    ? `🟢 ${pvpInfo.online} spelare är inne — du möter riktiga spelare i stället för AI!`
    : `🟢 ${pvpInfo.online} ${pvpInfo.online === 1 ? 'spelare' : 'spelare'} inne just nu. När ${pvpInfo.pvpMin} är inne möter du riktiga spelare i stället för AI.`;
}

// Matchen tar slut: hämta låda/erfarenhet med matchbiljetten, som i en AI-match.
function finishRanked(iWon) {
  const om = game.online;
  if (!om || !(om.ranked || om.coop)) return;
  const oppName = om.oppName;
  const bossName = om.coop ? game.ai.def.name : null;
  game.result = null; // resultatskärmen väntar tills servern svarat
  const done = (extra) => { game.result = { won: iWon, ranked: !!om.ranked, coop: om.coop, oppName, bossName, ...extra }; };
  if (!om.rankedToken) { done({ error: 'Matchen hann inte registreras.' }); return; }
  net.finishMatch(om.rankedToken, iWon)
    .then((r) => { applyAcct(r.acct); done(r.result); })
    .catch((e) => done({ error: e.message }));
}

function dropRanked() {
  if (ranked && !game.online) {
    const api = worldApi();
    if (api) api.mmUnqueue(CLIENT_ID).catch(() => {});
  }
  ranked = null;
}

async function startRealMatch() {
  if (friendRoom) leaveFriendRoom();
  byId('explore-bar').hidden = true;
  game.explore = null;
  const api = worldApi();
  let q = null;
  try { q = api ? await api.mmQueue(CLIENT_ID) : null; } catch (e) { q = null; }
  if (!q || !q.room) { startMatch(undefined, undefined, true); return; }
  game.phase = 'friend';
  showScreen('friend');
  byId('friend-join').hidden = true;
  byId('friend-create').hidden = true;
  byId('friend-code').hidden = true;
  const mine = { room: q.room };
  if (q.role === 'host') {
    await createFriendRoom({ ranked: mine });
    friendMessage('Letar efter en riktig motståndare...');
  } else {
    await joinFriendRoom({ ranked: mine });
    friendMessage('Hittade en riktig motståndare! Matchen börjar...');
  }
  // Ingen kom (eller den man hittade försvann) — då blir det en vanlig AI-match i stället.
  setTimeout(() => {
    if (ranked === mine && !game.online) {
      leaveFriendRoom();
      startMatch(undefined, undefined, true);
    }
  }, (q.role === 'host' ? q.seconds || 25 : 12) * 1000);
}

// ---------- Världskartan ----------
// Varje världsdel kan ha en beskyddare: en riktig spelare (se api/world/[action].js). Titeln
// byter bara ägare i en live-match mellan två spelare, aldrig mot AI: utmanaren skapar ett
// vänmatchrum med utmaningens id som rumskod, och beskyddaren går med när den antar.
let worldState = null;    // senaste svaret från /api/world/state
let worldSelected = null; // världsdelen man klickat på
let challenge = null;     // { id, continent, role: 'challenger' | 'leader', oppName } medan en utmaning väntar eller spelas
let incomingShown = null; // utmaningen som rutan "du blir utmanad" visar just nu
let incomingTimer = null;

// Kartan går att titta på som gäst, men bara med konto kan man bli beskyddare eller utmana.
const worldApi = () => (net.kind === 'remote' ? net : accountsAvailable ? new Backend.RemoteBackend() : null);
const continentName = (id) => (Shared.continentById[id] || { name: id }).name;
const worldLevel = () => (worldState ? worldState.level : game.acct.level);
const robotName = (id) => (robotById[id] ? robotById[id].name : 'okänd robot');

async function refreshWorld() {
  const api = worldApi();
  if (!api) return null;
  try {
    worldState = await api.world();
  } catch (e) {
    return null;
  }
  return worldState;
}

async function showWorld(message) {
  if (!game.acct) return;
  if (friendRoom) leaveFriendRoom();
  byId('explore-bar').hidden = true;
  game.explore = null;
  game.phase = 'world';
  byId('world-status').textContent = message || (worldApi() ? '' : 'Världskartan behöver sidans egen server.');
  showScreen('world');
  renderWorld();
  await refreshWorld();
  if (game.phase === 'world') renderWorld();
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderWorld() {
  const map = byId('world-map');
  map.replaceChildren();
  const level = worldLevel();
  for (const c of Shared.CONTINENTS) {
    const info = worldState ? worldState.continents.find((x) => x.id === c.id) : null;
    const b = el('button', 'continent');
    b.type = 'button';
    b.style.left = `${c.x}%`;
    b.style.top = `${c.y}%`;
    if (level < c.level) {
      // Okänd världsdel: inget namn, ingen beskyddare — bara vilken nivå som behövs.
      b.classList.add('locked');
      b.append(el('span', 'emoji', '🔒'), el('span', 'cname', '???'), el('span', 'leader', `Nivå ${c.level}`));
    } else {
      b.append(el('span', 'emoji', c.emoji), el('span', 'cname', c.name));
      const leader = el('span', 'leader');
      if (!info) leader.textContent = '...';
      else if (!info.leader) leader.textContent = 'Ingen beskyddare';
      else {
        leader.append(el('span', info.online ? 'online-dot' : 'offline-dot'), `👑 ${info.leader.name}`);
        if (info.leader.me) b.classList.add('mine');
      }
      b.append(leader);
    }
    if (c.id === worldSelected) b.classList.add('active');
    b.addEventListener('click', () => { worldSelected = c.id; renderWorld(); });
    map.append(b);
  }
  renderWorldDetail();
}

function worldButton(text, onClick, opts = {}) {
  const b = el('button', opts.secondary ? 'secondary' : '', text);
  b.type = 'button';
  b.disabled = !!opts.disabled;
  b.addEventListener('click', onClick);
  return b;
}

function renderWorldDetail() {
  const box = byId('world-detail');
  box.replaceChildren();
  const c = Shared.continentById[worldSelected];
  if (!c) {
    box.append(el('p', 'hint', 'Klicka på en världsdel.'));
    return;
  }
  if (worldLevel() < c.level) {
    box.append(el('h3', '', '🔒 ???'), el('p', 'hint', `Du vet ingenting om den här världsdelen än. Nå nivå ${c.level} för att upptäcka den.`));
    return;
  }
  box.append(el('h3', '', `${c.emoji} ${c.name}`));
  const info = worldState ? worldState.continents.find((x) => x.id === c.id) : null;
  if (!info) { box.append(el('p', 'hint', 'Laddar...')); return; }
  const loggedIn = net.kind === 'remote';
  const buttons = el('div', 'buttons');
  // Man kan bara beskydda en världsdel: tar man den här lämnar man sin gamla.
  const mine = worldState.continents.find((x) => x.leader && x.leader.me && x.id !== c.id);
  const leaveNote = () => {
    if (mine) box.append(el('p', 'hint', `Du kan bara ha en världsdel. Tar du ${c.name} lämnar du ${continentName(mine.id)}.`));
  };
  if (!info.leader) {
    box.append(el('p', '', `Ingen beskyddar ${c.name} än!`));
    if (loggedIn) { buttons.append(worldButton('Bli beskyddare', () => claimContinent(c.id))); leaveNote(); }
    else box.append(el('p', 'hint', 'Logga in för att kunna bli beskyddare.'));
  } else if (info.leader.me) {
    box.append(el('p', 'crown', `👑 Du beskyddar ${c.name}!`));
    box.append(el('p', 'hint', `På kartan syns du med ${robotName(info.leader.robot)}. Håll spelet öppet — när någon utmanar dig får du en fråga, och du slåss med roboten du har vald.`));
    if (info.leader.robot !== game.selectedId) {
      buttons.append(worldButton(`Visa ${robotName(game.selectedId)} på kartan`, () => claimContinent(c.id), { secondary: true }));
    }
  } else {
    const who = el('p');
    who.append(el('span', info.online ? 'online-dot' : 'offline-dot'), `Beskyddare: 👑 ${info.leader.name} med ${robotName(info.leader.robot)}`);
    box.append(who);
    if (!loggedIn) {
      box.append(el('p', 'hint', 'Logga in för att utmana.'));
    } else if (info.abandoned) {
      box.append(el('p', 'hint', `${info.leader.name} har inte varit här på flera dagar.`));
      buttons.append(worldButton('Ta över världsdelen', () => claimContinent(c.id)));
      leaveNote();
    } else {
      buttons.append(worldButton(`Utmana ${info.leader.name}`, () => startChallenge(c.id), { disabled: !info.online || !roomCap }));
      box.append(el('p', 'hint', info.online
        ? `Du slåss live mot ${info.leader.name} med din valda robot, ${robotName(game.selectedId)}. Vinner du blir du beskyddare!`
        : `${info.leader.name} är inte online just nu. Bara spelare kan ta titeln, aldrig AI — så du får vänta tills de är här.`));
      leaveNote();
    }
  }
  if (buttons.childElementCount) box.append(buttons);
}

async function claimContinent(id) {
  try {
    await net.worldClaim(id);
  } catch (e) {
    byId('world-status').textContent = e.message;
    await refreshWorld();
    renderWorld();
    return;
  }
  await showWorld(`👑 Du är beskyddare av ${continentName(id)}!`);
}

async function startChallenge(id) {
  let r;
  try {
    r = await net.worldChallenge(id);
  } catch (e) {
    byId('world-status').textContent = e.message;
    return;
  }
  game.phase = 'friend';
  showScreen('friend');
  byId('friend-join').hidden = true;
  byId('friend-create').hidden = true;
  byId('friend-code').hidden = true;
  await createFriendRoom({ challenge: { id: r.challenge.id, continent: id, role: 'challenger', oppName: r.challenge.toName } });
}

// En utmaning man lämnar innan matchen börjat ska inte bli hängande hos beskyddaren.
function dropChallenge() {
  if (challenge && challenge.role === 'challenger' && !(game.online && game.online.challenge)) {
    net.worldCancel(challenge.id).catch(() => {});
  }
  challenge = null;
}

// Matchen är slut. Bara beskyddarens sida rapporterar — servern lämnar bara över titeln när
// beskyddaren själv rapporterat att den förlorat.
function finishChallenge(iWon) {
  const ch = game.online && game.online.challenge;
  if (!ch) return;
  game.result.challenge = ch;
  if (ch.role === 'leader') net.worldResult(ch.id, iWon).catch(() => {});
  challenge = null;
  worldSelected = ch.continent;
}

function showIncoming(inc) {
  incomingShown = inc;
  byId('challenge-text').textContent = `${inc.fromName} vill ta ${continentName(inc.continent)} från dig och slåss med ${robotName(inc.robot)}! Du slåss med ${robotName(game.selectedId)}.`;
  byId('challenge-prompt').hidden = false;
  let left = 40;
  byId('challenge-timer').textContent = `${left} sekunder att svara`;
  clearInterval(incomingTimer);
  incomingTimer = setInterval(() => {
    left -= 1;
    byId('challenge-timer').textContent = `${Math.max(0, left)} sekunder att svara`;
    if (left <= 0) hideIncoming();
  }, 1000);
}

function hideIncoming() {
  clearInterval(incomingTimer);
  incomingShown = null;
  byId('challenge-prompt').hidden = true;
}

async function answerChallenge(accept) {
  const inc = incomingShown;
  hideIncoming();
  if (!inc) return;
  try {
    await net.worldAnswer(inc.id, accept);
  } catch (e) {
    if (accept) showWorld(e.message);
    return;
  }
  if (!accept) return;
  byId('explore-bar').hidden = true;
  game.explore = null;
  game.phase = 'friend';
  showScreen('friend');
  byId('friend-join').hidden = true;
  byId('friend-create').hidden = true;
  byId('friend-code').hidden = true;
  await joinFriendRoom({ challenge: { id: inc.id, continent: inc.continent, role: 'leader', oppName: inc.fromName } });
  friendMessage(`Du antog utmaningen från ${inc.fromName}! Matchen börjar...`);
  const id = inc.id;
  setTimeout(() => {
    if (challenge && challenge.id === id && !game.online) {
      leaveFriendRoom();
      showWorld(`${inc.fromName} dök aldrig upp. Du är fortfarande beskyddare.`);
    }
  }, 20000);
}

// Frågar servern med jämna mellanrum: håller en själv "online" på kartan, visar utmaningar
// man får som beskyddare, och svaret på en utmaning man själv skickat.
let worldPolling = false;
async function pollWorld() {
  const api = worldApi();
  if (worldPolling || !api || document.hidden) return;
  const fighting = game.phase === 'intro' || game.phase === 'fight';
  worldPolling = true;
  let st = null;
  try {
    st = await api.worldPing(CLIENT_ID, !!(challenge && challenge.role === 'challenger'));
  } catch (e) {
    st = null;
  }
  if (st && game.phase === 'world') {
    await refreshWorld();
    if (game.phase === 'world') renderWorld();
  }
  worldPolling = false;
  if (!st) return;
  pvpInfo = st;
  renderOnlineInfo();

  if (st.invite && !fighting && !game.online && !friendRoom) showFriendInvite(st.invite);
  const inc = st.incoming;
  if (inc && !fighting && !game.online && !challenge && !ranked && (!incomingShown || incomingShown.id !== inc.id)) showIncoming(inc);
  if (!inc && incomingShown) hideIncoming();

  const out = st.outgoing;
  if (challenge && challenge.role === 'challenger' && !game.online && out && out.id === challenge.id) {
    const who = challenge.oppName;
    if (out.status === 'accepted') friendMessage(`${who} antog utmaningen! Matchen börjar...`);
    else if (out.status === 'declined' || out.status === 'expired' || out.status === 'cancelled') {
      challenge = null; // redan avgjord — inget att ångra hos servern
      leaveFriendRoom();
      showWorld(out.status === 'declined' ? `${who} nekade din utmaning.` : `${who} svarade inte. Försök igen senare!`);
    }
  }
}
setInterval(pollWorld, 5000);

byId('btn-create-room').addEventListener('click', () => createFriendRoom());
byId('btn-create-coop').addEventListener('click', () => createFriendRoom({ coop: true }));
byId('btn-join-room').addEventListener('click', () => joinFriendRoom());
byId('friend-code-input').addEventListener('keydown', (e) => { if (e.code === 'Enter') joinFriendRoom(); });
byId('btn-friend-cancel').addEventListener('click', () => { leaveFriendRoom(); backToTeleport(); });
byId('btn-rematch').addEventListener('click', () => {
  if (!friendRoom || !game.online) return;
  if (game.online.isHost) hostRestartMatch(friendRoom);
  else {
    byId('result-text').textContent = 'Väntar på att din vän också vill ha revansch...';
    friendRoom.emit('rematch', {}).catch(() => {});
  }
});
byId('btn-leave-friend').addEventListener('click', () => {
  const fromChallenge = game.result && game.result.challenge;
  leaveFriendRoom();
  if (fromChallenge) showWorld(); else backToTeleport();
});

byId('btn-play').addEventListener('click', showSelect); // först väljer man robot, sedan staden
byId('btn-fight').addEventListener('click', () => startMatch());
byId('btn-again').addEventListener('click', fightAgain);
byId('btn-change').addEventListener('click', showHub);
byId('btn-boxes').addEventListener('click', showBox);
byId('btn-daily').addEventListener('click', claimDaily);
byId('btn-open-result').addEventListener('click', showBox);
byId('btn-open').addEventListener('click', openBox);
byId('btn-box-back').addEventListener('click', showHub);
byId('btn-friend').addEventListener('click', showFriend);
byId('btn-monsters').addEventListener('click', showMonsters);
byId('btn-world').addEventListener('click', () => showWorld());
byId('btn-world-back').addEventListener('click', backToTeleport);
byId('btn-challenge-accept').addEventListener('click', () => answerChallenge(true));
byId('btn-challenge-decline').addEventListener('click', () => answerChallenge(false));
byId('btn-equipment').addEventListener('click', () => {
  renderEquipmentModal();
  byId('equipment-prompt').hidden = false;
});
byId('mode-normal').addEventListener('click', () => { game.mode = 'normal'; showTeleport(); });
byId('mode-stake').addEventListener('click', () => { game.mode = 'stake'; showTeleport(); });

// ---------- Uppdatering ----------
const IDLE = { dir: 0, depth: 0, jump: false, attack: false, special: false, super: false, block: false, dash: false, shoot: false, ult: false };

function update(dt) {
  game.shake = Math.max(0, game.shake - dt);
  specialBuffer = Math.max(0, specialBuffer - dt);
  superBuffer = Math.max(0, superBuffer - dt);
  if (game.superBanner) { game.superBanner.t -= dt; if (game.superBanner.t <= 0) game.superBanner = null; }
  for (const p of game.particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += (p.vz || 0) * dt;
    p.vy += (p.float ? 0 : 700) * dt;
    p.life -= dt;
  }
  game.particles = game.particles.filter((p) => p.life > 0);

  if (game.phase === 'monsters') { updateExplore(dt); return; }
  if (game.phase === 'hub') { updateHub(dt); return; }

  const { player, ai } = game;
  if (!player || game.phase === 'menu' || game.phase === 'select' || game.phase === 'auth'
    || game.phase === 'friend' || game.phase === 'box' || game.phase === 'world' || game.phase === 'trade' || game.phase === 'shop' || game.phase === 'teleport' || game.phase === 'clan' || game.phase === 'xmas' || game.phase === 'wboss' || game.phase === 'cave' || game.phase === 'quiz' || game.phase === 'friends' || game.phase === 'fishing' || game.phase === 'defense' || game.phase === 'treasure' || game.phase === 'cards' || game.phase === 'rocket' || game.phase === 'olympics' || game.phase === 'codes' || game.phase === 'bank' || game.phase === 'zoo' || game.phase === 'wheel' || game.phase === 'school' || game.phase === 'secret' || game.phase === 'evolab' || game.phase === 'forge' || game.phase === 'portal' || game.phase === 'hall' || game.phase === 'final' || game.phase === 'aicoach' || game.phase === 'weapons' || game.phase === 'newyear' || game.phase === 'monthboss' || game.phase === 'floorgame' || game.phase === 'specials' || game.phase === 'vote' || game.phase === 'mtour' || game.phase === 'hill' || game.phase === 'chain' || game.phase === 'superform' || game.phase === 'arenawar' || game.phase === 'chaos' || game.phase === 'clanboss' || game.phase === 'nursery' || game.phase === 'shelf' || game.phase === 'fusion' || game.phase === 'league' || game.phase === 'santa' || game.phase === 'ski' || game.phase === 'ninja' || game.phase === 'escape' || game.phase === 'dragon' || game.phase === 'museum' || game.phase === 'archery' || game.phase === 'carshop' || game.phase === 'football' || game.phase === 'police' || game.phase === 'garden' || game.phase === 'space' || game.phase === 'detective' || game.phase === 'island' || game.phase === 'hatchery' || game.phase === 'circus' || game.phase === 'lab' || game.phase === 'heli' || game.phase === 'nightmarket' || game.phase === 'boat' || game.phase === 'pethome' || game.phase === 'carRace' || game.phase === 'water' || game.phase === 'saga' || game.phase === 'champ' || game.phase === 'metro' || game.phase === 'maze' || game.phase === 'questboard' || game.phase === 'tower' || game.phase === 'teampick' || game.phase === 'tourneypick' || game.phase === 'tops' || game.phase === 'album' || game.phase === 'daily' || game.phase === 'story' || game.phase === 'survival' || game.phase === 'minigames' || game.phase === 'editor' || game.phase === 'wchallenge' || game.phase === 'masters' || game.phase === 'bossrush' || game.phase === 'home' || game.phase === 'bygge' || game.phase === 'mimikbuild' || game.phase === 'travel' || game.phase === 'royals') return;

  if (game.online) {
    updateFriendMatch(dt);
  } else {
    if (game.phase === 'intro') {
      game.introT -= dt;
      if (game.introT <= 0) {
        game.phase = 'fight';
        game.banner = 0.7;
      }
    }
    game.banner = Math.max(0, game.banner - dt);

    const fighting = game.phase === 'fight';
    if (fighting) updateBossEnrage(dt);
    const allies = game.allies;
    if (miniTeams()) {
      stepMiniTeams(dt, fighting);
    } else if (isRaceMini()) {
      stepRace(dt, fighting);
    } else if (game.team) {
      stepTeamFight(dt, fighting);
    } else {
      if (allies.length && fighting) chooseBossTarget(dt);
      const bossTarget = (allies.length && ai.target) || player;
      const soccer = game.mini === 'soccer';
      if (soccer) syncBallF();
      const pIn = !fighting ? IDLE : soccer ? { ...playerInput(), special: false, super: false } : game.autoBrain ? aiInput(player, ai, game.autoBrain, dt) : voteInput(playerInput());
      player.step(dt, pIn, soccer ? game.ballF : ai, fighting);
      const aiIn = !fighting ? IDLE : game.training ? trainingInput(dt) : castleInput(ai, mirrorInput(voteInput(floodSafeInput(ai, crystalSeekInput(ai, floorSafeInput(ai, aiInput(ai, bossTarget, game.brain, dt))))), pIn, dt), dt);
      ai.step(dt, aiIn, soccer ? game.ballF : bossTarget, fighting);
      for (const a of allies) a.f.step(dt, fighting ? aiInput(a.f, ai, a.brain, dt) : IDLE, ai, fighting);
      separate(player, ai);
      if (allies.length) {
        const team = [player, ...allies.map((x) => x.f)];
        for (const f of team) separate(f, ai);
        for (let i = 0; i < team.length; i++) for (let j = i + 1; j < team.length; j++) separate(team[i], team[j]);
      }
    }
    if (player.act && player.act.kind === 'special') specialBuffer = 0;

    updateProjectiles(dt);
    updateClones(dt);
    updateWaves(dt);
    updateBeams(dt);
    updateStrikes(dt);
    updateMines(dt);
    updateTrails(dt, [player, ai, ...game.allies.map((a) => a.f), ...game.foes.map((x) => x.f)]);
    updateClouds(dt);
    updateHalos(dt);
    updateQuakes(dt);
    updateHoles(dt);
    updateWolves(dt);
    updateRoots(dt);
    updateTethers(dt);
    updateClocks(dt);
    updateMeteors(dt);
    updateMagnetPulls(dt);
    updateEruption(dt);
    updateHaunt(dt);
    updateTides(dt);
    if (fighting) updateTraps(dt, [player, ai, ...game.allies.map((a) => a.f), ...game.foes.map((x) => x.f)]);
    updateSupers(dt);
    if (fighting) {
      updateWeather(dt);
      updateTitan();
      game.comboCd = Math.max(0, (game.comboCd || 0) - dt);
      updatePowerups(dt, [player, ai, ...game.allies.map((a) => a.f), ...game.foes.map((x) => x.f)]);
      updateMapEvent(dt, [player, ai, ...game.allies.map((a) => a.f), ...game.foes.map((x) => x.f)]);
      updatePet(dt);
      updateDrone(dt);
      updateChaos(dt, [player, ai]);
      updateFloor(dt, [player, ai]);
      updateIce(dt, [player, ai]);
      updateCrystals(dt, [player, ai]);
      updateFlood(dt, [player, ai]);
      updateGhost(dt, [player, ai]);
      updateZombies(dt);
      updateVoteRule([player, ai]);
      updateDice(dt, [player, ai]);
      updateBalls(dt, [player, ai, ...allies.map((x) => x.f)]);
      updateCastles(dt, [player, ai]);
      updateDayNight(dt);
      updateScrap(dt);
      updatePranks(dt, [player, ai]);
      if (game.mini === 'sumo') updateSumo();
      if (game.mini === 'soccer') updateSoccer(dt);
      if (game.flags) updateFlag(dt);
    }

    const lost = allies.length ? player.hp <= 0 && allies.every((a) => a.f.hp <= 0) : player.hp <= 0;
    const beaten = game.team ? teamDown(teamB()) : ai.hp <= 0;
    if (miniTeams() || isRaceMini()) { if (fighting && game.miniOver) endMatch(); }
    else if (game.training) updateTraining(dt);
    else if (fighting && game.hill) updateHill(dt);
    else if (fighting && game.survival && beaten && !player.dead) nextWave();
    else if (fighting && game.bossrush && beaten && !player.dead && game.bossrush.i < Shared.BOSSRUSH.length - 1) nextRushBoss();
    else if (fighting && (lost || beaten)) endMatch();
  }

  if (game.phase === 'over') {
    game.overT -= dt;
    if (game.overT <= 0 && game.result && screens.result.hidden) showResult();
  }
}

// ---------- Rendering ----------
// Små HP-mätare över dina robotkamrater i en kungastrid. project: spelkoordinat -> skärm.
// I en lagstrid får motståndarna (och deras ledare, game.ai) röda mätare.
function drawAllyBars(project) {
  const bar = (f, color, text, label) => {
    const at = project(f.x, f.y - f.h - 16, f.z);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(at.x - 26, at.y - 4, 52, 7);
    ctx.fillStyle = f.dead ? '#555' : color;
    ctx.fillRect(at.x - 25, at.y - 3, 50 * Math.max(0, f.hp / f.maxHp), 5);
    ctx.font = 'bold 11px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = text;
    ctx.fillText(label, at.x, at.y - 8);
  };
  for (const a of game.allies) bar(a.f, '#3ddc84', '#cfe8d8', a.label || `🤖 ${a.f.def.name}`);
  if (!game.team) return;
  for (const f of teamB()) bar(f, '#ff4d4d', '#ffd0d0', `${f === game.player.target ? '🎯 ' : ''}${f.def.name}`);
}

// Sumo: hur långt man flyger av nästa träff, i procent (se hurt()).
function drawSumoPct(project) {
  if (game.mini !== 'sumo') return;
  for (const f of [game.player, game.ai]) {
    const at = project(f.x, f.y - f.h - 22, f.z);
    const pct = Math.round(f.sumoPct || 0);
    ctx.font = 'bold 18px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = pct > 80 ? '#ff4d4d' : pct > 40 ? '#ffd93d' : '#ffffff';
    ctx.fillText(`${pct}%`, at.x, at.y);
  }
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function drawArm(c, x, y, angle, len, color) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.fillStyle = color;
  c.fillRect(-5, 0, 10, len);
  c.beginPath();
  c.arc(0, len, 7, 0, Math.PI * 2);
  c.fill();
  c.restore();
}

// Ritar en robot med fötterna i (p.x, p.y). Används både i striden och på korten.
function drawRobot(c, def, p) {
  const sil = p.silhouette;
  const body = sil ? '#232c4a' : p.flash > 0 ? '#ffffff' : def.color;
  const dark = sil ? '#1a2240' : p.flash > 0 ? '#e6e6e6' : def.accent;
  const eye = sil ? '#232c4a' : def.eye;
  const t = p.time || 0;
  const air = !!p.air;

  c.save();
  c.globalAlpha = p.alpha === undefined ? 1 : p.alpha;
  c.translate(p.x, p.y);
  c.scale(p.facing * def.scale, def.scale);
  if (p.dead) c.rotate(-1.35);
  else if (p.hurt) c.rotate(-0.16);

  const swing = air ? 0.5 : p.moving ? Math.sin((p.walkT || 0) * 12) * 0.6 : 0;
  const bob = p.moving || air ? 0 : Math.sin(t * 3) * 1.5;

  for (const side of [-1, 1]) {
    c.save();
    c.translate(side * 10, -40);
    c.rotate(swing * side);
    c.fillStyle = dark;
    c.fillRect(-6, 0, 12, 34);
    c.fillStyle = body;
    c.fillRect(-8, 30, 18, 10);
    c.restore();
  }
  c.translate(0, bob);

  // Armar: framarmen används vid attack.
  let front = -0.15 - swing * 0.8;
  let back = 0.15 + swing * 0.8;
  let frontLen = 40;
  let glow = 0;
  if (p.actKind === 'punch') {
    const ext = Math.sin(Math.PI * clamp(p.actT / (p.actDur * 0.9), 0, 1));
    front = lerp(-0.15, -1.55, ext);
    frontLen = 40 + 24 * ext;
  } else if (p.actKind === 'special') {
    front = -1.5;
    back = -1.3;
    glow = clamp(p.actT / p.actDur, 0, 1);
  }
  if (def.extra === 'cannon') {
    c.save();
    c.translate(-18, -98);
    c.rotate(-0.5);
    c.fillStyle = dark;
    c.fillRect(-7, -30, 14, 34);
    c.fillStyle = eye;
    c.fillRect(-4, -33, 8, 4);
    c.restore();
  } else if (def.extra === 'jet') {
    c.fillStyle = dark;
    c.fillRect(-34, -96, 14, 38);
    c.fillStyle = eye;
    c.beginPath();
    c.moveTo(-32, -58);
    c.lineTo(-22, -58);
    c.lineTo(-27, -44 + Math.sin(t * 30) * 4);
    c.closePath();
    c.fill();
  } else if (def.extra === 'spikes') {
    c.fillStyle = dark;
    for (let k = 0; k < 3; k++) {
      const y = -94 + k * 16;
      c.beginPath();
      c.moveTo(-20, y);
      c.lineTo(-38, y + 8);
      c.lineTo(-20, y + 16);
      c.closePath();
      c.fill();
    }
  } else if (def.extra === 'question') {
    c.save();
    c.fillStyle = eye;
    c.font = 'bold 34px ui-monospace, Menlo, monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.shadowColor = eye;
    c.shadowBlur = 8;
    c.fillText('?', 0, -70 + Math.sin(t * 2) * 2);
    c.restore();
  } else if (def.extra === 'cape') {
    c.fillStyle = dark;
    c.beginPath();
    c.moveTo(-14, -96);
    c.lineTo(-46, -30 + Math.sin(t * 6) * 3);
    c.lineTo(-8, -44);
    c.closePath();
    c.fill();
  }
  drawArm(c, -4, -88, back, 38, dark);

  c.fillStyle = body;
  roundRect(c, -22, -96, 44, 58, 8);
  c.fill();
  c.fillStyle = dark;
  c.fillRect(-14, -88, 28, 22);
  c.fillStyle = eye;
  c.beginPath();
  c.arc(0, -77, p.ready ? 7 : 5, 0, Math.PI * 2);
  c.fill();

  if (def.extra === 'shoulders') {
    c.fillStyle = dark;
    roundRect(c, -30, -102, 20, 20, 5);
    c.fill();
    roundRect(c, 10, -102, 20, 20, 5);
    c.fill();
  }

  c.fillStyle = body;
  if (def.head === 'box') {
    c.fillRect(-15, -122, 30, 26);
    c.fillStyle = eye;
    c.fillRect(0, -114, 16, 9);
  } else if (def.head === 'dome') {
    c.beginPath();
    c.arc(0, -96, 18, Math.PI, Math.PI * 2);
    c.fill();
    c.fillStyle = eye;
    c.fillRect(2, -110, 14, 7);
  } else if (def.head === 'round') {
    c.beginPath();
    c.arc(0, -110, 15, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = eye;
    c.beginPath();
    c.arc(8, -110, 5, 0, Math.PI * 2);
    c.fill();
  } else if (def.head === 'cyclops') {
    c.fillRect(-16, -122, 32, 26);
    c.fillStyle = dark;
    c.beginPath();
    c.arc(6, -109, 9, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = eye;
    c.beginPath();
    c.arc(7, -109, 6, 0, Math.PI * 2);
    c.fill();
  } else if (def.head === 'horn') {
    c.fillRect(-15, -120, 30, 24);
    c.fillStyle = eye;
    c.fillRect(0, -112, 16, 8);
    c.fillStyle = dark;
    c.beginPath();
    c.moveTo(-13, -120);
    c.lineTo(-18, -138);
    c.lineTo(-4, -120);
    c.moveTo(4, -120);
    c.lineTo(12, -138);
    c.lineTo(15, -120);
    c.fill();
  } else if (def.head === 'crown') {
    c.beginPath();
    c.arc(0, -110, 15, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = eye;
    c.fillRect(2, -113, 13, 6);
    c.fillStyle = sil ? body : '#ffd93d';
    c.beginPath();
    c.moveTo(-12, -121);
    c.lineTo(-14, -137);
    c.lineTo(-6, -129);
    c.lineTo(0, -141);
    c.lineTo(6, -129);
    c.lineTo(14, -137);
    c.lineTo(12, -121);
    c.closePath();
    c.fill();
  } else {
    c.fillStyle = dark;
    c.beginPath();
    c.moveTo(-17, -96);
    c.lineTo(-13, -122);
    c.lineTo(2, -132);
    c.lineTo(17, -112);
    c.lineTo(17, -96);
    c.closePath();
    c.fill();
    c.fillStyle = eye;
    c.fillRect(3, -113, 14, 5);
  }

  if (def.extra === 'antenna') {
    c.strokeStyle = dark;
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(-4, -122);
    c.lineTo(-8, -138);
    c.stroke();
    c.fillStyle = eye;
    c.beginPath();
    c.arc(-8, -140, 4, 0, Math.PI * 2);
    c.fill();
  } else if (def.extra === 'fins') {
    c.fillStyle = dark;
    c.beginPath();
    c.moveTo(-15, -118);
    c.lineTo(-34, -128);
    c.lineTo(-15, -104);
    c.closePath();
    c.fill();
  }

  drawArm(c, 6, -88, front, frontLen, body);
  if (def.extra === 'shield') {
    c.fillStyle = dark;
    c.beginPath();
    c.arc(26, -64, 17, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = body;
    c.lineWidth = 3;
    c.stroke();
    c.fillStyle = eye;
    c.beginPath();
    c.arc(26, -64, 5, 0, Math.PI * 2);
    c.fill();
  }
  if (glow > 0) {
    c.fillStyle = sil ? eye : def.eye;
    c.globalAlpha *= 0.55 + 0.4 * Math.sin(t * 40);
    c.beginPath();
    c.arc(6 + 45, -88, 6 + glow * 16, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}

// arena.sky/ground/line färgar om byggnaderna, golvet och golvlinjen per bana — resten av
// layouten (siluetter, perspektivlinjer) är samma för alla banor, bara temat skiftar.
function buildBackground(arena) {
  const bg = document.createElement('canvas');
  bg.width = W;
  bg.height = H;
  const c = bg.getContext('2d');

  const sky = c.createLinearGradient(0, 0, 0, FLOOR);
  sky.addColorStop(0, '#0a1024');
  sky.addColorStop(1, arena.sky);
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);

  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let x = 0; x < W; ) {
    const bw = 40 + rnd() * 70;
    const bh = 80 + rnd() * 200;
    c.fillStyle = arena.line;
    c.globalAlpha = 0.5;
    c.fillRect(x, FLOOR - bh, bw, bh);
    c.globalAlpha = 1;
    c.fillStyle = 'rgba(255, 217, 120, 0.35)';
    for (let wy = FLOOR - bh + 12; wy < FLOOR - 16; wy += 22) {
      for (let wx = x + 8; wx < x + bw - 10; wx += 16) {
        if (rnd() < 0.4) c.fillRect(wx, wy, 6, 9);
      }
    }
    x += bw + 4;
  }

  const floor = c.createLinearGradient(0, FLOOR, 0, H);
  floor.addColorStop(0, arena.line);
  floor.addColorStop(1, arena.ground);
  c.fillStyle = floor;
  c.fillRect(0, FLOOR, W, H - FLOOR);
  c.strokeStyle = 'rgba(120, 140, 220, 0.18)';
  c.lineWidth = 1;
  c.beginPath();
  for (let i = -10; i <= 30; i++) {
    c.moveTo(W / 2 + i * 30, FLOOR);
    c.lineTo(W / 2 + i * 120, H);
  }
  c.stroke();
  c.fillStyle = arena.line;
  c.fillRect(0, FLOOR - 2, W, 3);
  return bg;
}

const backgroundCache = {}; // en förbyggd bakgrund per bana-id, bygget är för tungt att göra varje bildruta

function fighterPose(f, opp) {
  const a = f.act;
  return {
    x: f.x, y: f.y, z: f.z, facing: f.facing,
    // Vart roboten tittar i 3D: mot motståndaren, även snett i djupled.
    aimX: opp ? opp.x - f.x : f.facing, aimZ: opp ? opp.z - f.z : 0, time: f.time, walkT: f.walkT,
    moving: f.moving, air: !f.onGround, hurt: f.hurt > 0, flash: f.flash, dead: f.dead,
    actKind: a ? a.kind : null, actMove: a ? a.move : null, actT: a ? a.t : 0, actDur: a ? a.dur : 1,
    ready: f.energy >= specialCost(f),
    blocking: !!f.blocking,
    sizeMul: (f.giantT > 0 ? 1.6 : f.miniT > 0 ? 0.55 : 1) * scrapSize(f), // Bastions formskifte och metallregnet
  };
}

function drawFighter(f, isPlayer, mysterious) {
  const pose = fighterPose(f);
  if (mysterious) pose.silhouette = true;
  if (f === game.player && game.phase === 'over' && game.winner === f && !f.dead && !game.online && game.overT < 2.6) {
    // Segerdansen i 2D: studsar, och armarna upp (snurren vänder sig fram och tillbaka).
    const d = performance.now() / 1000;
    const dance = game.acct.dance || 'jubel';
    pose.y -= Math.abs(Math.sin(d * 6)) * (dance === 'hopp' ? 45 : 14);
    if (dance === 'snurr' || dance === 'robot') pose.facing = Math.sin(d * (dance === 'snurr' ? 9 : 4)) > 0 ? 1 : -1;
    else { pose.actKind = 'special'; pose.actT = 0.5; pose.actDur = 1; }
  }
  const a = f.act;

  const lift = clamp((FLOOR - f.y) / 160, 0, 1);
  ctx.fillStyle = `rgba(0, 0, 0, ${0.35 * (1 - lift * 0.6)})`;
  ctx.beginPath();
  ctx.ellipse(f.x, FLOOR + 6, f.w * (0.7 - lift * 0.25), 7, 0, 0, Math.PI * 2);
  ctx.fill();

  if (f.dashT > 0) {
    for (let i = 1; i <= 3; i++) {
      drawRobot(ctx, f.def, { ...pose, x: f.x - f.facing * i * 32, alpha: 0.28 / i, flash: 0 });
    }
  }
  if (f.dodgeT > 0) {
    for (let i = 1; i <= 3; i++) drawRobot(ctx, f.def, { ...pose, x: f.x - f.dodgeX * i * 36, alpha: 0.3 / i, flash: 0 });
  }
  if (a && a.kind === 'special' && f.def.special.type === 'teleport') {
    pose.alpha = a.t < 0.25 ? 1 - (a.t / 0.25) * 0.95 : Math.min(1, 0.05 + (a.t - 0.25) / 0.15);
  }
  if (f.buffT > 0) {
    ctx.strokeStyle = `rgba(255, 70, 50, ${0.45 + 0.25 * Math.sin(f.time * 14)})`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(f.x, f.y - f.h / 2, f.w * 0.9, f.h * 0.62, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  drawRobot(ctx, f.def, pose);
  if (f.reflectT > 0) {
    ctx.fillStyle = 'rgba(200, 255, 235, 0.22)';
    ctx.strokeStyle = `rgba(230, 255, 245, ${0.6 + 0.3 * Math.sin(f.time * 20)})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(f.x, f.y - f.h / 2, f.w * 0.95, f.h * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (f.frozenT > 0) {
    ctx.fillStyle = 'rgba(160, 225, 255, 0.55)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(f.x, f.y - f.h / 2, f.w * 0.85, f.h * 0.58, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (a && f.def.special.type === 'snipe' && a.t < 0.85) {
    const y = f.y - f.h * 0.55;
    ctx.strokeStyle = `rgba(255, 50, 50, ${0.25 + 0.6 * (a.t / 0.85)})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(f.x + f.facing * (f.w / 2), y);
    ctx.lineTo(f.x + f.facing * 900, y);
    ctx.stroke();
  }
  if (f.shieldT > 0) {
    ctx.fillStyle = 'rgba(95, 214, 192, 0.2)';
    ctx.strokeStyle = 'rgba(95, 214, 192, 0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(f.x, f.y - f.h / 2, f.w * 0.95, f.h * 0.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  if (isPlayer && !f.dead) {
    const y = f.y - f.h - 22;
    ctx.fillStyle = '#35d0ff';
    ctx.beginPath();
    ctx.moveTo(f.x - 8, y - 8);
    ctx.lineTo(f.x + 8, y - 8);
    ctx.lineTo(f.x, y + 4);
    ctx.closePath();
    ctx.fill();
  }
}

function drawProjectiles() {
  for (const p of game.projectiles) {
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 16;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.shadowBlur = 0;

  for (const b of game.beams) {
    const a = clamp(b.t / b.max, 0, 1);
    ctx.globalAlpha = a;
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 14;
    ctx.shadowColor = b.color;
    ctx.shadowBlur = 18;
    ctx.beginPath();
    ctx.moveTo(b.x0, b.y);
    ctx.lineTo(b.x1, b.y);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(b.x0, b.y);
    ctx.lineTo(b.x1, b.y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;

  for (const st of game.strikes) {
    if (!st.done) {
      const k = clamp(st.t / st.delay, 0, 1);
      ctx.strokeStyle = `rgba(255, 90, 140, ${0.35 + 0.5 * k})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(st.x, FLOOR + 6, 46 * (0.4 + 0.6 * k), 9, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const a = clamp(1 - (st.t - st.delay) / 0.25, 0, 1);
      ctx.fillStyle = `rgba(255, 200, 230, ${a * 0.85})`;
      ctx.fillRect(st.x - 34, 0, 68, FLOOR + 6);
    }
  }

  for (const w of game.waves) {
    ctx.fillStyle = 'rgba(255, 190, 90, 0.85)';
    ctx.beginPath();
    ctx.moveTo(w.x - w.dir * 22, FLOOR);
    ctx.lineTo(w.x, FLOOR - 34);
    ctx.lineTo(w.x + w.dir * 8, FLOOR);
    ctx.closePath();
    ctx.fill();
  }

  for (const c of game.clouds) {
    const a = clamp(c.life / 3, 0.25, 0.7);
    ctx.globalAlpha = a;
    ctx.fillStyle = '#8fe05a';
    ctx.beginPath();
    ctx.ellipse(c.x, FLOOR - 22, c.r, 34, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  for (const m of game.mines) {
    const armed = m.armT <= 0;
    ctx.fillStyle = m.color;
    ctx.beginPath();
    ctx.ellipse(m.x, FLOOR - 4, 14, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = armed && Math.sin(m.life * 14) > 0 ? '#ff3030' : '#ffd93d';
    ctx.beginPath();
    ctx.arc(m.x, FLOOR - 6, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawBanner(text, size) {
  ctx.font = `bold ${size}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#0b0f1a';
  ctx.strokeText(text, W / 2, H / 2 - 40);
  ctx.fillStyle = '#ffd93d';
  ctx.fillText(text, W / 2, H / 2 - 40);
}

function draw() {
  // Mätarna hör bara till striderna — inte menyer, staden eller Monstervärlden.
  document.getElementById('hud').style.visibility = game.phase === 'intro' || game.phase === 'fight' || game.phase === 'over' ? '' : 'hidden';
  if (game.phase === 'monsters') { drawExplore(); return; }
  if (game.phase === 'hub') { drawHub(); return; }
  const arenaId = game.arena.id;
  if (!backgroundCache[arenaId]) backgroundCache[arenaId] = buildBackground(game.arena);
  const { player, ai } = game;
  const fighting = player && game.phase !== 'menu' && game.phase !== 'select';

  if (r3d) {
    const fighters = [];
    if (fighting) {
      // Var och en tittar på sitt eget mål (i en lagstrid), annars på motståndaren.
      const aiPose = fighterPose(ai, ai.target || player);
      if (game.boss) aiPose.silhouette = true;
      const pPose = fighterPose(player, player.target || ai);
      // Segerdansen: vann man dansar roboten, och kameran går ut så att man ser den.
      var dancing = game.phase === 'over' && game.winner === player && !player.dead && !game.online && game.overT < 2.6;
      if (dancing) { pPose.dance = game.acct.dance || 'jubel'; pPose.danceT = performance.now() / 1000; }
      fighters.push({ f: ai, pose: aiPose }, { f: player, pose: pPose, isPlayer: true });
      for (const a of game.allies) fighters.push({ f: a.f, pose: fighterPose(a.f, a.f.target || ai) });
      for (const x of game.foes) fighters.push({ f: x.f, pose: fighterPose(x.f, x.f.target || player) });
      for (const c of game.clones || []) fighters.push({ f: c.f, pose: { ...fighterPose(c.f, c.target), ready: true } });
    }
    const none = [];
    r3d.render({
      arena: game.arena, shake: game.shake, fighters, lookAt: fighting ? player.target || ai : null, eyes: !game.online && !dancing, trapTime: game.trapT,
      focus: dancing || (isRaceMini() && fighting) ? [{ f: player }] : undefined, powerups: fighting ? game.powerups || none : none,
      fall: fallNow(),
      flags: fighting && game.flags ? game.flags : none,
      megabeams: fighting ? game.megabeams : none, bolts: fighting ? game.bolts : none,
      projectiles: fighting ? game.projectiles : none, beams: fighting ? game.beams : none,
      strikes: fighting ? game.strikes : none, waves: fighting ? game.waves : none,
      clouds: fighting ? game.clouds : none, mines: fighting ? game.mines : none, trails: fighting ? game.trails : none,
      particles: fighting ? game.particles : none,
      halos: fighting ? game.halos : none, quakes: fighting ? game.quakes : none,
      holes: fighting ? game.holes : none,
      clocks: fighting ? game.clocks : none, meteors: fighting ? game.meteors : none,
      wolves: fighting ? game.wolves : none, roots: fighting ? game.roots : none, tethers: fighting ? game.tethers : none,
      tides: fighting ? game.tides : none,
      ball: fighting ? game.ball : null, drone: fighting ? game.drone : null, pet: fighting ? game.pet : null,
      mapEvent: fighting ? game.mapEvent : null,
      floorTiles: game.floor ? game.floor.tiles : null,
      flood: game.flood,
      night: fighting && game.dayNight ? game.dayNight.night : false,
      bigBalls: fighting ? game.bigBalls : null,
      castles: fighting ? game.castles : null,
      pranks: fighting && game.pranks ? game.pranks.traps : null,
    });
    ctx.clearRect(0, 0, W, H);
    if (fighting) drawAllyBars(proj3d);
    if (fighting) drawSumoPct(proj3d);
    if (fighting && game.training) drawTrainingStats();
    if (fighting) drawDamageNumbers(proj3d);
  } else {
    ctx.save();
    if (game.shake > 0) ctx.translate(rand(-1, 1) * game.shake * 24, rand(-1, 1) * game.shake * 24);
    ctx.drawImage(backgroundCache[arenaId], 0, 0);

    if (fighting) {
      drawFighter(ai, false, game.boss);
      for (const a of game.allies) drawFighter(a.f, false);
      for (const x of game.foes) drawFighter(x.f, false);
      drawFighter(player, true);
      drawAllyBars((x, y) => ({ x, y }));
      if (game.training) drawTrainingStats();
      drawDamageNumbers((x, y) => ({ x, y }));
      drawProjectiles();
      for (const p of game.particles) {
        ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - 2, p.y - 2, 5, 5);
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  if (game.phase === 'intro') drawBanner(String(Math.ceil(game.introT / 0.8)), 120);
  else if (game.banner > 0) drawBanner('KÄMPA!', 84);
  else if (game.phase === 'over') drawBanner(game.miniOver ? (game.miniOver === 'A' ? 'SEGER!' : game.miniOver === 'tie' ? 'OAVGJORT' : 'FÖRLUST') : 'K.O.', 96);
  if (game.superBanner && game.phase === 'fight') {
    const b = game.superBanner;
    ctx.save();
    ctx.globalAlpha = Math.min(1, b.t / 0.3);
    ctx.font = 'bold 34px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.fillStyle = b.mine ? '#3ee8ff' : '#ff6b3d';
    const text = `⚡ ${b.name.toUpperCase()}! ⚡`;
    ctx.strokeText(text, W / 2, 90);
    ctx.fillText(text, W / 2, 90);
    ctx.restore();
  }
  if (game.online && !game.online.ended && friendRoom && !friendRoom.connected()) {
    ctx.font = '18px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fillText('Ansluter om...', W / 2, H - 24);
  }

  if (player) {
    hud.hpPlayer.style.width = `${(player.hp / player.maxHp) * 100}%`;
    hud.hpAi.style.width = `${(ai.hp / ai.maxHp) * 100}%`;
    hud.enPlayer.style.width = `${player.energy}%`;
    hud.enAi.style.width = `${ai.energy}%`;
    hud.enPlayer.classList.toggle('ready', player.energy >= specialCost(player));
    const sp = player.def.superPower;
    const pas = player.def.passive;
    const pasState = player.passive === 'shadow' && player.shadowCd > 0 ? ` (${Math.ceil(player.shadowCd)} s)`
      : player.passive === 'shell' && player.shellCd > 0 ? ` (${Math.ceil(player.shellCd)} s)`
      : player.passive === 'rewind' && player.rewound ? ' — använd'
        : player.passive === 'rooted' && player.stillT >= 1 ? ' (rotad!)'
          : player.passive === 'bloodrage' && player.hp < player.maxHp * 0.5 ? ' (aktiv!)'
            : '';
    const pasText = pas ? `✦ ${pas.name}${pasState}` : '';
    const supText = sp ? (player.superReady ? `Q: ${sp.name}` : `${sp.name} — använd`) : '';
    const cdText = (icon, t) => (t > 0 ? `${icon} ${Math.ceil(t)} s` : `${icon} klar`);
    const mcd = player.moveCd || {};
    const ultText = player.ultUsed ? '🌟 använd' : player.ult >= 100 ? '🌟 ULTIMAT KLAR (X)!' : `🌟 ${Math.floor(player.ult || 0)}%`;
    const moveText = [ultText, player.chargeT > 0 ? `🔫 ${'▮'.repeat(Math.ceil(player.chargeT / CHARGE_MAX * 5))}${'▯'.repeat(5 - Math.ceil(player.chargeT / CHARGE_MAX * 5))}` : cdText('🔫', player.shootCd || 0), cdText('💨', player.dodgeCd || 0), cdText('👊💨', mcd.dashpunch || 0)].join(' ');
    const twText = game.tw ? (game.tw.used ? `${game.tw.w.icon} använt` : game.tw.charge >= TW_CHARGE ? `${game.tw.w.icon} ${game.tw.w.name.toUpperCase()} KLAR (R)!` : `${game.tw.w.icon} ${Math.floor(game.tw.charge / TW_CHARGE * 100)}%`) : '';
    const crowdText = game.crowd != null && !game.mini && !game.online ? `📣 ${Math.floor(game.crowd)}%` : '';
    const iceText = game.freezeFight ? `🧊 ${'❄'.repeat(player.ice || 0)}${'·'.repeat(ICE_MAX - (player.ice || 0))} · AI ${'❄'.repeat(ai.ice || 0)}` : '';
    const crystalText = game.crystal ? `💎 ${player.crystals || 0}/${CRYSTALS_NEEDED} · AI 💎 ${ai.crystals || 0}` : '';
    const floodText = game.flood ? `🌊 ${Math.round(game.flood.level)}/${FLOOD_MAX}${game.flood.level >= FLOOD_ZAP ? ' ⚡' : ''}` : '';
    const castleText = game.castles ? `🏰 Din borg ${Math.round((game.castles[0].hp / CASTLE_HP) * 100)}% · Deras ${Math.round((game.castles[1].hp / CASTLE_HP) * 100)}%` : '';
    const dnText = game.dayNight ? (game.dayNight.night ? '🌙 Natt' : '☀ Dag') : '';
    const scrapText = player.scrap || ai.scrap ? `🔩 ${player.scrap || 0} · AI 🔩 ${ai.scrap || 0}` : '';
    const diceText = game.dice && game.dice.rule ? `🎲 ${game.dice.face} ${Math.ceil(game.dice.t)}s` : '';
    const chaosText = game.chaos && game.chaos.rule ? `🌀 ${game.chaos.rule.name} (${Math.ceil(CHAOS_EVERY - game.chaos.t)} s)` : '';
    hud.superPlayer.textContent = [moveText, twText, crowdText, iceText, crystalText, floodText, castleText, dnText, scrapText, diceText, chaosText, pasText, supText].filter(Boolean).join(' · ');
    hud.superPlayer.classList.toggle('used', !!sp && !player.superReady);
    hud.enAi.classList.toggle('ready', ai.energy >= specialCost(ai));
  }
}

// ---------- Loop ----------
let last = performance.now();
let acc = 0;
function frame(now) {
  let real = Math.min((now - last) / 1000, 0.1);
  last = now;
  for (const n of game.dmgNums || []) n.t += real;
  if (game.dmgNums) game.dmgNums = game.dmgNums.filter((n) => n.t < 0.9);
  if (game.hitStop > 0) { game.hitStop -= real; real = 0; } // tung träff: bilden står still ett ögonblick
  if (game.slowMo > 0) { game.slowMo -= real; real *= 0.3; } // K.O. i slow motion
  acc += real;
  while (acc >= STEP) {
    update(STEP);
    acc -= STEP;
  }
  updateMusic();
  draw();
  requestAnimationFrame(frame);
}

// Stridsmusiken spelar under matcher (inte i träningen eller i staden). Bossar får en mörkare
// slinga, och tempot ökar när någon av de två har mindre än en tredjedel av livet kvar.
let musicPlaying = false;
function updateMusic() {
  const want = (game.phase === 'intro' || game.phase === 'fight') && !!game.player && !!game.ai && !game.training;
  if (want && !musicPlaying) Sound.startMusic(game.bossPhases || game.boss || game.event);
  else if (!want && musicPlaying) Sound.stopMusic();
  musicPlaying = want;
  if (want) {
    const low = (f) => f && f.hp > 0 && f.hp < f.maxHp / 3;
    Sound.musicTense(low(game.player) || low(game.ai) || !!(game.ai && game.ai.phase2));
  }
}

// ---------- Start ----------
// Försöker spara mot artefaktens egen databas (under den här tittarens privata gren) —
// annars (öppnad utanför claude.ai, eller ingen egen identitet att spara mot här) spelar
// man som gäst med samlingen sparad lokalt i webbläsaren i stället.
async function boot() {
  try {
    const artifact = new Backend.ArtifactBackend();
    const r = await artifact.load();
    net = artifact;
    applyAcct(r.acct);
  } catch (e) {
    // Inte på claude.ai (eller ingen egen identitet att spara mot där) — på en riktig,
    // egen webbsida kan den här sidans EGEN server ha ett konto man redan är inloggad
    // på (en cookie från förra besöket); annars blir man gäst, sparad bara lokalt.
    let resumed = false;
    try {
      const remote = new Backend.RemoteBackend();
      const r = await remote.me();
      // me() kastar ALDRIG för "inte inloggad" (401 ger bara null) — bara om det inte
      // finns någon server att fråga alls (t.ex. ett 404 på GitHub Pages). Når vi hit har
      // en riktig server faktiskt svarat, oavsett om man råkade vara inloggad eller inte.
      accountsAvailable = true;
      if (r) { net = remote; applyAcct(r.acct); resumed = true; }
    } catch (e2) { /* ingen egen server här (t.ex. GitHub Pages) — bli gäst nedan */ }
    if (!resumed) {
      const r = await net.load();
      applyAcct(r.acct);
    }
  }
  // Vänmatcher behöver en realtidskanal: Claude-sidans egen (claude.use('room')) om vi
  // körs där, annars den här sidans EGNA /api/room/*-rutter (bara om den här sidan faktiskt
  // har en egen server — samma sak som accountsAvailable redan avgjorde, eftersom de hör
  // till samma driftsättning) — annars är vänmatcher avstängda, t.ex. på GitHub Pages som
  // bara serverar statiska filer.
  try {
    roomCap = (window.claude && typeof window.claude.use === 'function') ? await window.claude.use('room') : null;
  } catch (e) {
    roomCap = null;
  }
  if (!roomCap && accountsAvailable) {
    try {
      roomCap = await Backend.connectPollRoom();
      roomIsPolling = true;
    } catch (e) {
      roomCap = null;
    }
  }
  renderAccountBar();
  byId('btn-play').disabled = false;
  showScreen('menu');
  pollWorld();
}

boot();
requestAnimationFrame(frame);
