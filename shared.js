// Robotdata och ekonomi (lådor, insats, daglig låda). Används av både webbläsaren och servern,
// så att reglerna är exakt desamma överallt. Inga beroenden, ingen DOM.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Shared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // weight = chans i procent att en låda ger just den sällsynthetsnivån.
  const RARITY = {
    common: { label: 'Vanlig', weight: 65, rank: 0 },
    rare: { label: 'Sällsynt', weight: 24, rank: 1 },
    epic: { label: 'Episk', weight: 8, rank: 2 },
    legendary: { label: 'Legendarisk', weight: 2, rank: 3 },
    divine: { label: 'Gudomlig', weight: 1, rank: 4 },
    super: { label: 'Superpansar', weight: 0.4, rank: 5 }, // stridsvagnsrobotarna, nivån över gudomlig
    boss: { label: 'Mystisk', weight: 0, rank: 5 },
    wildcard: { label: 'Joker', weight: 0, rank: 2 },
    mythic: { label: 'Mytisk', weight: 0, rank: 4 }, // bara Mimik, se MIMIK_CHANCE
    secret: { label: 'Hemlig', weight: 0, rank: 4 }, // de hemliga robotarna, se SECRETS
    custom: { label: 'Eget bygge', weight: 0, rank: 3 }, // bara robotbygget, se BYGGE_BASE
    monster: { label: 'Monster', weight: 0, rank: 6 },
  };

  // ---------- Typer ----------
  // Inspirerat av Pokémons typer (samma 17 namn), men med en egen, enklare styrke/svaghets-
  // lista i stället för att försöka återge Pokémons exakta (upphovsrättsskyddade) sifferschema.
  // Varje robot har 1–2 typer (precis som Pokémon kan ha dubbel typ). TYPE_ADVANTAGES listar
  // bara VEM som är stark mot VEM — motsatt håll (svag) följer automatiskt av samma rad, så
  // listan kan aldrig säga emot sig själv (A>B utesluter B>A).
  const TYPES = {
    eld: { label: 'Eld', color: '#ff6b3d' },
    gräs: { label: 'Gräs', color: '#7fd94a' },
    vatten: { label: 'Vatten', color: '#4da3ff' },
    normal: { label: 'Normal', color: '#c7c7a3' },
    elektrisk: { label: 'Elektrisk', color: '#ffe066' },
    kryp: { label: 'Kryp', color: '#a8c93a' },
    spöke: { label: 'Spöke', color: '#7a6bb5' },
    flygande: { label: 'Flygande', color: '#b8d4f0' },
    strid: { label: 'Strid', color: '#c0392b' },
    psykisk: { label: 'Psykisk', color: '#ff6bb5' },
    stål: { label: 'Stål', color: '#aab4c8' },
    sten: { label: 'Sten', color: '#b5a27a' },
    mark: { label: 'Mark', color: '#caa968' },
    is: { label: 'Is', color: '#9fe8ff' },
    gift: { label: 'Gift', color: '#a040d0' },
    mörk: { label: 'Mörk', color: '#5a5366' },
    fe: { label: 'Fe', color: '#ffb3d9' },
    drake: { label: 'Drake', color: '#7b5cff' },
  };
  const TYPE_ADVANTAGES = [
    ['eld', 'gräs'], ['eld', 'is'], ['eld', 'kryp'], ['eld', 'stål'],
    ['vatten', 'eld'], ['vatten', 'sten'], ['vatten', 'mark'],
    ['gräs', 'vatten'], ['gräs', 'sten'], ['gräs', 'mark'],
    ['elektrisk', 'vatten'], ['elektrisk', 'flygande'],
    ['is', 'gräs'], ['is', 'flygande'], ['is', 'mark'],
    ['kryp', 'gräs'], ['kryp', 'psykisk'], ['kryp', 'mörk'],
    ['spöke', 'psykisk'], ['spöke', 'normal'],
    ['flygande', 'gräs'], ['flygande', 'strid'], ['flygande', 'kryp'],
    ['strid', 'normal'], ['strid', 'sten'], ['strid', 'mörk'], ['strid', 'is'],
    ['psykisk', 'strid'], ['psykisk', 'gift'],
    ['stål', 'is'], ['stål', 'sten'], ['stål', 'fe'],
    ['sten', 'eld'], ['sten', 'is'], ['sten', 'flygande'], ['sten', 'kryp'],
    ['mark', 'eld'], ['mark', 'elektrisk'], ['mark', 'gift'], ['mark', 'sten'], ['mark', 'stål'],
    ['gift', 'gräs'], ['gift', 'fe'],
    ['mörk', 'spöke'], ['mörk', 'psykisk'],
    ['fe', 'strid'], ['fe', 'mörk'],
    // Drakar: starka mot andra drakar, svaga mot is och fe.
    ['drake', 'drake'], ['is', 'drake'], ['fe', 'drake'],
  ];
  const TYPE_STRONG_MUL = 1.5;
  const TYPE_WEAK_MUL = 1 / 1.5; // ungefär så att en vinst + en förlust tar ut varandra
  const strongAgainst = new Set(TYPE_ADVANTAGES.map(([a, b]) => `${a}>${b}`));

  function singleTypeMultiplier(attackerType, defenderType) {
    if (strongAgainst.has(`${attackerType}>${defenderType}`)) return TYPE_STRONG_MUL;
    if (strongAgainst.has(`${defenderType}>${attackerType}`)) return TYPE_WEAK_MUL;
    return 1;
  }

  // Dubbel typ räknas precis som i Pokémon: VARJE kombination av attackerarens och
  // försvararens typer bidrar till slutresultatet, multiplicerat ihop — är man svag mot båda
  // försvararens typer (eller försvararen svag mot båda ens egna) blir skillnaden större, inte
  // bara den bästa/sämsta av dem.
  function typeMultiplier(attackerTypes, defenderTypes) {
    let mul = 1;
    for (const at of attackerTypes || []) {
      for (const dt of defenderTypes || []) {
        mul *= singleTypeMultiplier(at, dt);
      }
    }
    return mul;
  }

  // ---------- Jokerns attack ----------
  // Namnet du ger jokern avgör vilken av ett litet urval specialattacker den får — samma namn
  // ger alltid samma attack (deterministiskt), olika namn ger (oftast) olika attacker. Innan
  // man döpt den, eller för en motståndares namnlösa kopia, används förvalet (index 0), se
  // wildcardSpecialFor() längre ner. Alla är EGNA mekaniker som ingen annan robot har — se
  // SPECIALS i game.js, till skillnad från den allra första lösningen som bara lånade andra
  // robotars befintliga attacktyper.
  // types här är jokerns ELEMENT (se Typer-sektionen längre ner) om just den attacken är
  // aktiv — inte en nödvändig egenskap hos mekaniken i sig, bara vilket element som känns rätt
  // för just den här jokervarianten (t.ex. känns offer-sig-för-skada eldigt). Påverkar
  // skadeberäkningen i hurt(), precis som för vilken annan robot som helst.
  const WILDCARD_SPECIALS = [
    { type: 'copycat', name: 'Jokerkopia', dmg: 18, desc: 'Imiterar och använder motståndarens egen specialattack mot dem.', types: ['psykisk'] },
    { type: 'gamble', name: 'Turkast', dmg: 14, desc: 'Femtiofemtio: antingen dubbel skada, eller helt bom (men du blir kort snabbare och starkare).', types: ['normal'] },
    { type: 'swap', name: 'Ödesbyte', desc: 'Drar både dig och motståndaren mot samma liv mitt emellan — farligt om du leder, en räddning om du inte gör det.', types: ['spöke'] },
    { type: 'jinx', name: 'Förbannelse', desc: 'Tömmer motståndarens energi och halverar deras återhämtning en kort stund.', types: ['mörk'] },
    { type: 'allin', name: 'Jokersatsning', dmg: 15, desc: 'Offrar en del av ditt eget liv för en mycket hårdare smäll.', types: ['eld'] },
    { type: 'drawcard', name: 'Korthandel', heal: 20, desc: 'Drar ett slumpat kort: snabbare & starkare, en sköld, eller läkning.', types: ['fe'] },
    { type: 'steal', name: 'Jokerstöld', steal: 25, desc: 'Stjäl 25 energi från motståndaren åt dig själv.', types: ['mörk'] },
    { type: 'taunt', name: 'Hån', desc: 'Gör motståndaren sårbar: de tar 40 % mer skada i tre sekunder.', types: ['strid'] },
    { type: 'prophecy', name: 'Spådom', dmg: 26, desc: 'En försenad smäll där motståndaren står just nu — hinner de flytta sig missar den.', types: ['psykisk'] },
    { type: 'swapplace', name: 'Platsbyte', desc: 'Byter plats blixtsnabbt med motståndaren.', types: ['spöke'] },
  ];
  const WILDCARD_SPECIAL_TYPES = new Set(WILDCARD_SPECIALS.map((s) => s.type));

  const ROBOTS = [
    {
      id: 'bolt', name: 'Bolt', rarity: 'common', types: ['elektrisk'],
      color: '#35d0ff', accent: '#0f4a66', eye: '#ffffff', head: 'box', extra: 'antenna',
      scale: 1, hp: 100, speed: 235, punch: 8,
      special: { type: 'projectile', name: 'Energiskott', dmg: 20, desc: 'Ett stort skott rakt fram.' },
    },
    {
      id: 'salvo', name: 'Salvo', rarity: 'common', types: ['gräs'],
      color: '#8bd450', accent: '#274a12', eye: '#fff36b', head: 'round', extra: 'none',
      scale: 1, hp: 90, speed: 205, punch: 6,
      special: { type: 'burst', name: 'Kulspruta', dmg: 7, desc: 'Tre snabba skott i rad.' },
    },
    {
      id: 'titan', name: 'Titan', rarity: 'rare', types: ['mark', 'sten'],
      color: '#ff9f43', accent: '#5a3510', eye: '#ffffff', head: 'dome', extra: 'shoulders',
      scale: 1.2, hp: 105, speed: 140, punch: 8,
      special: { type: 'shockwave', name: 'Jordskalv', dmg: 20, desc: 'Stötvågor längs marken. Hoppa över dem!' },
    },
    {
      id: 'blitz', name: 'Blitz', rarity: 'rare', types: ['elektrisk'],
      color: '#ffd93d', accent: '#5a4a08', eye: '#ff3d3d', head: 'box', extra: 'fins',
      scale: 0.95, hp: 95, speed: 285, punch: 7,
      special: { type: 'dash', name: 'Blixtstöt', dmg: 25, desc: 'Rusar fram och slår till.' },
    },
    {
      id: 'shade', name: 'Shade', rarity: 'epic', types: ['spöke', 'mörk'],
      color: '#b46bff', accent: '#2b1550', eye: '#ff5fd2', head: 'hood', extra: 'none',
      scale: 1, hp: 100, speed: 250, punch: 10,
      special: { type: 'teleport', name: 'Skuggsteg', dmg: 32, desc: 'Teleporterar bakom motståndaren.' },
    },
    {
      id: 'rook', name: 'Rook', rarity: 'common', types: ['sten', 'stål'],
      color: '#8f9bb3', accent: '#2f3646', eye: '#ffb347', head: 'cyclops', extra: 'none',
      scale: 1.1, hp: 110, speed: 200, punch: 8,
      special: { type: 'smash', name: 'Krossen', dmg: 20, desc: 'Ett tungt slag med lång räckvidd.' },
    },
    {
      id: 'mortar', name: 'Mortar', rarity: 'common', types: ['eld'],
      color: '#e0574f', accent: '#4d1712', eye: '#ffd0a0', head: 'horn', extra: 'cannon',
      scale: 1, hp: 100, speed: 230, punch: 8,
      special: { type: 'lob', name: 'Granat', dmg: 28, desc: 'Kastar en granat i en båge som exploderar.' },
    },
    {
      id: 'volt', name: 'Volt', rarity: 'rare', types: ['elektrisk'],
      color: '#4d6bff', accent: '#16215a', eye: '#ffffff', head: 'round', extra: 'antenna',
      scale: 1, hp: 95, speed: 245, punch: 8,
      special: { type: 'beam', name: 'Blixtstråle', dmg: 20, desc: 'Ögonblicklig stråle långt fram. Hoppa högt!' },
    },
    {
      id: 'aegis', name: 'Aegis', rarity: 'rare', types: ['stål'],
      color: '#e8eef8', accent: '#1d6a63', eye: '#5fd6c0', head: 'dome', extra: 'shield',
      scale: 1, hp: 100, speed: 215, punch: 8,
      special: { type: 'barrier', name: 'Energisköld', heal: 6, desc: 'Ogenomtränglig i 1,1 sekunder och lagar 6 HP.' },
    },
    {
      id: 'nova', name: 'Nova', rarity: 'epic', types: ['flygande', 'psykisk'],
      color: '#ff5fa2', accent: '#5a1236', eye: '#ffffff', head: 'horn', extra: 'jet',
      scale: 1, hp: 100, speed: 245, punch: 8,
      special: { type: 'orbital', name: 'Stjärnfall', dmg: 24, desc: 'Tre ljuspelare slår ner. Flytta dig i tid!' },
    },
    {
      id: 'omega', name: 'Omega', rarity: 'legendary', types: ['elektrisk', 'mörk'],
      color: '#262a36', accent: '#ffd93d', eye: '#ff3030', head: 'crown', extra: 'cape',
      scale: 1.15, hp: 110, speed: 250, punch: 9,
      special: { type: 'overdrive', name: 'Överladdning', desc: 'Snabbare, starkare slag och snabbare attacker i 5 sekunder.' },
    },
    {
      id: 'spike', name: 'Spike', rarity: 'common', types: ['stål'],
      color: '#2fc4b2', accent: '#0d4a43', eye: '#ffffff', head: 'box', extra: 'spikes',
      scale: 1, hp: 100, speed: 230, punch: 7,
      special: { type: 'spread', name: 'Hagelbössa', dmg: 8, desc: 'Tre skott i solfjäder.' },
    },
    {
      id: 'vamp', name: 'Vamp', rarity: 'rare', types: ['mörk', 'gift'],
      color: '#8a1c3b', accent: '#2e0713', eye: '#ff4d6d', head: 'hood', extra: 'cape',
      scale: 1, hp: 100, speed: 235, punch: 8,
      special: { type: 'drain', name: 'Blodsug', dmg: 16, heal: 12, desc: 'Slag som lagar dig med 12 HP.' },
    },
    {
      id: 'prisma', name: 'Prisma', rarity: 'rare', types: ['is', 'fe'],
      color: '#9ff2d0', accent: '#1f5c48', eye: '#ffffff', head: 'round', extra: 'fins',
      scale: 1, hp: 115, speed: 225, punch: 9,
      special: { type: 'reflect', name: 'Spegelsköld', desc: 'Skickar tillbaka skott i 2 sekunder.' },
    },
    {
      id: 'frost', name: 'Frost', rarity: 'epic', types: ['is'],
      color: '#bfe9ff', accent: '#1c4f78', eye: '#2a6fb0', head: 'cyclops', extra: 'spikes',
      scale: 1, hp: 105, speed: 245, punch: 9,
      special: { type: 'freeze', name: 'Frysskott', dmg: 12, desc: 'Fryser motståndaren i 1,1 sekunder.' },
    },
    {
      id: 'falk', name: 'Falk', rarity: 'epic', types: ['flygande'],
      color: '#6b8e23', accent: '#2a3610', eye: '#ff3030', head: 'dome', extra: 'cannon',
      scale: 1, hp: 105, speed: 240, punch: 9,
      special: { type: 'snipe', name: 'Prickskott', dmg: 46, desc: 'Siktar med laser, sedan träffar den hårt.' },
    },
    {
      id: 'zenith', name: 'Zenith', rarity: 'legendary', types: ['flygande', 'fe'],
      color: '#f5f5ff', accent: '#7a3cff', eye: '#ffd93d', head: 'crown', extra: 'jet',
      scale: 1.05, hp: 100, speed: 250, punch: 8,
      special: { type: 'flurry', name: 'Slagstorm', dmg: 7, desc: 'Fyra snabba slag i följd, det sista hårdast.' },
    },
    // Bossar: går aldrig att få av en låda eller möta i en vanlig match. Går att utmana via
    // egna knappar, oavsett nivå, om och om igen. difficulty styr hur bra AI:n spelar och hur
    // mycket den stridstillfälliga boostern maxar ut (se skillForBoss/enrageFor i game.js).
    // Vinner du läggs roboten till i samlingen med helt vanliga grundvärden, utan boost.
    {
      id: 'flicker', name: 'Flicker', rarity: 'boss', boss: true, difficulty: 'easy', types: ['elektrisk'],
      color: '#fff9a6', accent: '#8a7a1f', eye: '#ffffff', head: 'round', extra: 'antenna',
      scale: 0.95, hp: 100, speed: 265, punch: 8,
      special: { type: 'drain', name: 'Själadränering', dmg: 14, heal: 10, desc: 'Slag som lagar den med 10 HP.' },
    },
    {
      id: 'specter', name: 'Specter', rarity: 'boss', boss: true, difficulty: 'easy', types: ['spöke'],
      color: '#d8e4ea', accent: '#3a4a52', eye: '#7fffd4', head: 'hood', extra: 'none',
      scale: 1, hp: 110, speed: 270, punch: 9,
      special: { type: 'teleport', name: 'Skuggsprång', dmg: 30, desc: 'Teleporterar bakom dig och slår till hårt.' },
    },
    {
      id: 'nemesis', name: 'Nemesis', rarity: 'boss', boss: true, difficulty: 'medium', types: ['mörk', 'strid'],
      color: '#161a26', accent: '#ff1744', eye: '#ff1744', head: 'crown', extra: 'cape',
      scale: 1.15, hp: 130, speed: 225, punch: 10,
      special: { type: 'annihilate', name: 'Utplåning', dmg: 32, desc: 'Ett förödande slag med enorm knockback.' },
    },
    {
      id: 'warden', name: 'Warden', rarity: 'boss', boss: true, difficulty: 'medium', types: ['vatten', 'stål'],
      color: '#3ecfcf', accent: '#0f4a4a', eye: '#aef7f7', head: 'dome', extra: 'shield',
      scale: 1.05, hp: 125, speed: 215, punch: 10,
      special: { type: 'barrier', name: 'Vaktsköld', heal: 10, desc: 'Ogenomtränglig en kort stund och lagar 10 HP.' },
    },
    {
      id: 'colossus', name: 'Colossus', rarity: 'boss', boss: true, difficulty: 'hard', types: ['sten', 'mark'],
      color: '#2e2a3a', accent: '#6a5acd', eye: '#b388ff', head: 'dome', extra: 'shoulders',
      scale: 1.3, hp: 155, speed: 155, punch: 12,
      special: { type: 'shockwave', name: 'Markskalv', dmg: 28, desc: 'Stötvågor längs marken, åt båda hållen.' },
    },
    {
      id: 'behemoth', name: 'Behemoth', rarity: 'boss', boss: true, difficulty: 'hard', types: ['mark', 'eld'],
      color: '#3a2a1f', accent: '#ff7a1f', eye: '#ffb347', head: 'horn', extra: 'cannon',
      scale: 1.35, hp: 170, speed: 140, punch: 13,
      special: { type: 'orbital', name: 'Himlafall', dmg: 26, desc: 'Tre förödande ljuspelare slår ner.' },
    },
    // Jokern: en helt vanlig samlarrobot (går att få av en låda, möta i vanliga matcher — INTE
    // en boss), men kan dyka upp oavsett vilken sällsynthet lådan rullade. Heter "???" tills
    // man själv döper den, se nameWildcard().
    {
      id: 'wildcard', name: '???', rarity: 'wildcard', types: WILDCARD_SPECIALS[0].types,
      color: '#dfe6ff', accent: '#9b59b6', eye: '#ffd93d', head: 'round', extra: 'question',
      scale: 1, hp: 100, speed: 235, punch: 8,
      special: WILDCARD_SPECIALS[0], // förval tills man döpt den, se wildcardSpecialFor()
    },
    // Mimik (mytisk, se MIMIK_CHANCE): härmar motståndarens specialattack i varje match (mimic,
    // se startMatch i game.js) — en ny kraft varje gång. Skimrar i alla färger.
    {
      id: 'mimik', name: 'Mimik', rarity: 'mythic', types: ['normal'], mimic: true, shimmer: true,
      color: '#cfd6e6', accent: '#7a5aff', eye: '#3ee8ff', head: 'dome', extra: 'antenna',
      scale: 1.05, hp: 115, speed: 240, punch: 9,
      special: { type: 'projectile', name: 'Härma', dmg: 20, desc: 'Härmar motståndarens specialattack — varje match en ny kraft!' },
    },
    // Stridsvagnsrobotarna: leksaksstridsvagnar som blivit pansrade mechas — larvband i
    // stället för ben och ett kanontorn över axeln (parts i render3d.js).
    {
      id: 'larv', name: 'Larv', rarity: 'super', types: ['stål'],
      color: '#6f7d4a', accent: '#2c3318', eye: '#ffe14d', head: 'box', extra: 'none',
      scale: 1.05, hp: 150, speed: 230, punch: 12, parts: { legs: 'tracks', turret: true },
      trait: 'Trogen och envis — kör vidare genom allt.', weak: 'Svänger långsamt. Kommer man bakom honom hinner han inte vända.',
      special: { type: 'tankshell', name: 'Pansarbrytaren', dmg: 30, desc: 'Ett tungt skott som slänger iväg motståndaren. Rekylen knuffar Larv bakåt.' },
    },
    {
      id: 'haubis', name: 'Haubis', rarity: 'super', types: ['sten', 'stål'],
      color: '#9a8a62', accent: '#3a3020', eye: '#ffffff', head: 'cyclops', extra: 'antenna',
      scale: 1.1, hp: 152, speed: 225, punch: 12, parts: { legs: 'tracks', turret: true },
      trait: 'Tystlåten planerare som siktar länge innan han skjuter.', weak: 'Granaterna flyger högt — står man nära slår de ner bakom en.',
      special: { type: 'wormhole', name: 'Maskhålsgranat', dmg: 34, desc: 'En superpansarbrytande granat åker genom ett maskhål och kommer ut rakt ovanför motståndaren. Flytta dig!' },
    },
    {
      id: 'bandis', name: 'Bandis', rarity: 'super', types: ['mark', 'stål'],
      color: '#5b6b7a', accent: '#1d252e', eye: '#7fe8ff', head: 'horn', extra: 'shoulders',
      scale: 1.15, hp: 158, speed: 230, punch: 12, parts: { legs: 'tracks', turret: true },
      trait: 'Skrytig men modig, älskar att dundra fram.', weak: 'Blir yr av att hoppa — larvbanden är gjorda för marken.',
      special: { type: 'treadcharge', name: 'Bandrusning', dmg: 30, desc: 'Dundrar fram på larvbanden och avslutar med stötvågor åt båda hållen.' },
    },
    {
      id: 'salva', name: 'Salva', rarity: 'super', types: ['eld', 'stål'],
      color: '#8a3a2a', accent: '#2a0e08', eye: '#ffd28a', head: 'box', extra: 'none',
      scale: 1.05, hp: 148, speed: 245, punch: 12, parts: { legs: 'tracks', turret: true },
      trait: 'Otålig och het, skjuter först och tänker sen.', weak: 'Måste ladda om efter salvan.',
      special: { type: 'flak', name: 'Luftvärnseld', dmg: 7, desc: 'Två salvor med fem skott i en solfjäder uppåt — den som hoppar träffas.' },
    },
    {
      id: 'jarnorn', name: 'Järnörn', rarity: 'super', types: ['flygande', 'stål'],
      color: '#4a6a8a', accent: '#14202c', eye: '#ffffff', head: 'crown', extra: 'none',
      scale: 1.1, hp: 150, speed: 270, punch: 13, parts: { turret: true },
      trait: 'Stolt och skarpsynt, ser allt från ovan.', weak: 'Behöver stå still och sikta — då är hon lätt att träffa.',
      special: { type: 'phantoms', name: 'Skuggkloner', dmg: 16, desc: 'Tre fantomkopior dyker upp runt motståndaren och skjuter från olika håll.' },
    },
    {
      id: 'askpansar', name: 'Åskpansar', rarity: 'super', types: ['elektrisk', 'stål'],
      color: '#2e4a7a', accent: '#0e1630', eye: '#9ff6ff', head: 'horn', extra: 'none',
      scale: 1.2, hp: 162, speed: 245, punch: 13, parts: { legs: 'tracks', turret: true },
      trait: 'Lugn ledare som laddar upp i tysthet.', weak: 'Strålen går bara rakt fram — den som hoppar högt kommer undan.',
      special: { type: 'chrono', name: 'Tidsstopp', dmg: 10, desc: 'Tiden står still för motståndaren i nästan två sekunder — passa på att slå!' },
    },
    // Nya robotar (november 2026).
    {
      id: 'bulla', name: 'Bulla', rarity: 'common', types: ['normal'],
      color: '#e8b27a', accent: '#6a3d17', eye: '#ffffff', head: 'round', extra: 'none',
      scale: 0.95, hp: 105, speed: 220, punch: 7,
      special: { type: 'flurry', name: 'Kanelsnurr', dmg: 7, desc: 'Fyra snabba slag i följd, det sista hårdast.' },
    },
    {
      id: 'snorre', name: 'Snorre', rarity: 'common', types: ['is'],
      color: '#bfe8ff', accent: '#2a5a7a', eye: '#1b2a3a', head: 'box', extra: 'antenna',
      scale: 1, hp: 95, speed: 225, punch: 7,
      special: { type: 'freeze', name: 'Snöboll', dmg: 12, desc: 'Fryser motståndaren i 1,1 sekunder.' },
    },
    {
      id: 'myrsyra', name: 'Myrsyra', rarity: 'common', types: ['kryp', 'gift'],
      color: '#a3462e', accent: '#3a140a', eye: '#ffe14d', head: 'horn', extra: 'spikes',
      scale: 0.9, hp: 90, speed: 250, punch: 7,
      special: { type: 'spread', name: 'Syrastänk', dmg: 8, desc: 'Tre droppar syra i solfjäder.' },
    },
    {
      id: 'ankra', name: 'Ankra', rarity: 'rare', types: ['vatten', 'stål'],
      color: '#2f6f8f', accent: '#0d2633', eye: '#ffd28a', head: 'cyclops', extra: 'shoulders',
      scale: 1.1, hp: 110, speed: 190, punch: 8,
      special: { type: 'grapple', name: 'Ankarkast', dmg: 18, desc: 'Ett ankare som drar in motståndaren och slår till.' },
    },
    {
      id: 'kvist', name: 'Kvist', rarity: 'rare', types: ['gräs'],
      color: '#5aa040', accent: '#2c1c0c', eye: '#e8ff7a', head: 'hood', extra: 'fins',
      scale: 1, hp: 100, speed: 230, punch: 7,
      special: { type: 'roots', name: 'Slingerrot', dmg: 16, desc: 'Rötter rusar fram längs motståndarens fil och håller fast den. Kliv ur filen i djupled!' },
    },
    {
      id: 'spegla', name: 'Spegla', rarity: 'epic', types: ['psykisk', 'fe'],
      color: '#e0e6ff', accent: '#6b4fd8', eye: '#ff7ad8', head: 'dome', extra: 'shield',
      scale: 1, hp: 100, speed: 240, punch: 9,
      special: { type: 'reflect', name: 'Spegelvägg', desc: 'Skickar tillbaka skott i 2 sekunder.' },
    },
    {
      id: 'skorpa', name: 'Skorpa', rarity: 'epic', types: ['mark', 'gift'],
      color: '#c9a04a', accent: '#3d2a0c', eye: '#ff3b3b', head: 'horn', extra: 'cannon',
      scale: 1.05, hp: 100, speed: 245, punch: 9,
      special: { type: 'mine', name: 'Sandfälla', dmg: 26, desc: 'Gräver ner en fälla som smäller när motståndaren kommer nära.' },
    },
    {
      id: 'solvarg', name: 'Solvarg', rarity: 'legendary', types: ['eld', 'strid'],
      color: '#ff9a2e', accent: '#5a1d00', eye: '#fff6a0', head: 'crown', extra: 'cape',
      scale: 1.1, hp: 110, speed: 255, punch: 10,
      special: { type: 'wolves', name: 'Solflocken', dmg: 13, desc: 'Tre eldvargar jagar motståndaren genom hela banan och smäller när de når fram. Spring och hoppa!' },
    },
    {
      id: 'boomer', name: 'Boomer', rarity: 'common', types: ['flygande'],
      color: '#ffb347', accent: '#5a3200', eye: '#ffffff', head: 'round', extra: 'fins',
      scale: 1, hp: 100, speed: 225, punch: 7,
      special: { type: 'boomerang', name: 'Bumerang', dmg: 13, desc: 'En skiva som svänger tillbaka på vägen ut.' },
    },
    {
      id: 'sapper', name: 'Sapper', rarity: 'common', types: ['mark'],
      color: '#7a8a5a', accent: '#2a3318', eye: '#ffd93d', head: 'cyclops', extra: 'cannon',
      scale: 1, hp: 105, speed: 210, punch: 7,
      special: { type: 'mine', name: 'Mina', dmg: 20, desc: 'Lägger en mina som exploderar när motståndaren kommer nära.' },
    },
    {
      id: 'anchor', name: 'Anchor', rarity: 'rare', types: ['vatten', 'stål'],
      color: '#4a6fa5', accent: '#12233d', eye: '#a0e0ff', head: 'horn', extra: 'shoulders',
      scale: 1.1, hp: 110, speed: 195, punch: 9,
      special: { type: 'grapple', name: 'Krok', dmg: 18, desc: 'En krok som drar in motståndaren och slår till.' },
    },
    {
      id: 'miasma', name: 'Miasma', rarity: 'rare', types: ['gift'],
      color: '#7fd94a', accent: '#1f3a10', eye: '#c8ff6b', head: 'hood', extra: 'none',
      scale: 1, hp: 100, speed: 240, punch: 8,
      special: { type: 'poison', name: 'Giftmoln', dmg: 12, desc: 'Släpper ett moln som skadar över tid.' },
    },
    {
      id: 'riposte', name: 'Riposte', rarity: 'epic', types: ['strid'],
      color: '#e0c4ff', accent: '#3a1f5c', eye: '#ff5fd2', head: 'dome', extra: 'cape',
      scale: 1, hp: 88, speed: 235, punch: 8,
      special: { type: 'counter', name: 'Kontring', dmg: 21, desc: 'Blir osårbar en kort stund och slår tillbaka om du är nära.' },
    },
    {
      id: 'comet', name: 'Comet', rarity: 'legendary', types: ['eld', 'flygande'],
      color: '#ff7a3d', accent: '#5c1f0a', eye: '#ffffff', head: 'crown', extra: 'jet',
      scale: 1.1, hp: 112, speed: 245, punch: 9,
      special: { type: 'meteorslam', name: 'Meteorsmäll', dmg: 30, desc: 'Slår ner en jättesmäll där motståndaren står.' },
    },
    // Gudomliga: den sällsyntaste nivån man kan få av en låda (1 %), över legendariska.
    // ---- Fler robotar: tre vanliga, tre sällsynta, tre episka och två legendariska ----
    {
      id: 'pip', name: 'Pip', rarity: 'common', types: ['normal'],
      color: '#ffcf5a', accent: '#8a5a12', eye: '#3a2a00', head: 'round', extra: 'antenna',
      scale: 0.9, hp: 90, speed: 260, punch: 7,
      special: { type: 'projectile', name: 'Pipskott', dmg: 16, desc: 'Ett litet men snabbt skott rakt fram.' },
    },
    {
      id: 'grus', name: 'Grus', rarity: 'common', types: ['sten'],
      color: '#9c8f80', accent: '#4a4038', eye: '#ffd93d', head: 'box', extra: 'shoulders',
      scale: 1.1, hp: 115, speed: 190, punch: 8,
      special: { type: 'shockwave', name: 'Grusvåg', dmg: 16, desc: 'Stötvågor av grus längs marken. Hoppa över dem!' },
    },
    {
      id: 'glod', name: 'Glöd', rarity: 'common', types: ['eld'],
      color: '#d9481c', accent: '#5a1a08', eye: '#ffe066', head: 'cyclops', extra: 'jet',
      scale: 1, hp: 95, speed: 240, punch: 7,
      special: { type: 'burst', name: 'Gnistregn', dmg: 6, desc: 'Tre snabba gnistor i rad.' },
    },
    {
      id: 'tornado', name: 'Tornado', rarity: 'rare', types: ['flygande', 'strid'],
      color: '#c8e6f0', accent: '#4a6a80', eye: '#1a3a5a', head: 'horn', extra: 'fins',
      scale: 1, hp: 100, speed: 275, punch: 8,
      special: { type: 'dash', name: 'Virvelstöt', dmg: 24, desc: 'Snurrar fram som en virvelvind och slår till.' },
    },
    {
      id: 'koral', name: 'Koral', rarity: 'rare', types: ['vatten', 'fe'],
      color: '#ff7f9f', accent: '#1f6f8a', eye: '#ffffff', head: 'dome', extra: 'spikes',
      scale: 1, hp: 110, speed: 215, punch: 8,
      special: { type: 'drain', name: 'Korallbett', dmg: 14, heal: 10, desc: 'Slag som lagar dig med 10 HP.' },
    },
    {
      id: 'gnista', name: 'Gnista', rarity: 'rare', types: ['elektrisk', 'kryp'],
      color: '#c6e03a', accent: '#3a4a10', eye: '#1a1a1a', head: 'box', extra: 'cannon',
      scale: 0.95, hp: 95, speed: 245, punch: 8,
      special: { type: 'mine', name: 'Elmina', dmg: 22, desc: 'Lägger en elektrisk mina som smäller när motståndaren kommer nära.' },
    },
    {
      id: 'fantom', name: 'Fantom', rarity: 'epic', types: ['spöke', 'psykisk'],
      color: '#e8e4ff', accent: '#5a4a9a', eye: '#7a5cff', head: 'hood', extra: 'cape',
      scale: 1, hp: 100, speed: 255, punch: 9,
      special: { type: 'beam', name: 'Själsstråle', dmg: 24, desc: 'En spöklik stråle långt fram. Hoppa högt!' },
    },
    {
      id: 'magma', name: 'Magma', rarity: 'epic', types: ['eld', 'sten'],
      color: '#3a2a26', accent: '#ff5a1a', eye: '#ffb347', head: 'horn', extra: 'shoulders',
      scale: 1.15, hp: 115, speed: 210, punch: 10,
      special: { type: 'meteorslam', name: 'Magmasmäll', dmg: 26, desc: 'Slår ner en smäll av glödande lava där motståndaren står.' },
    },
    {
      id: 'viper', name: 'Viper', rarity: 'epic', types: ['gift', 'kryp'],
      color: '#2fae5a', accent: '#0f3a1a', eye: '#ffe066', head: 'cyclops', extra: 'fins',
      scale: 0.95, hp: 95, speed: 270, punch: 9,
      special: { type: 'flurry', name: 'Ormbett', dmg: 7, desc: 'Fyra blixtsnabba bett i följd, det sista hårdast.' },
    },
    {
      id: 'aurora', name: 'Aurora', rarity: 'legendary', types: ['is', 'fe'],
      color: '#9ff0e0', accent: '#5a3aa8', eye: '#ffffff', head: 'crown', extra: 'shield',
      scale: 1.1, hp: 108, speed: 245, punch: 9,
      special: { type: 'orbital', name: 'Norrsken', dmg: 26, desc: 'Tre pelare av norrsken slår ner. Flytta dig i tid!' },
    },
    {
      id: 'ragnar', name: 'Ragnar', rarity: 'legendary', types: ['strid', 'stål'],
      color: '#8a6a4a', accent: '#c0c8d0', eye: '#ff3b1f', head: 'horn', extra: 'cape',
      scale: 1.15, hp: 118, speed: 235, punch: 10,
      special: { type: 'annihilate', name: 'Vikingaslag', dmg: 30, desc: 'Ett förödande yxslag med enorm knockback.' },
    },
    // ---------- Drakarna ----------
    {
      id: 'tiamat', name: 'Tiamat', rarity: 'divine', types: ['drake', 'eld'],
      color: '#b0201a', accent: '#3ee8ff', eye: '#ffd93d', head: 'crown', extra: 'spikes',
      scale: 1.3, hp: 138, speed: 250, punch: 11, parts: { wings: true, tail: true, body: 'wide' },
      passive: { type: 'dragonscale', name: 'Drakfjäll', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' },
      special: { type: 'firebreath', name: 'Drakandning', dmg: 7, desc: 'Sprutar en eldkägla framåt i en och en halv sekund — allt i den bränns om och om igen. Kliv åt sidan!' },
    },
    {
      id: 'odla', name: 'Ödla', rarity: 'common', types: ['drake'],
      color: '#5fbf5a', accent: '#1f4a1c', eye: '#ffd93d', head: 'horn', extra: 'spikes',
      scale: 0.95, hp: 98, speed: 230, punch: 8, parts: { tail: true },
      special: { type: 'projectile', name: 'Drakgnista', dmg: 20, desc: 'Spottar ett drakklot rakt fram.' },
    },
    {
      id: 'glodvinge', name: 'Glödvinge', rarity: 'rare', types: ['drake', 'eld'],
      color: '#ff7a2a', accent: '#5a1a08', eye: '#fff36b', head: 'horn', extra: 'fins',
      scale: 1.05, hp: 100, speed: 235, punch: 8, parts: { wings: true, tail: true },
      special: { type: 'spread', name: 'Eldandedräkt', dmg: 9, desc: 'Andas tre eldklot i solfjäder.' },
    },
    {
      id: 'stormdrake', name: 'Stormdrake', rarity: 'epic', types: ['drake', 'flygande'],
      color: '#4a8cff', accent: '#e8f4ff', eye: '#ffffff', head: 'horn', extra: 'jet',
      scale: 1.1, hp: 104, speed: 265, punch: 9, parts: { wings: true, tail: true, body: 'thin' },
      special: { type: 'dash', name: 'Dykattack', dmg: 28, desc: 'Dyker fram genom luften och slår till.' },
    },
    {
      id: 'nattdrake', name: 'Nattdraken', rarity: 'legendary', types: ['drake', 'mörk'],
      color: '#2a1f4a', accent: '#b07bff', eye: '#ff3b6b', head: 'crown', extra: 'spikes',
      scale: 1.25, hp: 116, speed: 240, punch: 10, parts: { wings: true, tail: true, body: 'wide' },
      special: { type: 'meteorslam', name: 'Drakstörtning', dmg: 31, desc: 'Störtar ner från himlen där motståndaren står.' },
    },
    {
      id: 'seraph', name: 'Seraph', rarity: 'divine', types: ['fe', 'flygande'],
      color: '#fffbe8', accent: '#3ee8ff', eye: '#ffd93d', head: 'crown', extra: 'jet',
      scale: 1.15, hp: 130, speed: 265, punch: 10,
      passive: { type: 'doublejump', name: 'Änglavingar', desc: 'Kan hoppa en gång till mitt i luften.' },
      special: { type: 'halo', name: 'Gloria', dmg: 24, heal: 15, desc: 'En ljusring sprider sig längs golvet åt alla håll och läker Seraph med 15 HP. Hoppa över den!' },
    },
    {
      id: 'atlas', name: 'Atlas', rarity: 'divine', types: ['stål', 'strid'],
      color: '#3a4256', accent: '#3ee8ff', eye: '#ffffff', head: 'horn', extra: 'shoulders',
      scale: 1.25, hp: 145, speed: 228, punch: 12,
      passive: { type: 'steadfast', name: 'Orubblig', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'quake', name: 'Jordbävning', dmg: 13, desc: 'Tre skalv över hela banan. Står du på marken när det smäller tar du skada — hoppa i rätt ögonblick!' },
    },
    {
      id: 'eclipse', name: 'Eclipse', rarity: 'divine', types: ['mörk', 'psykisk'],
      color: '#120d24', accent: '#3ee8ff', eye: '#ff5fd2', head: 'hood', extra: 'cape',
      scale: 1.1, hp: 125, speed: 272, punch: 10,
      passive: { type: 'shadow', name: 'Skuggform', desc: 'Var åttonde sekund glider nästa träff rakt igenom den.' },
      special: { type: 'blackhole', name: 'Svart hål', dmg: 6, blast: 22, desc: 'Ett svart hål suger in motståndaren och skadar hela tiden, och imploderar sedan. Spring därifrån!' },
    },
    {
      id: 'kronos', name: 'Kronos', rarity: 'divine', types: ['psykisk', 'stål'],
      color: '#c9a85a', accent: '#3ee8ff', eye: '#ffffff', head: 'dome', extra: 'cape',
      scale: 1.15, hp: 128, speed: 252, punch: 10,
      passive: { type: 'rewind', name: 'Återspolning', desc: 'En gång per match, när HP blir lågt (eller en träff skulle slå ut den), spolas tiden tillbaka och HP blir som för fyra sekunder sedan.' },
      special: { type: 'timestop', name: 'Tidsstopp', dmg: 8, desc: 'Ett jättelikt urverk under motståndaren: där inne går tiden i en tredjedels fart och varje tick gör ont. Ta dig ut ur cirkeln!' },
    },
    {
      id: 'solaris', name: 'Solaris', rarity: 'divine', types: ['eld', 'fe'],
      color: '#ff8a2a', accent: '#3ee8ff', eye: '#fff3b0', head: 'round', extra: 'jet',
      scale: 1.1, hp: 122, speed: 277, punch: 11,
      passive: { type: 'solar', name: 'Solkraft', desc: 'Energin laddas dubbelt så snabbt.' },
      special: { type: 'meteor', name: 'Meteorregn', dmg: 9, desc: 'Sju meteorer faller en i taget där motståndaren står. En röd ring visar var de slår ner — fortsätt röra på dig!' },
    },
    {
      id: 'leviatan', name: 'Leviatan', rarity: 'divine', types: ['vatten', 'mörk'],
      color: '#1f6fb2', accent: '#3ee8ff', eye: '#7ff9ff', head: 'horn', extra: 'fins',
      scale: 1.25, hp: 140, speed: 238, punch: 11,
      passive: { type: 'tidal', name: 'Havets kraft', desc: 'Läker 1,5 HP varje sekund under hela matchen.' },
      special: { type: 'tide', name: 'Tidvatten', dmg: 17, desc: 'Två vattenväggar sköljer över hela banan med bara en lucka var. Gå in i luckan i djupled — hoppa över går inte!' },
    },
    {
      id: 'fenrir', name: 'Fenrir', rarity: 'divine', types: ['mörk', 'is'],
      color: '#2b3550', accent: '#3ee8ff', eye: '#9fe8ff', head: 'horn', extra: 'spikes',
      scale: 1.2, hp: 135, speed: 270, punch: 11,
      special: { type: 'wolves', name: 'Vargflock', dmg: 12, desc: 'Tre spökvargar jagar motståndaren genom hela banan och smäller när de når fram. Spring och hoppa!' },
      passive: { type: 'bloodrage', name: 'Vargblod', desc: 'Under halva HP slår Fenrir 50 % hårdare och springer 20 % fortare.' },
    },
    {
      id: 'gaia', name: 'Gaia', rarity: 'divine', types: ['gräs', 'mark'],
      color: '#4f8a3a', accent: '#3ee8ff', eye: '#ffe066', head: 'dome', extra: 'none',
      scale: 1.15, hp: 140, speed: 235, punch: 10,
      special: { type: 'roots', name: 'Rotfäste', dmg: 16, desc: 'Rötter rusar fram längs motståndarens fil och håller fast den. Kliv ur filen i djupled!' },
      passive: { type: 'rooted', name: 'Rotad', desc: 'Står Gaia still en sekund slår hon rot och tar 40 % mindre skada.' },
    },
    {
      id: 'bastion', name: 'Bastion', rarity: 'super', types: ['stål', 'eld'],
      color: '#7a6a3a', accent: '#3ee8ff', eye: '#ffd93d', head: 'crown', extra: 'shoulders',
      scale: 1.3, hp: 180, speed: 250, punch: 15, parts: { legs: 'tracks', turret: true },
      trait: 'Lagets orubbliga beskyddare. Står alltid längst fram.', weak: 'Tung och långsam. Snabba robotar kan springa runt honom.',
      special: { type: 'sizeshift', name: 'Formskifte', dmg: 26, desc: 'Byter form varje gång: Jätteform (stor och stark), Miniform (pytteliten och snabb — skott flyger över), Klon (en liten kopia springer med och skjuter) och Evolutionsgranat.' },
      passive: { type: 'shapeshift', name: 'Livsgnista', desc: 'En gång per match vaknar Bastion till liv igen med 35 % liv.' },
    },
    {
      id: 'tordon', name: 'Tordön', rarity: 'divine', types: ['elektrisk', 'flygande'],
      color: '#2a3a8a', accent: '#3ee8ff', eye: '#fff36b', head: 'crown', extra: 'antenna',
      scale: 1.2, hp: 132, speed: 262, punch: 11,
      special: { type: 'orbital', name: 'Åskvigg', dmg: 25, desc: 'Tre blixtar slår ner från himlen. Flytta dig i tid!' },
      passive: { type: 'storm', name: 'Åskhud', desc: 'Den som slår Tordön med vanliga slag får en stöt: 35 % av skadan tillbaka och tappar 10 energi.' },
    },
    {
      id: 'valkyria', name: 'Valkyria', rarity: 'divine', types: ['strid', 'flygande'],
      color: '#d9dde6', accent: '#3ee8ff', eye: '#ffd93d', head: 'crown', extra: 'cape',
      scale: 1.15, hp: 128, speed: 275, punch: 11,
      special: { type: 'tether', name: 'Gudakedja', dmg: 7, desc: 'En gyllene kedja binder motståndaren i tre sekunder. Är den för långt bort dras den in och tar skada — gå nära!' },
      passive: { type: 'execute', name: 'Själsfångst', desc: 'Mot en motståndare under 30 % HP gör Valkyria 50 % mer skada.' },
    },
    // ---------- Hemliga robotar ----------
    // Finns aldrig i lådor, hos Handlaren, i albumet eller som motståndare (secret). Man låser
    // upp dem genom att göra något speciellt, se SECRETS och unlockSecrets().
    {
      id: 'skuggis', name: 'Skuggis', rarity: 'secret', secret: true, types: ['mörk', 'spöke'],
      color: '#1c1a2e', accent: '#6b4bd6', eye: '#c9a7ff', head: 'hood', extra: 'cape',
      scale: 0.95, hp: 105, speed: 300, punch: 7,
      special: { type: 'teleport', name: 'Skuggsteg', dmg: 24, desc: 'Försvinner och dyker upp bakom motståndaren med ett hugg.' },
    },
    {
      id: 'fenix', name: 'Fenix', rarity: 'secret', secret: true, types: ['eld', 'flygande'],
      color: '#ff7a1a', accent: '#ffd93d', eye: '#fff6c8', head: 'crown', extra: 'jet',
      scale: 1.05, hp: 115, speed: 270, punch: 9,
      special: { type: 'firebreath', name: 'Fenixeld', dmg: 6, desc: 'Sprutar het eld rakt fram en lång stund.' },
    },
    {
      id: 'hoppsan', name: 'Hoppsan', rarity: 'secret', secret: true, types: ['normal', 'flygande'],
      color: '#7ee2a8', accent: '#2f6b4a', eye: '#ffffff', head: 'round', extra: 'antenna',
      scale: 0.9, hp: 110, speed: 280, punch: 8, jumpMul: 1.45,
      special: { type: 'meteorslam', name: 'Studsbomben', dmg: 28, desc: 'Skjuter upp i luften och landar som en meteor.' },
    },
    {
      id: 'glitch', name: 'Glitch', rarity: 'secret', secret: true, types: ['psykisk', 'elektrisk'],
      color: '#26e0ff', accent: '#ff2bd6', eye: '#ffffff', head: 'box', extra: 'antenna',
      scale: 1, hp: 112, speed: 265, punch: 9,
      special: { type: 'copycat', name: 'Felkod', dmg: 22, desc: 'Laddar ner motståndarens specialattack och använder den.' },
    },
    {
      id: 'karnvakt', name: 'Kärnväktaren', rarity: 'divine', secret: true, types: ['sten', 'fe'],
      color: '#f4e7c3', accent: '#3ee8ff', eye: '#ffb347', head: 'crown', extra: 'shield',
      scale: 1.2, hp: 140, speed: 250, punch: 11,
      special: { type: 'halo', name: 'Kärnljus', dmg: 22, desc: 'En ring av ljus från Kraftkärnan som skadar motståndare och lagar dig själv.' },
      passive: { type: 'coreshield', name: 'Kärnsköld', desc: 'Var åttonde sekund laddas en sköld som tar bort all skada från nästa träff.' },
    },
    // Monstervärlden: en helt egen sorts motståndare, skild från robotarna — går aldrig att få
    // av en låda eller möta i en vanlig match (precis som bossar), men går heller aldrig in i
    // samlingen om man vinner. Vinner man får man ALLTID ett bestämt utrustningsföremål (drop
    // nedan) — alltså vet man i förväg exakt vad man får, ingen slump där. Dessutom finns
    // alltid en chans (SUPER_PIECE_CHANCE) att ÄVEN hitta en del av ett supervapen, oavsett
    // vilket monster man besegrar — se EQUIPMENT/SUPER_WEAPONS längre ner. Utmanas från en egen
    // meny, se Monstervärlden i game.js.
    {
      id: 'gnasher', name: 'Gnasher', rarity: 'monster', monster: true, types: ['gift', 'kryp'], drop: 'servoarms',
      color: '#6b8e3a', accent: '#2a3a12', eye: '#ff3030', head: 'cyclops', extra: 'spikes',
      scale: 1.1, hp: 120, speed: 200, punch: 9,
      special: { type: 'poison', name: 'Giftbett', dmg: 14, desc: 'Släpper ett moln som skadar över tid.' },
    },
    {
      id: 'skuggvarg', name: 'Skuggvarg', rarity: 'monster', monster: true, types: ['mörk'], drop: 'turbofeet',
      color: '#2a2436', accent: '#120f1a', eye: '#b388ff', head: 'horn', extra: 'none',
      scale: 1.05, hp: 110, speed: 260, punch: 10,
      special: { type: 'flurry', name: 'Rivklor', dmg: 8, desc: 'Fyra snabba rivningar i följd, den sista hårdast.' },
    },
    {
      id: 'stenkoloss', name: 'Stenkoloss', rarity: 'monster', monster: true, types: ['sten', 'mark'], drop: 'steelshield',
      color: '#8a7a68', accent: '#3a3228', eye: '#ffb347', head: 'dome', extra: 'shoulders',
      scale: 1.3, hp: 160, speed: 130, punch: 12,
      special: { type: 'smash', name: 'Stenknytnäve', dmg: 24, desc: 'Ett tungt slag med lång räckvidd.' },
    },
    {
      id: 'frostspindel', name: 'Frostspindel', rarity: 'monster', monster: true, types: ['is', 'kryp'], drop: 'fangblade',
      color: '#aee8ff', accent: '#2a5a6a', eye: '#ffffff', head: 'cyclops', extra: 'spikes',
      scale: 0.95, hp: 100, speed: 230, punch: 8,
      special: { type: 'freeze', name: 'Frostbett', dmg: 12, desc: 'Fryser motståndaren i 1,1 sekunder.' },
    },
    {
      id: 'sumpdrake', name: 'Sumpdrake', rarity: 'monster', monster: true, types: ['drake', 'gift'], drop: 'drakfjallet',
      color: '#4a7a5a', accent: '#1a3a28', eye: '#c8ff6b', head: 'horn', extra: 'fins',
      scale: 1.15, hp: 130, speed: 190, punch: 9,
      special: { type: 'poison', name: 'Giftmoln', dmg: 12, desc: 'Släpper ett moln som skadar över tid.' },
    },
    {
      id: 'nattuggla', name: 'Nattuggla', rarity: 'monster', monster: true, types: ['mörk', 'flygande'], drop: 'uggleogat',
      color: '#3a3450', accent: '#15121f', eye: '#ffd93d', head: 'round', extra: 'jet',
      scale: 0.9, hp: 95, speed: 270, punch: 7,
      special: { type: 'snipe', name: 'Nattprick', dmg: 40, desc: 'Siktar med laser, sedan träffar den hårt.' },
    },
    {
      id: 'lavagolem', name: 'Lavagolem', rarity: 'monster', monster: true, types: ['eld', 'sten'], drop: 'lavahjartat',
      color: '#c23a1f', accent: '#4a1206', eye: '#ffd93d', head: 'dome', extra: 'shoulders',
      scale: 1.25, hp: 145, speed: 120, punch: 11,
      special: { type: 'annihilate', name: 'Lavakross', dmg: 28, desc: 'Ett förödande slag med enorm knockback.' },
    },
    {
      id: 'stormfenix', name: 'Stormfenix', rarity: 'monster', monster: true, types: ['eld', 'flygande'], drop: 'lightrig',
      color: '#ff8a3d', accent: '#5a2a08', eye: '#fff36b', head: 'crown', extra: 'jet',
      scale: 1, hp: 105, speed: 250, punch: 8,
      special: { type: 'orbital', name: 'Eldregn', dmg: 20, desc: 'Tre eldpelare slår ner. Flytta dig i tid!' },
    },
    {
      id: 'kristallkrabba', name: 'Kristallkrabba', rarity: 'monster', monster: true, types: ['is', 'stål'], drop: 'platearmor',
      color: '#b8e0ff', accent: '#3a5a7a', eye: '#ffffff', head: 'dome', extra: 'shield',
      scale: 1.1, hp: 135, speed: 150, punch: 9,
      special: { type: 'counter', name: 'Kristallskal', dmg: 18, desc: 'Blir osårbar kort och slår tillbaka om motståndaren är nära.' },
    },
    {
      id: 'mygghärva', name: 'Mygghärva', rarity: 'monster', monster: true, types: ['kryp', 'gift'], drop: 'myggvingarna',
      color: '#8acc3a', accent: '#2a4a0a', eye: '#ff3030', head: 'cyclops', extra: 'fins',
      scale: 0.85, hp: 85, speed: 280, punch: 6,
      special: { type: 'spread', name: 'Svärmanfall', dmg: 7, desc: 'Tre skott i solfjäder.' },
    },
    {
      id: 'djupvakt', name: 'Djupvakt', rarity: 'monster', monster: true, types: ['vatten', 'spöke'], drop: 'djuphjalmen',
      color: '#2a5a7a', accent: '#0f2a3a', eye: '#7fffd4', head: 'hood', extra: 'fins',
      scale: 1.15, hp: 125, speed: 170, punch: 9,
      special: { type: 'grapple', name: 'Djupkrok', dmg: 16, desc: 'En krok som drar in motståndaren och slår till.' },
    },
    {
      id: 'taggormen', name: 'Taggormen', rarity: 'monster', monster: true, types: ['gift', 'mark'], drop: 'taggpansaret',
      color: '#7a3a8a', accent: '#2a0f3a', eye: '#c8ff6b', head: 'horn', extra: 'spikes',
      scale: 1.05, hp: 115, speed: 210, punch: 10,
      special: { type: 'meteorslam', name: 'Taggregn', dmg: 24, desc: 'Slår ner en jättesmäll där motståndaren står.' },
    },
    // ---- Rymdrobotarna ----
    // moon: true → finns bara på månen (Raketen på Nöjesfältet): månmonstren ger ibland en, och
    // Månedraken ger oftare. Aldrig i lådor, hos Handlaren eller som slumpad motståndare, och de
    // syns inte i garaget förrän man har dem.
    {
      id: 'astronauten', name: 'Astronauten', rarity: 'rare', moon: true, types: ['normal', 'flygande'],
      color: '#f4f4f4', accent: '#ff7a1a', eye: '#3ee8ff', head: 'dome', extra: 'jet',
      scale: 1, hp: 108, speed: 240, punch: 8,
      special: { type: 'projectile', name: 'Rymdlaser', dmg: 19, desc: 'Ett laserskott rakt fram.' },
    },
    {
      id: 'satelliten', name: 'Satelliten', rarity: 'epic', moon: true, types: ['elektrisk', 'stål'],
      color: '#9aa8c0', accent: '#3ea8ff', eye: '#ffe066', head: 'box', extra: 'antenna',
      scale: 1, hp: 114, speed: 225, punch: 9,
      special: { type: 'orbital', name: 'Satellitstråle', dmg: 24, desc: 'Tre strålar från rymden slår ner. Flytta dig i tid!' },
    },
    {
      id: 'kometen', name: 'Kometen', rarity: 'legendary', moon: true, types: ['eld', 'flygande'],
      color: '#3a5aff', accent: '#ffd93d', eye: '#ffffff', head: 'horn', extra: 'jet',
      scale: 1.1, hp: 124, speed: 275, punch: 10,
      special: { type: 'dash', name: 'Kometsvans', dmg: 29, desc: 'Rusar fram som en komet och slår till.' },
    },
    {
      id: 'mangudinnan', name: 'Månens gudinna', rarity: 'divine', moon: true, types: ['psykisk', 'fe'],
      color: '#dfe6ff', accent: '#b388ff', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.2, hp: 138, speed: 255, punch: 10,
      passive: { type: 'doublejump', name: 'Tyngdlös', desc: 'Kan hoppa en gång till mitt i luften.' },
      special: { type: 'meteor', name: 'Månregn', dmg: 9, desc: 'Sju månstenar faller där motståndaren står. En röd ring visar var — fortsätt röra på dig!' },
    },
    // ---- Månens monster ----
    // moonMonster: true (och monster: true) → bor på månen, inte i Monstervärlden.
    {
      id: 'meteorbagge', name: 'Meteorbagge', rarity: 'monster', monster: true, moonMonster: true, types: ['sten', 'eld'],
      color: '#6a4a3a', accent: '#ff7a1a', eye: '#ffe066', head: 'horn', extra: 'spikes',
      scale: 1.05, hp: 120, speed: 215, punch: 10,
      special: { type: 'lob', name: 'Meteorkast', dmg: 26, desc: 'Kastar en glödande sten i en båge.' },
    },
    {
      id: 'stjarnspindel', name: 'Stjärnspindel', rarity: 'monster', monster: true, moonMonster: true, types: ['kryp', 'psykisk'],
      color: '#2a2a5a', accent: '#ffe066', eye: '#ff5ad1', head: 'cyclops', extra: 'none',
      scale: 1, hp: 112, speed: 250, punch: 9,
      special: { type: 'freeze', name: 'Stjärnnät', dmg: 13, desc: 'Ett glittrande nät som fryser fast motståndaren.' },
    },
    {
      id: 'ufobot', name: 'Ufobot', rarity: 'monster', monster: true, moonMonster: true, types: ['flygande', 'elektrisk'],
      color: '#7fd94a', accent: '#c0c8d8', eye: '#ffffff', head: 'dome', extra: 'antenna',
      scale: 1, hp: 110, speed: 260, punch: 8,
      special: { type: 'beam', name: 'Dragstråle', dmg: 24, desc: 'En grön stråle långt fram. Hoppa högt!' },
    },
    {
      id: 'manedraken', name: 'Månedraken', rarity: 'monster', monster: true, moonMonster: true, moonBoss: true, types: ['drake', 'psykisk'],
      color: '#c8d0e8', accent: '#7a3aff', eye: '#ff3b3b', head: 'horn', extra: 'cape',
      scale: 1.5, hp: 190, speed: 235, punch: 13,
      special: { type: 'firebreath', name: 'Kall eld', dmg: 7, desc: 'Sprutar blå eld framåt en lång stund. Kliv åt sidan!' },
    },
    // ---- Vulkanöns robotar ----
    // volcano: true → finns bara på Vulkanön (båten i Hamnen): lavamonstren ger ibland en och
    // Vulkandraken oftare. Aldrig i lådor, hos Handlaren eller som slumpad motståndare.
    {
      id: 'lavaluffaren', name: 'Lavaluffaren', rarity: 'rare', volcano: true, types: ['eld', 'sten'],
      color: '#3a2a26', accent: '#ff5a1a', eye: '#ffd93d', head: 'box', extra: 'spikes',
      scale: 1.05, hp: 116, speed: 220, punch: 9,
      special: { type: 'lob', name: 'Lavaklump', dmg: 27, desc: 'Kastar en glödande lavaklump i en båge.' },
    },
    {
      id: 'askfenixen', name: 'Askfenixen', rarity: 'epic', volcano: true, types: ['eld', 'flygande'],
      color: '#ff7a1a', accent: '#ffd93d', eye: '#ffffff', head: 'horn', extra: 'jet',
      scale: 1, hp: 112, speed: 270, punch: 9,
      special: { type: 'dash', name: 'Fenixdyk', dmg: 27, desc: 'Störtdyker som ett eldklot och slår till.' },
    },
    {
      id: 'obsidianen', name: 'Obsidianen', rarity: 'legendary', volcano: true, types: ['sten', 'mörk'],
      color: '#15121c', accent: '#b388ff', eye: '#ff3b3b', head: 'crown', extra: 'spikes',
      scale: 1.2, hp: 140, speed: 215, punch: 12,
      special: { type: 'meteorslam', name: 'Glasregn', dmg: 30, desc: 'Vassa svarta glasbitar slår ner där motståndaren står.' },
    },
    {
      id: 'eldgudinnan', name: 'Eldgudinnan', rarity: 'divine', volcano: true, types: ['eld', 'fe'],
      color: '#ffb347', accent: '#ff2d55', eye: '#fffbe0', head: 'crown', extra: 'cape',
      scale: 1.2, hp: 140, speed: 260, punch: 11,
      passive: { type: 'doublejump', name: 'Eldvingar', desc: 'Kan hoppa en gång till mitt i luften.' },
      special: { type: 'meteor', name: 'Vulkanutbrott', dmg: 10, desc: 'Sju glödande stenar regnar ner där motståndaren står. En röd ring visar var — fortsätt röra på dig!' },
    },
    // ---- Vulkanöns monster ----
    {
      id: 'lavaorm', name: 'Lavaormen', rarity: 'monster', monster: true, volcanoMonster: true, types: ['eld', 'kryp'],
      color: '#5a1a0a', accent: '#ff8a2a', eye: '#ffe066', head: 'cyclops', extra: 'none',
      scale: 1, hp: 116, speed: 240, punch: 9,
      special: { type: 'firebreath', name: 'Lavaspott', dmg: 6, desc: 'Sprutar het lava framåt en stund.' },
    },
    {
      id: 'askvarg', name: 'Askvargen', rarity: 'monster', monster: true, volcanoMonster: true, types: ['eld', 'mörk'],
      color: '#4a4448', accent: '#ff5a1a', eye: '#ff3b3b', head: 'horn', extra: 'none',
      scale: 1.05, hp: 118, speed: 265, punch: 10,
      special: { type: 'dash', name: 'Askrusning', dmg: 25, desc: 'Rusar fram i ett moln av aska.' },
    },
    {
      id: 'glodfladdermus', name: 'Glödfladdermusen', rarity: 'monster', monster: true, volcanoMonster: true, types: ['eld', 'flygande'],
      color: '#2a1020', accent: '#ff7a1a', eye: '#ffd93d', head: 'dome', extra: 'jet',
      scale: 0.95, hp: 104, speed: 280, punch: 8,
      special: { type: 'spread', name: 'Gnistregn', dmg: 9, desc: 'Skjuter en solfjäder av gnistor.' },
    },
    {
      id: 'vulkandraken', name: 'Vulkandraken', rarity: 'monster', monster: true, volcanoMonster: true, volcanoBoss: true, types: ['drake', 'eld'],
      color: '#7a1a0a', accent: '#ffb347', eye: '#ffff66', head: 'horn', extra: 'cape',
      scale: 1.55, hp: 200, speed: 235, punch: 14,
      special: { type: 'firebreath', name: 'Vulkaneld', dmg: 8, desc: 'Sprutar het eld framåt en lång stund. Kliv åt sidan!' },
    },
    // ---- Drakarna ur äggen ----
    // egg: true → kläcks bara ur drakägg (Kläckeriet, se hatchEggs). Aldrig i lådor.
    {
      id: 'smaragddraken', name: 'Smaragddraken', rarity: 'rare', egg: true, types: ['drake', 'gräs'],
      color: '#2fbf6a', accent: '#a8ff6a', eye: '#ffffff', head: 'horn', extra: 'jet',
      scale: 1, hp: 114, speed: 245, punch: 9,
      special: { type: 'poison', name: 'Giftandedräkt', dmg: 18, desc: 'Ett grönt moln av gift som skadar en stund.' },
    },
    {
      id: 'safirdraken', name: 'Safirdraken', rarity: 'epic', egg: true, types: ['drake', 'vatten'],
      color: '#2a6aff', accent: '#9adfff', eye: '#ffffff', head: 'horn', extra: 'cape',
      scale: 1.08, hp: 122, speed: 250, punch: 10,
      special: { type: 'tide', name: 'Safirvåg', dmg: 24, desc: 'En våg av blått vatten sköljer över banan.' },
    },
    {
      id: 'rubindraken', name: 'Rubindraken', rarity: 'legendary', egg: true, types: ['drake', 'eld'],
      color: '#d81b3a', accent: '#ffd93d', eye: '#fff6c0', head: 'crown', extra: 'cape',
      scale: 1.2, hp: 136, speed: 250, punch: 12,
      passive: { type: 'dragonscale', name: 'Rubinfjäll', desc: 'Tar mindre skada av specialattacker.' },
      special: { type: 'firebreath', name: 'Rubineld', dmg: 8, desc: 'Sprutar röd eld framåt en lång stund.' },
    },
    // ---- Spökslottets robotar ----
    // haunted: true → finns bara i Spökslottet (Världsporten).
    {
      id: 'lyktspoket', name: 'Lyktspöket', rarity: 'rare', haunted: true, types: ['spöke', 'eld'],
      color: '#d8e0f0', accent: '#ffb347', eye: '#ffb347', head: 'dome', extra: 'none',
      scale: 0.95, hp: 104, speed: 265, punch: 8,
      special: { type: 'teleport', name: 'Spökhopp', dmg: 20, desc: 'Försvinner och dyker upp bakom motståndaren.' },
    },
    {
      id: 'kedjeriddaren', name: 'Kedjeriddaren', rarity: 'epic', haunted: true, types: ['spöke', 'stål'],
      color: '#5a6070', accent: '#9fe8ff', eye: '#9fe8ff', head: 'box', extra: 'spikes',
      scale: 1.1, hp: 126, speed: 225, punch: 11,
      special: { type: 'grapple', name: 'Spökkedja', dmg: 22, desc: 'Kastar en kedja som drar motståndaren nära.' },
    },
    {
      id: 'vampyrgreven', name: 'Vampyrgreven', rarity: 'legendary', haunted: true, types: ['mörk', 'flygande'],
      color: '#1a1020', accent: '#d81b3a', eye: '#ff3b3b', head: 'crown', extra: 'cape',
      scale: 1.12, hp: 128, speed: 260, punch: 11,
      special: { type: 'drain', name: 'Vampyrbett', dmg: 24, desc: 'Biter och tar liv från motståndaren.' },
    },
    {
      id: 'spokdrottningen', name: 'Spökdrottningen', rarity: 'divine', haunted: true, types: ['spöke', 'psykisk'],
      color: '#e8f0ff', accent: '#b388ff', eye: '#7dfff0', head: 'crown', extra: 'cape',
      scale: 1.2, hp: 138, speed: 265, punch: 10,
      passive: { type: 'shadow', name: 'Spökkropp', desc: 'Var åttonde sekund glider nästa träff rakt igenom den.' },
      special: { type: 'phantoms', name: 'Spökarmén', dmg: 11, desc: 'Kallar på spöken som flyger mot motståndaren.' },
    },
    // ---- Piratrobotarna ----
    // pirate: true → finns bara på Skattön (Världsporten).
    {
      id: 'kanonkulan', name: 'Kanonkulan', rarity: 'epic', pirate: true, types: ['stål', 'vatten'],
      color: '#2a2a30', accent: '#e8d27a', eye: '#ff5a1a', head: 'dome', extra: 'cannon',
      scale: 1.05, hp: 124, speed: 215, punch: 10,
      special: { type: 'lob', name: 'Kanonsalva', dmg: 29, desc: 'Skjuter en tung kanonkula i en båge.' },
    },
    {
      id: 'piratkaptenen', name: 'Piratkaptenen', rarity: 'legendary', pirate: true, types: ['strid', 'vatten'],
      color: '#7a1a1a', accent: '#ffd93d', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.15, hp: 134, speed: 245, punch: 12,
      special: { type: 'flurry', name: 'Sabelstorm', dmg: 26, desc: 'En snabb serie sabelhugg.' },
    },
    // ---- Spökslottets och Skattöns monster ----
    {
      id: 'spokhund', name: 'Spökhunden', rarity: 'monster', monster: true, hauntedMonster: true, types: ['spöke', 'mörk'],
      color: '#c8d0e0', accent: '#5a6aff', eye: '#7dfff0', head: 'horn', extra: 'none',
      scale: 1, hp: 112, speed: 270, punch: 9,
      special: { type: 'wolves', name: 'Spökflock', dmg: 9, desc: 'Spökhundar springer mot motståndaren.' },
    },
    {
      id: 'skelettbot', name: 'Skelettboten', rarity: 'monster', monster: true, hauntedMonster: true, types: ['spöke', 'sten'],
      color: '#eeeadc', accent: '#3a3a3a', eye: '#ff3b3b', head: 'cyclops', extra: 'none',
      scale: 1.05, hp: 116, speed: 235, punch: 10,
      special: { type: 'spread', name: 'Benregn', dmg: 9, desc: 'Kastar en solfjäder av ben.' },
    },
    {
      id: 'kedjespoket', name: 'Kedjespöket', rarity: 'monster', monster: true, hauntedMonster: true, types: ['spöke', 'stål'],
      color: '#9aa8c0', accent: '#2a2a3a', eye: '#b388ff', head: 'dome', extra: 'spikes',
      scale: 1.05, hp: 118, speed: 245, punch: 10,
      special: { type: 'grapple', name: 'Rasslande kedja', dmg: 20, desc: 'Drar motståndaren nära med en kedja.' },
    },
    {
      id: 'spokkungen', name: 'Spökkungen', rarity: 'monster', monster: true, hauntedMonster: true, hauntedBoss: true, types: ['spöke', 'mörk'],
      color: '#dfe6ff', accent: '#4a2a7a', eye: '#7dfff0', head: 'crown', extra: 'cape',
      scale: 1.55, hp: 200, speed: 240, punch: 14,
      special: { type: 'phantoms', name: 'Kungens spöken', dmg: 12, desc: 'Kallar på en armé av spöken.' },
    },
    {
      id: 'piratmatros', name: 'Piratmatrosen', rarity: 'monster', monster: true, pirateMonster: true, types: ['strid', 'vatten'],
      color: '#c84a2a', accent: '#f4f4f4', eye: '#ffffff', head: 'box', extra: 'none',
      scale: 1, hp: 114, speed: 250, punch: 10,
      special: { type: 'flurry', name: 'Sabelhugg', dmg: 22, desc: 'Flera snabba hugg med sabeln.' },
    },
    {
      id: 'krabbrobot', name: 'Krabbroboten', rarity: 'monster', monster: true, pirateMonster: true, types: ['vatten', 'kryp'],
      color: '#ff5a3a', accent: '#ffb347', eye: '#1a1a1a', head: 'cyclops', extra: 'spikes',
      scale: 1.05, hp: 120, speed: 225, punch: 10,
      special: { type: 'tide', name: 'Krabbvåg', dmg: 22, desc: 'En våg sköljer över banan.' },
    },
    {
      id: 'jarnskagg', name: 'Kapten Järnskägg', rarity: 'monster', monster: true, pirateMonster: true, pirateBoss: true, types: ['strid', 'stål'],
      color: '#3a3a44', accent: '#ffd93d', eye: '#ff3b3b', head: 'crown', extra: 'cannon',
      scale: 1.5, hp: 196, speed: 235, punch: 14,
      special: { type: 'lob', name: 'Bredsida', dmg: 32, desc: 'Avfyrar en jättestor kanonkula i en båge.' },
    },
    // ---- Dinodjungelns robotar ----
    // jungle: true → finns bara i Dinodjungeln (Världsporten).
    {
      id: 'raptorbot', name: 'Raptorboten', rarity: 'rare', jungle: true, types: ['drake', 'mark'],
      color: '#6a9a3a', accent: '#e8d27a', eye: '#ff3b3b', head: 'horn', extra: 'spikes',
      scale: 0.95, hp: 104, speed: 290, punch: 8,
      special: { type: 'dash', name: 'Raptorrusning', dmg: 22, desc: 'Rusar blixtsnabbt rakt in i motståndaren.' },
    },
    {
      id: 'triceratron', name: 'Triceratron', rarity: 'epic', jungle: true, types: ['sten', 'strid'],
      color: '#4a6aa8', accent: '#e8e2c8', eye: '#ffd93d', head: 'horn', extra: 'shield',
      scale: 1.15, hp: 132, speed: 210, punch: 11,
      passive: { type: 'steadfast', name: 'Benkrage', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'dash', name: 'Hornstöt', dmg: 26, desc: 'Sänker hornen och stormar fram.' },
    },
    {
      id: 'pterobot', name: 'Pterobot', rarity: 'legendary', jungle: true, types: ['flygande', 'drake'],
      color: '#a85a3a', accent: '#ffb347', eye: '#7dfff0', head: 'horn', extra: 'jet',
      scale: 1.05, hp: 124, speed: 280, punch: 10,
      passive: { type: 'doublejump', name: 'Vingslag', desc: 'Kan hoppa en gång till i luften.' },
      special: { type: 'meteor', name: 'Störtdyk', dmg: 28, desc: 'Dyker ner från himlen över motståndaren.' },
    },
    {
      id: 'urkejsaren', name: 'Urkejsaren', rarity: 'divine', jungle: true, types: ['drake', 'mark'],
      color: '#2a5a2a', accent: '#ffb000', eye: '#ffb000', head: 'crown', extra: 'spikes',
      scale: 1.3, hp: 142, speed: 245, punch: 13,
      passive: { type: 'dragonscale', name: 'Bärnstensfjäll', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' },
      special: { type: 'quake', name: 'Urtidsskalv', dmg: 30, desc: 'Stampar så att hela djungeln skakar.' },
    },
    // ---- Trädgårdsrobotarna ----
    // garden: true → växer bara ur robotfrön i Robotträdgården.
    {
      id: 'blomknoppen', name: 'Blomknoppen', rarity: 'rare', garden: true, types: ['gräs', 'fe'],
      color: '#ff8ac0', accent: '#7dff8a', eye: '#ffffff', head: 'round', extra: 'none',
      scale: 0.95, hp: 106, speed: 250, punch: 8,
      special: { type: 'roots', name: 'Blomrötter', dmg: 18, desc: 'Rötter växer upp och håller fast motståndaren.' },
    },
    {
      id: 'kaktusbot', name: 'Kaktusboten', rarity: 'epic', garden: true, types: ['gräs', 'mark'],
      color: '#3a9a4a', accent: '#ffe066', eye: '#ff5a5a', head: 'dome', extra: 'spikes',
      scale: 1.05, hp: 128, speed: 215, punch: 10,
      special: { type: 'spread', name: 'Taggregn', dmg: 10, desc: 'Skjuter kaktustaggar åt alla håll.' },
    },
    {
      id: 'solrosjatten', name: 'Solrosjätten', rarity: 'legendary', garden: true, types: ['gräs', 'eld'],
      color: '#ffd93d', accent: '#7a4a1a', eye: '#3a2a08', head: 'crown', extra: 'cape',
      scale: 1.25, hp: 136, speed: 225, punch: 12,
      passive: { type: 'solar', name: 'Solkraft', desc: 'Laddar specialattacken snabbare.' },
      special: { type: 'beam', name: 'Solstråle', dmg: 30, desc: 'En het stråle av solljus.' },
    },
    // ---- Dinodjungelns monster ----
    {
      id: 'velocibot', name: 'Velocibot', rarity: 'monster', monster: true, jungleMonster: true, types: ['drake', 'mark'],
      color: '#8aa83a', accent: '#3a2a1a', eye: '#ffd93d', head: 'horn', extra: 'spikes',
      scale: 1, hp: 112, speed: 285, punch: 9,
      special: { type: 'dash', name: 'Klösrusning', dmg: 20, desc: 'Rusar fram med klorna först.' },
    },
    {
      id: 'stegobot', name: 'Stegoboten', rarity: 'monster', monster: true, jungleMonster: true, types: ['sten', 'gräs'],
      color: '#5a8a6a', accent: '#d86a3a', eye: '#ffffff', head: 'box', extra: 'spikes',
      scale: 1.15, hp: 124, speed: 205, punch: 11,
      special: { type: 'spread', name: 'Ryggtaggar', dmg: 10, desc: 'Skakar loss taggar från ryggen.' },
    },
    {
      id: 'ankylobot', name: 'Ankyloboten', rarity: 'monster', monster: true, jungleMonster: true, types: ['sten', 'stål'],
      color: '#7a6a4a', accent: '#3a3a3a', eye: '#ff7a1a', head: 'dome', extra: 'shield',
      scale: 1.1, hp: 130, speed: 195, punch: 11,
      special: { type: 'smash', name: 'Svansklubba', dmg: 24, desc: 'Slår med den tunga svansklubban.' },
    },
    {
      id: 'trexus', name: 'T-Rexus', rarity: 'monster', monster: true, jungleMonster: true, jungleBoss: true, types: ['drake', 'mark'],
      color: '#4a6a2a', accent: '#ffe8c0', eye: '#ff3b3b', head: 'horn', extra: 'spikes',
      scale: 1.65, hp: 205, speed: 235, punch: 15,
      special: { type: 'quake', name: 'Jätteskalv', dmg: 28, desc: 'Stampar så att marken spricker.' },
    },
    // ---- Tidsmaskinens robotar ----
    // past: true → finns bara i Riddartiden, future: true → bara i Framtidsstaden (Tidsmaskinen i
    // Världsporten). Tidsväktaren finns i båda.
    {
      id: 'vapendragaren', name: 'Vapendragaren', rarity: 'rare', past: true, types: ['strid', 'stål'],
      color: '#9aa0a8', accent: '#3a5aaa', eye: '#ffd93d', head: 'box', extra: 'shield',
      scale: 1, hp: 112, speed: 245, punch: 9,
      special: { type: 'flurry', name: 'Svärdsdans', dmg: 22, desc: 'En snabb serie svärdshugg.' },
    },
    {
      id: 'riddarbot', name: 'Riddarboten', rarity: 'epic', past: true, types: ['stål', 'strid'],
      color: '#c8ccd4', accent: '#aa1a2a', eye: '#7dfff0', head: 'hood', extra: 'cape',
      scale: 1.1, hp: 130, speed: 225, punch: 11,
      passive: { type: 'steadfast', name: 'Rustning', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'dash', name: 'Lansstöt', dmg: 27, desc: 'Sänker lansen och stormar fram.' },
    },
    {
      id: 'trollkarlen', name: 'Trollkarlen', rarity: 'legendary', past: true, types: ['psykisk', 'eld'],
      color: '#3a2a7a', accent: '#ffd93d', eye: '#ff7af0', head: 'hood', extra: 'cape',
      scale: 1.05, hp: 120, speed: 240, punch: 9,
      special: { type: 'meteor', name: 'Eldregn', dmg: 30, desc: 'Trollar ner ett klot av eld från himlen.' },
    },
    {
      id: 'laserbot', name: 'Laserboten', rarity: 'rare', future: true, types: ['elektrisk'],
      color: '#e8f0ff', accent: '#3ee8ff', eye: '#3ee8ff', head: 'round', extra: 'antenna',
      scale: 0.95, hp: 104, speed: 265, punch: 8,
      special: { type: 'beam', name: 'Laserstråle', dmg: 26, desc: 'En rak, blå laserstråle.' },
    },
    {
      id: 'hoverbot', name: 'Svävboten', rarity: 'epic', future: true, types: ['flygande', 'elektrisk'],
      color: '#2a2e3a', accent: '#ff3ee8', eye: '#ff3ee8', head: 'dome', extra: 'jet',
      scale: 1, hp: 122, speed: 270, punch: 10,
      passive: { type: 'doublejump', name: 'Svävmotor', desc: 'Kan hoppa en gång till i luften.' },
      special: { type: 'rockets', name: 'Minimissiler', dmg: 8, desc: 'Fem små missiler slår ner runt motståndaren.' },
    },
    {
      id: 'kvantbot', name: 'Kvantboten', rarity: 'legendary', future: true, types: ['psykisk', 'stål'],
      color: '#1a1a2a', accent: '#7dfff0', eye: '#ffffff', head: 'cyclops', extra: 'shoulders',
      scale: 1.1, hp: 128, speed: 255, punch: 11,
      special: { type: 'teleport', name: 'Kvanthopp', dmg: 24, desc: 'Försvinner och dyker upp bakom motståndaren.' },
    },
    {
      id: 'tidsvaktaren', name: 'Tidsväktaren', rarity: 'divine', past: true, future: true, types: ['psykisk', 'stål'],
      color: '#e8d27a', accent: '#3a2a7a', eye: '#7dfff0', head: 'crown', extra: 'cape',
      scale: 1.25, hp: 140, speed: 255, punch: 12,
      passive: { type: 'rewind', name: 'Tidsvirvel', desc: 'En gång per match, när HP blir lågt, spolas tiden tillbaka och HP blir som för fyra sekunder sedan.' },
      special: { type: 'timestop', name: 'Stoppa tiden', dmg: 9, desc: 'Ett jättelikt urverk under motståndaren där tiden går långsamt och varje tick gör ont.' },
    },
    // ---- Tidsmaskinens monster ----
    {
      id: 'bagskytt', name: 'Bågskytten', rarity: 'monster', monster: true, pastMonster: true, types: ['strid', 'gräs'],
      color: '#4a6a2a', accent: '#8a5a2a', eye: '#ffffff', head: 'hood', extra: 'none',
      scale: 1, hp: 110, speed: 250, punch: 9,
      special: { type: 'snipe', name: 'Pilskott', dmg: 34, desc: 'Siktar noga, sedan flyger pilen.' },
    },
    {
      id: 'katapultbot', name: 'Katapulten', rarity: 'monster', monster: true, pastMonster: true, types: ['sten'],
      color: '#7a5a3a', accent: '#5a5a5a', eye: '#ff7a1a', head: 'box', extra: 'cannon',
      scale: 1.15, hp: 126, speed: 195, punch: 11,
      special: { type: 'lob', name: 'Stenkast', dmg: 28, desc: 'Slungar en tung sten i en båge.' },
    },
    {
      id: 'svartriddaren', name: 'Svarta riddaren', rarity: 'monster', monster: true, pastMonster: true, pastBoss: true, types: ['mörk', 'stål'],
      color: '#1a1a22', accent: '#aa1a2a', eye: '#ff3b3b', head: 'horn', extra: 'cape',
      scale: 1.55, hp: 200, speed: 235, punch: 14,
      special: { type: 'flurry', name: 'Svarta svärdet', dmg: 26, desc: 'En storm av tunga svärdshugg.' },
    },
    {
      id: 'dronare', name: 'Drönaren', rarity: 'monster', monster: true, futureMonster: true, types: ['elektrisk', 'flygande'],
      color: '#5a6070', accent: '#ff3b3b', eye: '#ff3b3b', head: 'round', extra: 'jet',
      scale: 0.95, hp: 108, speed: 275, punch: 8,
      special: { type: 'spread', name: 'Laserkaskad', dmg: 9, desc: 'Skjuter lasrar i en solfjäder.' },
    },
    {
      id: 'cyborgvakt', name: 'Cyborgvakten', rarity: 'monster', monster: true, futureMonster: true, types: ['stål', 'elektrisk'],
      color: '#3a4a5a', accent: '#3ee8ff', eye: '#3ee8ff', head: 'cyclops', extra: 'shoulders',
      scale: 1.1, hp: 126, speed: 225, punch: 11,
      special: { type: 'dash', name: 'Pansarrusning', dmg: 24, desc: 'Rusar fram med pansaret först.' },
    },
    {
      id: 'omegaai', name: 'Omega-AI', rarity: 'monster', monster: true, futureMonster: true, futureBoss: true, types: ['elektrisk', 'psykisk'],
      color: '#0a0a14', accent: '#3ee8ff', eye: '#ff3ee8', head: 'crown', extra: 'shoulders',
      scale: 1.6, hp: 205, speed: 240, punch: 14,
      special: { type: 'beam', name: 'Omegastrålen', dmg: 30, desc: 'En jättelik stråle rakt fram.' },
    },
    // ---- Museets skelettrobotar ----
    // fossil: true → vaknar bara när man byggt klart ett skelett i Robotmuseet.
    {
      id: 'benraptorn', name: 'Benraptorn', rarity: 'rare', fossil: true, types: ['sten', 'drake'],
      color: '#e8e2c8', accent: '#8a7a5a', eye: '#7dff8a', head: 'horn', extra: 'spikes',
      scale: 0.95, hp: 106, speed: 285, punch: 9,
      special: { type: 'dash', name: 'Benrusning', dmg: 22, desc: 'Skramlar fram i full fart.' },
    },
    {
      id: 'bentrikeratops', name: 'Bentrikeratops', rarity: 'epic', fossil: true, types: ['sten', 'strid'],
      color: '#d8d0b0', accent: '#6a5a3a', eye: '#ffb347', head: 'horn', extra: 'shield',
      scale: 1.15, hp: 132, speed: 210, punch: 11,
      passive: { type: 'steadfast', name: 'Stenhård', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'dash', name: 'Benhorn', dmg: 27, desc: 'Stormar fram med de tre hornen.' },
    },
    {
      id: 'benrexen', name: 'Benrexen', rarity: 'legendary', fossil: true, types: ['sten', 'drake'],
      color: '#f0ead4', accent: '#5a4a3a', eye: '#ff3b3b', head: 'horn', extra: 'spikes',
      scale: 1.3, hp: 138, speed: 230, punch: 13,
      special: { type: 'quake', name: 'Fossilskalv', dmg: 29, desc: 'Stampar så att gamla ben flyger.' },
    },
    {
      id: 'barnstensdraken', name: 'Bärnstensdraken', rarity: 'divine', fossil: true, types: ['drake', 'sten'],
      color: '#ffb000', accent: '#7a3a0a', eye: '#fff6c0', head: 'crown', extra: 'cape',
      scale: 1.3, hp: 144, speed: 250, punch: 13,
      passive: { type: 'dragonscale', name: 'Bärnstensskal', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' },
      special: { type: 'firebreath', name: 'Urtidseld', dmg: 30, desc: 'Sprutar eld som brunnit i miljoner år.' },
    },
    // ---- Tomtens verkstad ----
    // xmas: true → finns bara i julklappen man öppnar på julafton (Tomtens verkstad).
    {
      id: 'paketbot', name: 'Paketboten', rarity: 'rare', xmas: true, types: ['normal', 'is'],
      color: '#d81b3a', accent: '#ffd93d', eye: '#ffffff', head: 'box', extra: 'none',
      scale: 0.95, hp: 108, speed: 255, punch: 9,
      special: { type: 'lob', name: 'Paketkast', dmg: 26, desc: 'Kastar ett tungt julpaket i en båge.' },
    },
    {
      id: 'sladbot', name: 'Slädboten', rarity: 'epic', xmas: true, types: ['is', 'flygande'],
      color: '#8a1a1a', accent: '#ffd93d', eye: '#7dfff0', head: 'dome', extra: 'jet',
      scale: 1.05, hp: 124, speed: 275, punch: 10,
      special: { type: 'dash', name: 'Slädfärd', dmg: 25, desc: 'Susar fram som en släde i full fart.' },
    },
    {
      id: 'julbocken', name: 'Julbocken', rarity: 'legendary', xmas: true, types: ['is', 'strid'],
      color: '#e8c070', accent: '#d81b3a', eye: '#3a2a08', head: 'horn', extra: 'none',
      scale: 1.2, hp: 136, speed: 235, punch: 12,
      passive: { type: 'steadfast', name: 'Halmhård', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'smash', name: 'Bockstångning', dmg: 28, desc: 'Stångar med de stora hornen.' },
    },
    {
      id: 'julstjarnan', name: 'Julstjärnan', rarity: 'divine', xmas: true, types: ['fe', 'eld'],
      color: '#fff6c0', accent: '#ffd93d', eye: '#ff3b3b', head: 'crown', extra: 'cape',
      scale: 1.2, hp: 140, speed: 260, punch: 12,
      passive: { type: 'solar', name: 'Stjärnglans', desc: 'Laddar specialattacken snabbare.' },
      special: { type: 'halo', name: 'Stjärnfall', dmg: 14, desc: 'Ett regn av glittrande stjärnor runt motståndaren.' },
    },
    // ---- Ninjaskolan ----
    // ninja: true → får man bara när man tar svart bälte i Ninjaskolan.
    {
      id: 'ninjamastaren', name: 'Ninjamästaren', rarity: 'legendary', ninja: true, types: ['strid', 'mörk'],
      color: '#1a1a22', accent: '#d81b3a', eye: '#ffffff', head: 'hood', extra: 'none',
      scale: 1, hp: 122, speed: 300, punch: 11,
      passive: { type: 'doublejump', name: 'Ninjahopp', desc: 'Kan hoppa en gång till i luften.' },
      special: { type: 'teleport', name: 'Skuggsteg', dmg: 26, desc: 'Försvinner i en rökpuff och dyker upp bakom motståndaren.' },
    },
    // ---- Fusionslabbet ----
    // fusion: true → får man bara genom att smälta ihop två robotar i Fusionslabbet (se FUSIONS).
    {
      id: 'angroboten', name: 'Ångroboten', rarity: 'epic', fusion: true, types: ['vatten', 'eld'],
      color: '#d8e4ec', accent: '#ff7a3a', eye: '#3ee8ff', head: 'dome', extra: 'jet',
      scale: 1.05, hp: 124, speed: 260, punch: 10,
      special: { type: 'spread', name: 'Ångmoln', dmg: 9, desc: 'Sprutar het ånga åt alla håll.' },
    },
    {
      id: 'stormhajen', name: 'Stormhajen', rarity: 'epic', fusion: true, types: ['vatten', 'elektrisk'],
      color: '#3a5a8a', accent: '#ffe066', eye: '#ffffff', head: 'horn', extra: 'fins',
      scale: 1.08, hp: 122, speed: 280, punch: 11,
      special: { type: 'dash', name: 'Blixthaj', dmg: 26, desc: 'Susar fram som en haj full av ström.' },
    },
    {
      id: 'mossjatten', name: 'Mossjätten', rarity: 'epic', fusion: true, types: ['gräs', 'sten'],
      color: '#5a7a3a', accent: '#8a7a6a', eye: '#d8ff7a', head: 'box', extra: 'shoulders',
      scale: 1.3, hp: 150, speed: 205, punch: 13,
      special: { type: 'roots', name: 'Stenrötter', dmg: 20, desc: 'Rötter av sten håller fast motståndaren.' },
    },
    {
      id: 'spokpansaret', name: 'Spökpansaret', rarity: 'legendary', fusion: true, types: ['spöke', 'stål'],
      color: '#6a6a8a', accent: '#b388ff', eye: '#7dfff0', head: 'hood', extra: 'shield',
      scale: 1.15, hp: 138, speed: 245, punch: 12,
      passive: { type: 'shadow', name: 'Tom rustning', desc: 'Ibland glider en träff rakt igenom det tomma pansaret.' },
      special: { type: 'phantoms', name: 'Pansarspöken', dmg: 14, desc: 'Tomma rustningar flyger mot motståndaren.' },
    },
    {
      id: 'regnbagsdraken', name: 'Regnbågsdraken', rarity: 'legendary', fusion: true, types: ['drake', 'fe'],
      color: '#ff7ad9', accent: '#7dfff0', eye: '#ffd93d', head: 'horn', extra: 'cape',
      scale: 1.2, hp: 140, speed: 265, punch: 12,
      passive: { type: 'dragonscale', name: 'Regnbågsfjäll', desc: 'Fjällen tar bort lite av all skada.' },
      special: { type: 'beam', name: 'Regnbågsstråle', dmg: 30, desc: 'En stråle i alla regnbågens färger.' },
    },
    {
      id: 'evigheten', name: 'Evigheten', rarity: 'divine', fusion: true, types: ['psykisk', 'drake'],
      color: '#1a0a3a', accent: '#ffd93d', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.25, hp: 148, speed: 265, punch: 13,
      passive: { type: 'rewind', name: 'Tidlös', desc: 'Kan spola tillbaka tiden en gång när den nästan är slut.' },
      special: { type: 'timestop', name: 'Evighetens stund', dmg: 30, desc: 'Stoppar tiden och slår till medan allt står still.' },
    },
    // ---- Jättebossen (Världsporten) ----
    // titanMonster/titanBoss → Titanen, en jättelik boss i tre faser. titan: true → Titanbarnet,
    // som man ibland får när man besegrar den.
    {
      id: 'titanen', name: 'Titanen', rarity: 'monster', monster: true, titanMonster: true, titanBoss: true, types: ['sten', 'stål'],
      color: '#5a5048', accent: '#ff7a1a', eye: '#ff3b3b', head: 'cyclops', extra: 'shoulders',
      scale: 2.1, hp: 330, speed: 205, punch: 16,
      special: { type: 'quake', name: 'Titanstamp', dmg: 26, desc: 'Stampar så att hela banan skakar.' },
    },
    {
      id: 'titanbarnet', name: 'Titanbarnet', rarity: 'legendary', titan: true, types: ['sten', 'stål'],
      color: '#7a6a5a', accent: '#ffb347', eye: '#ff5a3a', head: 'cyclops', extra: 'shoulders',
      scale: 1.25, hp: 150, speed: 225, punch: 14,
      passive: { type: 'steadfast', name: 'Titanhud', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'meteorslam', name: 'Lilla titanstampen', dmg: 30, desc: 'Hoppar högt och landar med en smäll.' },
    },
    // ---- Klanbossen ----
    // clanRobot: true → får man bara när ens klan besegrat veckans klanboss.
    {
      id: 'klanvakten', name: 'Klanvakten', rarity: 'legendary', clanRobot: true, types: ['stål', 'strid'],
      color: '#3a4a7a', accent: '#ffd93d', eye: '#ffffff', head: 'crown', extra: 'shield',
      scale: 1.15, hp: 140, speed: 240, punch: 12,
      passive: { type: 'steadfast', name: 'Klanens sköld', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'shockwave', name: 'Klanstöt', dmg: 26, desc: 'En chockvåg med hela klanens kraft.' },
    },
    {
      id: 'klanfursten', name: 'Klanfursten', rarity: 'divine', clanRobot: true, types: ['drake', 'stål'],
      color: '#7a1a2a', accent: '#ffd93d', eye: '#ffe066', head: 'crown', extra: 'cape',
      scale: 1.25, hp: 150, speed: 255, punch: 13,
      passive: { type: 'dragonscale', name: 'Furstepansar', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' },
      special: { type: 'meteor', name: 'Klanens meteorer', dmg: 11, desc: 'Sju meteorer faller där motståndaren står. En röd ring visar var!' },
    },
    // ---- Nyårsrobotarna (newyear: true → bara från Nyårsstriden) ----
    {
      id: 'smallaren', name: 'Smällaren', rarity: 'rare', newyear: true, types: ['eld', 'elektrisk'],
      color: '#ff3b3b', accent: '#ffd93d', eye: '#ffffff', head: 'round', extra: 'jet',
      scale: 0.95, hp: 95, speed: 260, punch: 9,
      special: { type: 'projectile', name: 'Smällare', dmg: 22, desc: 'Ett knallande skott rakt fram.' },
    },
    {
      id: 'konfettibot', name: 'Konfettibot', rarity: 'epic', newyear: true, types: ['fe', 'normal'],
      color: '#ff9ad8', accent: '#3ee8ff', eye: '#ffe066', head: 'dome', extra: 'wings',
      scale: 1, hp: 110, speed: 250, punch: 9,
      passive: { type: 'solar', name: 'Festglädje', desc: 'Energin laddas dubbelt så snabbt.' },
      special: { type: 'meteor', name: 'Konfettiregn', dmg: 8, desc: 'Konfettibomber faller där motståndaren står!' },
    },
    {
      id: 'raketkungen', name: 'Raketkungen', rarity: 'legendary', newyear: true, types: ['eld', 'flygande'],
      color: '#2a1a5a', accent: '#ffd93d', eye: '#ff5ad8', head: 'crown', extra: 'jet',
      scale: 1.3, hp: 150, speed: 230, punch: 12,
      passive: { type: 'bloodrage', name: 'Nyårsraseri', desc: 'Slår hårdare när den har under halva livet kvar.' },
      special: { type: 'meteor', name: 'Raketregn', dmg: 11, desc: 'Sju raketer slår ner där motståndaren står. En röd ring visar var!' },
    },
    {
      id: 'tolvslaget', name: 'Tolvslaget', rarity: 'divine', newyear: true, types: ['psykisk', 'fe'],
      color: '#0a1a4a', accent: '#ffd93d', eye: '#ffffff', head: 'crown', extra: 'wings',
      scale: 1.2, hp: 160, speed: 265, punch: 13,
      passive: { type: 'dragonscale', name: 'Midnattsglans', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' },
      special: { type: 'meteor', name: 'Tolv slag', dmg: 13, desc: 'Klockan slår tolv — och stjärnor regnar ner över motståndaren!' },
    },
    // ---- Bossjakten ----
    {
      id: 'jaktkungen', name: 'Skuggjägaren', rarity: 'boss', monster: true, chainBoss: true, difficulty: 'hard', types: ['mörk', 'drake'],
      color: '#140a1e', accent: '#ff3b5a', eye: '#ff3b5a', head: 'horn', extra: 'cape',
      scale: 1.45, hp: 200, speed: 210, punch: 14,
      passive: { type: 'steadfast', name: 'Jägarens pansar', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'meteor', name: 'Skuggregn', dmg: 12, desc: 'Skuggklot regnar över motståndaren.' },
    },
    {
      id: 'bossjagaren', name: 'Bossjägaren', rarity: 'legendary', chainPrize: true, types: ['strid', 'mörk'],
      color: '#3a1020', accent: '#ffd93d', eye: '#ff3b5a', head: 'hood', extra: 'cape',
      scale: 1.15, hp: 145, speed: 250, punch: 13,
      passive: { type: 'bloodrage', name: 'Jaktinstinkt', desc: 'Slår hårdare när den har under halva livet kvar.' },
      special: { type: 'dash', name: 'Jaktsprång', dmg: 28, desc: 'Rusar fram och slår till.' },
    },
    // ---- Månadens bossar (monthBoss: true → bara från Månadens boss, en ny varje månad) ----
    { id: 'isdraken', name: 'Isdraken', rarity: 'legendary', monthBoss: 1, types: ['is', 'drake'], color: '#bfe8ff', accent: '#2f8fae', eye: '#ffffff', head: 'horn', extra: 'wings', scale: 1.3, hp: 150, speed: 230, punch: 12,
      passive: { type: 'dragonscale', name: 'Isfjäll', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' }, special: { type: 'meteor', name: 'Hagelstorm', dmg: 10, desc: 'Stora hagel faller där motståndaren står!' } },
    { id: 'hjartbot', name: 'Hjärtkrossaren', rarity: 'legendary', monthBoss: 2, types: ['fe', 'strid'], color: '#ff5a8a', accent: '#ffd0e0', eye: '#ffffff', head: 'round', extra: 'wings', scale: 1.25, hp: 145, speed: 245, punch: 12,
      special: { type: 'dash', name: 'Hjärtrusning', dmg: 28, desc: 'Rusar fram och slår till.' } },
    { id: 'vargvind', name: 'Vårstormen', rarity: 'legendary', monthBoss: 3, types: ['flygande', 'gräs'], color: '#7fd94a', accent: '#35d0ff', eye: '#ffffff', head: 'dome', extra: 'jet', scale: 1.25, hp: 140, speed: 260, punch: 11,
      special: { type: 'projectile', name: 'Vårvind', dmg: 26, desc: 'En virvlande vindstöt rakt fram.' } },
    { id: 'aprilskamt', name: 'Aprilskämtaren', rarity: 'legendary', monthBoss: 4, types: ['psykisk', 'normal'], color: '#b388ff', accent: '#ffe066', eye: '#ff5ad8', head: 'cyclops', extra: 'question', scale: 1.2, hp: 140, speed: 255, punch: 11,
      special: { type: 'meteor', name: 'Skämtregn', dmg: 9, desc: 'Överraskningar faller där motståndaren står!' } },
    { id: 'blomjatten', name: 'Blomjätten', rarity: 'legendary', monthBoss: 5, types: ['gräs', 'fe'], color: '#3a8a3a', accent: '#ff9ad8', eye: '#ffe066', head: 'crown', extra: 'shoulders', scale: 1.4, hp: 165, speed: 200, punch: 12,
      passive: { type: 'steadfast', name: 'Djupa rötter', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' }, special: { type: 'shockwave', name: 'Rotvåg', dmg: 24, desc: 'Rötter rusar längs marken. Hoppa över dem!' } },
    { id: 'solbossen', name: 'Midsommarsolen', rarity: 'legendary', monthBoss: 6, types: ['eld', 'fe'], color: '#ffd93d', accent: '#ff7a1a', eye: '#ffffff', head: 'round', extra: 'spikes', scale: 1.3, hp: 150, speed: 230, punch: 12,
      passive: { type: 'solar', name: 'Midnattssol', desc: 'Energin laddas dubbelt så snabbt.' }, special: { type: 'projectile', name: 'Solstråle', dmg: 28, desc: 'En het stråle rakt fram.' } },
    { id: 'vagkungen', name: 'Vågkungen', rarity: 'legendary', monthBoss: 7, types: ['vatten', 'stål'], color: '#1a6aa0', accent: '#bfe8ff', eye: '#ffffff', head: 'crown', extra: 'fins', scale: 1.3, hp: 150, speed: 230, punch: 12,
      special: { type: 'shockwave', name: 'Tidvåg', dmg: 24, desc: 'En våg sköljer längs marken. Hoppa över den!' } },
    { id: 'askjatten', name: 'Åskjätten', rarity: 'legendary', monthBoss: 8, types: ['elektrisk', 'sten'], color: '#3a3a5a', accent: '#fff36b', eye: '#fff36b', head: 'box', extra: 'antenna', scale: 1.4, hp: 160, speed: 205, punch: 13,
      special: { type: 'meteor', name: 'Åskregn', dmg: 10, desc: 'Blixtar slår ner där motståndaren står!' } },
    { id: 'skolroboten', name: 'Rektorn', rarity: 'legendary', monthBoss: 9, types: ['psykisk', 'stål'], color: '#6a5a4a', accent: '#ffd93d', eye: '#7ac8ff', head: 'box', extra: 'shoulders', scale: 1.25, hp: 150, speed: 225, punch: 12,
      special: { type: 'projectile', name: 'Kritkula', dmg: 26, desc: 'En kritvit kula rakt fram.' } },
    { id: 'pumpajatten', name: 'Pumpajätten', rarity: 'legendary', monthBoss: 10, types: ['spöke', 'gräs'], color: '#ff7a1a', accent: '#2a1a0a', eye: '#ffe066', head: 'pumpkin', extra: 'cape', scale: 1.35, hp: 155, speed: 215, punch: 12,
      special: { type: 'meteor', name: 'Pumparegn', dmg: 10, desc: 'Pumpor faller där motståndaren står!' } },
    { id: 'dimvargen', name: 'Dimvargen', rarity: 'legendary', monthBoss: 11, types: ['mörk', 'spöke'], color: '#4a4a5a', accent: '#9aa7c7', eye: '#ff3b3b', head: 'horn', extra: 'spikes', scale: 1.25, hp: 145, speed: 270, punch: 12,
      passive: { type: 'bloodrage', name: 'Vargblod', desc: 'Slår hårdare när den har under halva livet kvar.' }, special: { type: 'dash', name: 'Dimsprång', dmg: 28, desc: 'Rusar fram ur dimman och slår till.' } },
    { id: 'snojatten', name: 'Snöjätten', rarity: 'legendary', monthBoss: 12, types: ['is', 'stål'], color: '#ffffff', accent: '#3ddc84', eye: '#d81b3a', head: 'dome', extra: 'shoulders', scale: 1.4, hp: 165, speed: 200, punch: 13,
      special: { type: 'shockwave', name: 'Snöskred', dmg: 24, desc: 'Ett snöskred längs marken. Hoppa över det!' } },
    { id: 'arshjulet', name: 'Årshjulet', rarity: 'divine', monthBoss: 13, types: ['psykisk', 'drake'], color: '#1a1a3a', accent: '#ffd93d', eye: '#ff5ad8', head: 'crown', extra: 'wings', scale: 1.2, hp: 160, speed: 265, punch: 13,
      passive: { type: 'dragonscale', name: 'Tolv månader', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' }, special: { type: 'meteor', name: 'Årets stjärnor', dmg: 13, desc: 'Tolv stjärnor regnar ner över motståndaren!' } },
    // ---- Magnetrobotarna ----
    {
      id: 'magnetus', name: 'Magnetus', rarity: 'epic', types: ['stål', 'elektrisk'],
      color: '#d8263a', accent: '#c8d0e0', eye: '#3ee8ff', head: 'box', extra: 'antenna',
      scale: 1.05, hp: 115, speed: 235, punch: 10,
      special: { type: 'magnet', name: 'Supermagnet', dmg: 22, desc: 'Drar motståndaren rakt in till dig och ger den en stöt.' },
    },
    {
      id: 'stotaren', name: 'Stötaren', rarity: 'rare', types: ['elektrisk', 'normal'],
      color: '#2a5ad8', accent: '#ffd93d', eye: '#ffffff', head: 'round', extra: 'shoulders',
      scale: 1, hp: 105, speed: 245, punch: 9,
      special: { type: 'repel', name: 'Magnetstöt', dmg: 18, desc: 'Kastar bort motståndaren långt om den står nära.' },
    },
    {
      id: 'polstjarnan', name: 'Polstjärnan', rarity: 'divine', types: ['stål', 'psykisk'],
      color: '#1a1a3a', accent: '#ff3b5a', eye: '#3ee8ff', head: 'crown', extra: 'wings',
      scale: 1.2, hp: 155, speed: 260, punch: 13,
      passive: { type: 'steadfast', name: 'Magnetfötter', desc: 'Kan aldrig knuffas undan och tar 15 % mindre skada.' },
      special: { type: 'magnet', name: 'Polstjärnans drag', dmg: 32, desc: 'Drar in motståndaren med norrskenets kraft och slår till.' },
    },
    // ---- Havsrobotarna ----
    // sea: true → finns bara i havet: man fiskar upp dem vid Fiskesjön (se FISH_TABLE), och
    // Leviatan i undervattensvärlden kan ge Hammarhajen eller Havskejsaren. Aldrig i lådor, hos
    // Handlaren eller som slumpad motståndare, och de syns inte i garaget förrän man har dem.
    {
      id: 'guldfisken', name: 'Guldfisken', rarity: 'rare', sea: true, types: ['vatten'],
      color: '#ffb020', accent: '#ff6a1a', eye: '#1a1a2e', head: 'round', extra: 'fins',
      scale: 0.85, hp: 100, speed: 265, punch: 8,
      special: { type: 'spread', name: 'Bubbelskur', dmg: 8, desc: 'Tre bubblor i solfjäder.' },
    },
    {
      id: 'blackfiskbot', name: 'Bläckfiskbot', rarity: 'epic', sea: true, types: ['vatten', 'mörk'],
      color: '#7a3a8a', accent: '#ff8ac0', eye: '#ffe066', head: 'dome', extra: 'none',
      scale: 1, hp: 116, speed: 230, punch: 9,
      special: { type: 'grapple', name: 'Sugarmar', dmg: 18, desc: 'En lång arm som drar in motståndaren.' },
    },
    {
      id: 'hammarhajen', name: 'Hammarhajen', rarity: 'legendary', sea: true, types: ['vatten', 'stål'],
      color: '#6a7a90', accent: '#e0e8f0', eye: '#ff3b3b', head: 'box', extra: 'fins',
      scale: 1.15, hp: 132, speed: 255, punch: 11,
      special: { type: 'dash', name: 'Hammarslag', dmg: 29, desc: 'Rusar fram med huvudet först och slår till.' },
    },
    {
      id: 'havskejsaren', name: 'Havskejsaren', rarity: 'divine', sea: true, types: ['vatten', 'drake'],
      color: '#0f4a7a', accent: '#3ee8ff', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.25, hp: 142, speed: 250, punch: 11,
      passive: { type: 'tidal', name: 'Djuphavets kraft', desc: 'Lagar sig själv lite hela tiden.' },
      special: { type: 'tide', name: 'Tsunami', dmg: 18, desc: 'Två vattenväggar sköljer över hela banan med bara en lucka var. Gå in i luckan!' },
    },
    // ---- Väderrobotarna ----
    // weatherBot → kommer bara ut i Robotstaden när det är rätt väder (se cityWeather och
    // streetRobots). Slår man den får man den. Aldrig i lådor eller som slumpad motståndare.
    {
      id: 'regnmannen', name: 'Regnmannen', rarity: 'rare', weatherBot: 'rain', types: ['vatten'],
      color: '#4a7aff', accent: '#bfe8ff', eye: '#ffffff', head: 'dome', extra: 'antenna',
      scale: 1, hp: 110, speed: 235, punch: 8,
      special: { type: 'spread', name: 'Skyfall', dmg: 9, desc: 'Fem regndroppar sprids framåt.' },
    },
    {
      id: 'snoflingan', name: 'Snöflingan', rarity: 'epic', weatherBot: 'snow', types: ['is', 'fe'],
      color: '#e8f4ff', accent: '#7ac8ff', eye: '#3ea8ff', head: 'crown', extra: 'none',
      scale: 0.95, hp: 112, speed: 255, punch: 8,
      special: { type: 'freeze', name: 'Snöstorm', dmg: 14, desc: 'En iskall vind som fryser fast motståndaren.' },
    },
    {
      id: 'blixtjatten', name: 'Blixtjätten', rarity: 'legendary', weatherBot: 'thunder', types: ['elektrisk', 'stål'],
      color: '#3a3a5a', accent: '#ffe066', eye: '#ffe066', head: 'horn', extra: 'spikes',
      scale: 1.2, hp: 128, speed: 220, punch: 11,
      special: { type: 'orbital', name: 'Åskvigg', dmg: 27, desc: 'Tre blixtar slår ner från himlen. Flytta dig!' },
    },
    {
      id: 'solkungen', name: 'Solkungen', rarity: 'divine', weatherBot: 'sun', types: ['eld', 'fe'],
      color: '#ffb02a', accent: '#fff2a8', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.15, hp: 136, speed: 255, punch: 11,
      passive: { type: 'solar', name: 'Solkraft', desc: 'Energin laddas dubbelt så snabbt.' },
      special: { type: 'meteor', name: 'Solstorm', dmg: 9, desc: 'Sju solklot faller där motståndaren står. En röd ring visar var — fortsätt röra på dig!' },
    },
    // ---- Nattrobotarna ----
    // night: true → finns bara på natten (20–06 svensk tid), som stadsrobotar i Robotstaden (se
    // streetRobots). Aldrig i lådor, hos Handlaren eller som slumpad motståndare. Vinner man mot
    // en blir den ens egen, som med alla stadsrobotar.
    {
      id: 'nattfjaril', name: 'Nattfjäril', rarity: 'rare', night: true, types: ['flygande', 'fe'],
      color: '#3a2a6a', accent: '#c8b8ff', eye: '#ffe066', head: 'round', extra: 'antenna',
      scale: 0.9, hp: 102, speed: 255, punch: 8,
      special: { type: 'spread', name: 'Nattdamm', dmg: 8, desc: 'Tre glittrande dammkorn i solfjäder.' },
    },
    {
      id: 'irrbloss', name: 'Irrbloss', rarity: 'epic', night: true, types: ['spöke', 'eld'],
      color: '#1a3a4a', accent: '#7fffd4', eye: '#7fffd4', head: 'dome', extra: 'none',
      scale: 0.95, hp: 108, speed: 262, punch: 9,
      special: { type: 'teleport', name: 'Irrsken', dmg: 27, desc: 'Försvinner som ett irrbloss och dyker upp bakom motståndaren.' },
    },
    {
      id: 'manskuggan', name: 'Månskuggan', rarity: 'legendary', night: true, types: ['mörk', 'psykisk'],
      color: '#20203a', accent: '#bfe8ff', eye: '#ffffff', head: 'hood', extra: 'cape',
      scale: 1.1, hp: 126, speed: 250, punch: 10,
      special: { type: 'orbital', name: 'Månnedslag', dmg: 25, desc: 'Tre månstrålar slår ner från himlen. Flytta dig i tid!' },
    },
    {
      id: 'stjarnfallet', name: 'Stjärnfallet', rarity: 'divine', night: true, types: ['fe', 'psykisk'],
      color: '#141a3a', accent: '#ffe066', eye: '#ffffff', head: 'crown', extra: 'jet',
      scale: 1.2, hp: 136, speed: 258, punch: 11,
      passive: { type: 'shadow', name: 'Nattslöja', desc: 'Var åttonde sekund glider nästa träff rakt igenom den.' },
      special: { type: 'meteor', name: 'Stjärnregn', dmg: 9, desc: 'Sju stjärnor faller där motståndaren står. En röd ring visar var — fortsätt röra på dig!' },
    },
    // ---- Undervattensvärlden ----
    // ocean: true → bor i undervattensvärlden (Ubåten i Hamnen), inte i Monstervärlden. Leviatan
    // (oceanBoss) är havets boss: svår, men kan ge en havsrobot (se finishMatch).
    {
      id: 'elmaneten', name: 'Elmaneten', rarity: 'monster', monster: true, ocean: true, types: ['vatten', 'elektrisk'],
      color: '#bfe8ff', accent: '#ff8ac0', eye: '#ffffff', head: 'dome', extra: 'antenna',
      scale: 1, hp: 112, speed: 210, punch: 8,
      special: { type: 'burst', name: 'Brännstötar', dmg: 8, desc: 'Tre elektriska stötar i rad.' },
    },
    {
      id: 'elalen', name: 'Elålen', rarity: 'monster', monster: true, ocean: true, types: ['vatten', 'elektrisk'],
      color: '#2a4a3a', accent: '#ffe066', eye: '#ffe066', head: 'round', extra: 'fins',
      scale: 1.05, hp: 115, speed: 255, punch: 9,
      special: { type: 'dash', name: 'Blixtsim', dmg: 24, desc: 'Simmar blixtsnabbt fram och slår till.' },
    },
    {
      id: 'sagfisken', name: 'Sågfisken', rarity: 'monster', monster: true, ocean: true, types: ['vatten', 'stål'],
      color: '#8a9aa8', accent: '#3a4a5a', eye: '#ff3b3b', head: 'horn', extra: 'spikes',
      scale: 1.1, hp: 125, speed: 230, punch: 10,
      special: { type: 'flurry', name: 'Sågtänder', dmg: 8, desc: 'Fyra snabba hugg i följd, det sista hårdast.' },
    },
    {
      id: 'kraken', name: 'Kraken', rarity: 'monster', monster: true, ocean: true, types: ['vatten', 'mörk'],
      color: '#5a1a3a', accent: '#ff5a8a', eye: '#ffe066', head: 'cyclops', extra: 'none',
      scale: 1.25, hp: 140, speed: 200, punch: 11,
      special: { type: 'grapple', name: 'Tentakelgrepp', dmg: 20, desc: 'En tentakel drar in motståndaren.' },
    },
    {
      id: 'leviatan', name: 'Leviatan', rarity: 'monster', monster: true, ocean: true, oceanBoss: true, types: ['vatten', 'drake'],
      color: '#0a2a4a', accent: '#3ee8ff', eye: '#ff3b3b', head: 'horn', extra: 'fins',
      scale: 1.5, hp: 190, speed: 230, punch: 13,
      special: { type: 'tide', name: 'Havsvrede', dmg: 18, desc: 'Två jättevågor sköljer över banan. Hitta luckan!' },
    },
    // ---- Eventrobotarna ----
    // holiday: '<event>' → finns aldrig i vanliga lådor, hos Handlaren eller som slumpad
    // motståndare. De går bara att få ur eventets gåvor (se HOLIDAYS och openGift) — och
    // eventets boss (holidayBoss) genom att besegra den.
    // -- Drakfesten (januari–februari) --
    {
      id: 'lyktbot', name: 'Lyktbot', rarity: 'rare', holiday: 'drake', types: ['eld'],
      color: '#e0262e', accent: '#ffd93d', eye: '#ffe066', head: 'round', extra: 'antenna',
      scale: 1, hp: 110, speed: 225, punch: 8,
      special: { type: 'projectile', name: 'Lykteld', dmg: 19, desc: 'En brinnande pappersklykta flyger rakt fram.' },
    },
    {
      id: 'smallbot', name: 'Smällbot', rarity: 'epic', holiday: 'drake', types: ['eld', 'elektrisk'],
      color: '#ff4d4d', accent: '#ffd93d', eye: '#ffffff', head: 'box', extra: 'cannon',
      scale: 1, hp: 112, speed: 235, punch: 9,
      special: { type: 'burst', name: 'Smällare', dmg: 8, desc: 'Tre smällare i rad som spricker i gnistor.' },
    },
    {
      id: 'pappersdrake', name: 'Pappersdrake', rarity: 'legendary', holiday: 'drake', types: ['drake', 'flygande'],
      color: '#ff3b3b', accent: '#ffd93d', eye: '#3ee8ff', head: 'horn', extra: 'jet',
      scale: 1.1, hp: 124, speed: 268, punch: 10,
      special: { type: 'dash', name: 'Drakdyk', dmg: 28, desc: 'Dyker fram som en drake i vinden och slår till.' },
    },
    {
      id: 'guldraken', name: 'Guldraken', rarity: 'divine', holiday: 'drake', types: ['drake', 'eld'],
      color: '#ffcf3a', accent: '#e0262e', eye: '#ffffff', head: 'crown', extra: 'spikes',
      scale: 1.2, hp: 138, speed: 250, punch: 11,
      passive: { type: 'dragonscale', name: 'Guldfjäll', desc: 'Tar 30 % mindre skada av allt som inte är vanliga slag.' },
      special: { type: 'meteor', name: 'Lyckoregn', dmg: 9, desc: 'Sju gyllene eldklot faller där motståndaren står. En röd ring visar var — fortsätt röra på dig!' },
    },
    {
      id: 'drakdansaren', name: 'Drakdansaren', rarity: 'legendary', holiday: 'drake', holidayBoss: true, difficulty: 'medium', types: ['drake', 'strid'],
      color: '#e0262e', accent: '#ffd93d', eye: '#ffffff', head: 'horn', extra: 'cape',
      scale: 1.3, hp: 170, speed: 240, punch: 12,
      special: { type: 'firebreath', name: 'Drakeld', dmg: 7, desc: 'Sprutar eld framåt en lång stund. Kliv åt sidan!' },
    },
    // -- Påsk (mars–april) --
    {
      id: 'kycklingbot', name: 'Kycklingbot', rarity: 'rare', holiday: 'pask', types: ['flygande', 'normal'],
      color: '#ffe066', accent: '#ff9a2a', eye: '#1a1a2e', head: 'round', extra: 'none',
      scale: 0.9, hp: 100, speed: 255, punch: 8,
      special: { type: 'spread', name: 'Fjäderregn', dmg: 8, desc: 'Tre fjädrar i solfjäder.' },
    },
    {
      id: 'aggbot', name: 'Äggbot', rarity: 'epic', holiday: 'pask', types: ['normal', 'fe'],
      color: '#bfe8ff', accent: '#ff8ac0', eye: '#7a3aff', head: 'dome', extra: 'none',
      scale: 1, hp: 118, speed: 220, punch: 9,
      special: { type: 'lob', name: 'Äggbomb', dmg: 27, desc: 'Kastar ett målat ägg i en båge som exploderar.' },
    },
    {
      id: 'paskkarring', name: 'Påskkärring', rarity: 'legendary', holiday: 'pask', types: ['psykisk', 'flygande'],
      color: '#7a3aff', accent: '#ff5fd2', eye: '#ffe066', head: 'hood', extra: 'cape',
      scale: 1.05, hp: 122, speed: 262, punch: 10,
      special: { type: 'orbital', name: 'Kvastnedslag', dmg: 25, desc: 'Tre kvastar slår ner från himlen. Flytta dig i tid!' },
    },
    {
      id: 'guldhonan', name: 'Guldhönan', rarity: 'divine', holiday: 'pask', types: ['fe', 'flygande'],
      color: '#ffd93d', accent: '#ffffff', eye: '#ff5fd2', head: 'crown', extra: 'jet',
      scale: 1.15, hp: 132, speed: 262, punch: 10,
      passive: { type: 'doublejump', name: 'Gyllene vingar', desc: 'Kan hoppa en gång till mitt i luften.' },
      special: { type: 'rockets', name: 'Guldäggsregn', dmg: 9, desc: 'Fem guldägg flyger i bågar och slår ner runt motståndaren.' },
    },
    {
      id: 'paskharen', name: 'Påskharen', rarity: 'legendary', holiday: 'pask', holidayBoss: true, difficulty: 'medium', types: ['normal', 'fe'],
      color: '#f4f0ff', accent: '#ff8ac0', eye: '#ff3b6b', head: 'bunny', extra: 'none',
      scale: 1.3, hp: 165, speed: 270, punch: 11,
      special: { type: 'burst', name: 'Morotskulor', dmg: 9, desc: 'Tre morötter skjuts i rad.' },
    },
    // -- Midsommar (maj–juni) --
    {
      id: 'jordgubbsbot', name: 'Jordgubbsbot', rarity: 'rare', holiday: 'midsommar', types: ['gräs'],
      color: '#e8283c', accent: '#3fae4a', eye: '#ffe066', head: 'round', extra: 'none',
      scale: 0.95, hp: 108, speed: 235, punch: 8,
      special: { type: 'spread', name: 'Jordgubbsskur', dmg: 8, desc: 'Tre jordgubbar i solfjäder.' },
    },
    {
      id: 'grodbot', name: 'Grodbot', rarity: 'epic', holiday: 'midsommar', types: ['vatten', 'gräs'],
      color: '#3fae4a', accent: '#1f5a2a', eye: '#ffe066', head: 'dome', extra: 'none',
      scale: 0.95, hp: 112, speed: 260, punch: 9, jumpMul: 1.25,
      special: { type: 'dash', name: 'Grodhopp', dmg: 25, desc: 'Hoppar fram som en liten groda och slår till.' },
    },
    {
      id: 'blomsterbot', name: 'Blomsterbot', rarity: 'legendary', holiday: 'midsommar', types: ['gräs', 'fe'],
      color: '#ffb3d9', accent: '#7fd94a', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.05, hp: 126, speed: 240, punch: 10,
      special: { type: 'poison', name: 'Pollenmoln', dmg: 14, desc: 'Släpper ett moln av pollen som skadar över tid.' },
    },
    {
      id: 'midnattssol', name: 'Midnattssolen', rarity: 'divine', holiday: 'midsommar', types: ['eld', 'fe'],
      color: '#ffb347', accent: '#ffe066', eye: '#ffffff', head: 'crown', extra: 'jet',
      scale: 1.15, hp: 134, speed: 255, punch: 10,
      passive: { type: 'solar', name: 'Sol som aldrig går ner', desc: 'Energin laddas dubbelt så snabbt.' },
      special: { type: 'beam', name: 'Solstråle', dmg: 26, desc: 'En glödande solstråle långt fram. Hoppa högt!' },
    },
    {
      id: 'majstangen', name: 'Majstångsjätten', rarity: 'legendary', holiday: 'midsommar', holidayBoss: true, difficulty: 'medium', types: ['gräs', 'sten'],
      color: '#5a8a3a', accent: '#ffffff', eye: '#ffd93d', head: 'crown', extra: 'shoulders',
      scale: 1.4, hp: 180, speed: 215, punch: 13,
      special: { type: 'smash', name: 'Stångslag', dmg: 26, desc: 'Ett jättetungt slag med midsommarstången.' },
    },
    // -- Sommarlov (juli–augusti) --
    {
      id: 'krabbot', name: 'Krabbot', rarity: 'rare', holiday: 'sommar', types: ['vatten', 'sten'],
      color: '#ff5a3a', accent: '#8a2a1a', eye: '#ffffff', head: 'box', extra: 'spikes',
      scale: 0.95, hp: 118, speed: 210, punch: 9,
      special: { type: 'grapple', name: 'Klonyp', dmg: 17, desc: 'En klo som drar in motståndaren och nyper.' },
    },
    {
      id: 'glassbot', name: 'Glassbot', rarity: 'epic', holiday: 'sommar', types: ['is', 'fe'],
      color: '#ffb3d9', accent: '#c8915a', eye: '#3ee8ff', head: 'round', extra: 'antenna',
      scale: 0.95, hp: 110, speed: 245, punch: 9,
      special: { type: 'freeze', name: 'Glasskall', dmg: 13, desc: 'En kall glasskula som fryser motståndaren.' },
    },
    {
      id: 'surfbot', name: 'Surfbot', rarity: 'legendary', holiday: 'sommar', types: ['vatten', 'flygande'],
      color: '#35d0ff', accent: '#ffd93d', eye: '#ffffff', head: 'dome', extra: 'fins',
      scale: 1.05, hp: 122, speed: 275, punch: 10,
      special: { type: 'dash', name: 'Vågsurf', dmg: 28, desc: 'Surfar fram på en våg och slår till.' },
    },
    {
      id: 'havsgudinnan', name: 'Havsgudinnan', rarity: 'divine', holiday: 'sommar', types: ['vatten', 'psykisk'],
      color: '#1f6fb2', accent: '#7fd8ff', eye: '#ffffff', head: 'crown', extra: 'cape',
      scale: 1.15, hp: 136, speed: 252, punch: 10,
      passive: { type: 'tidal', name: 'Havets kraft', desc: 'Lagar sig själv lite hela tiden.' },
      special: { type: 'tide', name: 'Jättevåg', dmg: 17, desc: 'Två vattenväggar sköljer över hela banan med bara en lucka var. Gå in i luckan!' },
    },
    {
      id: 'robothajen', name: 'Robothajen', rarity: 'legendary', holiday: 'sommar', holidayBoss: true, difficulty: 'medium', types: ['vatten', 'mörk'],
      color: '#5a6a80', accent: '#ffffff', eye: '#ff3b3b', head: 'horn', extra: 'fins',
      scale: 1.35, hp: 170, speed: 250, punch: 13,
      special: { type: 'annihilate', name: 'Hajbett', dmg: 30, desc: 'Ett förödande bett med enorm knockback.' },
    },
    // -- Halloween (september–november) --
    {
      id: 'spokbot', name: 'Spökbot', rarity: 'rare', holiday: 'halloween', types: ['spöke'],
      color: '#f4f8ff', accent: '#9aa7c7', eye: '#1a1a2e', head: 'hood', extra: 'none',
      scale: 1, hp: 104, speed: 245, punch: 8,
      special: { type: 'teleport', name: 'BU!', dmg: 28, desc: 'Försvinner och dyker upp bakom motståndaren.' },
    },
    {
      id: 'fladdermusbot', name: 'Fladdermusbot', rarity: 'epic', holiday: 'halloween', types: ['flygande', 'mörk'],
      color: '#2a1a3a', accent: '#7a3aff', eye: '#ff3b3b', head: 'horn', extra: 'jet',
      scale: 0.95, hp: 108, speed: 265, punch: 9,
      special: { type: 'drain', name: 'Vampyrbett', dmg: 15, heal: 11, desc: 'Ett bett som lagar dig med 11 HP.' },
    },
    {
      id: 'haxbot', name: 'Häxbot', rarity: 'legendary', holiday: 'halloween', types: ['psykisk', 'gift'],
      color: '#5a2a8a', accent: '#3ddc84', eye: '#c8ff6b', head: 'hood', extra: 'cape',
      scale: 1.05, hp: 124, speed: 245, punch: 10,
      special: { type: 'poison', name: 'Häxbrygd', dmg: 15, desc: 'Släpper ett grönt giftmoln som skadar över tid.' },
    },
    {
      id: 'manvargen', name: 'Månvargen', rarity: 'divine', holiday: 'halloween', types: ['mörk', 'strid'],
      color: '#4a4a5a', accent: '#bfe8ff', eye: '#ffe066', head: 'horn', extra: 'spikes',
      scale: 1.2, hp: 140, speed: 262, punch: 12,
      passive: { type: 'bloodrage', name: 'Fullmåne', desc: 'Under halva HP springer den fortare och slår 50 % hårdare.' },
      special: { type: 'phantoms', name: 'Spökflocken', dmg: 16, desc: 'Tre spöken dyker upp runt motståndaren och skjuter från olika håll.' },
    },
    {
      id: 'pumpakungen', name: 'Pumpakungen', rarity: 'legendary', holiday: 'halloween', holidayBoss: true, difficulty: 'medium', types: ['eld', 'spöke'],
      color: '#ff7a1a', accent: '#2a1a3a', eye: '#ffe066', head: 'pumpkin', extra: 'cape',
      scale: 1.35, hp: 175, speed: 235, punch: 12,
      special: { type: 'lob', name: 'Pumpabomb', dmg: 30, desc: 'Kastar en lysande pumpa i en båge som exploderar.' },
    },
    // -- Jul (december) --
    {
      id: 'snogubbe', name: 'Snögubbot', rarity: 'rare', holiday: 'jul', types: ['is'],
      color: '#f4f8ff', accent: '#2a3a5a', eye: '#ff7a1a', head: 'round', extra: 'none',
      scale: 1.05, hp: 115, speed: 200, punch: 8,
      special: { type: 'freeze', name: 'Snöboll', dmg: 12, desc: 'En snöboll som fryser motståndaren i 1,1 sekunder.' },
    },
    {
      id: 'pepparkaka', name: 'Pepparkaksbot', rarity: 'epic', holiday: 'jul', types: ['normal', 'eld'],
      color: '#b8692e', accent: '#ffffff', eye: '#ff3b3b', head: 'round', extra: 'none',
      scale: 0.95, hp: 105, speed: 250, punch: 9,
      special: { type: 'burst', name: 'Kryddskott', dmg: 8, desc: 'Tre heta pepparkaksskott i rad.' },
    },
    {
      id: 'renbot', name: 'Renbot', rarity: 'legendary', holiday: 'jul', types: ['is', 'flygande'],
      color: '#8a5a32', accent: '#3a2414', eye: '#ff2020', head: 'horn', extra: 'jet',
      scale: 1.1, hp: 125, speed: 270, punch: 10,
      special: { type: 'dash', name: 'Slädrusning', dmg: 28, desc: 'Rusar fram som en släde och slår till.' },
    },
    {
      id: 'snoangel', name: 'Snöängel', rarity: 'divine', holiday: 'jul', types: ['is', 'fe'],
      color: '#eaf6ff', accent: '#3ee8ff', eye: '#bfe8ff', head: 'crown', extra: 'jet',
      scale: 1.15, hp: 135, speed: 260, punch: 10,
      passive: { type: 'frostskin', name: 'Frostpansar', desc: 'Den som slår Snöängeln fryser till och blir långsam en kort stund.' },
      special: { type: 'snowballs', name: 'Snöbollskrig', dmg: 9, desc: 'Kastar fem snöbollar i bågar runt motståndaren. Varje träff fryser en kort stund — spring!' },
    },
    {
      id: 'tomte', name: 'Robottomten', rarity: 'legendary', holiday: 'jul', holidayBoss: true, difficulty: 'medium', types: ['is', 'normal'],
      color: '#d4202a', accent: '#ffffff', eye: '#ffd93d', head: 'santa', extra: 'cape',
      scale: 1.3, hp: 170, speed: 235, punch: 12,
      special: { type: 'lob', name: 'Julklappsbomb', dmg: 30, desc: 'Kastar en julklapp i en båge som exploderar.' },
    },
    // ---- Monstervärldens kungar och drottning ----
    // Man möter dem alltid fem mot en: du och fyra AI-robotar (se makeAllies i game.js).
    // Långt, långt svårare än de vanliga monstren: enormt mycket HP, hårda slag, dubbelt så
    // starka specialattacker, den skarpaste AI:n och en ilska som växer ju längre striden pågår
    // (se ROYAL_TIER i game.js). De ger var sitt eget kungligt föremål och alltid en
    // supervapendel.
    {
      id: 'drakkungen', name: 'Drakkungen', rarity: 'monster', monster: true, royal: 'king', types: ['drake', 'eld'], drop: 'drakkronan',
      color: '#b3261e', accent: '#ffd93d', eye: '#ffb347', head: 'crown', extra: 'cape',
      scale: 1.8, hp: 1150, speed: 230, punch: 14,
      special: { type: 'annihilate', name: 'Kungseld', dmg: 34, desc: 'Ett förödande eldslag med enorm knockback.' },
    },
    {
      id: 'frostkungen', name: 'Frostkungen', rarity: 'monster', monster: true, royal: 'king', types: ['is', 'vatten'], drop: 'frostmanteln',
      color: '#bfe8ff', accent: '#ffd93d', eye: '#3ee8ff', head: 'crown', extra: 'spikes',
      scale: 1.75, hp: 1200, speed: 240, punch: 13,
      special: { type: 'freeze', name: 'Evig is', dmg: 18, desc: 'Fryser motståndaren och slår hårt.' },
    },
    {
      id: 'stenkungen', name: 'Stenkungen', rarity: 'monster', monster: true, royal: 'king', types: ['sten', 'mark'], drop: 'stenhandskarna',
      color: '#7a6a58', accent: '#ffd93d', eye: '#ff7a1a', head: 'crown', extra: 'shoulders',
      scale: 1.9, hp: 1200, speed: 190, punch: 12,
      special: { type: 'smash', name: 'Bergsnäve', dmg: 26, desc: 'Ett gigantiskt slag med lång räckvidd.' },
    },
    {
      id: 'skuggdrottningen', name: 'Skuggdrottningen', rarity: 'monster', monster: true, royal: 'queen', types: ['mörk', 'psykisk'], drop: 'drottningdiademet',
      color: '#2a0f3a', accent: '#ffd93d', eye: '#ff5fd2', head: 'crown', extra: 'cape',
      scale: 1.85, hp: 1400, speed: 260, punch: 13,
      special: { type: 'orbital', name: 'Drottningens dom', dmg: 24, desc: 'Tre skuggpelare slår ner. Flytta dig i tid!' },
    },
  ];

  // ---------- Utrustning ----------
  // Vinner man en monsterstrid får man ALLTID det föremål som just det monstret är satt att ge
  // (def.drop, se ROBOTS ovan) — ingen slump i VILKET föremål, så man vet i förväg exakt vad
  // man ska få. Man kan bära ETT i taget (equipItem), och det ger en permanent bonus på en
  // eller flera av robotens grundsiffror så länge det bärs, oavsett vilken robot man spelar
  // med eller vilken typ av match det är.
  const EQUIPMENT = [
    { id: 'steelshield', name: 'Stålsköld', stat: { hp: 25 }, desc: '+25 HP så länge den bärs.' },
    { id: 'platearmor', name: 'Pansarplatta', stat: { hp: 12 }, desc: '+12 HP så länge den bärs.' },
    { id: 'servoarms', name: 'Servoarmar', stat: { punch: 4 }, desc: '+4 i slagstyrka så länge de bärs.' },
    { id: 'fangblade', name: 'Vasständer', stat: { punch: 2 }, desc: '+2 i slagstyrka så länge de bärs.' },
    { id: 'turbofeet', name: 'Turbofötter', stat: { speed: 35 }, desc: '+35 i fart så länge de bärs.' },
    { id: 'lightrig', name: 'Fjäderdon', stat: { speed: 18 }, desc: '+18 i fart så länge de bärs.' },
    // Ett eget föremål för varje vanligt monster.
    { id: 'drakfjallet', name: 'Drakfjället', stat: { hp: 18, punch: 1 }, desc: '+18 HP och +1 i slagstyrka. Från Sumpdraken.' },
    { id: 'uggleogat', name: 'Uggleögat', stat: { punch: 2, speed: 20 }, desc: '+2 i slagstyrka och +20 i fart. Från Nattugglan.' },
    { id: 'lavahjartat', name: 'Lavahjärtat', stat: { hp: 10, punch: 3 }, desc: '+10 HP och +3 i slagstyrka. Från Lavagolemen.' },
    { id: 'taggpansaret', name: 'Taggpansaret', stat: { hp: 20, punch: 2 }, desc: '+20 HP och +2 i slagstyrka. Från Taggormen.' },
    { id: 'myggvingarna', name: 'Myggvingarna', stat: { speed: 28 }, desc: '+28 i fart. Från Mygghärvan.' },
    { id: 'djuphjalmen', name: 'Djuphjälmen', stat: { hp: 30 }, desc: '+30 HP. Från Djupvakten.' },
    // Butiksvaror: går BARA att köpa för mynt i Butiken, aldrig att vinna i en strid.
    // Några av dem har en egen effekt (effect) som inget stridsföremål har.
    { id: 'raketskorna', name: 'Raketskorna', shop: 300, stat: { speed: 50 }, desc: '+50 i fart.' },
    { id: 'titanplattan', name: 'Titanplattan', shop: 400, stat: { hp: 45 }, desc: '+45 HP.' },
    { id: 'plasmanavarna', name: 'Plasmanävarna', shop: 450, stat: { punch: 8 }, desc: '+8 i slagstyrka.' },
    { id: 'energikarnan', name: 'Energikärnan', shop: 500, stat: {}, effect: { startEnergy: 100 }, desc: 'Du börjar varje match med full energi — specialattacken direkt!' },
    { id: 'vampyrtanden', name: 'Vampyrtanden', shop: 550, stat: {}, effect: { lifesteal: 0.4 }, desc: 'Dina vanliga slag läker dig med 40 % av skadan de gör.' },
    { id: 'balansringen', name: 'Balansringen', shop: 650, stat: { hp: 20, punch: 4, speed: 20 }, desc: '+20 HP, +4 i slagstyrka och +20 i fart.' },
    { id: 'fjaderskorna', name: 'Fjäderskorna', shop: 250, stat: {}, effect: { jumpMul: 1.3 }, desc: 'Du hoppar 30 % högre.' },
    { id: 'magnetstovlarna', name: 'Magnetstövlarna', shop: 350, stat: { hp: 5 }, effect: { noKnock: true }, desc: 'Ingenting kan knuffa dig bakåt. +5 HP.' },
    { id: 'skoldgeneratorn', name: 'Sköldgeneratorn', shop: 450, stat: {}, effect: { startShield: 3 }, desc: 'Du är osårbar de första 3 sekunderna av varje match.' },
    { id: 'snabbchippet', name: 'Snabbchippet', shop: 500, stat: { punch: 3, speed: 35 }, desc: '+3 i slagstyrka och +35 i fart.' },
    { id: 'taggrustningen', name: 'Taggrustningen', shop: 600, stat: { hp: 10 }, effect: { thorns: 0.35 }, desc: 'Den som slår dig tar själv 35 % av skadan tillbaka. +10 HP.' },
    { id: 'turbomotorn', name: 'Turbomotorn', shop: 700, stat: {}, effect: { specialCost: 35 }, desc: 'Specialattacken kostar bara 35 energi i stället för 50.' },
    { id: 'turchippet', name: 'Turchippet', shop: 750, stat: {}, effect: { crit: 0.2 }, desc: 'Vart femte vanligt slag (ungefär) blir en kritisk träff med tre gånger så mycket skada.' },
    { id: 'livsbatteriet', name: 'Livsbatteriet', shop: 800, stat: { hp: 60 }, desc: '+60 HP.' },
    { id: 'guldrustningen', name: 'Guldrustningen', shop: 1200, stat: { hp: 40, punch: 6, speed: 25 }, desc: '+40 HP, +6 i slagstyrka och +25 i fart. Butikens finaste vara.' },
    // Kungligt: bara från Monstervärldens kungar och drottning.
    { id: 'drakkronan', name: 'Drakkronan', royal: true, stat: { hp: 25, punch: 6 }, desc: '+25 HP och +6 i slagstyrka. Från Drakkungen.' },
    { id: 'frostmanteln', name: 'Frostmanteln', royal: true, stat: { hp: 45 }, desc: '+45 HP. Från Frostkungen.' },
    { id: 'stenhandskarna', name: 'Stenhandskarna', royal: true, stat: { punch: 9 }, desc: '+9 i slagstyrka. Från Stenkungen.' },
    { id: 'drottningdiademet', name: 'Drottningens diadem', royal: true, stat: { hp: 30, punch: 6, speed: 30 }, desc: '+30 HP, +6 i slagstyrka och +30 i fart. Från Skuggdrottningen.' },
    // Supervapen går aldrig att få direkt — bara genom att sätta ihop `pieces` delar, som kan
    // droppa (utöver det bestämda föremålet) efter en monstervinst, oavsett vilket monster (se
    // SUPER_PIECE_CHANCE och finishMatch()). Varje supervapen har en EGEN superkraft (`power`)
    // som inget annat vapen har, och som man använder en gång per match (Q eller I).
    {
      id: 'megavapen', name: 'Megavapnet', pieces: 5, stat: { hp: 20, punch: 6, speed: 15 },
      power: { type: 'megabeam', name: 'Megastråle', desc: 'En jättelik stråle tvärs över hela banan i din fil — 28 skada. Kliv undan i djupled!' },
      desc: '+20 HP, +6 i slagstyrka och +15 i fart.',
    },
    {
      id: 'askhammaren', name: 'Åskhammaren', pieces: 3, stat: { punch: 4 },
      power: { type: 'thunder', name: 'Blixtnedslag', desc: 'Fem blixtar slår ner på motståndaren, var den än står — 6 skada var.' },
      desc: '+4 i slagstyrka.',
    },
    {
      id: 'drakhjartat', name: 'Drakhjärtat', pieces: 3, stat: { hp: 10 },
      power: { type: 'dragon', name: 'Drakvrede', desc: 'I sex sekunder brinner du: dubbel skada på vanliga slag, och ingenting kan knuffa dig.' },
      desc: '+10 HP.',
    },
    {
      id: 'spegelskolden', name: 'Spegelskölden', pieces: 3, stat: { hp: 15 },
      power: { type: 'mirror', name: 'Spegelvärn', desc: 'I fem sekunder studsar all skada du tar tillbaka på motståndaren.' },
      desc: '+15 HP.',
    },
    {
      id: 'livskristallen', name: 'Livskristallen', pieces: 3, stat: { hp: 20 },
      power: { type: 'revive', name: 'Livsljus', desc: 'Läker hälften av ditt HP på en gång.' },
      desc: '+20 HP.',
    },
    {
      id: 'gravitronen', name: 'Gravitronen', pieces: 3, stat: { speed: 20 },
      power: { type: 'gravity', name: 'Antigravitation', desc: 'Motståndaren svävar hjälplöst upp i luften i två sekunder och kraschar sedan i marken — 16 skada.' },
      desc: '+20 i fart.',
    },
  ];
  const EQUIPMENT_IDS = new Set(EQUIPMENT.map((e) => e.id));
  const SUPER_WEAPONS = EQUIPMENT.filter((e) => e.power);
  const SUPER_PIECE_CHANCE = 0.25; // 25 % chans per monstervinst att hitta en del, oavsett vilket monster
  const SHOP_ITEMS = EQUIPMENT.filter((e) => e.shop);

  // ---------- Mynt ----------
  // Tjänas i matcher (se finishMatch) och på den dagliga lådan, och används bara i Butiken.
  const COINS = { win: 10, loss: 2, stakeWin: 20, bossWin: 30, monsterWin: 15, royalWin: 100, daily: 20, team3Win: 25, team5Win: 40 };
  const WINS_PER_BOX = 2; // en låda varannan vinst (stadsrobotar och monster ger annat i stället)
  const TEAM_SIZES = [3, 5];
  const MAX_COINS = 10000000;
  const addCoins = (acct, n) => { acct.coins = Math.min(MAX_COINS, (acct.coins || 0) + n); return n; };

  // ---------- Uppdrag ----------
  // Fyra uppdrag åt gången, och de tar aldrig slut: så fort ett blir klart kommer ett nytt i
  // dess ställe. Ju fler man klarat, desto högre uppdragsnivå — större mål men mer mynt.
  // Var tredje klarat uppdrag ger en bonuslåda. Framstegen räknas i finishMatch()/openBox() —
  // aldrig av klienten själv — och mynten delas ut så fort ett uppdrag är klart.
  // name(n, param) ger texten, där n är målet och param typen/sällsyntheten (om uppdraget har en).
  const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
  const QUEST_POOL = [
    { id: 'win', on: 'win', goal: 3, step: 1, coins: 40, name: (n) => `Vinn ${plural(n, 'en match', 'matcher')}` },
    { id: 'play', on: 'play', goal: 5, step: 2, coins: 30, name: (n) => `Spela ${plural(n, 'en match', 'matcher')}` },
    { id: 'streak', on: 'streak', goal: 2, step: 1, coins: 60, name: (n) => `Vinn ${n} matcher i rad` },
    { id: 'monster', on: 'monster', goal: 2, step: 1, coins: 50, name: (n) => `Besegra ${plural(n, 'ett monster', 'monster')}` },
    { id: 'boss', on: 'boss', goal: 1, step: 1, coins: 60, name: (n) => `Besegra ${plural(n, 'en mystisk robot', 'mystiska robotar')}` },
    { id: 'stake', on: 'stake', goal: 1, step: 1, coins: 50, name: (n) => `Vinn ${plural(n, 'en insatsmatch', 'insatsmatcher')}` },
    { id: 'royal', on: 'royal', goal: 1, step: 0, coins: 150, name: () => 'Besegra en kung eller drottningen' },
    { id: 'box', on: 'box', goal: 2, step: 1, coins: 30, name: (n) => `Öppna ${plural(n, 'en låda', 'lådor')}` },
    { id: 'type', on: 'typewin', goal: 2, step: 1, coins: 50, param: 'type', name: (n, p) => `Vinn ${plural(n, 'en match', 'matcher')} med en ${TYPES[p].label}-robot` },
    { id: 'rarity', on: 'raritywin', goal: 2, step: 1, coins: 50, param: 'rarity', name: (n, p) => `Vinn ${plural(n, 'en match', 'matcher')} med en ${RARITY[p].label.toLowerCase()} robot` },
    { id: 'divine', on: 'divinewin', goal: 1, step: 1, coins: 60, name: (n) => `Vinn ${plural(n, 'en match', 'matcher')} med en gudomlig robot` },
    { id: 'street', on: 'street', goal: 1, step: 1, coins: 50, name: (n) => `Vinn ${plural(n, 'en robot', 'robotar')} som går omkring i staden` },
    { id: 'elite', on: 'elite', goal: 1, step: 0, coins: 200, name: () => 'Besegra en elitrobot i staden' }, // bara från nivå ELITE_LEVEL
    { id: 'elite3', on: 'elite', goal: 3, step: 1, coins: 400, name: (n) => `Besegra ${n} elitrobotar i staden` }, // bara från nivå CHAMPION_LEVEL
    { id: 'champion', on: 'champion', goal: 1, step: 0, coins: 600, name: () => 'Besegra stadens mästare' }, // bara från nivå CHAMPION_LEVEL
    { id: 'tower', on: 'tower', goal: 2, step: 1, coins: 120, name: (n) => `Klättra ${n} våningar i Utmaningstornet` }, // bara från nivå TOWER_LEVEL
  ];
  const questById = Object.fromEntries(QUEST_POOL.map((q) => [q.id, q]));
  const QUEST_SLOTS = 4;
  const QUEST_BONUS_EVERY = 3;
  const QUESTS_PER_LEVEL = 5;
  const QUEST_MAX_LEVEL = 6;
  // Minst två av de här ligger alltid på tavlan, så att det alltid finns något som går att klara.
  const EASY_QUESTS = ['win', 'play', 'streak', 'box', 'monster'];
  const MIN_EASY = 2;
  // Ett uppdrag som inte gått framåt på så här många matcher byts mot ett nytt.
  const QUEST_STALE = 8;
  const QUEST_RARITIES = ['common', 'rare', 'epic', 'legendary']; // gudomliga har ett eget uppdrag

  const questLevel = (done) => Math.min(QUEST_MAX_LEVEL, Math.floor(done / QUESTS_PER_LEVEL));

  // Nästa uppdrag i kedjan: bestäms av löpnumret seq, men hoppar över sådana som redan ligger
  // på tavlan och sådana man inte kan klara med sina robotar (typen och sällsyntheten väljs
  // bland robotarna man har). Mål och belöning låses när uppdraget dyker upp.
  function nextQuest(acct, st) {
    const owned = Object.keys(acct.inv || {}).filter((id) => acct.inv[id] > 0).map((id) => robotById[id]).filter(Boolean);
    const types = [...new Set(owned.flatMap((r) => r.types))];
    const rarities = QUEST_RARITIES.filter((r) => owned.some((o) => o.rarity === r));
    const taken = new Set(st.active.map((q) => q.id));
    const needEasy = st.active.filter((q) => EASY_QUESTS.includes(q.id)).length < MIN_EASY;
    for (;;) {
      st.seq += 1;
      let h = hashName(`uppdrag-${st.seq}`);
      const next = () => { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; h = (h ^ (h >>> 13)) >>> 0; return h; };
      const base = QUEST_POOL[next() % QUEST_POOL.length];
      if (taken.has(base.id) || (needEasy && !EASY_QUESTS.includes(base.id))) continue;
      if ((base.param === 'type' && !types.length) || (base.param === 'rarity' && !rarities.length)) continue;
      if (base.id === 'divine' && !owned.some((o) => o.rarity === 'divine')) continue;
      if (base.id === 'elite' && !(acct.level >= ELITE_LEVEL)) continue;
      if ((base.id === 'elite3' || base.id === 'champion') && !(acct.level >= CHAMPION_LEVEL)) continue;
      if (base.id === 'tower' && !(acct.level >= TOWER_LEVEL && (acct.tower || 1) <= TOWER_TOP)) continue;
      const level = questLevel(st.done);
      const q = { id: base.id, goal: base.goal + base.step * level, coins: Math.round(base.coins * (1 + 0.25 * level)), prog: 0, idle: 0 };
      if (base.param === 'type') q.param = types[next() % types.length];
      if (base.param === 'rarity') q.param = rarities[next() % rarities.length];
      return q;
    }
  }

  function questState(acct) {
    // Servern läser konton direkt ur databasen, utan sanitize(), så gamla konton kan fortfarande
    // ha de dagliga uppdragen ({ day, prog, ... }) — de får en ny tavla.
    if (!acct.quests || !Array.isArray(acct.quests.active)) acct.quests = { seq: 0, done: 0, streak: 0, active: [] };
    const st = acct.quests;
    while (st.active.length < QUEST_SLOTS) st.active.push(nextQuest(acct, st));
    return st;
  }

  const questName = (q) => questById[q.id].name(q.goal, q.param);

  // events: vad som hände, t.ex. ['play', 'win', 'monster']. robotDef: roboten man spelade med
  // (för typ- och sällsynthetsuppdragen).
  function questEvent(acct, events, robotDef) {
    const out = { completed: [], added: [], bonus: 0 };
    const st = questState(acct);
    const played = events.includes('play');
    if (played) st.streak = events.includes('win') ? st.streak + 1 : 0;
    st.active = st.active.filter((q) => {
      const base = questById[q.id];
      const before = q.prog;
      if (base.on === 'streak') {
        q.prog = Math.min(q.goal, Math.max(q.prog, st.streak));
      } else if (events.includes(base.on)
        && !(base.param === 'type' && !(robotDef && robotDef.types.includes(q.param)))
        && !(base.param === 'rarity' && !(robotDef && robotDef.rarity === q.param))) {
        q.prog += 1;
      }
      if (q.prog > before) q.idle = 0;
      else if (played) q.idle += 1;
      if (q.idle >= QUEST_STALE) return false;
      if (q.prog < q.goal) return true;
      addCoins(acct, q.coins);
      out.completed.push({ name: questName(q), coins: q.coins });
      st.done += 1;
      if (st.done % QUEST_BONUS_EVERY === 0) {
        acct.boxes += 1;
        out.bonus += 1;
      }
      return false;
    });
    while (st.active.length < QUEST_SLOTS) {
      const q = nextQuest(acct, st);
      st.active.push(q);
      out.added.push(questName(q));
    }
    return out;
  }

  function questView(acct) {
    const st = questState(acct);
    return {
      list: st.active.map((q) => ({ id: q.id, name: questName(q), goal: q.goal, coins: q.coins, prog: q.prog, staleIn: QUEST_STALE - q.idle })),
      done: st.done,
      level: questLevel(st.done) + 1,
      toBonus: QUEST_BONUS_EVERY - (st.done % QUEST_BONUS_EVERY),
      streak: st.streak,
    };
  }

  // ---------- Vecko- och månadsuppdrag ----------
  // Större mål med större belöningar. Samma för alla under veckan (måndag–söndag) respektive
  // månaden. Klarar man alla får man flera bonuslådor.
  const PERIOD_QUESTS = {
    week: {
      label: 'Veckans', count: 3, bonusBoxes: 3,
      pool: [
        { id: 'w_win15', name: 'Vinn 15 matcher', goal: 15, coins: 150, on: 'win' },
        { id: 'w_play25', name: 'Spela 25 matcher', goal: 25, coins: 120, on: 'play' },
        { id: 'w_monster10', name: 'Besegra 10 monster', goal: 10, coins: 200, on: 'monster' },
        { id: 'w_boss3', name: 'Besegra 3 mystiska robotar', goal: 3, coins: 200, on: 'boss' },
        { id: 'w_royal2', name: 'Besegra 2 kungar eller drottningen', goal: 2, coins: 300, on: 'royal' },
        { id: 'w_box10', name: 'Öppna 10 lådor', goal: 10, coins: 150, on: 'box' },
        { id: 'w_divine5', name: 'Vinn 5 matcher med en gudomlig robot', goal: 5, coins: 250, on: 'divinewin' },
      ],
    },
    month: {
      label: 'Månadens', count: 2, bonusBoxes: 6,
      pool: [
        { id: 'm_win60', name: 'Vinn 60 matcher', goal: 60, coins: 700, on: 'win' },
        { id: 'm_monster40', name: 'Besegra 40 monster', goal: 40, coins: 800, on: 'monster' },
        { id: 'm_royal8', name: 'Besegra 8 kungar eller drottningen', goal: 8, coins: 1000, on: 'royal' },
        { id: 'm_boss10', name: 'Besegra 10 mystiska robotar', goal: 10, coins: 800, on: 'boss' },
        { id: 'm_box30', name: 'Öppna 30 lådor', goal: 30, coins: 600, on: 'box' },
      ],
    },
  };
  const PERIOD_IDS = new Set(Object.values(PERIOD_QUESTS).flatMap((p) => p.pool.map((q) => q.id)));

  // ISO-vecka, t.ex. "2026-v44".
  function weekKey(today) {
    const [y, m, d] = today.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3); // torsdagen samma vecka
    const jan4 = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
    const week = 1 + Math.round(((t - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
    return `${t.getUTCFullYear()}-v${week}`;
  }
  const periodKey = (period, today) => (period === 'week' ? weekKey(today) : today.slice(0, 7));

  function periodQuestsFor(period, key) {
    const cfg = PERIOD_QUESTS[period];
    let h = hashName(`${period}-${key}`);
    const next = () => { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; h = (h ^ (h >>> 13)) >>> 0; return h; };
    const pool = [...cfg.pool];
    const picked = [];
    while (picked.length < cfg.count && pool.length) picked.push(pool.splice(next() % pool.length, 1)[0]);
    return picked;
  }

  const periodField = (period) => (period === 'week' ? 'wquests' : 'mquests');

  function periodEvent(acct, today, period, events) {
    const out = { completed: [], bonusBoxes: 0 };
    const key = periodKey(period, today);
    const field = periodField(period);
    if (!acct[field] || acct[field].key !== key) acct[field] = { key, prog: {}, done: [], bonus: false };
    const st = acct[field];
    const cfg = PERIOD_QUESTS[period];
    for (const q of periodQuestsFor(period, key)) {
      if (st.done.includes(q.id) || !events.includes(q.on)) continue;
      st.prog[q.id] = (st.prog[q.id] || 0) + 1;
      if (st.prog[q.id] >= q.goal) {
        st.done.push(q.id);
        addCoins(acct, q.coins);
        out.completed.push({ name: `${cfg.label}: ${q.name}`, coins: q.coins });
      }
    }
    if (!st.bonus && st.done.length >= cfg.count) {
      st.bonus = true;
      acct.boxes += cfg.bonusBoxes;
      out.bonusBoxes = cfg.bonusBoxes;
    }
    return out;
  }

  function periodView(acct, today, period) {
    const key = periodKey(period, today);
    const field = periodField(period);
    const st = acct[field] && acct[field].key === key ? acct[field] : { prog: {}, done: [], bonus: false };
    return {
      label: PERIOD_QUESTS[period].label,
      bonusBoxes: PERIOD_QUESTS[period].bonusBoxes,
      list: periodQuestsFor(period, key).map((q) => ({ id: q.id, name: q.name, goal: q.goal, coins: q.coins, prog: Math.min(q.goal, st.prog[q.id] || 0), done: st.done.includes(q.id) })),
      bonus: !!st.bonus,
    };
  }

  // ---------- Daglig streak ----------
  // Varje dag i rad man hämtar den dagliga lådan växer streaken. Mer mynt ju längre den är,
  // och extra belöningar vid 7, 30, 100 och 365 dagar (en hel årsstreak ger ett eget skin).
  const STREAK_MILESTONES = {
    7: { boxes: 1, coins: 100 },
    30: { boxes: 3, coins: 300 },
    100: { boxes: 5, coins: 1000 },
    365: { boxes: 10, coins: 3000, skin: 'arsguld' },
  };
  function prevDay(today) {
    const [y, m, d] = today.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  }

  // ---------- Robotnivåer ----------
  // Dubbletter uppgraderar en robot: från nivå N till N+1 kostar N dubbletter (en kopia blir
  // alltid kvar). Varje nivå ger +6 % HP och slag och +3 % fart.
  const ROBOT_MAX_LV = 5;
  const upgradeCost = (lv) => lv;
  const robotLevel = (acct, id) => (acct.robotLv && acct.robotLv[id]) || 1;
  function levelUpDef(def, lv) {
    if (!(lv > 1)) return def;
    const k = lv - 1;
    return {
      ...def, level: lv,
      hp: Math.round(def.hp * (1 + 0.06 * k)),
      punch: Math.round(def.punch * (1 + 0.06 * k) * 10) / 10,
      speed: Math.round(def.speed * (1 + 0.03 * k)),
    };
  }

  // ---------- Skins ----------
  // Köps i Butiken och sätts på vilken egen robot man vill i Garaget. mat styr hur ytan ser ut.
  const SKINS = [
    { id: 'guld', name: 'Guld', price: 400, color: '#ffcf3a', accent: '#b8860b', eye: '#ffffff', mat: { metalness: 0.6, roughness: 0.25, tint: 0.3 } },
    { id: 'skugga', name: 'Skugga', price: 550, color: '#17131f', accent: '#3a2a5a', eye: '#ff3b3b', mat: { metalness: 0.1, roughness: 0.95 } },
    { id: 'neon', name: 'Neon', price: 600, color: '#10102a', accent: '#ff2bd6', eye: '#3ee8ff', mat: { neon: true } },
    { id: 'kristall', name: 'Kristall', price: 750, color: '#bfefff', accent: '#7fd8ff', eye: '#ffffff', mat: { crystal: true } },
    { id: 'regnbage', name: 'Regnbåge', price: 1000, color: '#ff3b3b', accent: '#3ee8ff', eye: '#ffffff', mat: { rainbow: true } },
    { id: 'arsguld', name: 'Årsguld', price: null, color: '#fff3b0', accent: '#ffd93d', eye: '#ff5fd2', mat: { metalness: 0.6, roughness: 0.2, tint: 0.35, neon: true }, desc: 'Bara för den som har en årsstreak på 365 dagar.' },
    { id: 'sasong', name: 'Säsongsmästare', price: null, color: '#2a1050', accent: '#ffd93d', eye: '#3ee8ff', mat: { metalness: 0.5, roughness: 0.3, neon: true }, desc: 'Bara för den som når nivå 20 i en säsong.' },
  ];
  const skinById = Object.fromEntries(SKINS.map((k) => [k.id, k]));

  function buySkin(acct, id) {
    const skin = skinById[id];
    if (!skin || skin.price === null) return { error: 'Det skinnet går inte att köpa.' };
    acct.skins = acct.skins || [];
    if (acct.skins.includes(id)) return { error: 'Du har redan det skinnet.' };
    if ((acct.coins || 0) < skin.price) return { error: `Du behöver ${skin.price - (acct.coins || 0)} mynt till.` };
    acct.coins -= skin.price;
    acct.skins.push(id);
    return { bought: id };
  }

  // skinId === null tar av skinnet.
  function setSkin(acct, robotId, skinId) {
    if (count(acct, robotId) < 1) return { error: 'Du äger inte den roboten.' };
    acct.robotSkin = acct.robotSkin || {};
    if (skinId === null) { delete acct.robotSkin[robotId]; return { skin: null }; }
    if (!(acct.skins || []).includes(skinId)) return { error: 'Du äger inte det skinnet.' };
    acct.robotSkin[robotId] = skinId;
    return { skin: skinId };
  }

  function upgradeRobot(acct, id) {
    if (!robotById[id] || count(acct, id) < 1) return { error: 'Du äger inte den roboten.' };
    const lv = robotLevel(acct, id);
    if (lv >= ROBOT_MAX_LV) return { error: 'Roboten har redan högsta nivån.' };
    const cost = upgradeCost(lv);
    const spare = count(acct, id) - 1;
    if (spare < cost) return { error: `Du behöver ${cost} dubbletter (du har ${spare}).` };
    for (let i = 0; i < cost; i++) removeRobot(acct, id);
    acct.robotLv = acct.robotLv || {};
    acct.robotLv[id] = lv + 1;
    return { level: lv + 1 };
  }

  // Köper en butiksvara. Mynten finns bara på servern (eller i gästens egen webbläsare).
  // Lådor går alltid att köpa, så att mynten aldrig blir värdelösa när man köpt allt annat.
  // En guldlåda räknas som en vanlig låda i acct.boxes, men acct.goldBoxes säger hur många
  // av dem som är guld — de öppnas först och ger minst en episk robot (se openBox).
  const BOX_PRICES = { box: 250, gold: 900 };

  function buyBox(acct, kind) {
    const price = BOX_PRICES[kind];
    if (!price) return { error: 'Den lådan finns inte i Butiken.' };
    if ((acct.coins || 0) < price) return { error: `Du behöver ${price - (acct.coins || 0)} mynt till.` };
    acct.coins -= price;
    acct.boxes += 1;
    if (kind === 'gold') acct.goldBoxes = (acct.goldBoxes || 0) + 1;
    return { bought: kind };
  }

  function buyItem(acct, id) {
    const item = SHOP_ITEMS.find((e) => e.id === id);
    if (!item) return { error: 'Den varan finns inte i Butiken.' };
    if ((acct.equipmentInv[id] || 0) > 0) return { error: 'Du har redan den.' };
    if ((acct.coins || 0) < item.shop) return { error: `Du behöver ${item.shop - (acct.coins || 0)} mynt till.` };
    acct.coins -= item.shop;
    addEquipment(acct, id);
    return { bought: id };
  }

  const robotById = Object.fromEntries(ROBOTS.map((r) => [r.id, r]));
  // Robotar som bara finns på ett ställe (event, natten, havet, månen, Vulkanön, Spökslottet,
  // Skattön, vädret, drakäggen): aldrig i lådor, hos Handlaren eller som slumpad motståndare,
  // och de syns inte i garaget förrän man har dem.
  const isLimited = (r) => !!(r && (r.holiday || r.night || r.sea || r.moon || r.volcano || r.haunted || r.pirate || r.weatherBot || r.egg || r.jungle || r.garden || r.past || r.future || r.fossil || r.xmas || r.ninja || r.fusion || r.titan || r.clanRobot || r.newyear || r.chainPrize || r.monthBoss));
  // Monster som bor i en egen värld (inte i Monstervärlden eller grottan).
  const isWorldMonster = (r) => !!(r && (r.ocean || r.moonMonster || r.volcanoMonster || r.hauntedMonster || r.pirateMonster || r.jungleMonster || r.pastMonster || r.futureMonster || r.titanMonster || r.chainBoss));
  // Robotbygget: ens egen robot, ihopsatt av delar från tre robotar man äger (se byggeDef).
  // Den står med flit INTE i ROBOTS, så den hamnar aldrig i lådor, på gatan, i tornet eller som
  // motståndare — men den går att äga (inv.bygge) och spela med som vilken robot som helst.
  const BYGGE_BASE = {
    id: 'bygge', name: 'Mitt bygge', rarity: 'custom', types: ['normal'],
    color: '#9aa7c7', accent: '#2f3646', eye: '#3ee8ff', head: 'box', extra: 'none',
    scale: 1, hp: 100, speed: 230, punch: 8,
    special: { type: 'projectile', name: 'Energiskott', dmg: 20, desc: 'Ett stort skott rakt fram.' },
  };
  robotById.bygge = BYGGE_BASE;

  // Hur ett föremål syns på roboten: [form, färg]. Formerna ritas i render3d.js.
  const ITEM_LOOK = {
    turbofeet: ['boots', '#35d0ff'], lightrig: ['boots', '#9be15d'], raketskorna: ['boots', '#ff7a1a'],
    fjaderskorna: ['boots', '#ffffff'], magnetstovlarna: ['boots', '#ff3b3b'],
    myggvingarna: ['wings', '#9be15d'],
    steelshield: ['armor', '#9aa7c7'], platearmor: ['armor', '#6a7084'], titanplattan: ['armor', '#cfd8e6'],
    guldrustningen: ['armor', '#ffd93d'], taggrustningen: ['armor', '#8a5a2a'], taggpansaret: ['armor', '#5a7a3a'],
    drakfjallet: ['armor', '#2fae5a'], frostmanteln: ['armor', '#bfe8ff'],
    djuphjalmen: ['helmet', '#1f6fb2'], uggleogat: ['helmet', '#ffe066'],
    servoarms: ['gloves', '#9aa7c7'], fangblade: ['gloves', '#ffffff'], plasmanavarna: ['gloves', '#ff2bd6'],
    stenhandskarna: ['gloves', '#7a6a58'], vampyrtanden: ['gloves', '#b3261e'], lavahjartat: ['orb', '#ff5a1a'],
    drakkronan: ['crown', '#ff5a1a'], drottningdiademet: ['crown', '#ff5fd2'],
    energikarnan: ['orb', '#ffd93d'], turchippet: ['orb', '#3ddc84'], skoldgeneratorn: ['orb', '#3ee8ff'],
    balansringen: ['orb', '#b46bff'], snabbchippet: ['orb', '#35d0ff'], livsbatteriet: ['orb', '#7dffb0'],
    megavapen: ['cannon', '#3ee8ff'], askhammaren: ['hammer', '#ffe066'], drakhjartat: ['orb', '#ff6a1a'],
    spegelskolden: ['armor', '#e8f6ff'], livskristallen: ['orb', '#a6ffcb'], gravitronen: ['orb', '#c47bff'],
  };

  // ---------- Set ----------
  // Äger man ALLA föremål i ett set får man en bonus hela tiden, vad man än bär.
  const SETS = [
    { id: 'monster', name: 'Monsterjägaren', items: [...new Set(ROBOTS.filter((r) => r.monster && !r.royal && !isWorldMonster(r)).map((r) => r.drop))], bonus: { hp: 15, speed: 10 }, desc: '+15 HP och +10 fart' },
    { id: 'royal', name: 'Kungligt blod', items: ROBOTS.filter((r) => r.royal).map((r) => r.drop), bonus: { hp: 10, punch: 4 }, desc: '+10 HP och +4 slag' },
    { id: 'super', name: 'Vapenmästaren', items: SUPER_WEAPONS.map((w) => w.id), bonus: { hp: 20, punch: 3, speed: 15 }, desc: '+20 HP, +3 slag och +15 fart' },
    { id: 'shop', name: 'Storkunden', items: SHOP_ITEMS.map((e) => e.id), bonus: { hp: 10, speed: 20 }, desc: '+10 HP och +20 fart' },
  ];
  function setsStatus(acct) {
    return SETS.map((set) => {
      const have = set.items.filter((id) => (acct.equipmentInv[id] || 0) > 0).length;
      return { id: set.id, name: set.name, desc: set.desc, have, total: set.items.length, done: have === set.items.length, bonus: set.bonus };
    });
  }

  // ---------- Ligor ----------
  // Vinster mot AI-robotar, bossar och riktiga spelare ger ligapoäng, förluster tar några. Når
  // man en ny liga för första gången får man ett pris. Monster, minispel, överlevnad, bossrush,
  // turneringar och Robottomten räknas inte. (Turneringspokalerna är något annat, se tourney.)
  const LEAGUES = [
    { id: 'brons', name: 'Brons', emoji: '🥉', min: 0, color: '#cd7f32' },
    { id: 'silver', name: 'Silver', emoji: '🥈', min: 150, color: '#c0c8d8', reward: { coins: 100, boxes: 1 } },
    { id: 'guld', name: 'Guld', emoji: '🥇', min: 400, color: '#ffd93d', reward: { coins: 250, boxes: 2 } },
    { id: 'diamant', name: 'Diamant', emoji: '💎', min: 800, color: '#3ee8ff', reward: { coins: 500, boxes: 3 } },
    { id: 'mastare', name: 'Mästare', emoji: '👑', min: 1500, color: '#ff5fd2', reward: { coins: 1000, boxes: 5 } },
  ];
  const LEAGUE_POINTS = { win: 25, stakeWin: 30, bossWin: 35, loss: -12 };
  function leagueIndex(lp) {
    let i = 0;
    while (i + 1 < LEAGUES.length && lp >= LEAGUES[i + 1].min) i++;
    return i;
  }
  function leagueView(lp) {
    const i = leagueIndex(lp);
    const next = LEAGUES[i + 1] || null;
    return { ...LEAGUES[i], lp, next: next ? { name: next.name, emoji: next.emoji, min: next.min } : null };
  }
  // Lägger till (eller drar) ligapoäng och delar ut ligapriset första gången man når en liga.
  function addLeaguePoints(acct, delta) {
    const before = acct.lp || 0;
    acct.lp = Math.max(0, Math.min(1e6, before + delta));
    const out = { lp: acct.lp - before, leagueUp: null };
    const now = leagueIndex(acct.lp);
    while ((acct.bestLeague || 0) < now) {
      acct.bestLeague = (acct.bestLeague || 0) + 1;
      const l = LEAGUES[acct.bestLeague];
      acct.boxes += l.reward.boxes;
      addCoins(acct, l.reward.coins);
      out.leagueUp = { id: l.id, name: l.name, emoji: l.emoji, ...l.reward };
    }
    return out;
  }

  // ---------- Event: olika saker händer olika tider på året ----------
  // Varje event har en egen plats i Robotstaden med en gåva om dagen, en boss att slåss mot
  // (varje vinst = en gåva, och ibland följer bossen med hem) och egna robotar som bara finns i
  // eventets gåvor. months: vilka månader (1–12). fall: vad som faller från himlen.
  const HOLIDAYS = [
    {
      id: 'drake', months: [1, 2], name: 'Drakfesten', emoji: '🐉', place: 'Drakporten', color: '#ff3b3b',
      gift: 'rött kuvert', art: 'ett', gifts: 'röda kuvert', giftEmoji: '🧧', boss: 'drakdansaren', arena: 'drakfest',
      bossTitle: '🐉 FESTBOSS', win: 'GOTT NYTT DRAKÅR!', fall: { color: '#ffd93d', size: 5, speed: 30 },
      intro: 'Lyktor, fyrverkerier och drakar! Hämta ett rött kuvert varje dag och dansa mot Drakdansaren.',
      prizes: [{ coins: 40, weight: 20 }, { coins: 80, weight: 10 }, { robot: 'lyktbot', weight: 25 }, { robot: 'smallbot', weight: 18 }, { robot: 'pappersdrake', weight: 12 }, { robot: 'guldraken', weight: 15 }],
    },
    {
      id: 'pask', months: [3, 4], name: 'Påsk', emoji: '🐣', place: 'Påskängen', color: '#ffe066',
      gift: 'påskägg', art: 'ett', gifts: 'påskägg', giftEmoji: '🥚', boss: 'paskharen', arena: 'pask',
      bossTitle: '🐰 PÅSKBOSS', win: 'GLAD PÅSK!', fall: { color: '#ffb3d9', size: 6, speed: 35 },
      intro: 'Glad påsk! Hämta ett påskägg varje dag och jaga Påskharen på ängen.',
      prizes: [{ coins: 40, weight: 20 }, { coins: 80, weight: 10 }, { robot: 'kycklingbot', weight: 25 }, { robot: 'aggbot', weight: 18 }, { robot: 'paskkarring', weight: 12 }, { robot: 'guldhonan', weight: 15 }],
    },
    {
      id: 'midsommar', months: [5, 6], name: 'Midsommar', emoji: '🌸', place: 'Midsommarstången', color: '#7fd94a',
      gift: 'jordgubbskorg', art: 'en', gifts: 'jordgubbskorgar', giftEmoji: '🍓', boss: 'majstangen', arena: 'midsommar',
      bossTitle: '🌸 MIDSOMMARBOSS', win: 'GLAD MIDSOMMAR!', fall: { color: '#ffffff', size: 6, speed: 25 },
      intro: 'Blommor, jordgubbar och små grodorna! Hämta en jordgubbskorg varje dag och utmana Majstångsjätten.',
      prizes: [{ coins: 40, weight: 20 }, { coins: 80, weight: 10 }, { robot: 'jordgubbsbot', weight: 25 }, { robot: 'grodbot', weight: 18 }, { robot: 'blomsterbot', weight: 12 }, { robot: 'midnattssol', weight: 15 }],
    },
    {
      id: 'sommar', months: [7, 8], name: 'Sommarlov', emoji: '🏖', place: 'Stranden', color: '#35d0ff',
      gift: 'skattkista', art: 'en', gifts: 'skattkistor', giftEmoji: '🧰', boss: 'robothajen', arena: 'strand',
      bossTitle: '🦈 SOMMARBOSS', win: 'SOMMARLOV!', fall: null,
      intro: 'Sol, bad och glass! Gräv upp en skattkista varje dag och se upp för Robothajen.',
      prizes: [{ coins: 40, weight: 20 }, { coins: 80, weight: 10 }, { robot: 'krabbot', weight: 25 }, { robot: 'glassbot', weight: 18 }, { robot: 'surfbot', weight: 12 }, { robot: 'havsgudinnan', weight: 15 }],
    },
    {
      id: 'halloween', months: [9, 10, 11], name: 'Halloween', emoji: '🎃', place: 'Spökhuset', color: '#ff7a1a',
      gift: 'godispåse', art: 'en', gifts: 'godispåsar', giftEmoji: '🍬', boss: 'pumpakungen', arena: 'spokhus',
      bossTitle: '🎃 SPÖKBOSS', win: 'BUS ELLER GODIS!', fall: { color: '#ff7a1a', size: 7, speed: 40 },
      intro: 'Bus eller godis! Hämta en godispåse varje dag och våga möta Pumpakungen i Spökhuset.',
      prizes: [{ coins: 40, weight: 20 }, { coins: 80, weight: 10 }, { robot: 'spokbot', weight: 25 }, { robot: 'fladdermusbot', weight: 18 }, { robot: 'haxbot', weight: 12 }, { robot: 'manvargen', weight: 15 }],
    },
    {
      id: 'jul', months: [12], name: 'Jul', emoji: '🎄', place: 'Julgranen', color: '#3ddc84',
      gift: 'julklapp', art: 'en', gifts: 'julklappar', giftEmoji: '🎁', boss: 'tomte', arena: 'xmas',
      bossTitle: '🎅 JULBOSS', win: 'GOD JUL!', fall: { color: '#ffffff', size: 6, speed: 50 }, weather: 'snow',
      intro: 'God jul! Hämta en julklapp varje dag i december och slåss mot Robottomten i Julbyn.',
      prizes: [{ coins: 40, weight: 20 }, { coins: 80, weight: 10 }, { robot: 'snogubbe', weight: 25 }, { robot: 'pepparkaka', weight: 18 }, { robot: 'renbot', weight: 12 }, { robot: 'snoangel', weight: 15 }],
    },
  ];
  const holidayById = Object.fromEntries(HOLIDAYS.map((h) => [h.id, h]));
  // Eventets fem robotar: de fyra i gåvorna och bossen.
  const holidaySet = (h) => [...h.prizes.filter((p) => p.robot).map((p) => p.robot), h.boss];
  const holidayFor = (today) => (typeof today === 'string' ? HOLIDAYS.find((h) => h.months.includes(Number(today.slice(5, 7)))) || null : null);
  const HOLIDAY_COINS = 40;
  const HOLIDAY_BOSS_CHANCE = 0.15;
  const holidayGifts = (acct, id) => (acct.hgifts && acct.hgifts[id]) || 0;
  function addHolidayGift(acct, id) {
    acct.hgifts = acct.hgifts || {};
    acct.hgifts[id] = holidayGifts(acct, id) + 1;
  }

  // Dagens gåva (en om dagen så länge eventet pågår).
  function claimAdvent(acct, today) {
    const h = holidayFor(today);
    if (!h) return { error: 'Inget event just nu.' };
    if (acct.advent === today) return { error: `Du har redan hämtat dagens ${h.gift}. Kom tillbaka i morgon!` };
    acct.advent = today;
    addHolidayGift(acct, h.id);
    return { gifts: holidayGifts(acct, h.id) };
  }

  // Öppnar en gåva från eventet som pågår just nu.
  function openGift(acct, rng, today) {
    const h = holidayFor(today);
    if (!h) return { error: 'Inget event just nu.' };
    if (!(holidayGifts(acct, h.id) > 0)) return { error: `Du har inga ${h.gifts} att öppna.` };
    acct.hgifts[h.id] -= 1;
    let pick = rng() * h.prizes.reduce((s, g) => s + g.weight, 0);
    let gift = h.prizes[h.prizes.length - 1];
    for (const g of h.prizes) {
      pick -= g.weight;
      if (pick <= 0) { gift = g; break; }
    }
    if (gift.robot) {
      addRobot(acct, gift.robot);
      return { robot: gift.robot, n: count(acct, gift.robot) };
    }
    return { coins: addCoins(acct, gift.coins) };
  }

  // Det klienten behöver veta om eventet just nu (utan prislistans vikter).
  function holidayView(acct, today) {
    const h = holidayFor(today);
    if (!h) return null;
    const { prizes, months, ...rest } = h;
    const total = prizes.reduce((s, g) => s + g.weight, 0);
    return {
      ...rest, months,
      robots: prizes.filter((g) => g.robot).map((g) => ({ id: g.robot, chance: Math.round((100 * g.weight) / total) })),
      giftsHave: holidayGifts(acct, h.id),
      dailyAvailable: acct.advent !== today,
      coins: HOLIDAY_COINS,
      pass: hpassView(acct, today, h),
    };
  }

  // ---------- Monsterjakt ----------
  // Varje dag är ett av de vanliga monstren dagens jaktbyte: första vinsten mot det ger
  // 100 extra mynt och alltid en supervapendel.
  const HUNT_COINS = 100;
  function huntFor(today) {
    const regular = ROBOTS.filter((r) => r.monster && !r.royal && !isWorldMonster(r));
    return regular[hashName(`jakt-${today || ''}`) % regular.length].id;
  }
  const BOSS_IDS = ROBOTS.filter((r) => r.boss).map((r) => r.id);
  const MONSTER_IDS = ROBOTS.filter((r) => r.monster).map((r) => r.id);
  const rankOf = (def) => RARITY[def.rarity].rank;

  // Alla huvudformer/extradetaljer som faktiskt förekommer bland robotarna — jokerns utseende
  // (se setWildcardHead/setWildcardExtra) får bara vara en av dessa, aldrig något påhittat.
  const HEAD_SHAPES = [...new Set(ROBOTS.map((r) => r.head))];
  const EXTRA_FEATURES = [...new Set(ROBOTS.map((r) => r.extra))];

  // Ett exempel-specialobjekt per mekaniktyp (det första som råkar använda den, bland alla
  // robotar plus jokerns egna) — mallen en fritt beskriven jokerattack (se
  // customWildcardSpecial) byggs från, så att fält den mekaniken faktiskt behöver (t.ex.
  // giftmolnets cloud-objekt) alltid finns och är korrekt ifyllda, även om bara namn,
  // beskrivning och ev. dmg/heal kommer från den fria texten.
  const TYPE_DEFAULTS = {};
  for (const r of ROBOTS) if (!TYPE_DEFAULTS[r.special.type]) TYPE_DEFAULTS[r.special.type] = r.special;
  for (const s of WILDCARD_SPECIALS) if (!TYPE_DEFAULTS[s.type]) TYPE_DEFAULTS[s.type] = s;
  // Laserspår: ingen robot har den från början, men Mimik kan få den (se MIMIK_MECHANICS).
  TYPE_DEFAULTS.lasertrail = {
    type: 'lasertrail', name: 'Laserspår', dmg: 6,
    desc: 'I fyra sekunder blir allt du går på ett laserfält — och fältet ligger kvar resten av matchen och bränner motståndaren som kliver på det.',
  };

  // Enkel, stabil stränghash (FNV-1a) — bara till för att sprida ut namn över attackerna,
  // ingen säkerhetsanvändning. Gemener så att "Rex" och "rex" ger samma attack.
  function hashName(name) {
    let h = 2166136261;
    const s = String(name).toLowerCase();
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // customSpecial: en fritt beskriven attack (se customWildcardSpecial) — vinner över allt
  // annat när den finns. Annars chosenType: spelarens uttryckliga listval (se
  // chooseWildcardSpecial). Annars styrs attacken av namnet, som förut.
  function wildcardSpecialFor(name, chosenType, customSpecial) {
    if (customSpecial && TYPE_DEFAULTS[customSpecial.type]) return customSpecial;
    if (chosenType && WILDCARD_SPECIAL_TYPES.has(chosenType)) {
      return WILDCARD_SPECIALS.find((s) => s.type === chosenType);
    }
    if (!name) return WILDCARD_SPECIALS[0];
    return WILDCARD_SPECIALS[hashName(name) % WILDCARD_SPECIALS.length];
  }

  // Rensar fri text (namn/beskrivning på en egen-designad attack): trim, enkelrum, begränsad
  // längd. Aldrig en krasch — ett tomt/ogiltigt värde ger bara tom sträng, som sedan faller
  // tillbaka på mekanikens eget standardnamn/beskrivning i customWildcardSpecial.
  function cleanAttackText(raw, maxLen) {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/\s+/g, ' ').slice(0, maxLen);
  }

  // Bygger en komplett, säker attack från det en fri beskrivning (tolkad av Claude via
  // artefaktens sample-funktion, se game.js) gav: en mekaniktyp, ett namn, en beskrivning, och
  // ev. dmg/heal. ALDRIG tillit till rådata rakt av — typen måste vara en av de verkliga
  // mekanikerna, dmg/heal klipps till ett rimligt spann, och allt annat (t.ex. giftmolnets
  // exakta form) ärvs orört från en beprövad mall. Returnerar null vid en ogiltig typ.
  // Rensar ett förslag på element (t.ex. från Claudes tolkning av en fri beskrivning) till 1–2
  // GILTIGA typnamn — annars (ogiltigt, tomt, för många) faller den tillbaka på ['normal'],
  // aldrig en krasch eller ett påhittat typnamn som skulle krascha typeMultiplier.
  function cleanTypes(raw) {
    if (!Array.isArray(raw)) return ['normal'];
    const clean = raw.filter((t) => typeof t === 'string' && TYPES[t]).slice(0, 2);
    return clean.length ? clean : ['normal'];
  }

  function customWildcardSpecial(type, name, desc, dmg, heal, types) {
    const base = TYPE_DEFAULTS[typeof type === 'string' ? type.trim() : ''];
    if (!base) return null;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
    const out = { ...base };
    const cleanName = cleanAttackText(name, 24);
    const cleanDesc = cleanAttackText(desc, 140);
    if (cleanName) out.name = cleanName;
    if (cleanDesc) out.desc = cleanDesc;
    if ('dmg' in base && typeof dmg === 'number' && Number.isFinite(dmg)) out.dmg = clamp(dmg, 5, 45);
    if ('heal' in base && typeof heal === 'number' && Number.isFinite(heal)) out.heal = clamp(heal, 5, 30);
    out.types = cleanTypes(types);
    return out;
  }

  // ---------- Robotkort ----------
  // En profil per robot, som ett samlarkort: personlighet, stjärnor, förmågor och svaghet.
  // Personligheten kommer från robotens egen trait, annars från dess första element.
  const TYPE_TRAITS = {
    eld: 'Het på gröten — rusar alltid först in i striden.',
    gräs: 'Lugn och tålmodig, växer sig starkare ju längre det håller på.',
    vatten: 'Följsam och klok, hittar alltid en väg runt hindret.',
    normal: 'Pålitlig kompis som alltid ställer upp.',
    elektrisk: 'Blixtsnabb och rastlös, kan inte stå still en sekund.',
    kryp: 'Liten men envis — ger sig aldrig.',
    spöke: 'Hemlighetsfull och lite busig, dyker upp när man minst anar det.',
    flygande: 'Frihetsälskande, vill helst se striden ovanifrån.',
    strid: 'Modig och rättvis, slåss alltid för sina vänner.',
    psykisk: 'Tänker tre drag framåt och läser motståndaren som en bok.',
    stål: 'Stabil och lugn, lagets trygga klippa.',
    sten: 'Tystlåten och tålig som ett berg.',
    mark: 'Jordnära och stark, står stadigt i alla väder.',
    is: 'Kall och samlad, tappar aldrig fattningen.',
    gift: 'Listig och oförutsägbar.',
    mörk: 'Gillar skuggorna och slåss smartare än alla tror.',
    fe: 'Glad och snäll, men blir oväntat stark när vänner är i fara.',
    drake: 'Stolt och mäktig, väntar på att bli utmanad.',
  };
  const RARITY_STARS = { common: 1, rare: 2, epic: 3, wildcard: 3, custom: 3, legendary: 4, monster: 4, mythic: 5, divine: 5, boss: 5, super: 6 };

  function robotProfile(def) {
    const types = def.types && def.types.length ? def.types : ['normal'];
    const abilities = [def.special.name];
    if (def.passive) abilities.push(def.passive.name);
    const parts = def.parts || {};
    if (parts.legs === 'tracks') abilities.push('larvband');
    if (parts.turret) abilities.push('kanontorn');
    if (parts.wings) abilities.push('vingar');
    if (def.hp >= 115) abilities.push('tålig');
    if (def.speed >= 260) abilities.push('blixtsnabb');
    if (def.punch >= 10) abilities.push('hårda slag');
    const weakTo = Object.keys(TYPES).filter((t) => typeMultiplier([t], types) > 1).map((t) => TYPES[t].label);
    const weakness = def.weak || (weakTo.length ? `Tar extra skada av ${weakTo.join(', ')}.` : 'Ingen känd svaghet — än.');
    return {
      personality: def.trait || TYPE_TRAITS[types[0]] || TYPE_TRAITS.normal,
      stars: RARITY_STARS[def.rarity] || 1,
      abilities,
      weakness,
      weakTo,
    };
  }

  // ---------- Banor ----------
  // En bana ändrar bara fysiken (tyngdkraft, fart, skada) lika för båda robotarna — aldrig
  // vem som vinner i sig, bara hur matchen känns. Slumpas fram av startMatch/vänmatchens
  // server, aldrig valbar i sig, så båda sidor i en vänmatch alltid hamnar på samma bana.
  const ARENAS = [
    {
      id: 'classic', name: 'Verkstadsgolvet', hint: '',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#141b30', ground: '#0a0e18', line: '#2a3556',
    },
    {
      id: 'moon', name: 'Månbasen', hint: 'Låg tyngdkraft — hoppar mycket högre',
      gravityMul: 0.45, speedMul: 1, dmgMul: 1,
      sky: '#190f33', ground: '#0b0718', line: '#5b4b9e',
    },
    {
      id: 'ice', name: 'Isbanan', hint: 'Halt underlag — rör sig mycket snabbare',
      gravityMul: 1, speedMul: 1.45, dmgMul: 1,
      sky: '#082029', ground: '#041019', line: '#2f8fae',
    },
    {
      id: 'scrapyard', name: 'Skrotupplaget', hint: 'Tungt underlag och sågklingor — hoppa över dem!',
      gravityMul: 1, speedMul: 0.72, dmgMul: 1.35,
      sky: '#241a0e', ground: '#120c06', line: '#8a5a2a',
      traps: [
        { kind: 'saw', x: 420, z: 0, range: 180, speed: 1.3, phase: 0 },
        { kind: 'saw', x: 560, z: 0, range: 180, speed: 1.1, phase: 1.6 },
      ],
    },
    // Banor med något extra: oändlig energi (infiniteEnergy) och/eller saker som blockerar
    // (obstacles). Ett hinder är { x, z, w, d, h, kind }: mitt (x i spelets koordinater, z i
    // djupled), bredd, djup och höjd. Pelare och murar är för höga att hoppa över; lådor kan
    // man hoppa upp på. Hindren stoppar skott och vågor — använd dem som skydd!
    {
      id: 'energy', name: 'Energiverket', hint: 'Oändlig energi — specialattacker hela tiden!',
      gravityMul: 1, speedMul: 1, dmgMul: 1, infiniteEnergy: true,
      sky: '#0d1f2a', ground: '#06121a', line: '#ffd93d',
    },
    {
      id: 'ruins', name: 'Ruinerna', hint: 'Pelare och lådor stoppar skott — göm dig bakom dem!',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#1d1a26', ground: '#0e0c14', line: '#8a7a9e',
      obstacles: [
        { x: 480, z: -125, w: 46, d: 46, h: 220, kind: 'pillar' },
        { x: 480, z: 125, w: 46, d: 46, h: 220, kind: 'pillar' },
        { x: 380, z: 20, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 590, z: -30, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 170, z: -170, w: 46, d: 46, h: 220, kind: 'pillar' },
        { x: 790, z: 170, w: 46, d: 46, h: 220, kind: 'pillar' },
      ],
    },
    {
      id: 'fortress', name: 'Fästningen', hint: 'Murar att ta skydd bakom — gå runt dem i djupled!',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#141e1a', ground: '#0a120e', line: '#6aa87a',
      obstacles: [
        { x: 400, z: -95, w: 28, d: 150, h: 120, kind: 'wall' },
        { x: 560, z: 95, w: 28, d: 150, h: 120, kind: 'wall' },
        { x: 480, z: 0, w: 50, d: 50, h: 55, kind: 'crate' },
      ],
    },
    {
      id: 'platforms', name: 'Plattformsstaden', hint: 'Klättra upp på plattformarna och skjut ner på motståndaren!',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#101a33', ground: '#080e1e', line: '#7fd8ff',
      obstacles: [
        { x: 300, z: 0, w: 80, d: 110, h: 55, kind: 'crate' },
        { x: 385, z: 0, w: 80, d: 110, h: 105, kind: 'wall' },
        { x: 480, z: 0, w: 100, d: 110, h: 150, kind: 'wall' },
        { x: 575, z: 0, w: 80, d: 110, h: 105, kind: 'wall' },
        { x: 660, z: 0, w: 80, d: 110, h: 55, kind: 'crate' },
        { x: 170, z: -165, w: 90, d: 80, h: 55, kind: 'crate' },
        { x: 790, z: 165, w: 90, d: 80, h: 55, kind: 'crate' },
      ],
    },
    {
      id: 'chaos', name: 'Kaosfabriken', hint: 'Oändlig energi OCH lådor att gömma sig bakom!',
      gravityMul: 1, speedMul: 1, dmgMul: 1, infiniteEnergy: true,
      sky: '#26100e', ground: '#140806', line: '#ff6b3d',
      obstacles: [
        { x: 480, z: -150, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 480, z: 150, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 360, z: 70, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 600, z: -70, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 480, z: 0, w: 40, d: 40, h: 200, kind: 'pillar' },
      ],
    },
    // Fällor (traps): { kind: 'lava', x, z, r } bränner den som står i den; { kind: 'saw', x, z,
    // range, speed, phase } åker fram och tillbaka i djupled (se trapZ) — hoppa över den!;
    // { kind: 'spring', x, z, r } är en studsmatta som skjuter upp en högt. Se updateTraps i game.js.
    {
      id: 'volcano', name: 'Vulkankratern', hint: 'Het mark och en lavapöl i mitten — gå runt den!',
      gravityMul: 1, speedMul: 1.1, dmgMul: 1.25,
      sky: '#2a0c06', ground: '#140503', line: '#ff5a1a',
      obstacles: [
        { x: 480, z: -140, w: 54, d: 54, h: 200, kind: 'pillar' },
        { x: 480, z: 140, w: 54, d: 54, h: 200, kind: 'pillar' },
      ],
      traps: [{ kind: 'lava', x: 480, z: 0, r: 55 }],
    },
    {
      id: 'space', name: 'Rymdstationen', hint: 'Nästan ingen tyngdkraft och snabba robotar — du svävar!',
      gravityMul: 0.38, speedMul: 1.25, dmgMul: 0.9, // lägre gör att hoppen går ovanför bild

      sky: '#05040f', ground: '#020208', line: '#b46bff',
      obstacles: [
        { x: 480, z: 0, w: 50, d: 50, h: 55, kind: 'crate' },
      ],
    },
    {
      id: 'jungle', name: 'Djungeltemplet', hint: 'Massor av pelare och lådor — smyg och överraska!',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#0c1f10', ground: '#06120a', line: '#7fd94a',
      obstacles: [
        { x: 360, z: -150, w: 40, d: 40, h: 210, kind: 'pillar' },
        { x: 360, z: 150, w: 40, d: 40, h: 210, kind: 'pillar' },
        { x: 600, z: -150, w: 40, d: 40, h: 210, kind: 'pillar' },
        { x: 600, z: 150, w: 40, d: 40, h: 210, kind: 'pillar' },
        { x: 480, z: -60, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 480, z: 60, w: 50, d: 50, h: 55, kind: 'crate' },
      ],
    },
    {
      id: 'colosseum', name: 'Gladiatorarenan', hint: 'Allt gör mycket mer skada — korta, hårda matcher!',
      gravityMul: 1, speedMul: 1, dmgMul: 1.6,
      sky: '#2a200c', ground: '#141006', line: '#ffd93d',
    },
    {
      id: 'maze', name: 'Labyrinten', hint: 'Murar överallt — hitta vägen runt dem i djupled!',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#101826', ground: '#080c14', line: '#3ee8ff',
      obstacles: [
        { x: 360, z: -70, w: 26, d: 160, h: 120, kind: 'wall' },
        { x: 600, z: 70, w: 26, d: 160, h: 120, kind: 'wall' },
        { x: 480, z: -190, w: 120, d: 26, h: 120, kind: 'wall' },
        { x: 480, z: 190, w: 120, d: 26, h: 120, kind: 'wall' },
        { x: 480, z: 0, w: 50, d: 50, h: 55, kind: 'crate' },
      ],
    },
    {
      id: 'storm', name: 'Stormtornet', hint: 'Låg tyngdkraft och oändlig energi — specialattacker i luften!',
      gravityMul: 0.65, speedMul: 1, dmgMul: 1, infiniteEnergy: true,
      sky: '#141a2e', ground: '#0a0d18', line: '#ffe066',
      obstacles: [
        { x: 420, z: -110, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 540, z: 110, w: 50, d: 50, h: 55, kind: 'crate' },
      ],
    },
    {
      id: 'candy', name: 'Godisfabriken', hint: 'Halt och snabbt, med lådor och studsmattor!',
      gravityMul: 0.9, speedMul: 1.3, dmgMul: 1,
      sky: '#2a1024', ground: '#140812', line: '#ff8ac0',
      obstacles: [
        { x: 400, z: 120, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 480, z: -20, w: 50, d: 50, h: 55, kind: 'crate' },
        { x: 560, z: -150, w: 50, d: 50, h: 55, kind: 'crate' },
      ],
      traps: [
        { kind: 'spring', x: 320, z: -150, r: 30 },
        { kind: 'spring', x: 640, z: 150, r: 30 },
      ],
    },
    {
      id: 'trapfactory', name: 'Fällfabriken', hint: 'Lava, sågklingor och studsmattor — se upp var du går!',
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#1a1a1a', ground: '#0c0c0c', line: '#ffb020',
      traps: [
        { kind: 'lava', x: 480, z: 160, r: 50 },
        { kind: 'saw', x: 480, z: -40, range: 130, speed: 1.5, phase: 0 },
        { kind: 'spring', x: 330, z: -170, r: 30 },
        { kind: 'spring', x: 630, z: -170, r: 30 },
      ],
    },
    // monster: true → ingår aldrig i den SLUMPADE poolen (pickArena) för vanliga matcher, bara
    // tvingas fram uttryckligen för monsterstrider (se startMatch i game.js) — "en annan värld",
    // inte en bana som kan dyka upp av en slump mitt i en robotmatch.
    {
      id: 'direworld', name: 'Monstervärlden', hint: '', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#1a0f08', ground: '#0a0503', line: '#5a3a1a',
    },
    // Månen: nästan ingen tyngdkraft — man hoppar jättehögt.
    {
      id: 'manen', name: 'Månen', hint: 'På månen — nästan ingen tyngdkraft, du hoppar jättehögt!', monster: true,
      gravityMul: 0.35, speedMul: 1, dmgMul: 1,
      sky: '#000000', ground: '#3a3a40', line: '#dfe6ff',
      obstacles: [
        { x: 220, z: 120, w: 90, d: 90, h: 40, kind: 'crate' },
        { x: 740, z: -130, w: 90, d: 90, h: 40, kind: 'crate' },
      ],
    },
    // Vulkanön: het mark, lavapölar och eldstormar (se updateEruption i game.js).
    {
      id: 'vulkanon', name: 'Vulkanön', hint: 'På Vulkanön — undvik lavan, och se upp för eldstormen!', monster: true,
      gravityMul: 1, speedMul: 1.05, dmgMul: 1.1,
      sky: '#3a0a04', ground: '#1a0804', line: '#ff5a1a',
      obstacles: [
        { x: 150, z: -150, w: 70, d: 70, h: 110, kind: 'pillar' },
        { x: 810, z: 150, w: 70, d: 70, h: 110, kind: 'pillar' },
      ],
      traps: [{ kind: 'lava', x: 330, z: 150, r: 45 }, { kind: 'lava', x: 640, z: -150, r: 45 }],
    },
    // Spökslottet: mörkt, och spökena släcker ljuset ibland (se updateHaunt i game.js).
    {
      id: 'spokslottet', name: 'Spökslottet', hint: 'I Spökslottet — spökena släcker ljuset ibland!', monster: true,
      gravityMul: 0.9, speedMul: 1, dmgMul: 1,
      sky: '#0a0612', ground: '#120a1a', line: '#9a6aff',
      obstacles: [
        { x: 200, z: -140, w: 60, d: 60, h: 180, kind: 'pillar' },
        { x: 760, z: 140, w: 60, d: 60, h: 180, kind: 'pillar' },
        { x: 480, z: 0, w: 80, d: 80, h: 40, kind: 'crate' },
      ],
    },
    // Dinodjungeln: täta träd (pelare), en lerpöl och studsande lianer.
    {
      id: 'djungeln', name: 'Dinodjungeln', hint: 'I Dinodjungeln — dinosaurierobotar bland jätteträden!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#0e2a14', ground: '#1a3a14', line: '#7dff8a',
      obstacles: [
        { x: 180, z: -150, w: 70, d: 70, h: 220, kind: 'pillar' },
        { x: 800, z: 150, w: 70, d: 70, h: 220, kind: 'pillar' },
        { x: 320, z: 140, w: 50, d: 50, h: 30, kind: 'spring' },
        { x: 660, z: -140, w: 50, d: 50, h: 30, kind: 'spring' },
      ],
    },
    // Riddartiden: borggården med torn (pelare) och lådor.
    {
      id: 'riddarborgen', name: 'Riddarborgen', hint: 'Riddartiden — borggården för länge sedan!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#2a1a3a', ground: '#4a4238', line: '#ffd93d',
      obstacles: [
        { x: 160, z: -150, w: 80, d: 80, h: 240, kind: 'pillar' },
        { x: 820, z: -150, w: 80, d: 80, h: 240, kind: 'pillar' },
        { x: 480, z: 130, w: 90, d: 60, h: 50, kind: 'crate' },
      ],
    },
    // Framtidsstaden: neon, lite lägre tyngdkraft och studsplattor.
    {
      id: 'framtidsstaden', name: 'Framtidsstaden', hint: 'Framtiden — lägre tyngdkraft och neon överallt!', monster: true,
      gravityMul: 0.85, speedMul: 1.05, dmgMul: 1,
      sky: '#02040e', ground: '#0a0f1e', line: '#ff3ee8',
      obstacles: [
        { x: 260, z: 0, w: 60, d: 60, h: 30, kind: 'spring' },
        { x: 720, z: 0, w: 60, d: 60, h: 30, kind: 'spring' },
        { x: 490, z: -150, w: 60, d: 60, h: 200, kind: 'pillar' },
      ],
    },
    // Banor som ändras hela tiden: events = vilka händelser (MAP_EVENTS) som kan hända,
    // eventGap = sekunder mellan dem, weather = väder som alltid gäller, thunderGap = hur tätt
    // blixtarna slår ner.
    {
      id: 'vulkankratern', name: 'Vulkankratern', hint: 'Lavan stiger hela tiden — byt sida i tid!',
      gravityMul: 1, speedMul: 1, dmgMul: 1, events: ['lava'], eventGap: [4, 6],
      sky: '#3a0a04', ground: '#1a0602', line: '#ff5a1a',
    },
    {
      id: 'glaciaren', name: 'Glaciären', hint: 'Spegelblank is och iskalla stormvindar!',
      gravityMul: 1, speedMul: 1.3, dmgMul: 1, weather: 'snow', events: ['wind'], eventGap: [5, 8],
      sky: '#0a2a3a', ground: '#a8d8f0', line: '#ffffff',
    },
    {
      id: 'stormtoppen', name: 'Stormtoppen', hint: 'Blixtarna slår ner hela tiden — titta efter gnistorna!',
      gravityMul: 1, speedMul: 1, dmgMul: 1, weather: 'thunder', thunderGap: [1.6, 2.8], events: ['wind', 'float'], eventGap: [8, 12],
      sky: '#141428', ground: '#0a0a18', line: '#fff36b',
    },
    // Jättebossens tre banor (byts när Titanen går in i en ny fas).
    {
      id: 'titan1', name: 'Titanens dal', hint: 'Fas 1 — Titanen vaknar!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#2a2420', ground: '#1a1410', line: '#c8a070',
    },
    {
      id: 'titan2', name: 'Titanens eld', hint: 'Fas 2 — marken brinner!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1, events: ['lava'], eventGap: [5, 7],
      sky: '#4a0e04', ground: '#2a0602', line: '#ff5a1a',
    },
    {
      id: 'titan3', name: 'Titanens storm', hint: 'Fas 3 — storm och blixtar!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1, weather: 'thunder', thunderGap: [1.8, 3], events: ['wind'], eventGap: [7, 10],
      sky: '#10102a', ground: '#06061a', line: '#b388ff',
    },
    // Skattön: sand, palmer (pelare) och en tidvattenpöl.
    {
      id: 'skatton', name: 'Skattön', hint: 'På Skattön — mjuk sand och piraternas kistor!', monster: true,
      gravityMul: 1, speedMul: 0.95, dmgMul: 1,
      sky: '#3aa0d8', ground: '#c8a860', line: '#ffe8a0',
      obstacles: [
        { x: 160, z: 150, w: 40, d: 40, h: 160, kind: 'pillar' },
        { x: 800, z: -150, w: 40, d: 40, h: 160, kind: 'pillar' },
        { x: 480, z: 120, w: 90, d: 90, h: 45, kind: 'crate' },
      ],
    },
    // Undervattensvärlden: man svävar (låg tyngdkraft) och rör sig lite trögare i vattnet.
    {
      id: 'havet', name: 'Havsdjupet', hint: 'Under vattnet — du svävar och rör dig trögt!', monster: true,
      gravityMul: 0.55, speedMul: 0.85, dmgMul: 1,
      sky: '#02223a', ground: '#04182a', line: '#3ee8ff',
      obstacles: [
        { x: 160, z: -160, w: 70, d: 70, h: 120, kind: 'pillar' },
        { x: 800, z: 150, w: 70, d: 70, h: 90, kind: 'pillar' },
      ],
    },
    // Grottan (se Grottäventyret): en mörk grotta, och fällrummet med lava och sågklingor.
    {
      id: 'grotta', name: 'Grottan', hint: 'Djupt nere i grottan — grottmonstren väntar!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#07060a', ground: '#0c0a08', line: '#8a6a3a',
      obstacles: [
        { x: 200, z: -150, w: 60, d: 60, h: 170, kind: 'pillar' },
        { x: 760, z: 150, w: 60, d: 60, h: 170, kind: 'pillar' },
      ],
    },
    {
      id: 'grottfalla', name: 'Fällrummet', hint: 'Lava och sågklingor i grottan — se upp var du går!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#0a0604', ground: '#120806', line: '#ff6a1a',
      traps: [
        { kind: 'lava', x: 300, z: 140, r: 50 },
        { kind: 'lava', x: 660, z: -140, r: 50 },
        { kind: 'saw', x: 480, z: 0, range: 150, speed: 1.4, phase: 0 },
      ],
    },
    // Eventbanorna: bara för striden mot eventets boss (se HOLIDAYS). Också monster: true, så
    // de aldrig slumpas fram som vanliga banor.
    {
      id: 'tornadodalen', name: 'Tornadodalen', hint: 'En tornado vandrar över banan — den suger upp robotar och kastar ut dem!',
      gravityMul: 1, speedMul: 1, dmgMul: 1, events: ['tornado'], eventGap: [3, 6],
      sky: '#2a2a38', ground: '#1a1a22', line: '#9aa7c7',
    },
    {
      id: 'nyarsnatt', name: 'Nyårsbanan', hint: 'Fyrverkerier slår ner — spring från de färgade ringarna!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1, events: ['fireworks'], eventGap: [3, 5],
      sky: '#0a0a2a', ground: '#06061a', line: '#ff5ad8',
    },
    {
      id: 'drakfest', name: 'Drakporten', hint: 'Drakfest med lyktor — vinn ett rött kuvert!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#2a0a12', ground: '#1a0608', line: '#ffd93d',
    },
    {
      id: 'pask', name: 'Påskängen', hint: 'Fånga Påskharen — vinn ett påskägg!', monster: true,
      gravityMul: 0.8, speedMul: 1, dmgMul: 1,
      sky: '#3a5a8a', ground: '#1f4a24', line: '#ffb3d9',
    },
    {
      id: 'midsommar', name: 'Midsommarängen', hint: 'Dansa runt stången — vinn en jordgubbskorg!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#4a7ab0', ground: '#2a5a1f', line: '#ffe066',
    },
    {
      id: 'strand', name: 'Stranden', hint: 'Se upp för Robothajen — vinn en skattkista!', monster: true,
      gravityMul: 1, speedMul: 0.85, dmgMul: 1,
      sky: '#3aa8e0', ground: '#c8a868', line: '#35d0ff',
    },
    {
      id: 'spokhus', name: 'Spökhuset', hint: 'Bus eller godis — vinn en godispåse!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#1a0a2a', ground: '#0e0614', line: '#ff7a1a',
    },
    {
      id: 'xmas', name: 'Julbyn', hint: 'Robottomten är här — vinn en julklapp!', monster: true,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#0c1a3a', ground: '#2a3550', line: '#ff4d4d',
    },
    // Robotstaden: världen man går omkring i mellan matcherna (se showHub i game.js). Också
    // monster: true, så den aldrig slumpas fram som bana för en match.
    {
      id: 'hub', name: 'Robotstaden', hint: '', monster: true, width: 4150,
      gravityMul: 1, speedMul: 1, dmgMul: 1,
      sky: '#10203f', ground: '#0a1630', line: '#3ee8ff',
    },
  ];
  const arenaById = Object.fromEntries(ARENAS.map((a) => [a.id, a]));
  // rng är en funktion som ger ett tal i [0, 1) — samma mönster som rollBox/pickOpponent.
  // Var en sågklinga (trap.kind === 'saw') är i djupled vid tiden t sedan matchen började.
  const trapZ = (trap, t) => trap.z + Math.sin(t * trap.speed + (trap.phase || 0)) * trap.range;

  const pickArena = (rng) => {
    const pool = ARENAS.filter((a) => !a.monster);
    return pool[Math.floor(rng() * pool.length)];
  };

  // ---------- Konto ----------
  // Ett konto är { inv: {robotId: antal}, boxes, daily: 'ÅÅÅÅ-MM-DD', selected, level, xp }.
  // ---------- Dagens utmaning ----------
  // Varje dag en speciell robot (episk eller legendarisk, samma för alla den dagen). Besegra den
  // så blir den din och du får mynt — en gång per dag (dailyWon). Dagen kommer från servern.
  const DAILY_COINS = 120;
  const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  function dailyChallenge(day) {
    const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !isLimited(r) && !r.mimic && r.id !== 'wildcard' && (r.rarity === 'epic' || r.rarity === 'legendary'));
    return pool[hashName(`dag-${day}`) % pool.length].id;
  }

  // ---------- Robotbygget ----------
  // Tre robotar man äger: huvudet (huvudform, ögon, tillbehör), kroppen (färger, storlek, liv,
  // fart, slag) och attacken (specialattack och typ). Plus ett eget namn.
  // Attacken är en av byggets EGNA attacker (BYGGE_ATTACKS) — ingen annan robot har dem.
  // Typen kommer från kroppen.
  const BYGGE_ATTACKS = [
    { type: 'rockets', name: 'Raketsvärm', dmg: 8, desc: 'Fem raketer flyger upp i en båge och slår ner runt motståndaren.' },
    { type: 'tesla', name: 'Teslafält', dmg: 4, desc: 'Ett elfält runt dig i två sekunder — alla som står nära får stötar hela tiden.' },
    { type: 'spin', name: 'Turbosnurr', dmg: 5, desc: 'Snurrar fram som en snurra och träffar om och om igen.' },
    { type: 'net', name: 'Elnät', dmg: 12, desc: 'Kastar ett elnät — den som träffas kan inte gå på en och en halv sekund.' },
    { type: 'magnet', name: 'Magnetpuls', dmg: 10, desc: 'Drar in motståndaren till dig, var den än står.' },
    { type: 'railgun', name: 'Rälsgevär', dmg: 32, desc: 'Laddar upp en stund och skjuter sedan ett jätteskott som går igenom allt.' },
  ];
  const BYGGE_ATTACK_IDS = new Set(BYGGE_ATTACKS.map((a) => a.type));
  const BYGGE_PARTS = ['head', 'body'];
  const byggeSource = (id) => typeof id === 'string' && id !== 'bygge' && id !== 'wildcard' && ROBOTS.some((r) => r.id === id && !r.monster && !r.boss);
  function cleanBygge(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!BYGGE_PARTS.every((k) => byggeSource(raw[k]))) return null;
    // Ett äldre bygge hade en annan robots attack — det får byggets första egna attack.
    const special = BYGGE_ATTACK_IDS.has(raw.special) ? raw.special : BYGGE_ATTACKS[0].type;
    return { head: raw.head, body: raw.body, special, name: cleanName(raw.name) || 'Mitt bygge' };
  }
  function byggeDef(b) {
    if (!b) return BYGGE_BASE;
    const head = robotById[b.head];
    const body = robotById[b.body];
    const atk = BYGGE_ATTACKS.find((a) => a.type === b.special) || BYGGE_ATTACKS[0];
    return {
      ...BYGGE_BASE, name: b.name || BYGGE_BASE.name,
      head: head.head, eye: head.eye, extra: head.extra,
      color: body.color, accent: body.accent, scale: body.scale, hp: body.hp, speed: body.speed, punch: body.punch,
      special: { ...atk }, types: body.types,
    };
  }
  function setBygge(acct, raw) {
    if (!raw || typeof raw !== 'object' || !BYGGE_ATTACK_IDS.has(raw.special)) return { error: 'Välj ett huvud, en kropp och en attack.' };
    const b = cleanBygge(raw);
    if (!b) return { error: 'Välj ett huvud, en kropp och en attack.' };
    for (const k of BYGGE_PARTS) if (count(acct, b[k]) < 1) return { error: `Du äger inte ${robotById[b[k]].name}.` };
    const first = count(acct, 'bygge') < 1;
    acct.bygge = b;
    acct.inv.bygge = 1;
    return { bygge: b, first };
  }

  // ---------- Klankriget ----------
  // Varje vecka tävlar klanerna om krigspoäng (samma poäng som klanpoängen, se api/match). Den
  // klan som vann förra veckan: varje medlem hämtar priset en gång (clanWarClaimed = veckan).
  const CLANWAR_COINS = 400;
  const CLANWAR_BOXES = 2;

  // ---------- Hemmet ----------
  // Tre piedestaler med ens favoritrobotar (home.show). Bara robotar man äger, inga dubbletter.
  const HOME_SLOTS = 3;
  function setHome(acct, show) {
    if (!Array.isArray(show) || show.length > HOME_SLOTS) return { error: 'Välj högst tre robotar.' };
    const ids = show.map((id) => (typeof id === 'string' && id ? id : null));
    for (const id of ids) {
      if (id && !(robotById[id] && count(acct, id) > 0)) return { error: 'Du äger inte den roboten.' };
    }
    const picked = ids.filter(Boolean);
    if (new Set(picked).size !== picked.length) return { error: 'Samma robot kan bara stå på en piedestal.' };
    acct.home = { show: ids };
    return { show: ids };
  }

  // ---------- Samlaralbumet ----------
  // Alla robotar man kan samla (inte monster, bossar eller jokern), en sida per typ. Har man
  // alla robotar på en sida får man hämta sidans pris EN gång (albumClaimed håller koll).
  const ALBUM_COINS = 250;
  const ALBUM_BOXES = 1;
  function albumPages() {
    const robots = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !isLimited(r) && r.id !== 'wildcard');
    return Object.keys(TYPES)
      .map((type) => ({ type, ids: robots.filter((r) => r.types.includes(type)).map((r) => r.id) }))
      .filter((page) => page.ids.length > 0);
  }
  function claimAlbum(acct, type) {
    const page = albumPages().find((p) => p.type === type);
    if (!page) return { error: 'Den sidan finns inte i albumet.' };
    if (!page.ids.every((id) => count(acct, id) > 0)) return { error: 'Du har inte alla robotar på den sidan än.' };
    acct.albumClaimed = Array.isArray(acct.albumClaimed) ? acct.albumClaimed : [];
    if (acct.albumClaimed.includes(type)) return { error: 'Du har redan hämtat priset för den sidan.' };
    acct.albumClaimed.push(type);
    addCoins(acct, ALBUM_COINS);
    acct.boxes += ALBUM_BOXES;
    return { type };
  }

  function newAccount() {
    return {
      inv: { bolt: 1 }, boxes: 0, daily: '', selected: 'bolt', level: 1, xp: 0, xpv: 2,
      wildcardName: null, wildcardSpecialType: null, wildcardCustomSpecial: null, wildcardColor: null,
      wildcardHead: null, wildcardExtra: null,
      equipmentInv: {}, equippedItem: null, superPieces: {}, coins: 0,
    };
  }

  // Rensar ett fritt namn (för jokerroboten): trim, 1–20 tecken, bokstäver/siffror/vanlig
  // skiljetecken — annars null (ogiltigt), aldrig en krasch.
  function cleanName(raw) {
    if (typeof raw !== 'string') return null;
    const name = raw.trim().replace(/\s+/g, ' ').slice(0, 20);
    return /^[\p{L}\p{N} '\-!?.]{1,20}$/u.test(name) ? name : null;
  }

  // Giltig hexfärg (#rrggbb) — annars null, aldrig en krasch.
  function cleanColor(raw) {
    if (typeof raw !== 'string') return null;
    const v = raw.trim().toLowerCase();
    return /^#[0-9a-f]{6}$/.test(v) ? v : null;
  }

  // Gör vilket sparat värde som helst till ett giltigt konto.
  function sanitize(raw) {
    const acct = {
      inv: {}, boxes: 0, daily: '', selected: 'bolt', level: 1, xp: 0,
      wildcardName: null, wildcardSpecialType: null, wildcardCustomSpecial: null, wildcardColor: null,
      wildcardHead: null, wildcardExtra: null,
      equipmentInv: {}, equippedItem: null, superPieces: {}, coins: 0,
    };
    if (raw && typeof raw === 'object') {
      const inv = raw.inv && typeof raw.inv === 'object' ? raw.inv : {};
      for (const r of ROBOTS) {
        const n = Math.floor(Number(inv[r.id]));
        if (n > 0 && n < 1e6) acct.inv[r.id] = n;
      }
      acct.boxes = Math.min(1e6, Math.max(0, Math.floor(Number(raw.boxes)) || 0));
      acct.goldBoxes = Math.min(acct.boxes, Math.max(0, Math.floor(Number(raw.goldBoxes)) || 0));
      if (typeof raw.daily === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.daily)) acct.daily = raw.daily;
      if (typeof raw.selected === 'string') acct.selected = raw.selected;
      acct.level = Math.max(1, Math.min(9999, Math.floor(Number(raw.level)) || 1));
      acct.xp = Math.max(0, Math.min(1e6, Math.floor(Number(raw.xp)) || 0));
      acct.xpv = raw.xpv === 2 ? 2 : 0; // 0: gammal XP som räknas om av ensureXp()
      acct.wildcardName = cleanName(raw.wildcardName);
      if (typeof raw.wildcardSpecialType === 'string' && WILDCARD_SPECIAL_TYPES.has(raw.wildcardSpecialType)) {
        acct.wildcardSpecialType = raw.wildcardSpecialType;
      }
      if (raw.wildcardCustomSpecial && typeof raw.wildcardCustomSpecial === 'object') {
        const c = raw.wildcardCustomSpecial;
        acct.wildcardCustomSpecial = customWildcardSpecial(c.type, c.name, c.desc, c.dmg, c.heal, c.types);
      }
      acct.wildcardColor = cleanColor(raw.wildcardColor);
      if (typeof raw.wildcardHead === 'string' && HEAD_SHAPES.includes(raw.wildcardHead)) acct.wildcardHead = raw.wildcardHead;
      const mc = cleanMimik(raw.mimikCustom);
      if (mc) acct.mimikCustom = mc;
      if (typeof raw.wildcardExtra === 'string' && EXTRA_FEATURES.includes(raw.wildcardExtra)) acct.wildcardExtra = raw.wildcardExtra;
      const equipmentInv = raw.equipmentInv && typeof raw.equipmentInv === 'object' ? raw.equipmentInv : {};
      for (const e of EQUIPMENT) {
        const n = Math.floor(Number(equipmentInv[e.id]));
        if (n > 0 && n < 1e6) acct.equipmentInv[e.id] = n;
      }
      if (typeof raw.equippedItem === 'string' && EQUIPMENT_IDS.has(raw.equippedItem) && acct.equipmentInv[raw.equippedItem] > 0) {
        acct.equippedItem = raw.equippedItem;
      }
      acct.coins = Math.max(0, Math.min(MAX_COINS, Math.floor(Number(raw.coins)) || 0));
      for (const period of ['week', 'month']) {
        const pq = raw[periodField(period)];
        if (pq && typeof pq === 'object' && typeof pq.key === 'string' && pq.key.length <= 10) {
          const prog = {};
          for (const id of PERIOD_IDS) {
            const n = Math.floor(Number(pq.prog && pq.prog[id]));
            if (n > 0 && n < 100000) prog[id] = n;
          }
          acct[periodField(period)] = { key: pq.key, prog, done: Array.isArray(pq.done) ? pq.done.filter((id) => PERIOD_IDS.has(id)).slice(0, 5) : [], bonus: !!pq.bonus };
        }
      }
      if (raw.streak && typeof raw.streak === 'object' && typeof raw.streak.last === 'string' && raw.streak.last.length <= 10) {
        const n = (v) => Math.max(0, Math.min(100000, Math.floor(Number(v)) || 0));
        acct.streak = { last: raw.streak.last, count: n(raw.streak.count), best: n(raw.streak.best) };
      }
      if (typeof raw.huntDay === 'string' && raw.huntDay.length <= 10) acct.huntDay = raw.huntDay;
      const clampInt = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
      if (raw.lp) acct.lp = clampInt(raw.lp, 1e6);
      if (raw.bestLeague) acct.bestLeague = clampInt(raw.bestLeague, LEAGUES.length - 1);
      // Gamla konton hade bara julklappar (gifts).
      const hg = { jul: raw.gifts, ...(raw.hgifts && typeof raw.hgifts === 'object' ? raw.hgifts : {}) };
      for (const h of HOLIDAYS) { const n = clampInt(hg[h.id], 1e4); if (n) { acct.hgifts = acct.hgifts || {}; acct.hgifts[h.id] = n; } }
      if (typeof raw.advent === 'string' && raw.advent.length <= 10) acct.advent = raw.advent;
      if (raw.hpass && typeof raw.hpass === 'object' && typeof raw.hpass.id === 'string' && raw.hpass.id.length <= 20) {
        acct.hpass = { id: raw.hpass.id, pts: clampInt(raw.hpass.pts, HPASS_NEED), level: clampInt(raw.hpass.level, HPASS_LEVELS) };
      }
      if (raw.cave && Array.isArray(raw.cave.rooms) && raw.cave.rooms.length === CAVE_ROOMS && Array.isArray(raw.cave.opps)
        && raw.cave.rooms.every((r) => ['fight', 'chest', 'trap', 'boss'].includes(r)) && raw.cave.opps.every((id) => robotById[id] && robotById[id].monster)) {
        acct.cave = { rooms: [...raw.cave.rooms], opps: [...raw.cave.opps], at: clampInt(raw.cave.at, CAVE_ROOMS - 1) };
      }
      if (typeof raw.quizDay === 'string' && raw.quizDay.length <= 10) { acct.quizDay = raw.quizDay; acct.quizRight = clampInt(raw.quizRight, QUIZ_MAX); }
      if (raw.quiz && typeof raw.quiz.q === 'string' && Array.isArray(raw.quiz.options) && raw.quiz.options.length >= 2 && raw.quiz.options.every((x) => typeof x === 'string')
        && Number.isInteger(raw.quiz.answer) && raw.quiz.answer >= 0 && raw.quiz.answer < raw.quiz.options.length) {
        acct.quiz = { q: raw.quiz.q.slice(0, 200), options: raw.quiz.options.map((x) => x.slice(0, 60)), answer: raw.quiz.answer, robot: robotById[raw.quiz.robot] ? raw.quiz.robot : null };
      }
      if (raw.rocket === true) acct.rocket = true;
      if (isDay(raw.wheelDay)) acct.wheelDay = raw.wheelDay;
      if (isDay(raw.mazeDay)) acct.mazeDay = raw.mazeDay;
      if (isDay(raw.carDay)) acct.carDay = raw.carDay;
      if (raw.eggs) acct.eggs = clampInt(raw.eggs, 1000);
      if (isDay(raw.eggDay) && Array.isArray(raw.eggFound)) { acct.eggDay = raw.eggDay; acct.eggFound = raw.eggFound.filter((i) => Number.isInteger(i) && i >= 0 && i < EGG_SPOTS.length).slice(0, EGGS_PER_DAY); }
      if (raw.hatch && Number(raw.hatch.at) > 0) acct.hatch = { at: Number(raw.hatch.at) };
      if (raw.games && typeof raw.games === 'object') {
        acct.games = {};
        for (const [id, g] of Object.entries(raw.games)) if (SCORE_GAMES[id] && g) acct.games[id] = { day: isDay(g.day) ? g.day : null, best: clampInt(g.best, SCORE_GAMES[id].cap) };
      }
      if (raw.potions && typeof raw.potions === 'object') {
        acct.potions = {};
        for (const [id, n] of Object.entries(raw.potions)) if (potionById[id]) acct.potions[id] = clampInt(n, 999);
      }
      if (typeof raw.potionOn === 'string' && potionById[raw.potionOn]) acct.potionOn = raw.potionOn;
      if (raw.heli && isDay(raw.heli.day) && Array.isArray(raw.heli.found)) acct.heli = { day: raw.heli.day, found: raw.heli.found.filter((i) => Number.isInteger(i) && i >= 0 && i < HELI_CHESTS).slice(0, HELI_CHESTS) };
      if (raw.dig && isDay(raw.dig.day) && Array.isArray(raw.dig.holes)) acct.dig = { day: raw.dig.day, holes: raw.dig.holes.filter((h) => Array.isArray(h) && h.length === 2).map(([a, b]) => [clampInt(a, ISLAND_W - 1), clampInt(b, ISLAND_H - 1)]).slice(0, DIG_TRIES), found: raw.dig.found === true };
      if (raw.nmarket && isDay(raw.nmarket.key) && Array.isArray(raw.nmarket.bought)) acct.nmarket = { key: raw.nmarket.key, bought: raw.nmarket.bought.filter((x) => NIGHT_ITEMS.some((i) => i.id === x)), rolls: clampInt(raw.nmarket.rolls, NIGHT_ROLLS) };
      if (isDay(raw.waterDay)) acct.waterDay = raw.waterDay;
      if (raw.car && typeof raw.car === 'object') acct.car = { engine: clampInt(raw.car.engine, 3), tires: clampInt(raw.car.tires, 3), nitro: clampInt(raw.car.nitro, 2), color: CAR_COLORS.includes(raw.car.color) ? raw.car.color : null };
      if (raw.fossil && isDay(raw.fossil.day) && Array.isArray(raw.fossil.dug)) acct.fossil = { day: raw.fossil.day, dug: raw.fossil.dug.filter((i) => Number.isInteger(i) && i >= 0 && i < FOSSILS_PER_DAY).slice(0, FOSSILS_PER_DAY) };
      if (raw.museum && typeof raw.museum === 'object') {
        const bones = {};
        for (const sk of SKELETONS) { const b = raw.museum.bones && raw.museum.bones[sk.id]; if (Array.isArray(b)) bones[sk.id] = [...new Set(b.filter((x) => BONE_PARTS.some((p) => p.id === x)))]; }
        acct.museum = { bones, woken: Array.isArray(raw.museum.woken) ? [...new Set(raw.museum.woken.filter((x) => SKELETONS.some((s) => s.id === x)))] : [] };
      }
      if (raw.santa && /^\d{4}$/.test(raw.santa.year)) acct.santa = { year: raw.santa.year, delivered: clampInt(raw.santa.delivered, 10000), day: isDay(raw.santa.day) ? raw.santa.day : null, todayN: clampInt(raw.santa.todayN, SANTA_DAY_MAX), opened: raw.santa.opened === true };
      if (raw.escape && typeof raw.escape.week === 'string' && raw.escape.week.length <= 10) acct.escape = { week: raw.escape.week, done: raw.escape.done === true, best: raw.escape.best ? clampInt(raw.escape.best, 36000) : null };
      if (raw.ninja) acct.ninja = clampInt(raw.ninja, NINJA_BELTS.length);
      if (raw.ninjaBest && typeof raw.ninjaBest === 'object') { acct.ninjaBest = {}; for (let b = 0; b < NINJA_BELTS.length; b++) if (Number(raw.ninjaBest[b]) > 0) acct.ninjaBest[b] = Math.round(Number(raw.ninjaBest[b]) * 10) / 10; }
      if (Array.isArray(raw.fusions)) acct.fusions = raw.fusions.filter((id) => FUSIONS.some((f) => f.id === id)).filter((id, i, l) => l.indexOf(id) === i);
      if (raw.lw && typeof raw.lw.week === 'string' && raw.lw.week.length <= 10) {
        const p = raw.lw.pending;
        acct.lw = { week: raw.lw.week, start: clampInt(raw.lw.start, LEAGUES.length - 1), pending: p && typeof p.week === 'string' ? { week: p.week.slice(0, 10), div: clampInt(p.div, LEAGUES.length - 1), coins: clampInt(p.coins, 1000), boxes: clampInt(p.boxes, 5), gold: clampInt(p.gold, 1) } : null };
      }
      if (raw.rw && typeof raw.rw === 'object') { acct.rw = {}; for (const [id, n] of Object.entries(raw.rw)) if (robotById[id]) acct.rw[id] = clampInt(n, 100000); }
      if (raw.mut && typeof raw.mut === 'object') { acct.mut = {}; for (const [id, m] of Object.entries(raw.mut)) if (robotById[id] && mutationById[m]) acct.mut[id] = m; }
      if (raw.aiStyle && typeof raw.aiStyle === 'object') { acct.aiStyle = {}; for (const k of AI_STYLE_KEYS) acct.aiStyle[k] = clampInt(raw.aiStyle[k] ?? 50, 100); }
      if (raw.finalTrophies) acct.finalTrophies = clampInt(raw.finalTrophies, 10000);
      if (raw.final && typeof raw.final.week === 'string' && raw.final.week.length <= 10 && Array.isArray(raw.final.field) && raw.final.field.length === FINAL_ROUNDS.length && raw.final.field.every((id) => robotById[id])) {
        acct.final = { week: raw.final.week, round: clampInt(raw.final.round, FINAL_ROUNDS.length), field: [...raw.final.field], out: raw.final.out === true, won: raw.final.won === true };
      }
      if (Array.isArray(raw.tw)) acct.tw = raw.tw.filter((id) => typeWeaponById[id]).filter((id, i, l) => l.indexOf(id) === i);
      if (typeof raw.twOn === 'string' && (acct.tw || []).includes(raw.twOn)) acct.twOn = raw.twOn;
      if (typeof raw.cbClaimed === 'string' && raw.cbClaimed.length <= 10) acct.cbClaimed = raw.cbClaimed;
      if (Array.isArray(raw.sf)) acct.sf = [...new Set(raw.sf.filter((id) => robotById[id] && !robotById[id].monster))];
      if (raw.chain && typeof raw.chain.week === 'string' && raw.chain.week.length <= 10) {
        const at = clampInt(raw.chain.at, CHAIN_LEN);
        acct.chain = { week: raw.chain.week, at, hp: Math.max(0.05, Math.min(1, Number(raw.chain.hp) || 1)), best: Math.max(at, clampInt(raw.chain.best, CHAIN_LEN)), done: raw.chain.done === true };
      }
      if (raw.lotto && typeof raw.lotto.day === 'string' && raw.lotto.day.length <= 10) acct.lotto = { day: raw.lotto.day, n: clampInt(raw.lotto.n, LOTTO_PER_DAY) };
      if (['fart', 'kraft', 'skold'].includes(raw.nextPower)) acct.nextPower = raw.nextPower;
      if (Number.isInteger(raw.hillBest) && raw.hillBest > 0) acct.hillBest = Math.min(HILL_TIME, raw.hillBest);
      if (raw.revenge && typeof raw.revenge.id === 'string' && robotById[raw.revenge.id] && Number.isFinite(raw.revenge.at)) acct.revenge = { id: raw.revenge.id, at: raw.revenge.at };
      if (raw.mtour && typeof raw.mtour === 'object') acct.mtour = { stage: Math.max(0, Math.min(MASTERS_MODES.length - 1, Math.floor(Number(raw.mtour.stage) || 0))), wins: Math.max(0, Math.min(1e6, Math.floor(Number(raw.mtour.wins) || 0))) };
      if (Number.isInteger(raw.revengeWins) && raw.revengeWins > 0) acct.revengeWins = Math.min(1e6, raw.revengeWins);
      if (Array.isArray(raw.garden)) acct.garden = Array.from({ length: GARDEN_PLOTS }, (_, i) => { const g = raw.garden[i]; return g && seedById[g.seed] && Number(g.at) > 0 ? { seed: g.seed, at: Number(g.at) } : null; });
      if (raw.detective && isDay(raw.detective.day)) acct.detective = { day: raw.detective.day, tries: clampInt(raw.detective.tries, DETECTIVE_TRIES), solved: raw.detective.solved === true };
      if (Number(raw.carBest) >= CAR_MIN_SECS) acct.carBest = Math.round(Number(raw.carBest) * 10) / 10;
      if (raw.waterBest) acct.waterBest = clampInt(raw.waterBest, 500);
      for (const k of ['petXp', 'petPlay']) {
        if (raw[k] && typeof raw[k] === 'object') {
          acct[k] = {};
          for (const [id, v] of Object.entries(raw[k])) if (PET_NAMES[id]) acct[k][id] = clampInt(v, k === 'petPlay' ? 1e14 : 1e6);
        }
      }
      if (raw.ufo && typeof raw.ufo === 'object' && Number.isInteger(raw.ufo.slot) && Array.isArray(raw.ufo.hits)) {
        acct.ufo = { slot: raw.ufo.slot, hits: raw.ufo.hits.filter((i) => Number.isInteger(i) && i >= 0 && i < UFO_SPOTS.length).slice(0, UFO_SPOTS.length), claimed: raw.ufo.claimed === true };
      }
      if (raw.champ && typeof raw.champ === 'object' && isDay(raw.champ.key)) {
        acct.champ = { key: raw.champ.key, played: clampInt(raw.champ.played, CHAMP_MATCHES), points: clampInt(raw.champ.points, 1000), wins: clampInt(raw.champ.wins, CHAMP_MATCHES) };
      }
      if (Number.isInteger(raw.saga) && raw.saga > 1) acct.saga = Math.min(SAGA_TOP + 1, raw.saga);
      if (typeof raw.sagaPath === 'string') acct.sagaPath = raw.sagaPath.replace(/[^0-9]/g, '').slice(0, SAGA_TOP);
      if (raw.sagaDone === true) acct.sagaDone = true;
      if (raw.scrap) acct.scrap = clampInt(raw.scrap, 1e6);
      if (raw.forged === true) acct.forged = true;
      if (raw.evo && typeof raw.evo === 'object') {
        acct.evo = {};
        for (const [id, v] of Object.entries(raw.evo)) if (canEvolve(robotById[id])) acct.evo[id] = clampInt(v, EVO_STAGES.length - 1);
      }
      if (raw.school && typeof raw.school === 'object') {
        acct.school = {};
        for (const [id, v] of Object.entries(raw.school)) {
          if (!robotById[id] || !v || typeof v !== 'object') continue;
          acct.school[id] = { str: clampInt(v.str, SCHOOL_MAX), spd: clampInt(v.spd, SCHOOL_MAX), hp: clampInt(v.hp, SCHOOL_MAX) };
        }
      }
      if (raw.rooms && typeof raw.rooms === 'object') {
        acct.rooms = {};
        for (const r of SECRET_ROOMS) if (isDay(raw.rooms[r.id])) acct.rooms[r.id] = raw.rooms[r.id];
      }
      if (Array.isArray(raw.codes)) acct.codes = raw.codes.filter((h) => CODES.some((c) => c.hash === h));
      if (raw.bank && typeof raw.bank === 'object') acct.bank = { coins: clampInt(raw.bank.coins, 1e9), day: isDay(raw.bank.day) ? raw.bank.day : '' };
      if (Array.isArray(raw.zoo)) acct.zoo = raw.zoo.filter((id) => typeof id === 'string' && robotById[id]).slice(0, ZOO_SIZE);
      if (raw.olympics && Number.isInteger(raw.olympics.at) && raw.olympics.at >= 0 && raw.olympics.at < OLYMPICS.length) {
        acct.olympics = { at: raw.olympics.at, points: clampInt(raw.olympics.points, 99), results: Array.isArray(raw.olympics.results) ? raw.olympics.results.map(Boolean).slice(0, OLYMPICS.length) : [] };
      }
      if (Number.isInteger(raw.defenseBest)) acct.defenseBest = clampInt(raw.defenseBest, DEFENSE_MAX);
      if (raw.treasure && typeof raw.treasure.day === 'string' && Array.isArray(raw.treasure.found)) {
        acct.treasure = { day: raw.treasure.day.slice(0, 10), found: [...new Set(raw.treasure.found.filter((i) => Number.isInteger(i) && i >= 0 && i < TREASURE_COUNT))] };
      }
      if (typeof raw.fishDay === 'string' && raw.fishDay.length <= 10) { acct.fishDay = raw.fishDay; acct.fishN = clampInt(raw.fishN, FISH_MAX); }
      if (typeof raw.cardDay === 'string' && raw.cardDay.length <= 10) { acct.cardDay = raw.cardDay; acct.cardWins = clampInt(raw.cardWins, CARD_MAX); }
      if (Array.isArray(raw.wbClaimed)) acct.wbClaimed = raw.wbClaimed.filter((w) => typeof w === 'string' && w.length <= 12).slice(-4);
      acct.tower = Math.max(1, Math.min(TOWER_TOP + 1, Math.floor(Number(raw.tower)) || 1));
      if (Array.isArray(raw.pets)) acct.pets = [...new Set(raw.pets.filter((id) => petById[id]))];
      if (typeof raw.pet === 'string' && (acct.pets || []).includes(raw.pet)) acct.pet = raw.pet;
      if (Array.isArray(raw.masters)) acct.masters = [...new Set(raw.masters.filter((t) => MASTERS.some((m) => m.type === t)))];
      if (Array.isArray(raw.dances)) acct.dances = [...new Set(raw.dances.filter((id) => danceById[id]))];
      if (typeof raw.dance === 'string' && danceById[raw.dance] && (danceById[raw.dance].price === 0 || (acct.dances || []).includes(raw.dance))) acct.dance = raw.dance;
      if (Array.isArray(raw.drones)) acct.drones = [...new Set(raw.drones.filter((id) => droneById[id]))];
      if (typeof raw.drone === 'string' && (acct.drones || []).includes(raw.drone)) acct.drone = raw.drone;
      if (Array.isArray(raw.secrets)) acct.secrets = [...new Set(raw.secrets.filter((id) => SECRETS.some((x) => x.id === id)))];
      for (const k of ['secretJumps', 'lossRow', 'survivalBest', 'rushBest']) if (Number.isInteger(raw[k]) && raw[k] > 0) acct[k] = Math.min(1e6, raw[k]);
      if (raw.storyBeaten === true) acct.storyBeaten = true;
      if (raw.rushBeaten === true) acct.rushBeaten = true;
      if (Number.isInteger(raw.story) && raw.story > 1) acct.story = Math.min(STORY_TOP + 1, raw.story);
      if (typeof raw.challengeWon === 'string' && /^\d{4}-v\d{1,2}$/.test(raw.challengeWon)) acct.challengeWon = raw.challengeWon;
      if (Number.isInteger(raw.eventBeaten) && raw.eventBeaten > 0) acct.eventBeaten = raw.eventBeaten;
      if (Number.isInteger(raw.tourneyStarted) && raw.tourneyStarted > 0) acct.tourneyStarted = raw.tourneyStarted;
      acct.winsToBox = Math.max(0, Math.min(1, Math.floor(Number(raw.winsToBox)) || 0));
      if (isDay(raw.dailyWon)) acct.dailyWon = raw.dailyWon;
      // Robotbygget står inte i ROBOTS (se BYGGE_BASE), så det läses in för sig.
      const bygge = cleanBygge(raw.bygge);
      if (raw.baby && babyParent(raw.baby.a) && babyParent(raw.baby.b) && raw.baby.a !== raw.baby.b && inv.ungen > 0) {
        acct.baby = { a: raw.baby.a, b: raw.baby.b, name: cleanName(raw.baby.name) || 'Robotungen', sp: raw.baby.sp === 'b' ? 'b' : 'a', xp: clampInt(raw.baby.xp, 100000) };
        acct.inv.ungen = 1;
      }
      if (bygge && inv.bygge > 0) { acct.bygge = bygge; acct.inv.bygge = 1; }
      if (typeof raw.clanWarClaimed === 'string' && /^\d{4}-v\d{1,2}$/.test(raw.clanWarClaimed)) acct.clanWarClaimed = raw.clanWarClaimed;
      if (raw.home && Array.isArray(raw.home.show)) {
        acct.home = { show: raw.home.show.slice(0, HOME_SLOTS).map((id) => (typeof id === 'string' && robotById[id] ? id : null)) };
      }
      if (Array.isArray(raw.albumClaimed)) acct.albumClaimed = [...new Set(raw.albumClaimed.filter((t) => typeof t === 'string' && TYPES[t]))];
      const se = raw.season;
      if (se && typeof se.id === 'string' && /^\d{4}-[0-3]$/.test(se.id)) {
        const level = Math.max(0, Math.min(SEASON_LEVELS, Math.floor(Number(se.level)) || 0));
        acct.season = { id: se.id, level, xp: level >= SEASON_LEVELS ? 0 : Math.max(0, Math.min(SEASON_XP - 1, Math.floor(Number(se.xp)) || 0)) };
      }
      const tr = raw.tourney;
      if (tr && Array.isArray(tr.field) && tr.field.length === 7 && tr.field.every((id) => robotById[id])) {
        acct.tourney = { round: Math.max(0, Math.min(TOURNEY_ROUNDS.length - 1, Math.floor(Number(tr.round)) || 0)), field: [...tr.field] };
      }
      if (raw.weekly && typeof raw.weekly.week === 'string' && /^\d{4}-v\d{1,2}$/.test(raw.weekly.week)) {
        acct.weekly = { week: raw.weekly.week, floor: Math.max(1, Math.min(WEEKLY_TOP + 1, Math.floor(Number(raw.weekly.floor)) || 1)) };
      }
      if (Array.isArray(raw.medals)) acct.medals = [...new Set(raw.medals.filter((id) => MEDAL_IDS.has(id)))];
      if (raw.stats && typeof raw.stats === 'object') {
        acct.stats = {};
        for (const k of STAT_KEYS) acct.stats[k] = Math.max(0, Math.min(1e7, Math.floor(Number(raw.stats[k])) || 0));
      }
      if (Array.isArray(raw.streetBeaten)) {
        acct.streetBeaten = raw.streetBeaten.filter((k) => typeof k === 'string' && /^\d+:[\w-]+$/.test(k)).slice(-STREET_MAX * 2);
      }
      if (raw.robotLv && typeof raw.robotLv === 'object') {
        acct.robotLv = {};
        for (const id of Object.keys(robotById)) {
          const lv = Math.floor(Number(raw.robotLv[id]));
          if (lv > 1) acct.robotLv[id] = Math.min(ROBOT_MAX_LV, lv);
        }
      }
      if (Array.isArray(raw.skins)) acct.skins = [...new Set(raw.skins.filter((id) => skinById[id]))];
      if (raw.robotSkin && typeof raw.robotSkin === 'object') {
        acct.robotSkin = {};
        for (const [rid, sid] of Object.entries(raw.robotSkin)) {
          if (robotById[rid] && (acct.skins || []).includes(sid)) acct.robotSkin[rid] = sid;
        }
      }
      // Gamla konton hade tre dagliga uppdrag ({ day, prog, ... }) — de får bara nya uppdrag.
      const q = raw.quests;
      if (q && typeof q === 'object' && Array.isArray(q.active)) {
        const int = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
        const active = [];
        for (const it of q.active.slice(0, QUEST_SLOTS)) {
          const base = it && questById[it.id];
          if (!base || active.some((x) => x.id === it.id)) continue;
          if (base.param === 'type' && !Object.prototype.hasOwnProperty.call(TYPES, it.param)) continue;
          if (base.param === 'rarity' && !QUEST_RARITIES.includes(it.param)) continue;
          const goal = Math.max(1, int(it.goal, 100));
          const quest = {
            id: it.id, goal, coins: int(it.coins, 1000), prog: Math.min(goal - 1, int(it.prog, 100)), idle: int(it.idle, QUEST_STALE - 1),
          };
          if (base.param) quest.param = it.param;
          active.push(quest);
        }
        acct.quests = { seq: int(q.seq, 1e9), done: int(q.done, 1e9), streak: int(q.streak, 1e6), active };
      }
      const pieces = raw.superPieces && typeof raw.superPieces === 'object' && !Array.isArray(raw.superPieces) ? raw.superPieces : {};
      // Gamla konton hade bara Megavapnets delar, i megaFragments.
      const old = { megavapen: raw.megaFragments, ...pieces };
      for (const w of SUPER_WEAPONS) {
        const n = Math.max(0, Math.min(w.pieces - 1, Math.floor(Number(old[w.id])) || 0));
        if (n > 0) acct.superPieces[w.id] = n;
      }
    }
    // Man ska alltid ha minst en Bolt — den går aldrig helt förlorad, oavsett hur kontot ser ut.
    acct.inv.bolt = Math.max(1, acct.inv.bolt || 0);
    if (!acct.inv[acct.selected]) acct.selected = Object.keys(acct.inv)[0];
    return acct;
  }

  // Hur mycket erfarenhet (XP) som krävs för att gå från en viss nivå till nästa. Växer sakta
  // så att det aldrig tar orimligt lång tid, men ändå känns som framsteg.
  const xpNeeded = (level) => (level + 2) * 20;

  // XP för en match: svårare motståndare ger mer, och även en förlust ger lite (man lär sig
  // något varje gång). En vanlig vinst ger 10.
  const XP = {
    loss: 3, win: 10, stake: 20, team3: 20, team5: 30, street: 15, elite: 40, champion: 100, boss: 30, monster: 15, royal: 60,
  };
  function xpFor(match, won) {
    if (!won) return XP.loss;
    const opp = robotById[match.opp];
    if (match.weekly) return 40 + match.weekly.floor * 4;
    if (match.wchallenge) return 60;
    if (match.master) return 50;
    if (match.survival) return 5;
    if (match.bossrush) return 15 * (Math.max(1, won ? BOSSRUSH.length : 1));
    if (match.mini) return 12;
    if (match.story) return 20 + match.story * 6;
    if (match.tower) return 15 + match.tower;
    if (match.champion) return XP.champion;
    if (match.elite) return XP.elite;
    if (match.street !== undefined) return XP.street;
    if (match.monster) return opp && opp.royal ? XP.royal : XP.monster;
    if (match.boss) return XP.boss;
    if (match.stake) return XP.stake;
    if (match.team) return match.team === 5 ? XP.team5 : XP.team3;
    if (match.tourney) return 15 + match.tourney * 15; // kvartsfinal 30, semifinal 45, final 60
    if (match.event !== undefined) return 80;
    return XP.win;
  }

  // Förr gav varje vinst 1 XP och nivåerna krävde en tiondel så mycket. Gamla konton (som
  // servern läser utan sanitize()) räknas om en gång, så att ingen tappar sina framsteg.
  function ensureXp(acct) {
    if (acct.xpv === 2) return;
    acct.xp = (acct.xp || 0) * 10;
    acct.xpv = 2;
  }

  // Från vilken sällsynthet ett nivåpris lägst får vara. Var femte nivå är garanterat legendarisk.
  function levelPrizeFloor(level) {
    if (level % 5 === 0) return 'legendary';
    if (level >= 7) return 'epic';
    if (level >= 4) return 'rare';
    return 'common';
  }

  // Som rollBox, men bara bland sällsyntheter på eller över floor — ett nivåpris ska alltid
  // kännas minst lika bra som en vanlig låda.
  // Jokern har en liten, fast chans att dyka upp OAVSETT vilken sällsynthet som annars skulle
  // rullats — den föregår tiernvalet helt i stället för att blandas in i en viss tier (det
  // skulle göra den alldeles för vanlig, eftersom den vanliga tiern redan har flest robotar).
  const WILDCARD_CHANCE = 0.02;
  // Mimik (mytisk) är ännu ovanligare och dyker också upp före sällsynthetsvalet.
  const MIMIK_CHANCE = 0.015;

  function rollBoxFrom(rng, floor) {
    if (rng() < WILDCARD_CHANCE) return robotById.wildcard;
    if (rng() < MIMIK_CHANCE) return robotById.mimik;
    const tiers = Object.keys(RARITY).slice(Object.keys(RARITY).indexOf(floor));
    let pick = rng() * tiers.reduce((sum, t) => sum + RARITY[t].weight, 0);
    let tier = tiers[tiers.length - 1];
    for (const t of tiers) {
      pick -= RARITY[t].weight;
      if (pick <= 0) { tier = t; break; }
    }
    const pool = ROBOTS.filter((r) => r.rarity === tier && !r.boss && !r.secret && !isLimited(r) && !r.monster && r.id !== 'wildcard');
    return pool[Math.floor(rng() * pool.length)];
  }

  // Lägger till erfarenhet och höjer nivån (kan hoppa flera nivåer på en gång om mycket xp ges
  // samtidigt). Varje ny nivå ger en robot som pris. Returnerar en lista över de nivåer som togs.
  function addXp(acct, amount, rng) {
    acct.level = acct.level || 1;
    acct.xp = (acct.xp || 0) + amount;
    const levelUps = [];
    while (acct.xp >= xpNeeded(acct.level)) {
      acct.xp -= xpNeeded(acct.level);
      acct.level += 1;
      const prize = rollBoxFrom(rng, levelPrizeFloor(acct.level));
      addRobot(acct, prize.id);
      levelUps.push({ level: acct.level, prize: prize.id });
    }
    return levelUps;
  }

  const count = (acct, id) => acct.inv[id] || 0;
  const total = (acct) => Object.values(acct.inv).reduce((a, b) => a + b, 0);
  const canStake = (acct) => total(acct) >= 2;
  const addRobot = (acct, id) => { acct.inv[id] = count(acct, id) + 1; };
  const removeRobot = (acct, id) => {
    if (id === 'bolt' && count(acct, id) <= 1) return; // alltid minst en Bolt kvar, se startMatch
    acct.inv[id] = Math.max(0, count(acct, id) - 1);
    if (!acct.inv[id]) delete acct.inv[id];
  };

  // ---------- Byteshandel med Handlaren (en AI) ----------
  // Varje robot har ett bytesvärde efter hur sällsynt den är — tio episka är värda en
  // legendarisk. Handlaren byter bort vilken vanlig/sällsynt/episk/legendarisk/gudomlig robot som
  // helst mot robotar man ger som tillsammans är värda minst lika mycket. Bossar går att ge
  // bort men aldrig att få; jokern och monstren går inte att byta alls.
  const TRADE_VALUE = { common: 1, rare: 3, epic: 10, legendary: 100, divine: 500, boss: 150, mythic: 300 };
  // Robotbygget går inte att byta (varken ge eller få) — det är ens eget.
  const tradeValue = (id) => (robotById[id] && id !== 'bygge' && id !== 'ungen' ? TRADE_VALUE[robotById[id].rarity] || 0 : 0);
  const canTradeFor = (id) => !!robotById[id] && !robotById[id].boss && !robotById[id].secret && !isLimited(robotById[id]) && tradeValue(id) > 0;

  // give: { robotId: antal }. Returnerar { got } eller { error }.
  function trade(acct, give, want) {
    if (!canTradeFor(want)) return { error: 'Den roboten byter Handlaren inte bort.' };
    if (!give || typeof give !== 'object' || Array.isArray(give)) return { error: 'Välj vad du vill ge.' };
    let value = 0;
    const clean = {};
    for (const [id, raw] of Object.entries(give)) {
      const n = Math.floor(Number(raw));
      if (!(n > 0)) continue;
      if (tradeValue(id) <= 0) return { error: 'Den roboten vill Handlaren inte ha.' };
      const keep = id === 'bolt' ? 1 : 0; // man har alltid minst en Bolt kvar
      if (count(acct, id) - keep < n) return { error: `Du har inte så många ${robotById[id].name} att ge.` };
      clean[id] = n;
      value += n * tradeValue(id);
    }
    if (value === 0) return { error: 'Välj vad du vill ge.' };
    const price = tradeValue(want);
    if (value < price) return { error: `Handlaren vill ha robotar värda ${price} poäng — du erbjuder ${value}.` };
    for (const [id, n] of Object.entries(clean)) for (let i = 0; i < n; i++) removeRobot(acct, id);
    addRobot(acct, want);
    if (!acct.inv[acct.selected]) acct.selected = want;
    return { got: want };
  }

  // rng är en funktion som ger ett tal i [0, 1).
  function rollBox(rng) {
    if (rng() < WILDCARD_CHANCE) return robotById.wildcard;
    if (rng() < MIMIK_CHANCE) return robotById.mimik;
    const tiers = Object.keys(RARITY);
    let pick = rng() * tiers.reduce((sum, t) => sum + RARITY[t].weight, 0);
    let tier = tiers[tiers.length - 1];
    for (const t of tiers) {
      pick -= RARITY[t].weight;
      if (pick <= 0) { tier = t; break; }
    }
    const pool = ROBOTS.filter((r) => r.rarity === tier && !r.boss && !r.secret && !isLimited(r) && !r.monster && r.id !== 'wildcard');
    return pool[Math.floor(rng() * pool.length)];
  }

  // Vanlig match: motståndaren kan vara en nivå sällsyntare än din robot. Insatsmatch: aldrig
  // sällsyntare än din insats, eftersom du vinner motståndarens robot.
  function pickOpponent(robotId, stake, rng) {
    const def = robotById[robotId];
    const maxRank = rankOf(def) + (stake ? 0 : 1);
    const pool = ROBOTS.filter((r) => r.id !== robotId && rankOf(r) <= maxRank && !r.boss && !r.secret && !isLimited(r) && !r.monster);
    return pool[Math.floor(rng() * pool.length)];
  }

  // ---------- Robotarna som går omkring i Robotstaden ----------
  // Var tionde minut kommer ett nytt gäng. Vilka de är räknas fram ur tiden (lottade som ur en
  // låda), så servern vet exakt vilka som går där och bara de går att utmana. Vinner man får man
  // roboten — men varje robot går bara att vinna en gång innan nästa gäng kommer.
  // Från nivå ELITE_LEVEL går även elitrobotar omkring: minst episka, de slåss som de svåraste
  // bossarna och blir starkare ju högre nivå man har (se eliteTier i game.js), och ger extra
  // mynt när man vinner. Från CHAMPION_LEVEL kommer en elitrobot till, och stadens mästare:
  // minst legendarisk, med mycket mer liv och den skarpaste AI:n — och ett stort pris.
  const STREET_SLOT_MS = 10 * 60 * 1000;
  const STREET_COUNT = 3;
  const ELITE_COUNT = 2;
  const ELITE_LEVEL = 20;
  const ELITE_COINS = 100;
  const CHAMPION_LEVEL = 30;
  const CHAMPION_COINS = 300;
  const CHAMPION_BOXES = 2;
  const STREET_MAX = STREET_COUNT + ELITE_COUNT + 3; // + en elitrobot och mästaren från CHAMPION_LEVEL, + nattroboten
  const streetSlot = (now) => Math.floor(now / STREET_SLOT_MS);

  // [{ id, elite, champion, minLevel }] — hela gänget i den tidsluckan, de svåraste sist.
  function streetRobots(slot) {
    let s = hashName(`gata-${slot}`) >>> 0;
    const rng = () => { // mulberry32
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const ids = [];
    const add = (roll, n) => {
      const until = ids.length + n;
      while (ids.length < until) {
        const r = roll();
        if (r.id !== 'wildcard' && !ids.includes(r.id)) ids.push(r.id);
      }
    };
    add(() => rollBox(rng), STREET_COUNT);
    add(() => rollBoxFrom(rng, 'epic'), ELITE_COUNT + 1);
    add(() => rollBoxFrom(rng, 'legendary'), 1);
    const gang = ids.map((id, i) => {
      if (i < STREET_COUNT) return { id, elite: false, champion: false, minLevel: 1 };
      if (i < STREET_COUNT + ELITE_COUNT) return { id, elite: true, champion: false, minLevel: ELITE_LEVEL };
      return { id, elite: true, champion: i === ids.length - 1, minLevel: CHAMPION_LEVEL };
    });
    // På natten går en nattrobot omkring också (först i listan, så den syns från nivå 1).
    if (isNight(slot * STREET_SLOT_MS)) {
      const night = ROBOTS.filter((r) => r.night);
      let pick = rng() * night.reduce((sum, r) => sum + NIGHT_WEIGHTS[r.rarity], 0);
      let n = night[night.length - 1];
      for (const r of night) { pick -= NIGHT_WEIGHTS[r.rarity]; if (pick <= 0) { n = r; break; } }
      gang.unshift({ id: n.id, elite: false, champion: false, minLevel: 1, night: true });
    }
    // I regn, snö, åska och hetta kommer väderroboten ut (också först i listan).
    const wb = weatherBotFor(slot * STREET_SLOT_MS);
    if (wb) gang.unshift({ id: wb, elite: false, champion: false, minLevel: 1, weather: true });
    return gang;
  }

  // Stadsrobotarna man kan utmana just nu: nuvarande gäng (de svåraste bara från sin nivå),
  // minus dem man redan vunnit.
  function streetChallengers(acct, now, slot = streetSlot(now)) {
    const beaten = acct.streetBeaten || [];
    return streetRobots(slot).filter((r) => acct.level >= r.minLevel && !beaten.includes(`${slot}:${r.id}`));
  }

  // ---------- Dag och natt ----------
  // Natt är 20–06 svensk tid (samma för alla, även servern). Då blir Robotstaden mörk och en
  // nattrobot går omkring bland stadsrobotarna (se streetRobots).
  function stockholmHour(now) {
    try {
      return Number(new Intl.DateTimeFormat('sv-SE', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Stockholm' }).format(new Date(now)));
    } catch (e) {
      return (new Date(now).getUTCHours() + 1) % 24;
    }
  }
  const isNight = (now) => { const h = stockholmHour(now); return h >= 20 || h < 6; };
  const NIGHT_WEIGHTS = { rare: 50, epic: 30, legendary: 15, divine: 5 };

  // ---------- Grottäventyret ----------
  // En grotta med CAVE_ROOMS rum som man går igenom i tur och ordning: strid mot grottmonster,
  // kistor (mynt eller en låda, ingen strid), fällrum (strid på en bana full av fällor) och
  // längst in grottbossen. Förlorar man en strid är äventyret slut (men man behåller det man
  // fått). acct.cave = { rooms: ['fight', ...], opps: [id, ...], at: rummet man står i }.
  const CAVE_ROOMS = 7;
  const CAVE_FIGHT_COINS = 40;
  const CAVE_BOSS_COINS = 400;
  const CAVE_BOSS_BOXES = 2;
  const CAVE_CHEST = [{ coins: 60, weight: 4 }, { coins: 120, weight: 2 }, { boxes: 1, weight: 2 }];
  const caveMonsters = () => ROBOTS.filter((r) => r.monster && !r.royal && !isWorldMonster(r));

  function startCave(acct, rng) {
    if (acct.cave) return { error: 'Du är redan inne i grottan.' };
    const middle = ['fight', 'fight', 'chest', 'trap', 'chest'];
    for (let i = middle.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [middle[i], middle[j]] = [middle[j], middle[i]]; }
    const rooms = ['fight', ...middle, 'boss'];
    const pool = caveMonsters();
    const opps = rooms.map(() => pool[Math.floor(rng() * pool.length)].id);
    acct.cave = { rooms, opps, at: 0 };
    return { cave: acct.cave };
  }

  function leaveCave(acct) {
    acct.cave = null;
    return {};
  }

  // Öppnar kistan i rummet man står i och går vidare.
  function openCaveChest(acct, rng) {
    const c = acct.cave;
    if (!c || c.rooms[c.at] !== 'chest') return { error: 'Det finns ingen kista här.' };
    let pick = rng() * CAVE_CHEST.reduce((s, g) => s + g.weight, 0);
    let prize = CAVE_CHEST[CAVE_CHEST.length - 1];
    for (const g of CAVE_CHEST) { pick -= g.weight; if (pick <= 0) { prize = g; break; } }
    if (prize.coins) addCoins(acct, prize.coins);
    if (prize.boxes) acct.boxes += prize.boxes;
    c.at += 1;
    return { prize: { coins: prize.coins || 0, boxes: prize.boxes || 0 } };
  }

  // ---------- Robotevolutionen ----------
  // Tre likadana robotar blir en starkare form: två kopior går åt, och den som är kvar blir
  // Super- och sedan Mega-. Evolutionen syns (guldkant, nya ögon, mantel) och gör roboten och
  // dess specialattack starkare. acct.evo = { robotId: steg (1 eller 2) }.
  const EVO_STAGES = [
    null,
    { prefix: 'Super', mul: 1.12, scale: 1.06, coins: 150 },
    { prefix: 'Mega', mul: 1.25, scale: 1.12, coins: 400 },
  ];
  const EVO_COPIES = 3;
  const canEvolve = (def) => def && !def.monster && !['wildcard', 'mimik', 'bygge', 'ungen'].includes(def.id);
  function evolveRobot(acct, id) {
    const def = robotById[id];
    if (!canEvolve(def)) return { error: 'Den roboten kan inte utvecklas.' };
    acct.evo = acct.evo || {};
    const stage = acct.evo[id] || 0;
    if (stage >= EVO_STAGES.length - 1) return { error: 'Roboten är redan i sin mäktigaste form!' };
    const next = EVO_STAGES[stage + 1];
    if (count(acct, id) < EVO_COPIES) return { error: `Du behöver ${EVO_COPIES} likadana robotar — du har ${count(acct, id)}.` };
    if ((acct.coins || 0) < next.coins) return { error: `Evolutionen kostar ${next.coins} mynt — du behöver ${next.coins - (acct.coins || 0)} till.` };
    acct.coins -= next.coins;
    removeRobot(acct, id);
    removeRobot(acct, id);
    acct.evo[id] = stage + 1;
    return { stage: stage + 1 };
  }
  function evoDef(def, stage) {
    const s = EVO_STAGES[stage];
    if (!s) return def;
    const out = {
      ...def, evo: stage, name: `${s.prefix}-${def.name}`,
      hp: Math.round(def.hp * s.mul), punch: Math.round(def.punch * s.mul * 10) / 10, speed: Math.round(def.speed * (1 + (s.mul - 1) / 2)),
      scale: def.scale * s.scale, accent: '#ffd93d',
      special: def.special ? { ...def.special, name: `${s.prefix}-${def.special.name}`, dmg: Math.round(def.special.dmg * s.mul) } : def.special,
    };
    if (stage >= 2) { out.eye = '#ff3ee8'; out.extra = 'cape'; }
    return out;
  }
  // En kompis robot som den är hos kompisen (nivå, evolution och skola), t.ex. i en raid.
  function friendDef(def, mods) {
    if (!mods) return def;
    return schoolDef(evoDef(levelUpDef(def, mods.lv || 1), mods.evo || 0), mods.school);
  }

  // ---------- Robotsmedjan ----------
  // Skrot (acct.scrap) får man när man besegrar monster, skördar i trädgården — eller
  // smälter ner en dubblett. I smedjan smider man utrustning av skrotet (FORGE).
  const MELT_SCRAP = { common: 5, rare: 10, epic: 20, legendary: 40, divine: 80 };
  const forgeCost = (e) => {
    const st = e.stat || {};
    const base = 25 + (st.hp || 0) * 2 + (st.punch || 0) * 10 + (st.speed || 0) * 1.2;
    return Math.round((e.royal ? base * 2 : base) / 5) * 5;
  };
  const FORGE = EQUIPMENT.filter((e) => !e.shop && !e.pieces).map((e) => ({ id: e.id, cost: forgeCost(e) }));
  function forgeItem(acct, id) {
    const f = FORGE.find((x) => x.id === id);
    if (!f) return { error: 'Det kan man inte smida.' };
    if ((acct.scrap || 0) < f.cost) return { error: `Du behöver ${f.cost - (acct.scrap || 0)} skrot till.` };
    acct.scrap -= f.cost;
    addEquipment(acct, id);
    acct.forged = true;
    return { id };
  }
  function meltRobot(acct, id) {
    const def = robotById[id];
    if (!def || def.monster || !MELT_SCRAP[def.rarity]) return { error: 'Den roboten går inte att smälta.' };
    if (count(acct, id) < 2) return { error: 'Du kan bara smälta dubbletter — den sista behåller du.' };
    removeRobot(acct, id);
    const add = MELT_SCRAP[def.rarity];
    acct.scrap = (acct.scrap || 0) + add;
    return { scrap: add };
  }
  const addScrap = (acct, n) => { acct.scrap = (acct.scrap || 0) + n; return n; };

  // ---------- Labyrinten ----------
  // En ny labyrint varje dag (mazeFor), samma för alla. Spelet sker i webbläsaren; når man
  // skatten i mitten får man MAZE_COINS mynt och en låda en gång per dag.
  const MAZE_COINS = 80;
  const MAZE_W = 17;
  const MAZE_H = 13;
  function mazeFor(today) {
    let s = hashName(`labyrint-${today}`) >>> 0;
    const rng = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    // Rutnät: 1 = vägg, 0 = gång. Gångarna grävs ut från (1,1) med en slumpad djupsökning.
    const g = Array.from({ length: MAZE_H }, () => Array(MAZE_W).fill(1));
    const stack = [[1, 1]];
    g[1][1] = 0;
    while (stack.length) {
      const [x, y] = stack[stack.length - 1];
      const dirs = [[2, 0], [-2, 0], [0, 2], [0, -2]].filter(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx > 0 && ny > 0 && nx < MAZE_W - 1 && ny < MAZE_H - 1 && g[ny][nx] === 1;
      });
      if (!dirs.length) { stack.pop(); continue; }
      const [dx, dy] = dirs[Math.floor(rng() * dirs.length)];
      g[y + dy / 2][x + dx / 2] = 0;
      g[y + dy][x + dx] = 0;
      stack.push([x + dx, y + dy]);
    }
    // Några extra hål så att det finns flera vägar.
    for (let i = 0; i < 12; i++) {
      const x = 1 + Math.floor(rng() * (MAZE_W - 2));
      const y = 1 + Math.floor(rng() * (MAZE_H - 2));
      if ((x + y) % 2 === 1) g[y][x] = 0;
    }
    const cells = [];
    for (let y = 1; y < MAZE_H - 1; y++) for (let x = 1; x < MAZE_W - 1; x++) if (!g[y][x] && (x > 4 || y > 4)) cells.push([x, y]);
    const pick = () => cells.splice(Math.floor(rng() * cells.length), 1)[0];
    const center = [Math.floor(MAZE_W / 2) | 1, Math.floor(MAZE_H / 2) | 1];
    g[center[1]][center[0]] = 0;
    return { grid: g, start: [1, 1], treasure: center, keys: [pick(), pick()], coins: Array.from({ length: 6 }, pick) };
  }
  function claimMaze(acct, today) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    if (acct.mazeDay === today) return { error: 'Du har redan tagit dagens skatt i labyrinten. En ny labyrint kommer i morgon!' };
    acct.mazeDay = today;
    addCoins(acct, MAZE_COINS);
    acct.boxes += 1;
    return { coins: MAZE_COINS, boxes: 1 };
  }

  // ---------- Raid mot kompisar ----------
  // Utmana en kompis försvarare (den robot kompisen har vald) även när kompisen inte är inne.
  // Vinst ger RAID_COINS mynt, en gång per kompis och dag och högst RAID_MAX per dag. Kompisen
  // förlorar ingenting men får se vem som raidade (se api/match och api/world).
  const RAID_COINS = 40;
  const RAID_MAX = 5;

  // ---------- Vulkanön ----------
  const VOLCANO_ROBOT_CHANCE = 0.12;
  const VOLCANO_BOSS_CHANCE = 0.4;
  function pickVolcanoRobot(rng, boss) {
    const list = ROBOTS.filter((r) => r.volcano && (!boss || r.rarity === 'legendary' || r.rarity === 'divine'));
    const w = list.map((r) => (r.rarity === 'divine' ? 1 : r.rarity === 'legendary' ? 2 : r.rarity === 'epic' ? 3 : 5));
    let x = rng() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { x -= w[i]; if (x < 0) return list[i].id; }
    return list[list.length - 1].id;
  }

  // ---------- Husdjur som växer ----------
  // Husdjuret får XP när du leker med det (PET_PLAY_XP, en gång var PET_PLAY_MS) och när du vinner
  // med det. Vid PET_STAGES[i].xp blir det större, starkare och får ett nytt namn.
  const PET_STAGES = [
    { xp: 0, mul: 1, scale: 1 },
    { xp: 30, mul: 1.6, scale: 1.4 },
    { xp: 100, mul: 2.4, scale: 1.85 },
  ];
  const PET_NAMES = {
    hund: ['Robothunden', 'Vakthunden', 'Robotvargen'],
    katt: ['Robotkatten', 'Tigerkatten', 'Robotlejonet'],
    drakunge: ['Drakungen', 'Draken', 'Stordraken'],
    pingvin: ['Robotpingvinen', 'Kejsarpingvinen', 'Ispingvinkungen'],
    uggla: ['Robotugglan', 'Berguven', 'Åskörnen'],
  };
  const PET_PLAY_XP = 5;
  const PET_PLAY_MS = 20 * 60 * 1000;
  const petStage = (xp) => PET_STAGES.reduce((s, st, i) => ((xp || 0) >= st.xp ? i : s), 0);
  function playPet(acct, now) {
    const id = acct.pet;
    if (!id) return { error: 'Ta med ett husdjur först (köp ett i Butiken).' };
    acct.petPlay = acct.petPlay || {};
    const wait = (acct.petPlay[id] || 0) + PET_PLAY_MS - now;
    if (wait > 0) return { error: `${PET_NAMES[id][petStage((acct.petXp || {})[id])]} är trött. Lek igen om ${Math.ceil(wait / 60000)} min!` };
    acct.petPlay[id] = now;
    return addPetXp(acct, id, PET_PLAY_XP);
  }
  function addPetXp(acct, id, n) {
    acct.petXp = acct.petXp || {};
    const before = petStage(acct.petXp[id]);
    acct.petXp[id] = Math.min(1e6, (acct.petXp[id] || 0) + n);
    const after = petStage(acct.petXp[id]);
    return { xp: acct.petXp[id], grew: after > before ? PET_NAMES[id][after] : null };
  }

  // ---------- Robotbilarna ----------
  // Racerbanan: tre varv mot datorbilar. Första gången varje dag man kör i mål får man mynt
  // (mer för bättre placering); bästa tiden sparas.
  const CAR_COINS = [80, 50, 30, 20];
  const CAR_MIN_SECS = 12; // med fullt trimmad bil går det fortare
  function finishCarRace(acct, today, place, secs) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    const p = Math.max(1, Math.min(4, Math.floor(Number(place)) || 4));
    const t = Math.round(Number(secs) * 10) / 10;
    if (!(t >= CAR_MIN_SECS && t < 3600)) return { error: 'Den tiden kan inte stämma.' };
    const best = !acct.carBest || t < acct.carBest;
    if (best) acct.carBest = t;
    let coins = 0;
    if (acct.carDay !== today) { acct.carDay = today; coins = addCoins(acct, CAR_COINS[p - 1]); }
    if (p === 1) { ensureStats(acct); acct.stats.carWins += 1; }
    return { place: p, secs: t, best, coins };
  }

  // ---------- Bilverkstaden ----------
  // Delar till robotbilen: motor (topfart), däck (styrning och grepp) och nitro (extra turbo i
  // racet). Bilen kan också lackas om.
  const CAR_PARTS = [
    { id: 'engine', icon: '⚙', name: 'Motor', costs: [100, 200, 350], desc: 'Högre toppfart.' },
    { id: 'tires', icon: '🛞', name: 'Däck', costs: [80, 160, 280], desc: 'Svänger skarpare och bromsas mindre i gräset.' },
    { id: 'nitro', icon: '🔥', name: 'Nitro', costs: [150, 300], desc: 'Tryck MELLANSLAG i racet för en extra turbo (2 eller 4 per race).' },
  ];
  const CAR_COLORS = ['#ff3b3b', '#ff9a1a', '#ffd93d', '#3ae87a', '#3ee8ff', '#3a6aff', '#b388ff', '#ff5ad1', '#f4f4f4', '#22252c'];
  const CAR_PAINT_COST = 30;
  function carView(acct) { const c = acct.car || {}; return { engine: c.engine || 0, tires: c.tires || 0, nitro: c.nitro || 0, color: c.color || null }; }
  function buyCarPart(acct, id) {
    const part = CAR_PARTS.find((p) => p.id === id);
    if (!part) return { error: 'Den delen finns inte.' };
    const car = carView(acct);
    const lvl = car[id];
    if (lvl >= part.costs.length) return { error: `${part.name} är redan max!` };
    const cost = part.costs[lvl];
    if ((acct.coins || 0) < cost) return { error: `Du behöver ${cost - (acct.coins || 0)} mynt till.` };
    acct.coins -= cost;
    car[id] = lvl + 1;
    acct.car = car;
    return { part: id, level: lvl + 1 };
  }
  function paintCar(acct, color) {
    if (!CAR_COLORS.includes(color)) return { error: 'Den färgen finns inte.' };
    if ((acct.coins || 0) < CAR_PAINT_COST) return { error: `Det kostar ${CAR_PAINT_COST} mynt att lacka om.` };
    acct.coins -= CAR_PAINT_COST;
    acct.car = { ...carView(acct), color };
    return { color };
  }

  // ---------- Robotmuseet ----------
  // I Dinodjungeln sticker FOSSILS_PER_DAY ben upp ur marken varje dag. Varje ben man gräver fram
  // är en del (skalle, ryggrad, ben eller svans) till det skelett man håller på med. Ett klart
  // skelett kan väckas till liv i museet och blir en robot. Det sista skelettet (Bärnstensdraken)
  // öppnas när de tre första är väckta.
  const FOSSILS_PER_DAY = 3;
  const BONE_PARTS = [
    { id: 'skull', icon: '💀', name: 'Skalle' },
    { id: 'spine', icon: '🦴', name: 'Ryggrad' },
    { id: 'legs', icon: '🦵', name: 'Ben' },
    { id: 'tail', icon: '〰', name: 'Svans' },
  ];
  const SKELETONS = [
    { id: 'raptor', name: 'Raptorskelettet', robot: 'benraptorn' },
    { id: 'tricera', name: 'Triceratopsskelettet', robot: 'bentrikeratops' },
    { id: 'rex', name: 'T-Rex-skelettet', robot: 'benrexen' },
    { id: 'amber', name: 'Bärnstensdrakens skelett', robot: 'barnstensdraken' },
  ];
  function fossilsFor(today) {
    const h = hashName(`fossil-${today}`) >>> 0;
    return Array.from({ length: FOSSILS_PER_DAY }, (_, i) => ({ i, fx: 0.15 + (((h >>> (i * 5)) % 23) / 23) * 0.55, fz: [-0.6, 0.15, 0.7][(i + (h % 3)) % 3] }));
  }
  function museumState(acct) {
    const m = acct.museum || { bones: {}, woken: [] };
    const current = SKELETONS.find((s) => !m.woken.includes(s.id));
    return { bones: m.bones, woken: m.woken, current: current ? current.id : null };
  }
  function digFossil(acct, today, i, rng) {
    if (!isDay(today) || !Number.isInteger(i) || i < 0 || i >= FOSSILS_PER_DAY) return { error: 'Här finns inget ben.' };
    if (!acct.fossil || acct.fossil.day !== today) acct.fossil = { day: today, dug: [] };
    if (acct.fossil.dug.includes(i)) return { error: 'Det benet har du redan grävt fram.' };
    acct.fossil.dug.push(i);
    acct.museum = acct.museum || { bones: {}, woken: [] };
    const st = museumState(acct);
    if (!st.current) return { coins: addCoins(acct, 40), part: null }; // allt klart: benet säljs till museet
    const have = acct.museum.bones[st.current] || [];
    const missing = BONE_PARTS.filter((p) => !have.includes(p.id));
    if (!missing.length) return { coins: addCoins(acct, 20), part: null, skeleton: st.current, ready: true };
    const part = missing[Math.floor(rng() * missing.length)].id;
    acct.museum.bones[st.current] = [...have, part];
    return { part, skeleton: st.current, ready: acct.museum.bones[st.current].length === BONE_PARTS.length };
  }
  function wakeSkeleton(acct, id) {
    const sk = SKELETONS.find((s) => s.id === id);
    const st = museumState(acct);
    if (!sk || st.current !== id) return { error: 'Det skelettet går inte att väcka.' };
    if ((st.bones[id] || []).length < BONE_PARTS.length) return { error: 'Skelettet är inte klart — gräv fler ben i Dinodjungeln.' };
    acct.museum.woken.push(id);
    addRobot(acct, sk.robot);
    return { robot: sk.robot };
  }

  // Ett enkelt slumptal som blir samma varje gång för samma text (dagens bana, veckans rum ...).
  function seededRng(text) {
    let seed = hashName(text) >>> 0;
    return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  }

  // ---------- Tomtens verkstad ----------
  // I december slår man in julklappar och kör ut dem med släden. Varje utdelat paket ger mynt
  // och räknas; på julafton (24–26 december) öppnar man en egen julklapp — ju fler paket man
  // delat ut, desto finare.
  const SANTA_COIN = 5;
  const SANTA_DAY_MAX = 40;
  const SANTA_RUN_MAX = 12;
  const isSantaSeason = (today) => isDay(today) && today.slice(5, 7) === '12' && Number(today.slice(8)) <= 26;
  const isChristmasEve = (today) => isDay(today) && today.slice(5, 7) === '12' && Number(today.slice(8)) >= 24 && Number(today.slice(8)) <= 26;
  function santaState(acct, today) {
    const year = today.slice(0, 4);
    const s = acct.santa && acct.santa.year === year ? acct.santa : { year, delivered: 0, day: null, todayN: 0, opened: false };
    return { ...s, todayN: s.day === today ? s.todayN : 0 };
  }
  function santaDeliver(acct, today, n) {
    if (!isSantaSeason(today)) return { error: 'Tomtens verkstad är bara öppen i december.' };
    const st = santaState(acct, today);
    const room = Math.max(0, SANTA_DAY_MAX - st.todayN);
    const got = Math.min(room, Math.max(0, Math.min(SANTA_RUN_MAX, Math.floor(Number(n)) || 0)));
    acct.santa = { year: st.year, delivered: st.delivered + got, day: today, todayN: st.todayN + got, opened: st.opened };
    return { delivered: got, coins: addCoins(acct, got * SANTA_COIN), total: acct.santa.delivered, full: room <= got };
  }
  function santaOpen(acct, today, rng) {
    if (!isChristmasEve(today)) return { error: 'Julklappen får du öppna på julafton!' };
    const st = santaState(acct, today);
    if (st.opened) return { error: 'Du har redan öppnat din julklapp i år. God jul!' };
    acct.santa = { ...(acct.santa && acct.santa.year === st.year ? acct.santa : st), opened: true };
    acct.boxes += 1;
    acct.goldBoxes = (acct.goldBoxes || 0) + 1;
    const out = { coins: addCoins(acct, 200), gold: true, robot: null };
    if (st.delivered >= 5) {
      const r = rng();
      const divine = Math.min(0.3, st.delivered / 200);
      const id = r < divine ? 'julstjarnan' : r < divine + 0.3 ? 'julbocken' : r < divine + 0.65 ? 'sladbot' : 'paketbot';
      addRobot(acct, id);
      out.robot = id;
    }
    return out;
  }

  // ---------- Flyktrummet ----------
  // Varje vecka ett nytt rum (samma för alla). Man hittar en liten nyckel, öppnar byrån, läser i
  // vilken ordning koden ska slås, letar upp siffrorna i rummet, öppnar kistan och tar sig ut.
  const ESCAPE_COINS = 150;
  const ESCAPE_MIN_SECS = 15;
  const ESCAPE_THEMES = [
    { name: 'Uppfinnarens verkstad', bg: 'linear-gradient(180deg,#3a2a1a,#1a120a)', count: ['🖼', 'Ritningen på väggen', 'kugghjul'], time: ['🕰', 'Väggklockan'], look: ['🪟', 'Fönstret', 'duvor på fönsterbrädan'], hides: [['🧰', 'Verktygslådan'], ['🛢', 'Oljefatet'], ['🤖', 'Den trasiga roboten'], ['📦', 'Kartongen']], drawer: ['🗄', 'Arkivskåpet'], chest: ['🔒', 'Kassaskåpet'], door: ['🚪', 'Verkstadsdörren'] },
    { name: 'Trollkarlens torn', bg: 'linear-gradient(180deg,#2a1a4a,#0e0a1e)', count: ['🔮', 'Kristallkulan', 'stjärnor'], time: ['⏳', 'Timglaset'], look: ['🪟', 'Tornfönstret', 'fladdermöss'], hides: [['📜', 'Bokrullen'], ['🧹', 'Kvasten'], ['🐈‍⬛', 'Katten'], ['🕯', 'Ljusstaken']], drawer: ['📚', 'Trollboken'], chest: ['🧳', 'Den magiska kistan'], door: ['🚪', 'Tornets port'] },
    { name: 'Rymdskeppet', bg: 'linear-gradient(180deg,#0a1430,#02040e)', count: ['🖥', 'Skärmen', 'planeter'], time: ['⏲', 'Nedräkningen'], look: ['🪟', 'Fönstret ut i rymden', 'stjärnfall'], hides: [['🧑‍🚀', 'Rymddräkten'], ['📦', 'Förrådslådan'], ['🛰', 'Satelliten'], ['🍱', 'Rymdmaten']], drawer: ['🗃', 'Kaptenens låda'], chest: ['🔐', 'Kodskåpet'], door: ['🚪', 'Luftslussen'] },
    { name: 'Piratkajutan', bg: 'linear-gradient(180deg,#3a2410,#140a04)', count: ['🗺', 'Skattkartan', 'kryss'], time: ['🧭', 'Kompassen'], look: ['🪟', 'Ventilen', 'måsar'], hides: [['🍾', 'Flaskan'], ['🦜', 'Papegojan'], ['⚓', 'Ankaret'], ['🛏', 'Hängmattan']], drawer: ['🗄', 'Kaptenens byrå'], chest: ['🧰', 'Skattkistan'], door: ['🚪', 'Kajutdörren'] },
  ];
  function escapeRoomFor(today) {
    const week = weekKey(today);
    const rng = seededRng(`escape-${week}`);
    const theme = ESCAPE_THEMES[Math.floor(rng() * ESCAPE_THEMES.length)];
    const digits = { count: 1 + Math.floor(rng() * 9), time: 1 + Math.floor(rng() * 9), look: 1 + Math.floor(rng() * 9) };
    const order = ['count', 'time', 'look'].sort(() => rng() - 0.5);
    return { week, theme, digits, order, code: order.map((k) => digits[k]).join(''), keyIn: Math.floor(rng() * theme.hides.length) };
  }
  function escapeFinish(acct, today, secs) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    const t = Math.round(Number(secs));
    if (!(t >= ESCAPE_MIN_SECS && t < 36000)) return { error: 'Den tiden kan inte stämma.' };
    const week = weekKey(today);
    const e = acct.escape && acct.escape.week === week ? acct.escape : { week, done: false, best: null };
    const first = !e.done;
    const best = !e.best || t < e.best;
    acct.escape = { week, done: true, best: best ? t : e.best };
    let coins = 0;
    if (first) { coins = addCoins(acct, ESCAPE_COINS); acct.boxes += 1; }
    return { secs: t, first, best, coins, box: first };
  }

  // ---------- Ninjaskolan ----------
  // Fem banor, en för varje bälte. Banan byggs av bitar (gropar, trappsteg, spikar, väggar att
  // klättra i) och blir svårare för varje bälte. Klarar man banan får man bältet.
  const NINJA_BELTS = [
    { name: 'Vitt bälte', color: '#f4f4f4', coins: 40 },
    { name: 'Gult bälte', color: '#ffd93d', coins: 60 },
    { name: 'Orange bälte', color: '#ff9a1a', coins: 80 },
    { name: 'Grönt bälte', color: '#3ae87a', coins: 100 },
    { name: 'Svart bälte', color: '#1a1a22', coins: 150, robot: 'ninjamastaren' },
  ];
  const NINJA_GROUND = 440;
  const NINJA_SPEED = 320;
  function ninjaCourse(belt) {
    const rng = seededRng(`ninja-${belt}`);
    const solids = [];
    const spikes = [];
    const checkpoints = [];
    let x = 0;
    const floor = (w) => { solids.push({ x, y: NINJA_GROUND, w, h: 200 }); x += w; };
    floor(400);
    const n = 8 + belt * 3;
    const kinds = ['gap', 'step', 'spikes', 'gap', 'step'];
    if (belt >= 1) kinds.push('tower', 'spikes');
    if (belt >= 2) kinds.push('chimney', 'gapspikes');
    if (belt >= 3) kinds.push('chimney', 'islands');
    for (let i = 0; i < n; i++) {
      const k = kinds[Math.floor(rng() * kinds.length)];
      const hard = belt / 4;
      if (k === 'gap') { x += 110 + Math.floor(rng() * (50 + hard * 80)); floor(220); }
      else if (k === 'step') { const h = 70 + Math.floor(rng() * (40 + hard * 60)); solids.push({ x, y: NINJA_GROUND - h, w: 200, h: h + 200 }); x += 200; floor(200); }
      else if (k === 'spikes') { floor(140); const w = 50 + Math.floor(rng() * (30 + hard * 60)); spikes.push({ x, y: NINJA_GROUND - 18, w, h: 18 }); floor(w); floor(140); }
      else if (k === 'tower') { const h = 170 + Math.floor(rng() * 40); solids.push({ x, y: NINJA_GROUND - h, w: 160, h: h + 200 }); x += 160; floor(260); }
      else if (k === 'chimney') {
        // Två väggar med en smal schakt emellan: klättra med väggsprång upp till avsatsen.
        solids.push({ x, y: NINJA_GROUND - 120, w: 40, h: 320 });
        floor(0);
        x += 40;
        solids.push({ x, y: NINJA_GROUND, w: 110, h: 200 });
        x += 110;
        solids.push({ x, y: NINJA_GROUND - 360, w: 240, h: 560 });
        x += 240;
        floor(420);
      } else if (k === 'gapspikes') { x += 120; solids.push({ x, y: NINJA_GROUND, w: 480, h: 200 }); spikes.push({ x: x + 250, y: NINJA_GROUND - 18, w: 60, h: 18 }); x += 480; x += 120; floor(200); }
      else if (k === 'islands') { for (let j = 0; j < 3; j++) { x += 120 + Math.floor(rng() * 40); const h = Math.floor(rng() * 80); solids.push({ x, y: NINJA_GROUND - h, w: 90, h: h + 200 }); x += 90; } x += 130; floor(200); }
      if (i % 4 === 3) checkpoints.push({ x: x - 60, y: NINJA_GROUND });
    }
    floor(300);
    const goal = { x: x - 150, y: NINJA_GROUND };
    floor(200);
    return { solids, spikes, checkpoints, goal, length: x };
  }
  const ninjaMinSecs = (belt) => Math.floor(ninjaCourse(belt).goal.x / (NINJA_SPEED * 1.3));
  function ninjaFinish(acct, belt, secs) {
    if (!Number.isInteger(belt) || belt < 0 || belt >= NINJA_BELTS.length) return { error: 'Den banan finns inte.' };
    const have = acct.ninja || 0; // antal bälten man har
    if (belt > have) return { error: 'Ta de lättare bältena först!' };
    const t = Math.round(Number(secs) * 10) / 10;
    if (!(t >= ninjaMinSecs(belt) && t < 3600)) return { error: 'Den tiden kan inte stämma.' };
    acct.ninjaBest = acct.ninjaBest || {};
    const best = !acct.ninjaBest[belt] || t < acct.ninjaBest[belt];
    if (best) acct.ninjaBest[belt] = t;
    const out = { belt, secs: t, best, newBelt: false, coins: 0, robot: null };
    if (belt === have) {
      acct.ninja = have + 1;
      out.newBelt = true;
      out.coins = addCoins(acct, NINJA_BELTS[belt].coins);
      if (NINJA_BELTS[belt].robot) { addRobot(acct, NINJA_BELTS[belt].robot); out.robot = NINJA_BELTS[belt].robot; }
    }
    return out;
  }

  // ---------- Fusionslabbet ----------
  // Smält ihop två robotar till en ny. Receptet hittar man genom att testa: en robot av den ena
  // typen och en av den andra (i vilken ordning som helst). Två gudomliga blir Evigheten. Man
  // måste ha minst två av varje robot man smälter (en blir alltid kvar).
  const FUSION_COST = 150;
  const FUSIONS = [
    { id: 'steam', a: 'eld', b: 'is', robot: 'angroboten', hint: 'Något hett och något iskallt ...' },
    { id: 'storm', a: 'vatten', b: 'elektrisk', robot: 'stormhajen', hint: 'Blöt + ström = ett mycket farligt hav.' },
    { id: 'moss', a: 'gräs', b: 'sten', robot: 'mossjatten', hint: 'Det som växer på stenar i skogen ...' },
    { id: 'ghostarmor', a: 'spöke', b: 'stål', robot: 'spokpansaret', hint: 'En rustning som ingen bär — eller?' },
    { id: 'rainbow', a: 'drake', b: 'fe', robot: 'regnbagsdraken', hint: 'En drake + lite fe-magi.' },
    { id: 'eternity', divine: true, robot: 'evigheten', hint: 'Två av de allra finaste robotarna.' },
  ];
  function fusionFor(da, db) {
    if (da.rarity === 'divine' && db.rarity === 'divine') return FUSIONS.find((f) => f.divine);
    return FUSIONS.find((f) => !f.divine && ((da.types.includes(f.a) && db.types.includes(f.b)) || (da.types.includes(f.b) && db.types.includes(f.a)))) || null;
  }
  function fuseRobots(acct, a, b) {
    const da = robotById[a];
    const db = robotById[b];
    if (!da || !db || a === b) return { error: 'Välj två olika robotar.' };
    if (da.monster || db.monster || da.rarity === 'custom' || db.rarity === 'custom') return { error: 'Den roboten går inte att smälta.' };
    if (count(acct, a) < 2 || count(acct, b) < 2) return { error: 'Du behöver minst två av varje robot — en blir alltid kvar hos dig.' };
    const f = fusionFor(da, db);
    if (!f) return { error: 'Pff ... ingenting händer. De här två går inte att smälta ihop. Testa en annan kombination!' };
    if (acct.coins < FUSION_COST) return { error: `Det kostar ${FUSION_COST} mynt.` };
    acct.coins -= FUSION_COST;
    removeRobot(acct, a);
    removeRobot(acct, b);
    addRobot(acct, f.robot);
    acct.fusions = acct.fusions || [];
    const isNew = !acct.fusions.includes(f.id);
    if (isNew) acct.fusions.push(f.id);
    return { robot: f.robot, recipe: f.id, isNew };
  }

  // ---------- Ligaveckan ----------
  // Varje vecka är en ligasäsong. När veckan är slut får man ett pris efter vilken division man
  // står i, och ligapoängen sjunker lite (så man kan åka ner en division om man inte spelar).
  const LEAGUE_WEEK_REWARDS = [
    { coins: 30, boxes: 0 }, { coins: 80, boxes: 1 }, { coins: 150, boxes: 1 }, { coins: 300, boxes: 2 }, { coins: 500, boxes: 3, gold: 1 },
  ];
  const LEAGUE_DECAY = 0.85;
  function rollLeagueWeek(acct, today) {
    const wk = weekKey(today);
    if (!acct.lw) { acct.lw = { week: wk, start: leagueIndex(acct.lp || 0), pending: null }; return; }
    if (acct.lw.week === wk) return;
    const div = leagueIndex(acct.lp || 0);
    const pending = { week: acct.lw.week, div, ...LEAGUE_WEEK_REWARDS[div] };
    acct.lp = Math.floor((acct.lp || 0) * LEAGUE_DECAY);
    acct.lw = { week: wk, start: leagueIndex(acct.lp), pending: acct.lw.pending || pending };
  }
  function leagueWeekView(acct, today) {
    const wk = weekKey(today);
    const lw = acct.lw;
    const div = leagueIndex(acct.lp || 0);
    if (!lw) return { week: wk, start: div, div, pending: null };
    if (lw.week !== wk) {
      const lp = Math.floor((acct.lp || 0) * LEAGUE_DECAY);
      return { week: wk, start: leagueIndex(lp), div: leagueIndex(lp), lp, pending: lw.pending || { week: lw.week, div, ...LEAGUE_WEEK_REWARDS[div] } };
    }
    return { week: wk, start: lw.start, div, pending: lw.pending };
  }
  function claimLeagueWeek(acct, today) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    rollLeagueWeek(acct, today);
    const p = acct.lw.pending;
    if (!p) return { error: 'Inget ligapris att hämta än — det kommer när veckan är slut.' };
    acct.lw.pending = null;
    addCoins(acct, p.coins);
    acct.boxes += p.boxes;
    if (p.gold) { acct.boxes += p.gold; acct.goldBoxes = (acct.goldBoxes || 0) + p.gold; }
    return { ...p, league: LEAGUES[p.div].name, emoji: LEAGUES[p.div].emoji };
  }

  // Klankriget på helgen (fredag–söndag, UTC): dubbla krigspoäng.
  const isWarWeekend = (now) => [5, 6, 0].includes(new Date(now).getUTCDay());

  // ---------- Robotens stjärnor ----------
  // Varje vinst med en robot räknas (acct.rw). Efter STAR_WINS vinster får roboten en stjärna
  // till: lite mer liv och hårdare slag per stjärna, och fem stjärnor gör den gyllene.
  const STAR_WINS = [5, 15, 30, 60, 100];
  const starsFor = (wins) => STAR_WINS.filter((w) => wins >= w).length;
  function addRobotWin(acct, id, result) {
    if (!robotById[id] || robotById[id].monster) return;
    acct.rw = acct.rw || {};
    const before = starsFor(acct.rw[id] || 0);
    acct.rw[id] = Math.min(100000, (acct.rw[id] || 0) + 1);
    const after = starsFor(acct.rw[id]);
    if (after > before) result.star = { id, stars: after };
  }

  // ---------- Mutationer ----------
  // Ibland när man vinner muterar roboten: den får en av MUTATIONS (en per robot — en ny
  // ersätter den gamla). Mutationen gäller i alla matcher med den roboten.
  const MUTATION_CHANCE = 0.06;
  const MUTATIONS = [
    { id: 'arms', icon: '💪', name: 'Jättearmar', desc: 'Slår 25 % hårdare.' },
    { id: 'rocket', icon: '🚀', name: 'Raketfötter', desc: 'Springer 15 % snabbare.' },
    { id: 'armor', icon: '🛡', name: 'Pansarhud', desc: '20 % mer liv.' },
    { id: 'core', icon: '🔥', name: 'Glödkärna', desc: 'Specialattacken gör 25 % mer skada.' },
    { id: 'giant', icon: '🦍', name: 'Jättekropp', desc: 'Större, 15 % mer liv och 10 % hårdare slag, men lite långsammare.' },
  ];
  const mutationById = Object.fromEntries(MUTATIONS.map((m) => [m.id, m]));
  function maybeMutate(acct, id, rng, result) {
    if (!robotById[id] || robotById[id].monster || id === 'bygge' || id === 'ungen') return;
    if (rng() >= MUTATION_CHANCE) return;
    acct.mut = acct.mut || {};
    const options = MUTATIONS.filter((m) => m.id !== acct.mut[id]);
    const m = options[Math.floor(rng() * options.length)];
    acct.mut[id] = m.id;
    result.mutation = { id, mut: m.id };
  }

  // ---------- AI-tränaren ----------
  // Hur ens robot slåss när den slåss själv (titta-läget, och när en kompis raidar en).
  // Fyra reglage 0–100.
  const AI_STYLE_KEYS = ['attack', 'defend', 'special', 'range'];
  const AI_STYLE_DEFAULT = { attack: 50, defend: 50, special: 50, range: 50 };
  function setAiStyle(acct, style) {
    if (!style || typeof style !== 'object') return { error: 'Inga inställningar.' };
    const s = {};
    for (const k of AI_STYLE_KEYS) {
      const v = Math.round(Number(style[k]));
      if (!(v >= 0 && v <= 100)) return { error: 'Fel värde.' };
      s[k] = v;
    }
    acct.aiStyle = s;
    return { aiStyle: s };
  }

  // ---------- Söndagsfinalen ----------
  // På söndagar (UTC) får alla som nått Guld i ligan spela en final i tre omgångar mot ligans
  // bästa robotar. En gång per vecka. Vinnaren får en pokal i sitt hem.
  const FINAL_ROUNDS = ['Kvartsfinal', 'Semifinal', 'Final'];
  const FINAL_MIN_LEAGUE = 2;
  const FINAL_COINS = [60, 120];
  const FINAL_WIN_COINS = 600;
  const isFinalDay = (now) => new Date(now).getUTCDay() === 0;
  function finalField(rng) {
    const strong = ROBOTS.filter((r) => !r.monster && !isLimited(r) && (r.rarity === 'legendary' || r.rarity === 'epic'));
    const divine = ROBOTS.filter((r) => !r.monster && !isLimited(r) && r.rarity === 'divine');
    const pick = (list) => list[Math.floor(rng() * list.length)].id;
    return [pick(strong), pick(strong), pick(divine.length ? divine : strong)];
  }
  function finalState(acct, now) {
    const week = weekOf(now);
    return acct.final && acct.final.week === week ? acct.final : null;
  }
  function finalResult(acct, match, won, result) {
    const f = acct.final;
    if (!f || f.week !== match.finalWeek || f.round + 1 !== match.final || f.out || f.won) return;
    result.final = match.final;
    if (!won) { f.out = true; result.finalOut = match.final; return; }
    f.round += 1;
    if (f.round < FINAL_ROUNDS.length) { result.coins += addCoins(acct, FINAL_COINS[f.round - 1]); return; }
    f.won = true;
    acct.finalTrophies = (acct.finalTrophies || 0) + 1;
    acct.boxes += 2;
    acct.goldBoxes = (acct.goldBoxes || 0) + 1;
    result.coins += addCoins(acct, FINAL_WIN_COINS);
    result.finalWon = true;
  }

  // ---------- Världsbossen kommer till staden ----------
  // Varje timme mellan :30 och :45 (UTC) går veckans världsboss in i Robotstaden. Då gör man
  // dubbel skada på den.
  function bossInvasionAt(now) {
    const hour = Math.floor(now / 3600000);
    const into = now - hour * 3600000;
    const start = 30 * 60000;
    const end = 45 * 60000;
    return { open: into >= start && into < end, endsInMs: end - into, startsInMs: into < start ? start - into : 3600000 - into + start, id: hour };
  }

  // ---------- Vapenkammaren: typvapen ----------
  // Ett vapen per typ. Vapenmätaren laddas när man slåss; när den är full trycker man R för
  // vapnets superslag (en gång per match). Man väljer ett vapen åt gången.
  const TYPE_WEAPON_PRICE = 500;
  const TYPE_WEAPONS = [
    { id: 'eldhammare', icon: '🔨', name: 'Eldhammaren', type: 'eld', desc: 'Ett jätteslag som sätter eld på motståndaren.' },
    { id: 'isbage', icon: '🏹', name: 'Isbågen', type: 'is', desc: 'Tre ispilar som fryser fast motståndaren.' },
    { id: 'blixtsvard', icon: '⚡', name: 'Blixtsvärdet', type: 'elektrisk', desc: 'Rusar fram med ett blixthugg som bedövar.' },
    { id: 'giftspjut', icon: '🔱', name: 'Giftspjutet', type: 'gift', desc: 'Ett stick som förgiftar länge.' },
    { id: 'stenklubba', icon: '🪨', name: 'Stenklubban', type: 'sten', desc: 'Slår motståndaren tvärs över banan.' },
    { id: 'skuggdolk', icon: '🗡', name: 'Skuggdolken', type: 'mörk', desc: 'Dyker upp bakom motståndaren, hugger och stjäl liv.' },
    { id: 'vattenstav', icon: '🌊', name: 'Vattenstaven', type: 'vatten', desc: 'En våg som sköljer bort motståndaren och läker dig.' },
    { id: 'lovsabel', icon: '🍃', name: 'Lövsabeln', type: 'gräs', desc: 'Ett virvlande hugg med vassa löv.' },
  ];
  const typeWeaponById = Object.fromEntries(TYPE_WEAPONS.map((w) => [w.id, w]));
  function buyTypeWeapon(acct, id) {
    const w = typeWeaponById[id];
    if (!w) return { error: 'Det vapnet finns inte.' };
    acct.tw = acct.tw || [];
    if (acct.tw.includes(id)) return { error: 'Du har redan det vapnet.' };
    if (acct.coins < TYPE_WEAPON_PRICE) return { error: `Det kostar ${TYPE_WEAPON_PRICE} mynt.` };
    acct.coins -= TYPE_WEAPON_PRICE;
    acct.tw.push(id);
    acct.twOn = id;
    return { weapon: id };
  }
  function equipTypeWeapon(acct, id) {
    if (id && !(acct.tw || []).includes(id)) return { error: 'Du har inte det vapnet.' };
    acct.twOn = id || null;
    return { weapon: acct.twOn };
  }

  // ---------- Klanbossen ----------
  // En jätteboss per vecka som bara ens egen klan slåss mot (livet räknas per klan på servern,
  // se api/match). När klanen fällt den hämtar varje medlem som hjälpt till priset en gång.
  const CLANBOSS_HP = 10000;
  const CLANBOSS_COINS = 300;
  function clanBossOf(week) {
    const pool = ROBOTS.filter((r) => r.rarity === 'legendary' && !r.monster && !r.boss && !r.secret && !isLimited(r));
    return pool[hashName(`klanboss-${week}`) % pool.length].id;
  }
  function claimClanBoss(acct, week, rng) {
    if (acct.cbClaimed === week) return { error: 'Du har redan hämtat klanbossens pris den här veckan.' };
    acct.cbClaimed = week;
    acct.boxes += 1;
    const robot = rng() < 0.08 ? 'klanfursten' : 'klanvakten';
    addRobot(acct, robot);
    return { coins: addCoins(acct, CLANBOSS_COINS), robot, box: true };
  }

  // ---------- Pokalhyllan ----------
  // Det som står på ens pokalhylla (visas för en själv och för kompisar som hälsar på).
  function shelfOf(a) {
    const stars = Object.entries(a.rw || {}).filter(([id]) => robotById[id]).map(([id, w]) => ({ id, stars: starsFor(w), wins: w }))
      .sort((x, y) => y.wins - x.wins).slice(0, 5);
    return {
      finals: a.finalTrophies || 0,
      trophies: (a.stats && a.stats.trophies) || 0,
      level: a.level || 1,
      lp: a.lp || 0,
      medals: (a.medals || []).filter((m) => MEDALS.some((x) => x.id === m)),
      stars,
      robots: ((a.home && a.home.show) || []).filter((id) => id && robotById[id]),
      tower: a.tower || 1,
    };
  }

  // ---------- Kaosmatchen ----------
  const CHAOS_COINS = 25;

  // ---------- Robotbarnkammaren ----------
  // Två av ens robotar får en robotunge (inv.ungen): huvud och ögon från den ena föräldern,
  // kroppen i en blandning av båda färgerna, en typ från var och en, och en av föräldrarnas
  // attacker. Den växer när man vinner med den (acct.baby.xp). En unge åt gången.
  const BABY_COST = 300;
  const BABY_STAGES = [
    { xp: 0, name: 'Bebis', mul: 0.8, scale: 0.65 },
    { xp: 10, name: 'Liten', mul: 0.92, scale: 0.8 },
    { xp: 30, name: 'Stor', mul: 1.04, scale: 0.95 },
    { xp: 60, name: 'Vuxen', mul: 1.15, scale: 1.08 },
  ];
  const babyStage = (xp) => BABY_STAGES.reduce((s, st, i) => (xp >= st.xp ? i : s), 0);
  const BABY_BASE = {
    id: 'ungen', name: 'Robotungen', rarity: 'custom', types: ['normal'],
    color: '#c8d0e8', accent: '#ff9ad8', eye: '#3ee8ff', head: 'round', extra: 'none',
    scale: 0.7, hp: 90, speed: 240, punch: 7,
    special: { type: 'projectile', name: 'Ungskott', dmg: 16, desc: 'Ett litet men snabbt skott.' },
  };
  robotById.ungen = BABY_BASE;
  const babyParent = (id) => typeof id === 'string' && ROBOTS.some((r) => r.id === id && !r.monster && !r.boss);
  function mixColor(a, b) {
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return a;
    const [x, y] = [p(a), p(b)];
    return `#${x.map((v, i) => Math.round((v + y[i]) / 2).toString(16).padStart(2, '0')).join('')}`;
  }
  function babyDef(baby) {
    if (!baby || !babyParent(baby.a) || !babyParent(baby.b)) return BABY_BASE;
    const A = robotById[baby.a];
    const B = robotById[baby.b];
    const st = BABY_STAGES[babyStage(baby.xp || 0)];
    const types = [...new Set([A.types[0], B.types[0]])];
    const src = baby.sp === 'b' ? B : A;
    return {
      ...BABY_BASE, name: `${baby.name || 'Robotungen'} (${st.name})`,
      head: A.head, eye: A.eye, extra: B.extra, color: mixColor(A.color, B.color), accent: B.accent, types,
      scale: ((A.scale + B.scale) / 2) * st.scale,
      hp: Math.round(((A.hp + B.hp) / 2) * st.mul), speed: Math.round((A.speed + B.speed) / 2), punch: ((A.punch + B.punch) / 2) * st.mul,
      special: { ...src.special, dmg: Math.round(src.special.dmg * st.mul) },
      passive: (baby.sp === 'b' ? A : B).passive || undefined,
    };
  }
  function makeBaby(acct, a, b, name, sp) {
    if (!babyParent(a) || !babyParent(b) || a === b) return { error: 'Välj två olika robotar som föräldrar.' };
    if (count(acct, a) < 1 || count(acct, b) < 1) return { error: 'Du måste äga båda föräldrarna.' };
    if (acct.coins < BABY_COST) return { error: `Det kostar ${BABY_COST} mynt.` };
    acct.coins -= BABY_COST;
    acct.baby = { a, b, name: cleanName(name) || 'Robotungen', sp: sp === 'b' ? 'b' : 'a', xp: 0 };
    acct.inv.ungen = 1;
    return { baby: acct.baby };
  }

  // ---------- Nyårsstriden ----------
  // Pågår 28 december – 6 januari (UTC). Runt tolvslaget på nyårsnatten (svensk tid 22–03) kan
  // man vinna den gudomliga Tolvslaget.
  const NEWYEAR_COINS = 80;
  function isNewYear(now) {
    const d = new Date(now);
    return (d.getUTCMonth() === 11 && d.getUTCDate() >= 28) || (d.getUTCMonth() === 0 && d.getUTCDate() <= 6);
  }
  function isMidnightNY(now) {
    const d = new Date(now);
    return (d.getUTCMonth() === 11 && d.getUTCDate() === 31 && d.getUTCHours() >= 21) || (d.getUTCMonth() === 0 && d.getUTCDate() === 1 && d.getUTCHours() < 2);
  }
  function newYearPrize(midnight, rng) {
    if (midnight && rng() < 0.25) return 'tolvslaget';
    const r = rng();
    if (r < 0.18) return 'raketkungen';
    if (r < 0.4) return 'konfettibot';
    if (r < 0.7) return 'smallaren';
    return null;
  }

  // ---------- Bossjakten ----------
  // Fem bossar i rad, och livet följer med från match till match (ingen läkning). Veckans fyra
  // första bossar slumpas fram ur bossrushens bossar; den femte är den hemliga Skuggjägaren.
  const CHAIN_LEN = 5;
  const CHAIN_COINS = [80, 150, 250, 400, 800];
  const CHAIN_BOXES = 3;
  function chainBosses(week) {
    const pool = [...BOSSRUSH];
    let h = hashName(`bossjakt-${week}`);
    const out = [];
    for (let i = 0; i < CHAIN_LEN - 1; i++) { out.push(pool.splice(h % pool.length, 1)[0]); h = Math.floor(h / 7) + 13; }
    return [...out, 'jaktkungen'];
  }
  function chainState(acct, week) {
    if (!acct.chain || acct.chain.week !== week) acct.chain = { week, at: 0, hp: 1, best: 0, done: false };
    return acct.chain;
  }

  // ---------- Superformen ----------
  // En robot med fem stjärnor kan låsa upp sin superform: större, starkare och en superattack.
  const SUPERFORM_COST = 1500;
  function unlockSuperform(acct, id) {
    const r = robotById[id];
    if (!r || r.monster || count(acct, id) < 1) return { error: 'Du äger inte den roboten.' };
    if (starsFor((acct.rw || {})[id]) < 5) return { error: `${r.name} behöver fem stjärnor (${STAR_WINS[4]} vinster) först.` };
    acct.sf = acct.sf || [];
    if (acct.sf.includes(id)) return { error: `${r.name} har redan sin superform.` };
    if (acct.coins < SUPERFORM_COST) return { error: `Det kostar ${SUPERFORM_COST} mynt.` };
    acct.coins -= SUPERFORM_COST;
    acct.sf.push(id);
    return { robot: id };
  }

  // ---------- Arenakriget ----------
  // Varje vanlig bana ägs av den klan som vunnit flest matcher där den här veckan (räknas i
  // api/match). Vinner man på en bana som ens egen klan äger får man bonusmynt.
  const ARENA_OWNER_COINS = 5;
  const warArena = (id) => typeof id === 'string' && !!arenaById[id] && !arenaById[id].monster;

  // ---------- Månadens boss ----------
  // En ny jätteboss varje månad, med sin egen bana. Slår man den kan den följa med hem, och
  // mycket sällan kommer det gudomliga Årshjulet.
  const MONTH_ARENAS = ['glaciaren', 'candy', 'storm', 'maze', 'jungle', 'volcano', 'platforms', 'stormtoppen', 'ruins', 'fortress', 'scrapyard', 'ice'];
  const MONTH_COINS = 70;
  const MONTH_BOSS_CHANCE = 0.12;
  const MONTH_DIVINE_CHANCE = 0.02;
  const MONTH_NAMES = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  function monthBossOf(now) {
    const m = new Date(now).getUTCMonth() + 1;
    const boss = ROBOTS.find((r) => r.monthBoss === m);
    return { month: m, key: new Date(now).toISOString().slice(0, 7), boss: boss.id, arena: MONTH_ARENAS[m - 1], name: MONTH_NAMES[m - 1] };
  }

  // ---------- Robotlotteriet ----------
  // Efter en vinst snurrar hjulet (högst LOTTO_PER_DAY gånger om dagen).
  const LOTTO_PER_DAY = 10;
  const LOTTO = [
    { id: 'coins20', icon: '🪙', name: '20 mynt', weight: 38 },
    { id: 'coins60', icon: '💰', name: '60 mynt', weight: 16 },
    { id: 'box', icon: '📦', name: 'En låda', weight: 10 },
    { id: 'fart', icon: '⚡', name: 'Fart i nästa match', weight: 12 },
    { id: 'kraft', icon: '💥', name: 'Dubbel skada i nästa match', weight: 12 },
    { id: 'skold', icon: '🛡', name: 'Sköld i nästa match', weight: 11.7 },
    { id: 'divine', icon: '🌟', name: 'En GUDOMLIG robot!', weight: 0.3 },
  ];
  function spinLotto(acct, today, rng) {
    if (!acct.lotto || acct.lotto.day !== today) acct.lotto = { day: today, n: 0 };
    if (acct.lotto.n >= LOTTO_PER_DAY) return null;
    acct.lotto.n += 1;
    const total = LOTTO.reduce((s, x) => s + x.weight, 0);
    let r = rng() * total;
    let prize = LOTTO[0];
    for (const x of LOTTO) { if (r < x.weight) { prize = x; break; } r -= x.weight; }
    const out = { id: prize.id, left: LOTTO_PER_DAY - acct.lotto.n };
    if (prize.id === 'coins20') addCoins(acct, 20);
    if (prize.id === 'coins60') addCoins(acct, 60);
    if (prize.id === 'box') acct.boxes += 1;
    if (['fart', 'kraft', 'skold'].includes(prize.id)) acct.nextPower = prize.id;
    if (prize.id === 'divine') {
      const pool = ROBOTS.filter((x) => x.rarity === 'divine' && !x.monster && !x.boss && !x.secret && !isLimited(x));
      out.robot = pool[Math.floor(rng() * pool.length)].id;
      addRobot(acct, out.robot);
    }
    return out;
  }

  // ---------- Kungen av kullen ----------
  // Stå i mitten så länge som möjligt medan fler och fler robotar försöker knuffa bort en.
  const HILL_TIME = 90;      // sekunder
  const HILL_WIN = 30;       // så många sekunder på kullen = vinst
  const HILL_COINS = 2;      // per sekund på kullen
  const HILL_BOX_AT = 60;

  // ---------- Golvet rasar ----------
  const FLOOR_COINS = 20;          // extra mynt för en vinst i en specialmatch
  const SPECIAL_MATCHES = ['floor', 'tornado', 'freeze', 'crystal', 'flood', 'ghost', 'vote', 'zombie', 'mirror', 'dice', 'balls', 'castle', 'daynight', 'scrap', 'prank'];
  // Mästarnas turnering: fem specialmatcher i rad mot allt starkare motståndare. En förlust = börja om.
  const MASTERS_MODES = ['tornado', 'freeze', 'balls', 'castle', 'zombie'];
  const MASTERS_COINS = 400;
  const MASTERS_BOXES = 2;

  // ---------- Bossens hämnd ----------
  // När man besegrat en boss kommer den tillbaka en stund senare, arg och med en ny attack, och
  // väntar på en i staden (i ett dygn).
  const REVENGE_DELAY_MS = 10 * 60 * 1000;
  const REVENGE_TTL_MS = 24 * 3600 * 1000;
  const REVENGE_COINS = 150;
  const isBossDef = (d) => !!(d && (d.boss || d.rarity === 'boss') && !d.titanMonster && !d.chainBoss);
  function revengeOf(acct, now) {
    const r = acct.revenge;
    if (!r || !robotById[r.id]) return null;
    if (now > r.at + REVENGE_TTL_MS) { acct.revenge = null; return null; }
    return { id: r.id, at: r.at, ready: now >= r.at };
  }

  // ---------- Vattenlandet ----------
  // Vattenrutschkanan: styr nedför kanan, ta bubblor och undvik ringarna. Poängen ger mynt (högst
  // WATER_MAX_COINS) första åket varje dag.
  const WATER_MAX_COINS = 60;
  function finishWaterSlide(acct, today, score) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    const s = Math.max(0, Math.min(500, Math.floor(Number(score)) || 0));
    const best = s > (acct.waterBest || 0);
    if (best) acct.waterBest = s;
    let coins = 0;
    if (acct.waterDay !== today) { acct.waterDay = today; coins = addCoins(acct, Math.min(WATER_MAX_COINS, Math.round(s / 3))); }
    return { score: s, best, coins };
  }

  // ---------- Rymdinvasionen ----------
  // Varje timme mellan :20 och :35 (svensk tid spelar ingen roll, minuterna är samma) landar
  // UFO:n i Robotstaden. Varje UFO kan man besegra en gång per invasion (UFO_COINS mynt). Alla
  // spelare hjälps åt: när staden tillsammans har besegrat INVASION_GOAL UFO:n kan alla som var
  // med hämta en låda (räknas på servern, se api/match och api/world).
  const INVASION_FROM = 20;
  const INVASION_TO = 35;
  const INVASION_GOAL = 25;
  const UFO_COINS = 30;
  const UFO_SPOTS = [450, 1150, 1850, 2550, 3250, 3900];
  function invasionAt(now) {
    const d = new Date(now);
    const m = d.getUTCMinutes();
    const slot = Math.floor(now / 3600000);
    const active = m >= INVASION_FROM && m < INVASION_TO;
    const startsIn = active ? 0 : ((m < INVASION_FROM ? INVASION_FROM - m : 60 - m + INVASION_FROM) * 60 - d.getUTCSeconds()) * 1000;
    const endsIn = active ? ((INVASION_TO - m) * 60 - d.getUTCSeconds()) * 1000 : 0;
    // Vilka UFO:n (av UFO_SPOTS) landar och var i djupled: samma för alla under en invasion.
    const h = hashName(`ufo-${slot}`) >>> 0;
    const ufos = UFO_SPOTS.map((x, i) => ({ i, x: x + ((h >> i) % 7) * 20, z: (h >> (i + 3)) % 2 ? -150 : 150 }));
    return { slot, active, startsIn, endsIn, ufos };
  }
  function ufoHits(acct, slot) { return acct.ufo && acct.ufo.slot === slot ? acct.ufo.hits : []; }
  function claimInvasion(acct, slot, total) {
    if (!acct.ufo || acct.ufo.slot !== slot || !acct.ufo.hits.length) return { error: 'Du måste besegra minst ett UFO under invasionen först.' };
    if (total < INVASION_GOAL) return { error: `Staden har jagat bort ${total} av ${INVASION_GOAL} UFO:n. Hjälp till!` };
    if (acct.ufo.claimed) return { error: 'Du har redan hämtat lådan för den här invasionen.' };
    acct.ufo.claimed = true;
    acct.boxes += 1;
    return { boxes: 1 };
  }

  // ---------- Helgmästerskapet ----------
  // Varje lördag och söndag (UTC): CHAMP_MATCHES matcher mot allt svårare motståndare. Vinst ger
  // 3 poäng (+1 utan att bli träffad). Alla spelares poäng hamnar i en topplista; den som vinner
  // helgen står som guldstaty på Torget hela nästa vecka (se api/world champion).
  const CHAMP_MATCHES = 12;
  const CHAMP_COINS = 25;
  function champWeekend(now) {
    const d = new Date(now);
    const day = d.getUTCDay(); // 6 = lördag, 0 = söndag
    const sat = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (day === 0 ? 1 : (day + 1) % 7)));
    const key = sat.toISOString().slice(0, 10);
    const prev = new Date(sat.getTime() - 7 * 86400000).toISOString().slice(0, 10);
    return { key, prev, active: day === 6 || day === 0, nextIn: day === 6 || day === 0 ? 0 : (6 - day) * 86400000 - (now % 86400000) };
  }
  const champState = (acct, key) => (acct.champ && acct.champ.key === key ? acct.champ : { key, played: 0, points: 0, wins: 0 });
  function champOpponent(key, n) {
    const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !isLimited(r) && !r.mimic && r.id !== 'wildcard' && RARITY[r.rarity].weight > 0)
      .filter((r) => (n < 4 ? r.rarity !== 'divine' : n < 8 ? r.rarity === 'epic' || r.rarity === 'legendary' : r.rarity === 'legendary' || r.rarity === 'divine'));
    return pool[(hashName(`champ-${key}-${n}`) >>> 0) % pool.length].id;
  }
  function champResult(acct, match, won, perfect, result) {
    const st = champState(acct, match.champ.key);
    st.played += 1;
    let pts = 0;
    if (won) { st.wins += 1; pts = 3 + (perfect ? 1 : 0); result.coins += addCoins(acct, CHAMP_COINS); }
    st.points += pts;
    acct.champ = st;
    result.champ = { points: st.points, gained: pts, played: st.played };
  }

  // ---------- Robotens berättelse (Del 2) ----------
  // Ett äventyr i kapitel med prat (lines) och ett val i varje kapitel. Valet bestämmer vem man
  // slåss mot (opp, tier = hur svår) och vad man får (coins, boxes). Kapitel med boss: true har
  // en boss med två faser. acct.saga = nästa kapitel (1..), acct.sagaPath = valda alternativ.
  const SAGA = [
    { title: 'Signalen från himlen', lines: [
      ['🧓', 'Professor Kugge', 'Har du sett?! En konstig signal blinkar från himlen varje natt. Bip-bip-BOOOP!'],
      ['🤖', 'Pip', 'Jag tror den kommer från det gamla observatoriet på berget.'],
      ['🧓', 'Professor Kugge', 'Men vägen dit vaktas av robotar som inte gillar besökare ...'],
    ], q: 'Hur tar du dig till observatoriet?', opts: [
      { label: '🏃 Smyg genom skogen', opp: 'kvist', tier: 3, coins: 60, after: 'Kvist hoppar fram bakom ett träd — men du är snabbare! Du kommer fram till observatoriet.' },
      { label: '🛣 Gå raka vägen', opp: 'titan', tier: 5, coins: 90, after: 'Titan står mitt på vägen. Efter en tuff strid kliver den åt sidan och bugar.' },
    ] },
    { title: 'Observatoriet', lines: [
      ['🤖', 'Pip', 'Titta! Teleskopet pekar mot ... Vulkanön?'],
      ['🦹', 'Doktor Glitch', 'HA HA HA! Ni är för sena! Jag har redan tagit Stjärnkristallen!'],
      ['🧓', 'Professor Kugge', 'Doktor Glitch! Med kristallen kan han styra alla robotar i staden!'],
    ], q: 'Doktor Glitch flyr i en raket. Vad gör du?', opts: [
      { label: '🚀 Jaga honom', opp: 'blitz', tier: 7, coins: 80, after: 'Du jagar ikapp hans vakt Blitz — men Doktor Glitch kommer undan.' },
      { label: '🔍 Leta efter ledtrådar', opp: 'spegla', tier: 6, coins: 60, boxes: 1, after: 'Bakom en spegel hittar du en karta — och en låda! Men spegelroboten Spegla vaktar den.' },
    ] },
    { title: 'Hamnen i natten', lines: [
      ['🏴‍☠️', 'Kapten Rost', 'Vill du till Vulkanön? Då behöver du min båt. Men inget är gratis, landkrabba!'],
      ['🤖', 'Pip', 'Vi har inga pengar ...'],
      ['🏴‍☠️', 'Kapten Rost', 'Då får du slåss mot min förste styrman. Vinner du får du låna båten!'],
    ], q: 'Vilken av styrmännen väljer du?', opts: [
      { label: '⚓ Ankra (stark och långsam)', opp: 'ankra', tier: 9, coins: 100, after: 'Ankra sjunker ner på däcket. Kapten Rost skrattar: "Båten är din!"' },
      { label: '🦈 Koral (snabb och listig)', opp: 'koral', tier: 9, coins: 100, after: 'Koral plaskar i vattnet. "Ombord med dig!" ropar Kapten Rost.' },
    ] },
    { title: 'Glitchs vakt', boss: true, lines: [
      ['🌋', '', 'Båten lägger till vid Vulkanön. Marken är varm och det luktar svavel.'],
      ['🦹', 'Doktor Glitch', 'Min superrobot Colossus väntar på dig. Han har fått en bit av Stjärnkristallen!'],
      ['🤖', 'Pip', 'Den är ENORM! Var försiktig!'],
    ], q: 'Hur möter du Colossus?', opts: [
      { label: '⚔ Rakt på!', opp: 'colossus', tier: 14, coins: 180, boxes: 1, after: 'Colossus faller med ett brak. En bit av kristallen rullar ut — den lyser blått!' },
    ] },
    { title: 'Lavagrottan', lines: [
      ['🧓', 'Professor Kugge', '(i radion) Kristallbiten visar vägen! Följ ljuset in i grottan.'],
      ['🤖', 'Pip', 'Det är två gångar. Den ena är full av lava och den andra av is ...'],
    ], q: 'Vilken gång tar du?', opts: [
      { label: '🔥 Lavagången', opp: 'magma', tier: 16, coins: 140, after: 'Magma blir till sten. Du hittar en hemlig dörr i berget!' },
      { label: '❄ Isgången', opp: 'frost', tier: 15, coins: 120, boxes: 1, after: 'Frost smälter bort, och i isen hittar du en frusen låda.' },
    ] },
    { title: 'Robotfabriken', lines: [
      ['🦹', 'Doktor Glitch', 'Välkommen till min fabrik! Här bygger jag en armé av robotar som lyder MIG.'],
      ['🤖', 'Pip', 'Vi måste stänga av maskinerna!'],
    ], q: 'Vad stänger du av först?', opts: [
      { label: '⚡ Strömmen', opp: 'volt', tier: 18, coins: 150, after: 'Volt gnistrar och slocknar. Fabriken blir mörk — och alla nya robotar stannar!' },
      { label: '🔧 Löpande bandet', opp: 'warden', tier: 19, coins: 170, after: 'Väktaren Warden faller och löpande bandet stannar med ett gnissel.' },
    ] },
    { title: 'Tornets topp', lines: [
      ['🧓', 'Professor Kugge', 'Doktor Glitch gömmer sig högst upp i tornet. Där har han resten av kristallen!'],
      ['🤖', 'Pip', 'Hissen eller trapporna?'],
    ], q: 'Hur kommer du upp?', opts: [
      { label: '🛗 Hissen (snabbt, men en vakt väntar)', opp: 'nemesis', tier: 22, coins: 180, after: 'Hissdörrarna öppnas. Nemesis väntar — men du är starkare nu!' },
      { label: '🪜 Trapporna (långt, men mynt på vägen)', opp: 'aurora', tier: 21, coins: 220, after: 'Du springer uppför 1000 trappsteg och plockar mynt på vägen. Aurora vaktar översta steget.' },
    ] },
    { title: 'Doktor Glitch', boss: true, lines: [
      ['🦹', 'Doktor Glitch', 'Du har förstört ALLT! Nu ska du få möta min mästerverk — med Stjärnkristallens kraft!'],
      ['🤖', 'Pip', 'Du klarar det! Hela Robotstaden tror på dig!'],
    ], q: 'Sista striden!', opts: [
      { label: '🌟 För Robotstaden!', opp: 'behemoth', tier: 30, coins: 400, boxes: 3, after: 'Doktor Glitchs robot rasar ihop och Stjärnkristallen lyser klart igen. Doktor Glitch flyr i en liten raket — "Vi ses igen!" Hela Robotstaden firar dig med fyrverkerier! 🎆' },
    ] },
  ];
  const SAGA_TOP = SAGA.length;
  function sagaRestart(acct) {
    if ((acct.saga || 1) <= SAGA_TOP) return { error: 'Klara äventyret först.' };
    acct.saga = 1;
    acct.sagaPath = '';
    return { saga: 1 };
  }

  // ---------- Världarna man reser till (Världsporten) ----------
  // Varje värld har sina monster (monster-flaggan), en boss och egna robotar (robot-flaggan) som
  // monstren ibland ger (chance), bossen oftare (bossChance, bara legendariska och gudomliga).
  const WORLD_PRIZES = [
    { monster: 'volcanoMonster', boss: 'volcanoBoss', robot: 'volcano', chance: 0.12, bossChance: 0.4, stat: 'volcanoBoss' },
    { monster: 'hauntedMonster', boss: 'hauntedBoss', robot: 'haunted', chance: 0.12, bossChance: 0.4, stat: 'hauntedBoss' },
    { monster: 'pirateMonster', boss: 'pirateBoss', robot: 'pirate', chance: 0.15, bossChance: 0.45, stat: 'pirateBoss' },
    { monster: 'jungleMonster', boss: 'jungleBoss', robot: 'jungle', chance: 0.12, bossChance: 0.4, stat: 'jungleBoss' },
    { monster: 'pastMonster', boss: 'pastBoss', robot: 'past', chance: 0.12, bossChance: 0.4, stat: 'pastBoss' },
    { monster: 'futureMonster', boss: 'futureBoss', robot: 'future', chance: 0.12, bossChance: 0.4, stat: 'futureBoss' },
    { monster: 'titanMonster', boss: 'titanBoss', robot: 'titan', chance: 0, bossChance: 0.35, stat: 'titanBoss' },
  ];
  function pickWorldRobot(flag, rng, boss) {
    const list = ROBOTS.filter((r) => r[flag] && (!boss || r.rarity === 'legendary' || r.rarity === 'divine'));
    const w = list.map((r) => (r.rarity === 'divine' ? 1 : r.rarity === 'legendary' ? 2 : r.rarity === 'epic' ? 3 : 5));
    let x = rng() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < list.length; i++) { x -= w[i]; if (x < 0) return list[i].id; }
    return list[list.length - 1].id;
  }

  // ---------- Drakäggen ----------
  // Varje dag ligger EGGS_PER_DAY ägg gömda i staden (på några av EGG_SPOTS). Tre ägg i
  // Kläckeriet blir efter HATCH_MS en drakrobot (egg: true).
  const EGG_SPOTS = [
    [120, 205], [520, -205], [760, 205], [1080, -205], [1380, 205], [1680, -205],
    [2010, 205], [2340, -205], [2640, 205], [3080, -205], [3520, 205], [3790, -205],
  ];
  const EGGS_PER_DAY = 3;
  const EGGS_TO_HATCH = 3;
  const HATCH_MS = 15 * 60 * 1000;
  function eggsFor(today) {
    const h = hashName(`egg-${today}`) >>> 0;
    const out = [];
    for (let k = 0; out.length < EGGS_PER_DAY && k < 40; k++) {
      const i = ((h >>> (k % 24)) + k * 7) % EGG_SPOTS.length;
      if (!out.includes(i)) out.push(i);
    }
    return out;
  }
  function findEgg(acct, today, i) {
    if (!isDay(today) || !eggsFor(today).includes(i)) return { error: 'Här finns inget ägg.' };
    if (acct.eggDay !== today) { acct.eggDay = today; acct.eggFound = []; }
    if (acct.eggFound.includes(i)) return { error: 'Det ägget har du redan tagit.' };
    acct.eggFound.push(i);
    acct.eggs = (acct.eggs || 0) + 1;
    return { eggs: acct.eggs };
  }
  function startHatch(acct, now) {
    if (acct.hatch) return { error: 'Kläckmaskinen är redan igång!' };
    if ((acct.eggs || 0) < EGGS_TO_HATCH) return { error: `Du behöver ${EGGS_TO_HATCH} ägg — du har ${acct.eggs || 0}. Leta i staden!` };
    acct.eggs -= EGGS_TO_HATCH;
    acct.hatch = { at: now };
    return { ready: now + HATCH_MS };
  }
  function claimHatch(acct, now, rng) {
    if (!acct.hatch) return { error: 'Inget ägg ligger i kläckmaskinen.' };
    if (now < acct.hatch.at + HATCH_MS) return { error: `Ägget kläcks om ${Math.ceil((acct.hatch.at + HATCH_MS - now) / 60000)} min.` };
    acct.hatch = null;
    const roll = rng();
    const id = roll < 0.12 ? 'rubindraken' : roll < 0.42 ? 'safirdraken' : 'smaragddraken';
    addRobot(acct, id);
    ensureStats(acct);
    acct.stats.hatched += 1;
    return { robot: id };
  }

  // ---------- Dagliga minispel med poäng (cirkusen) ----------
  // Första gången varje dag ger poängen mynt (högst max); bästa poängen sparas.
  const SCORE_GAMES = {
    circus: { max: 70, div: 8, cap: 6000 },
    football: { max: 60, div: 5, cap: 800 }, // 50 per mål, 100 för vinst
    police: { max: 60, div: 6, cap: 3000 }, // 60 per fångad tjuv
    thief: { max: 60, div: 5, cap: 3000 }, // 30 per myntsäck
    space: { max: 70, div: 25, cap: 20000 },
    dragon: { max: 70, div: 7, cap: 6000 },
    archery: { max: 60, div: 6, cap: 600 }, // tio pilar, högst 50 per pil + vindbonus
    hide: { max: 60, div: 10, cap: 1500 },
    ski: { max: 70, div: 12, cap: 3000 }, // 100 per hittad robot + tidsbonus om man hittar alla
  };
  function finishScoreGame(acct, today, id, score) {
    const g = SCORE_GAMES[id];
    if (!g || !isDay(today)) return { error: 'Okänt spel.' };
    const s = Math.max(0, Math.min(g.cap, Math.floor(Number(score)) || 0));
    acct.games = acct.games || {};
    const st = acct.games[id] || { day: null, best: 0 };
    const best = s > st.best;
    if (best) st.best = s;
    let coins = 0;
    if (st.day !== today) { st.day = today; coins = addCoins(acct, Math.min(g.max, Math.round(s / g.div))); }
    acct.games[id] = st;
    return { score: s, best, coins };
  }

  // ---------- Robotlabbet: trolldrycker ----------
  // Man brygger drycker för mynt. En vald dryck (acct.potionOn) dricks automatiskt i början av
  // nästa match (match.potion) och ger roboten en superkraft hela matchen.
  const POTIONS = [
    { id: 'jatte', icon: '🟢', name: 'Jättedrycken', price: 60, desc: 'Roboten blir jättestor och får 30 % mer liv.' },
    { id: 'blixt', icon: '🟡', name: 'Blixtdrycken', price: 50, desc: 'Roboten blir 40 % snabbare.' },
    { id: 'kraft', icon: '🔴', name: 'Kraftdrycken', price: 70, desc: 'Vanliga slag gör 50 % mer skada.' },
    { id: 'osynlig', icon: '🟣', name: 'Spökdrycken', price: 80, desc: 'Roboten blir nästan osynlig — 40 % av alla träffar missar.' },
  ];
  const potionById = Object.fromEntries(POTIONS.map((p) => [p.id, p]));
  function brewPotion(acct, id) {
    const p = potionById[id];
    if (!p) return { error: 'Den drycken finns inte.' };
    if ((acct.coins || 0) < p.price) return { error: `Du behöver ${p.price - (acct.coins || 0)} mynt till.` };
    acct.coins -= p.price;
    acct.potions = acct.potions || {};
    acct.potions[id] = (acct.potions[id] || 0) + 1;
    return { id, n: acct.potions[id] };
  }
  function setPotion(acct, id) {
    if (id === null) { acct.potionOn = null; return { potion: null }; }
    if (!potionById[id] || !(acct.potions && acct.potions[id] > 0)) return { error: 'Du har ingen sådan dryck.' };
    acct.potionOn = id;
    return { potion: id };
  }

  // ---------- Helikoptern ----------
  // Flyg över staden (sett uppifrån) och hitta dagens kistor på taken. Varje kista en gång per dag.
  const HELI_CHESTS = 5;
  const HELI_COINS = 25;
  function heliFor(today) {
    let s = hashName(`heli-${today}`) >>> 0;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    return Array.from({ length: HELI_CHESTS }, (_, i) => ({ i, x: Math.round(150 + (i + rnd() * 0.8) * (3850 / HELI_CHESTS)), y: Math.round(rnd() < 0.5 ? 40 + rnd() * 90 : 330 + rnd() * 90) }));
  }
  function heliChest(acct, today, i) {
    if (!isDay(today) || !Number.isInteger(i) || i < 0 || i >= HELI_CHESTS) return { error: 'Där finns ingen kista.' };
    if (!acct.heli || acct.heli.day !== today) acct.heli = { day: today, found: [] };
    if (acct.heli.found.includes(i)) return { error: 'Den kistan har du redan tagit.' };
    acct.heli.found.push(i);
    const coins = addCoins(acct, HELI_COINS);
    const all = acct.heli.found.length === HELI_CHESTS;
    if (all) acct.boxes += 1;
    return { coins, all, box: all };
  }

  // ---------- Skattön: gräv efter skatten ----------
  // Varje dag en ny piratkarta: från dödskallen, några steg åt två håll. Tre spadtag per dag.
  const ISLAND_W = 10;
  const ISLAND_H = 7;
  const DIG_TRIES = 3;
  const DIG_COINS = 120;
  function islandFor(today) {
    const h = hashName(`island-${today}`) >>> 0;
    const skull = [1 + (h % 3), 1 + ((h >>> 3) % 2)];
    const dx = 3 + ((h >>> 6) % 5);
    const dy = 2 + ((h >>> 9) % 3);
    const treasure = [skull[0] + dx, skull[1] + dy];
    const palm = [ISLAND_W - 2 - ((h >>> 12) % 2), 1];
    return { skull, palm, treasure, clue: `Gå från 💀 dödskallen ${dx} steg österut (→) och sedan ${dy} steg söderut (↓). Där ligger skatten!` };
  }
  function digIsland(acct, today, x, y) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    x = Math.floor(Number(x)); y = Math.floor(Number(y));
    if (!(x >= 0 && y >= 0 && x < ISLAND_W && y < ISLAND_H)) return { error: 'Där kan man inte gräva.' };
    if (!acct.dig || acct.dig.day !== today) acct.dig = { day: today, holes: [], found: false };
    if (acct.dig.found) return { error: 'Du har redan hittat dagens skatt! En ny karta kommer i morgon.' };
    if (acct.dig.holes.length >= DIG_TRIES) return { error: 'Spaden är trasig — du har grävt tre gånger i dag. Försök i morgon!' };
    if (acct.dig.holes.some(([a, b]) => a === x && b === y)) return { error: 'Där har du redan grävt.' };
    acct.dig.holes.push([x, y]);
    const t = islandFor(today).treasure;
    if (t[0] === x && t[1] === y) {
      acct.dig.found = true;
      acct.boxes += 1;
      return { found: true, coins: addCoins(acct, DIG_COINS), boxes: 1 };
    }
    const d = Math.abs(t[0] - x) + Math.abs(t[1] - y);
    return { found: false, hint: d <= 1 ? 'Jättevarmt! 🔥' : d <= 3 ? 'Varmt! ♨' : 'Kallt ... ❄', left: DIG_TRIES - acct.dig.holes.length };
  }

  // ---------- Robotträdgården ----------
  // Fyra odlingslotter. Ett frö växer i verklig tid; när det är klart skördar man.
  const GARDEN_PLOTS = 4;
  const SEEDS = [
    { id: 'mynt', icon: '🌼', name: 'Myntblomma', price: 20, ms: 30 * 60 * 1000, desc: 'Växer på 30 minuter. Ger 45–70 mynt.' },
    { id: 'bar', icon: '🫐', name: 'Trolldrycksbär', price: 40, ms: 3 * 3600 * 1000, desc: 'Växer på 3 timmar. Ger två trolldrycker.' },
    { id: 'robot', icon: '🌱', name: 'Robotfrö', price: 120, ms: 12 * 3600 * 1000, desc: 'Växer på 12 timmar. Kanske en trädgårdsrobot — annars en låda och skrot.' },
  ];
  const seedById = Object.fromEntries(SEEDS.map((s) => [s.id, s]));
  const ROBOT_SEED_CHANCE = 0.35;
  function plantSeed(acct, now, plot, seed) {
    const s = seedById[seed];
    if (!s || !Number.isInteger(plot) || plot < 0 || plot >= GARDEN_PLOTS) return { error: 'Den lotten eller det fröet finns inte.' };
    acct.garden = acct.garden || Array(GARDEN_PLOTS).fill(null);
    if (acct.garden[plot]) return { error: 'Det växer redan något där.' };
    if ((acct.coins || 0) < s.price) return { error: `Du behöver ${s.price - (acct.coins || 0)} mynt till.` };
    acct.coins -= s.price;
    acct.garden[plot] = { seed, at: now };
    return { plot, ready: now + s.ms };
  }
  function harvestPlot(acct, now, plot, rng) {
    const p = acct.garden && acct.garden[plot];
    if (!p) return { error: 'Där växer ingenting.' };
    const s = seedById[p.seed];
    if (now < p.at + s.ms) return { error: `Den är inte klar än — ${Math.ceil((p.at + s.ms - now) / 60000)} minuter kvar.` };
    acct.garden[plot] = null;
    ensureStats(acct);
    acct.stats.harvests += 1;
    const out = { seed: p.seed, coins: 0, potions: [], robot: null, box: false, scrap: 0 };
    if (p.seed === 'mynt') out.coins = addCoins(acct, 45 + Math.floor(rng() * 26));
    if (p.seed === 'bar') {
      acct.potions = acct.potions || {};
      for (let k = 0; k < 2; k++) { const id = POTIONS[Math.floor(rng() * POTIONS.length)].id; acct.potions[id] = (acct.potions[id] || 0) + 1; out.potions.push(id); }
    }
    if (p.seed === 'robot') {
      if (rng() < ROBOT_SEED_CHANCE) { out.robot = pickWorldRobot('garden', rng, false); addRobot(acct, out.robot); }
      else { acct.boxes += 1; out.box = true; out.scrap = addScrap(acct, 30); }
    }
    return out;
  }

  // ---------- Robotdetektiven ----------
  // Varje dag har en av fem misstänkta robotar stulit något. Vittnena säger sanna saker om tjuven
  // (huvud, typ eller var den var) — tillsammans pekar de ut exakt en. Man får gissa två gånger.
  const DETECTIVE_TRIES = 2;
  const DETECTIVE_COINS = 120;
  const HEAD_WORDS = {
    crown: ['bar en krona', 'bar ingen krona'], horn: ['hade horn', 'hade inga horn'],
    dome: ['hade ett kupolhuvud', 'hade inget kupolhuvud'], box: ['hade ett fyrkantigt huvud', 'hade inget fyrkantigt huvud'],
    round: ['hade ett runt huvud', 'hade inget runt huvud'], cyclops: ['hade bara ett öga', 'hade två ögon'],
    hood: ['hade en luva', 'hade ingen luva'],
  };
  const MYSTERY_PLACES = ['Fiskesjön', 'Torget', 'Arenan', 'Nöjesfältet', 'Hamnen', 'Husdjurshagen'];
  const MYSTERY_LOOT = ['den gyllene skruven', 'borgmästarens krona', 'stadens största diamant', 'glasskioskens alla glassar', 'Robotbankens nyckel', 'zoots guldägg'];
  const WITNESSES = ['🎣 Fiskaren', '🍦 Glassförsäljaren', '🚌 Busschauffören', '🌳 Parkvakten', '🥐 Bagaren', '🐕 Hundägaren'];
  function mysteryFor(today) {
    let seed = hashName(`mystery-${today}`) >>> 0;
    const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const pool = ROBOTS.filter((r) => !isLimited(r) && !r.monster && !isWorldMonster(r) && HEAD_WORDS[r.head] && r.rarity !== 'divine');
    for (let attempt = 0; attempt < 30; attempt++) {
      const suspects = [];
      while (suspects.length < 5) {
        const r = pool[Math.floor(rng() * pool.length)];
        if (!suspects.some((s) => s.id === r.id)) suspects.push({ id: r.id, head: r.head, types: r.types, place: MYSTERY_PLACES[Math.floor(rng() * MYSTERY_PLACES.length)] });
      }
      const culprit = Math.floor(rng() * 5);
      const c = suspects[culprit];
      // Alla sanna påståenden om tjuven, som test (stämmer på en misstänkt?) och text.
      const facts = [];
      facts.push({ test: (s) => s.head === c.head, text: HEAD_WORDS[c.head][0] });
      for (const h of new Set(suspects.map((s) => s.head))) if (h !== c.head) facts.push({ test: (s) => s.head !== h, text: HEAD_WORDS[h][1] });
      for (const t of c.types) facts.push({ test: (s) => s.types.includes(t), text: `var av typen ${t}` });
      for (const t of new Set(suspects.flatMap((s) => s.types))) if (!c.types.includes(t)) facts.push({ test: (s) => !s.types.includes(t), text: `var inte av typen ${t}` });
      facts.push({ test: (s) => s.place === c.place, text: `sågs vid ${c.place}` });
      for (const pl of new Set(suspects.map((s) => s.place))) if (pl !== c.place) facts.push({ test: (s) => s.place !== pl, text: `var inte vid ${pl}` });
      for (let i = facts.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [facts[i], facts[j]] = [facts[j], facts[i]]; }
      let left = suspects.map((_, i) => i);
      const clues = [];
      for (const f of facts) {
        const next = left.filter((i) => f.test(suspects[i]));
        if (next.length < left.length && clues.length < 5) { clues.push(f.text); left = next; }
        if (left.length === 1) break;
      }
      if (left.length !== 1 || clues.length < 2) continue;
      const witnesses = WITNESSES.slice().sort(() => rng() - 0.5).slice(0, clues.length);
      return {
        loot: MYSTERY_LOOT[Math.floor(rng() * MYSTERY_LOOT.length)],
        suspects: suspects.map((s) => ({ id: s.id, place: s.place })),
        clues: clues.map((text, i) => ({ who: witnesses[i], text: `Tjuven ${text}.` })),
        culprit: c.id,
      };
    }
    return null;
  }
  function detectiveGuess(acct, today, id) {
    const m = isDay(today) && mysteryFor(today);
    if (!m || !m.suspects.some((s) => s.id === id)) return { error: 'Den roboten är inte misstänkt.' };
    if (!acct.detective || acct.detective.day !== today) acct.detective = { day: today, tries: 0, solved: false };
    const d = acct.detective;
    if (d.solved || d.tries >= DETECTIVE_TRIES) return { error: 'Dagens mysterium är redan avgjort. Nytt mysterium i morgon!' };
    d.tries += 1;
    if (id !== m.culprit) return { right: false, triesLeft: DETECTIVE_TRIES - d.tries, culprit: d.tries >= DETECTIVE_TRIES ? m.culprit : null };
    d.solved = true;
    ensureStats(acct);
    acct.stats.solved += 1;
    acct.boxes += 1;
    return { right: true, coins: addCoins(acct, DETECTIVE_COINS), box: true };
  }

  // ---------- Nattmarknaden ----------
  // Öppen bara på natten (isNight). Varje natt tre erbjudanden (NIGHT_ITEMS), ett köp av varje,
  // och tärningsspelet mot Månhandlaren (NIGHT_ROLLS kast per natt, insats 5–50 mynt).
  const NIGHT_ITEMS = [
    { id: 'egg', icon: '🥚', name: 'Ett drakägg', price: 150 },
    { id: 'gold', icon: '🌟', name: 'En guldlåda', price: 450 },
    { id: 'scrap', icon: '🔩', name: '60 skrot', price: 90 },
    { id: 'potions', icon: '🧪', name: 'Två slumpade trolldrycker', price: 90 },
    { id: 'boxes', icon: '🎁', name: 'Tre lådor', price: 260 },
  ];
  const NIGHT_ROLLS = 5;
  const nightKey = (now) => new Date(now - 12 * 3600 * 1000).toISOString().slice(0, 10);
  function nightOffers(key) {
    const h = hashName(`night-${key}`) >>> 0;
    const ids = NIGHT_ITEMS.map((x) => x.id);
    const out = [];
    for (let k = 0; out.length < 3; k++) { const id = ids[(h >>> (k * 3)) % ids.length]; if (!out.includes(id)) out.push(id); if (k > 30) break; }
    return out;
  }
  const nightState = (acct, key) => (acct.nmarket && acct.nmarket.key === key ? acct.nmarket : { key, bought: [], rolls: 0 });
  function nightBuy(acct, now, id, rng) {
    if (!isNight(now)) return { error: 'Nattmarknaden är stängd. Den öppnar klockan 20!' };
    const key = nightKey(now);
    if (!nightOffers(key).includes(id)) return { error: 'Det säljs inte i natt.' };
    const st = nightState(acct, key);
    if (st.bought.includes(id)) return { error: 'Det har du redan köpt i natt.' };
    const item = NIGHT_ITEMS.find((x) => x.id === id);
    if ((acct.coins || 0) < item.price) return { error: `Du behöver ${item.price - (acct.coins || 0)} mynt till.` };
    acct.coins -= item.price;
    st.bought.push(id);
    acct.nmarket = st;
    if (id === 'egg') acct.eggs = (acct.eggs || 0) + 1;
    if (id === 'gold') { acct.boxes += 1; acct.goldBoxes = (acct.goldBoxes || 0) + 1; }
    if (id === 'scrap') acct.scrap = (acct.scrap || 0) + 60;
    if (id === 'boxes') acct.boxes += 3;
    const got = [];
    if (id === 'potions') {
      acct.potions = acct.potions || {};
      for (let k = 0; k < 2; k++) { const p = POTIONS[Math.floor(rng() * POTIONS.length)].id; acct.potions[p] = (acct.potions[p] || 0) + 1; got.push(p); }
    }
    return { id, got };
  }
  function nightDice(acct, now, bet, rng) {
    if (!isNight(now)) return { error: 'Nattmarknaden är stängd. Den öppnar klockan 20!' };
    const b = Math.floor(Number(bet));
    if (!(b >= 5 && b <= 50)) return { error: 'Satsa mellan 5 och 50 mynt.' };
    if ((acct.coins || 0) < b) return { error: 'Du har inte så många mynt.' };
    const st = nightState(acct, nightKey(now));
    if (st.rolls >= NIGHT_ROLLS) return { error: `Månhandlaren har gått och lagt sig — ${NIGHT_ROLLS} kast per natt!` };
    st.rolls += 1;
    acct.nmarket = st;
    const d = () => 1 + Math.floor(rng() * 6);
    const me = [d(), d()];
    const him = [d(), d()];
    const diff = me[0] + me[1] - him[0] - him[1];
    const win = diff > 0 ? b : diff < 0 ? -b : 0;
    acct.coins += win;
    return { me, him, win, left: NIGHT_ROLLS - st.rolls };
  }

  // ---------- Vädret i Robotstaden ----------
  // Byts var WEATHER_SLOT_MS (samma för alla, även servern). Vid regn, snö, åska eller hetta går
  // väderroboten för det vädret omkring bland stadsrobotarna (se streetRobots) — solens bara ibland.
  const WEATHER_SLOT_MS = 20 * 60 * 1000;
  const CITY_WEATHERS = [null, null, null, 'rain', 'rain', 'snow', 'thunder', 'sun'];
  const WEATHER_BOT_CHANCE = { rain: 1, snow: 1, thunder: 0.7, sun: 0.35 };
  function cityWeather(now) {
    const slot = Math.floor(now / WEATHER_SLOT_MS);
    return CITY_WEATHERS[hashName(`vader-${slot}`) % CITY_WEATHERS.length];
  }
  function weatherBotFor(now) {
    const w = cityWeather(now);
    if (!w) return null;
    const slot = Math.floor(now / WEATHER_SLOT_MS);
    if ((hashName(`vaderbot-${slot}`) % 1000) / 1000 >= WEATHER_BOT_CHANCE[w]) return null;
    const bot = ROBOTS.find((r) => r.weatherBot === w);
    return bot ? bot.id : null;
  }

  // ---------- Lyckohjulet ----------
  // Ett snurr per dag. WHEEL är hjulets fält (i ordning runt hjulet) med hur ofta de kommer.
  const WHEEL = [
    { id: 'c20', icon: '🪙', name: '20 mynt', coins: 20, weight: 22 },
    { id: 'box', icon: '🎁', name: 'En låda', boxes: 1, weight: 14 },
    { id: 'c50', icon: '🪙', name: '50 mynt', coins: 50, weight: 20 },
    { id: 'gold', icon: '🌟', name: 'Guldlåda', gold: 1, weight: 4 },
    { id: 'c100', icon: '💰', name: '100 mynt', coins: 100, weight: 14 },
    { id: 'box2', icon: '🎁', name: 'Två lådor', boxes: 2, weight: 8 },
    { id: 'c250', icon: '💰', name: '250 mynt', coins: 250, weight: 6 },
    { id: 'epic', icon: '🤖', name: 'Episk robot', robot: 'epic', weight: 5 },
    { id: 'c500', icon: '👑', name: '500 mynt', coins: 500, weight: 2 },
    { id: 'legend', icon: '⭐', name: 'Legendarisk robot', robot: 'legendary', weight: 1 },
  ];
  function spinWheel(acct, today, rng) {
    if (!isDay(today)) return { error: 'Inget datum.' };
    if (acct.wheelDay === today) return { error: 'Du har redan snurrat i dag. Kom tillbaka i morgon!' };
    acct.wheelDay = today;
    let pick = rng() * WHEEL.reduce((s, w) => s + w.weight, 0);
    let i = WHEEL.length - 1;
    for (let k = 0; k < WHEEL.length; k++) { pick -= WHEEL[k].weight; if (pick <= 0) { i = k; break; } }
    const w = WHEEL[i];
    const out = { i, id: w.id, robot: null };
    if (w.coins) addCoins(acct, w.coins);
    if (w.boxes) acct.boxes += w.boxes;
    if (w.gold) { acct.boxes += 1; acct.goldBoxes = (acct.goldBoxes || 0) + 1; }
    if (w.robot) {
      let prize = rollBoxFrom(rng, w.robot);
      for (let n = 0; n < 50 && (prize.id === 'wildcard' || prize.rarity !== w.robot); n++) prize = rollBoxFrom(rng, w.robot);
      addRobot(acct, prize.id);
      out.robot = prize.id;
    }
    return out;
  }

  // ---------- Robotskolan ----------
  // Träna en robot i tre ämnen, SCHOOL_MAX nivåer var. Varje nivå gör roboten lite bättre (se
  // schoolDef) och kostar mer än den förra. acct.school = { robotId: { str, spd, hp } }.
  const SCHOOL_MAX = 5;
  const SCHOOL_SUBJECTS = [
    { id: 'str', icon: '💪', name: 'Styrka', desc: '+1 slagstyrka per nivå' },
    { id: 'spd', icon: '👟', name: 'Fart', desc: '+8 fart per nivå' },
    { id: 'hp', icon: '❤', name: 'Tålighet', desc: '+5 liv per nivå' },
  ];
  const schoolCost = (lv) => 60 * (lv + 1);
  function trainRobot(acct, robotId, subject) {
    if (!robotById[robotId] || !count(acct, robotId)) return { error: 'Du har inte den roboten.' };
    if (!SCHOOL_SUBJECTS.some((s) => s.id === subject)) return { error: 'Det ämnet finns inte.' };
    acct.school = acct.school || {};
    const s = acct.school[robotId] || (acct.school[robotId] = { str: 0, spd: 0, hp: 0 });
    if (s[subject] >= SCHOOL_MAX) return { error: 'Roboten är redan fullärd i det ämnet!' };
    const cost = schoolCost(s[subject]);
    if ((acct.coins || 0) < cost) return { error: `Lektionen kostar ${cost} mynt — du behöver ${cost - (acct.coins || 0)} till.` };
    acct.coins -= cost;
    s[subject] += 1;
    return { level: s[subject] };
  }
  function schoolDef(def, s) {
    if (!s) return def;
    return { ...def, punch: def.punch + (s.str || 0), speed: def.speed + 8 * (s.spd || 0), hp: def.hp + 5 * (s.hp || 0) };
  }

  // ---------- Hemliga rum ----------
  // Dolda dörrar i Robotstaden (x, z = där dörren är). Man ser dem bara när man står alldeles
  // intill. Första gången man hittar ett rum får man en låda, sedan SECRET_COINS mynt per dag.
  const SECRET_ROOMS = [
    { id: 'verkstad', icon: '🔧', name: 'Uppfinnarens verkstad', x: 525, z: -220, text: 'Här byggdes de allra första robotarna! Det luktar olja och gamla kretskort.' },
    { id: 'kammare', icon: '💎', name: 'Skattkammaren', x: 1825, z: 220, text: 'Högar av glittrande skrot och gamla mynt. Någon har glömt att låsa!' },
    { id: 'museum', icon: '🏛', name: 'Robotmuseet', x: 2675, z: -220, text: 'Gamla trasiga robotar i glasskåp. En skylt säger: "Bolt, den allra första".' },
    { id: 'tunnel', icon: '🕳', name: 'Den hemliga tunneln', x: 4100, z: 220, text: 'En mörk tunnel under Hamnen. Det ekar när du går. Vad finns längre in?' },
  ];
  const SECRET_COINS = 40;
  function enterSecretRoom(acct, id, today) {
    const room = SECRET_ROOMS.find((r) => r.id === id);
    if (!room) return { error: 'Den dörren finns inte.' };
    acct.rooms = acct.rooms || {};
    const first = !acct.rooms[id];
    const out = { first, coins: 0, boxes: 0 };
    if (first) { acct.boxes += 1; out.boxes = 1; }
    if (acct.rooms[id] !== today) { out.coins = addCoins(acct, SECRET_COINS); }
    acct.rooms[id] = today;
    return out;
  }

  // ---------- Raketen och månen ----------
  // Raketen byggs en gång för ROCKET_PRICE mynt (eller med en kod). Sedan kan man flyga till månen
  // (ett gå-omkring-läge som Monstervärlden, se game.js) och slåss mot månmonstren. En vinst mot
  // ett månmonster ger ibland en rymdrobot, och Månedraken ger oftare (se finishMatch).
  const ROCKET_PRICE = 300;
  const MOON_ROBOT_CHANCE = 0.12;
  const MOON_BOSS_CHANCE = 0.4;
  const MOON_WEIGHTS = { rare: 50, epic: 30, legendary: 15, divine: 5 };
  function buildRocket(acct) {
    if (acct.rocket) return { error: 'Raketen är redan byggd!' };
    if ((acct.coins || 0) < ROCKET_PRICE) return { error: `Raketen kostar ${ROCKET_PRICE} mynt — du behöver ${ROCKET_PRICE - (acct.coins || 0)} till.` };
    acct.coins -= ROCKET_PRICE;
    acct.rocket = true;
    return { ok: true };
  }
  function pickMoonRobot(rng, boss) {
    const list = ROBOTS.filter((r) => r.moon && (!boss || r.rarity === 'legendary' || r.rarity === 'divine'));
    let pick = rng() * list.reduce((s, r) => s + MOON_WEIGHTS[r.rarity], 0);
    for (const r of list) { pick -= MOON_WEIGHTS[r.rarity]; if (pick <= 0) return r.id; }
    return list[list.length - 1].id;
  }

  // ---------- Robotolympiaden ----------
  // Fyra grenar i rad (OLYMPICS): race, sumo, fotboll och flaggan. Vinst = 3 poäng, förlust = 1.
  // Efter sista grenen delas medaljen ut efter poängen. acct.olympics = { at, points, results }.
  const OLYMPICS = ['race', 'sumo', 'soccer', 'flag'];
  const OLYMPIC_MEDALS = [
    { id: 'guld', icon: '🥇', name: 'Guld', min: 10, coins: 500, boxes: 3 },
    { id: 'silver', icon: '🥈', name: 'Silver', min: 8, coins: 250, boxes: 2 },
    { id: 'brons', icon: '🥉', name: 'Brons', min: 6, coins: 100, boxes: 1 },
  ];
  function olympicsResult(acct, match, won, result) {
    const o = acct.olympics;
    if (!o || o.at !== match.olympics) return;
    o.points += won ? 3 : 1;
    o.results.push(won);
    o.at += 1;
    result.olympics = { event: match.olympics, points: o.points };
    if (o.at < OLYMPICS.length) return;
    const medal = OLYMPIC_MEDALS.find((m) => o.points >= m.min) || null;
    if (medal) {
      result.coins += addCoins(acct, medal.coins);
      acct.boxes += medal.boxes;
      ensureStats(acct);
      if (medal.id === 'guld') acct.stats.olympicGold += 1;
    }
    result.olympics.medal = medal ? medal.id : null;
    result.olympics.done = true;
    acct.olympics = null;
  }

  // ---------- Hemliga koder ----------
  // Koderna står inte i klartext här (bara deras hashName), så det går inte att läsa sig till dem.
  // Varje kod går att använda en gång per konto (acct.codes).
  const CODES = [
    { hash: 3362113273, reward: { coins: 300 }, text: '300 mynt' },     // ROBOT2026
    { hash: 410561481, reward: { gold: 1 }, text: 'en guldlåda' },       // GULDLADA
    { hash: 424915109, reward: { boxes: 3 }, text: 'tre lådor' },        // MAXNEW
    { hash: 654104940, reward: { rocket: true, coins: 100 }, text: 'en färdig raket och 100 mynt' }, // RAKET
    { hash: 1589604695, reward: { legendary: true }, text: 'en legendarisk robot' }, // LEGENDAR
  ];
  function redeemCode(acct, raw, rng) {
    const code = typeof raw === 'string' ? raw.trim().replace(/\s+/g, '') : '';
    if (!code || code.length > 30) return { error: 'Skriv en kod.' };
    const c = CODES.find((x) => x.hash === hashName(code));
    if (!c) return { error: 'Den koden fungerar inte. Kolla stavningen!' };
    acct.codes = Array.isArray(acct.codes) ? acct.codes : [];
    if (acct.codes.includes(c.hash)) return { error: 'Den koden har du redan använt.' };
    acct.codes.push(c.hash);
    const r = c.reward;
    const out = { text: c.text, robot: null };
    if (r.coins) addCoins(acct, r.coins);
    if (r.boxes) acct.boxes += r.boxes;
    if (r.gold) { acct.boxes += 1; acct.goldBoxes = (acct.goldBoxes || 0) + 1; }
    if (r.rocket) acct.rocket = true;
    if (r.legendary) {
      let prize = rollBoxFrom(rng, 'legendary');
      while (prize.id === 'wildcard' || prize.rarity !== 'legendary') prize = rollBoxFrom(rng, 'legendary');
      addRobot(acct, prize.id);
      out.robot = prize.id;
    }
    return out;
  }

  // ---------- Robotbanken ----------
  // Sätt in mynt och få BANK_RATE ränta per dag (högst BANK_MAX_INTEREST mynt per dag), räknat
  // när man tittar på kontot. Banken räknar dagar som har gått, högst 30 åt gången.
  const BANK_RATE = 0.02;
  const BANK_MAX_INTEREST = 200;
  const dayNum = (today) => Math.floor(Date.parse(`${today}T00:00:00Z`) / 86400000);
  function bankUpdate(acct, today) {
    if (!isDay(today)) return 0;
    const b = acct.bank || (acct.bank = { coins: 0, day: today });
    const days = Math.max(0, Math.min(30, dayNum(today) - dayNum(b.day || today)));
    let earned = 0;
    for (let i = 0; i < days; i++) {
      const add = Math.min(BANK_MAX_INTEREST, Math.floor(b.coins * BANK_RATE));
      b.coins += add;
      earned += add;
    }
    b.day = today;
    if (earned) b.lastInterest = earned;
    return earned;
  }
  function bankMove(acct, amount, today) {
    bankUpdate(acct, today);
    const n = Math.floor(Number(amount));
    if (!n) return { error: 'Skriv hur många mynt.' };
    const b = acct.bank;
    if (n > 0 && n > (acct.coins || 0)) return { error: `Du har bara ${acct.coins || 0} mynt.` };
    if (n < 0 && -n > b.coins) return { error: `Du har bara ${b.coins} mynt på banken.` };
    acct.coins = (acct.coins || 0) - n;
    b.coins += n;
    return { bank: b.coins };
  }

  // ---------- Robotzoot ----------
  // Upp till ZOO_SIZE av ens robotar står i zoot. Kompisar kan besöka det och ge en stjärna (en
  // per besökare och dag, räknas av servern i Redis, se api/world).
  const ZOO_SIZE = 8;
  function setZoo(acct, ids) {
    if (!Array.isArray(ids)) return { error: 'Fel lista.' };
    const clean = [...new Set(ids.filter((id) => typeof id === 'string' && robotById[id] && !robotById[id].monster && count(acct, id) > 0))].slice(0, ZOO_SIZE);
    acct.zoo = clean;
    return { zoo: clean };
  }

  // ---------- Fiskesjön ----------
  // Kasta ut (castFish), vänta på napp och dra upp i rätt ögonblick (reelFish). Servern bestämmer
  // när fisken nappar (acct.fish.bite) och man måste dra inom FISH_WINDOW_MS efter det. Högst
  // Man kan fiska hur mycket man vill. Fångsten: skräp, fiskar (mynt), ibland en låda och ganska
  // ofta en havsrobot (ungefär var sjunde fångst).
  const FISH_MAX = 1e6; // bara ett tak för räknaren fishN — ingen gräns per dag
  const FISH_WINDOW_MS = 1600;
  const FISH_TABLE = [
    { id: 'stovel', name: 'en gammal stövel', icon: '🥾', coins: 0, weight: 14 },
    { id: 'skruv', name: 'en rostig skruv', icon: '🔩', coins: 2, weight: 14 },
    { id: 'abborre', name: 'en robotabborre', icon: '🐟', coins: 6, weight: 30 },
    { id: 'gadda', name: 'en stålgädda', icon: '🐠', coins: 15, weight: 18 },
    { id: 'lax', name: 'en glänsande kromlax', icon: '🐡', coins: 30, weight: 9 },
    { id: 'kista', name: 'en sjunken låda', icon: '🎁', boxes: 1, weight: 4 },
    { id: 'guldfisken', robot: 'guldfisken', weight: 8 },
    { id: 'blackfiskbot', robot: 'blackfiskbot', weight: 5 },
    { id: 'hammarhajen', robot: 'hammarhajen', weight: 2 },
    { id: 'havskejsaren', robot: 'havskejsaren', weight: 1 },
  ];

  function castFish(acct, now, rng, today) {
    const wait = Math.round(1800 + rng() * 4200);
    acct.fish = { bite: now + wait };
    return { wait };
  }

  function reelFish(acct, now, rng, today) {
    const f = acct.fish;
    if (!f) return { error: 'Kasta ut först!' };
    acct.fish = null;
    if (now < f.bite - 250) return { early: true };
    if (now > f.bite + FISH_WINDOW_MS) return { late: true };
    if (acct.fishDay !== today) { acct.fishDay = today; acct.fishN = 0; }
    acct.fishN = (acct.fishN || 0) + 1;
    let pick = rng() * FISH_TABLE.reduce((s, x) => s + x.weight, 0);
    let c = FISH_TABLE[0];
    for (const x of FISH_TABLE) { pick -= x.weight; if (pick <= 0) { c = x; break; } }
    const out = { catch: c.id, coins: 0, boxes: 0, robot: null, left: FISH_MAX - acct.fishN, scrap: addScrap(acct, c.id === 'stovel' ? 4 : c.id === 'skruv' ? 6 : 1) };
    if (c.coins) out.coins = addCoins(acct, c.coins);
    if (c.boxes) { acct.boxes += c.boxes; out.boxes = c.boxes; }
    if (c.robot) { addRobot(acct, c.robot); out.robot = c.robot; out.n = count(acct, c.robot); }
    return out;
  }

  // ---------- Försvara staden ----------
  // Ett tornförsvarsspel (spelas helt i game.js): vågor av fiender går mot stadsporten och man
  // bygger torn. När det är slut skickas antalet klarade vågor; servern godtar inte fler än tiden
  // räcker till (DEFENSE_WAVE_MS per våg). Mynt per våg och en låda var femte.
  const DEFENSE_WAVE_MS = 8000;
  const DEFENSE_COINS = 15;
  const DEFENSE_BOX_EVERY = 5;
  const DEFENSE_MAX = 40;
  function startDefense(acct, now) {
    acct.defense = { at: now };
    return { ok: true };
  }
  function finishDefense(acct, waves, now) {
    if (!acct.defense) return { error: 'Inget försvar pågår.' };
    const max = Math.floor((now - acct.defense.at) / DEFENSE_WAVE_MS);
    acct.defense = null;
    const w = Math.max(0, Math.min(DEFENSE_MAX, max, Math.floor(Number(waves)) || 0));
    const coins = addCoins(acct, w * DEFENSE_COINS);
    const boxes = Math.floor(w / DEFENSE_BOX_EVERY);
    acct.boxes += boxes;
    const best = w > (acct.defenseBest || 0);
    if (best) acct.defenseBest = w;
    const scrap = addScrap(acct, w * 4);
    return { waves: w, coins, boxes, best, scrap };
  }

  // ---------- Skattjakten ----------
  // Varje dag gömmer sig TREASURE_COUNT kistor på olika ställen i Robotstaden (samma för alla,
  // bestämt av dagen). Skattkartan visar en ledtråd för varje; går man dit och gräver får man
  // mynt, och hittar man alla får man en låda. acct.treasure = { day, found: [index...] }.
  const TREASURE_COUNT = 3;
  const TREASURE_COINS = 50;
  const TREASURE_PLACES = [
    { x: 150, z: -200, clue: 'bakom Garaget i Hemma' }, { x: 450, z: 200, clue: 'framför Mitt hem' },
    { x: 50, z: -200, clue: 'allra längst bort åt vänster i staden' }, { x: 700, z: 0, clue: 'mitt under porten till Arenan' },
    { x: 1000, z: -200, clue: 'bakom Turneringen på Arenan' }, { x: 1300, z: 200, clue: 'framför Bossrush på Arenan' },
    { x: 1600, z: 0, clue: 'mitt under porten till Torget' }, { x: 1900, z: -200, clue: 'bakom Handlaren på Torget' },
    { x: 2050, z: 200, clue: 'framför Kodmaskinen på Torget' }, { x: 2300, z: 0, clue: 'mitt under porten till Äventyr' },
    { x: 2600, z: -200, clue: 'bakom Mystiska robotar i Äventyr' }, { x: 2750, z: 200, clue: 'framför Världsbossen i Äventyr' },
    { x: 3450, z: -200, clue: 'bakom Kortspelet på Nöjesfältet' }, { x: 3150, z: 200, clue: 'framför Banbyggaren på Nöjesfältet' },
    { x: 3850, z: -200, clue: 'bakom Stadsförsvaret i Hamnen' }, { x: 4110, z: -200, clue: 'allra längst bort i Hamnen' },
  ];
  function treasureSpots(today) {
    const idx = TREASURE_PLACES.map((_, i) => i).sort((a, b) => hashName(`skatt-${today}-${a}`) - hashName(`skatt-${today}-${b}`));
    return idx.slice(0, TREASURE_COUNT).map((i) => TREASURE_PLACES[i]);
  }
  function digTreasure(acct, today, i) {
    if (!(Number.isInteger(i) && i >= 0 && i < TREASURE_COUNT)) return { error: 'Den kistan finns inte.' };
    if (!acct.treasure || acct.treasure.day !== today) acct.treasure = { day: today, found: [] };
    if (acct.treasure.found.includes(i)) return { error: 'Den kistan har du redan grävt upp i dag.' };
    acct.treasure.found.push(i);
    const coins = addCoins(acct, TREASURE_COINS);
    addScrap(acct, 8);
    const all = acct.treasure.found.length === TREASURE_COUNT;
    if (all) acct.boxes += 1;
    return { coins, all };
  }

  // ---------- Robotkortspelet ----------
  // Fem kort ur din samling mot fem av datorns. Varje runda spelar båda ett kort: kortens
  // styrka (cardPower) gånger typfördelen (typeMultiplier) — den starkaste vinner rundan.
  // Först till tre rundor. Datorn lägger sitt kort först (öppet) och du svarar med ett av dina.
  // Servern blandar och väljer datorns kort, så det går inte att fuska.
  // Vinst ger CARD_COINS mynt (för högst CARD_MAX vinster per dag).
  const CARD_HAND = 5;
  const CARD_COINS = 40;
  const CARD_MAX = 8;
  const cardPower = (def) => Math.round(def.hp / 4 + def.punch * 2 + ((def.special && def.special.dmg) || 10) / 2 + rankOf(def) * 6);
  const cardOk = (r) => !r.monster && !r.boss && r.id !== 'wildcard' && r.rarity !== 'custom';

  function startCards(acct, rng) {
    const owned = ROBOTS.filter((r) => cardOk(r) && count(acct, r.id) > 0);
    const hand = shuffleWith(rng, owned).slice(0, CARD_HAND).map((r) => r.id);
    while (hand.length < CARD_HAND) hand.push('bolt');
    // Datorns kort är ungefär lika starka som dina: bland de 12 som ligger närmast din
    // genomsnittliga kortstyrka väljs fem.
    const avg = hand.reduce((sum, id) => sum + cardPower(robotById[id]), 0) / hand.length;
    const pool = ROBOTS.filter((r) => cardOk(r) && !r.secret && !isLimited(r) && !r.mimic && r.rarity !== 'super')
      .sort((a, b) => Math.abs(cardPower(a) - avg) - Math.abs(cardPower(b) - avg)).slice(0, 12);
    const ai = shuffleWith(rng, pool).slice(0, CARD_HAND).map((r) => r.id);
    acct.cards = { hand, ai, used: [], aiUsed: [], score: [0, 0], log: [], next: Math.floor(rng() * CARD_HAND) };
    return { cards: cardsView(acct.cards) };
  }

  // Det klienten får se: dina kort, vilka du spelat, ställningen och datorns öppna kort.
  const cardsView = (c) => ({ hand: c.hand, used: c.used, score: c.score, log: c.log, next: c.next == null ? null : c.ai[c.next], left: c.ai.length - c.aiUsed.length });

  function playCard(acct, i, rng, today) {
    const c = acct.cards;
    if (!c) return { error: 'Inget kortspel pågår.' };
    if (!(Number.isInteger(i) && i >= 0 && i < c.hand.length) || c.used.includes(i)) return { error: 'Det kortet går inte att spela.' };
    // Datorn har redan lagt sitt kort (c.next, som du ser) — du väljer vad du svarar med.
    const me = robotById[c.hand[i]];
    const k = c.next;
    const ai = robotById[c.ai[k]];
    const mine = Math.round(cardPower(me) * typeMultiplier(me.types, ai.types));
    const theirs = Math.round(cardPower(ai) * typeMultiplier(ai.types, me.types));
    c.used.push(i);
    c.aiUsed.push(k);
    const winner = mine > theirs ? 0 : theirs > mine ? 1 : -1;
    if (winner >= 0) c.score[winner] += 1;
    const round = { me: me.id, ai: ai.id, mine, theirs, winner };
    c.log.push(round);
    const left = c.ai.map((_, x) => x).filter((x) => !c.aiUsed.includes(x));
    c.next = left.length ? left[Math.floor(rng() * left.length)] : null;
    const over = c.score[0] >= 3 || c.score[1] >= 3 || c.used.length >= c.hand.length;
    const out = { round, score: [...c.score], over, cards: over ? null : cardsView(c) };
    if (over) {
      out.won = c.score[0] > c.score[1];
      if (out.won) {
        if (acct.cardDay !== today) { acct.cardDay = today; acct.cardWins = 0; }
        if ((acct.cardWins || 0) < CARD_MAX) { acct.cardWins = (acct.cardWins || 0) + 1; out.coins = addCoins(acct, CARD_COINS); }
        ensureStats(acct);
        acct.stats.cardWins += 1;
      }
      acct.cards = null;
    }
    return out;
  }

  // ---------- Robotquizet ----------
  // Frågor om robotarna (bara sådana som finns i vanliga lådor). Rätt svar ger QUIZ_COINS mynt,
  // högst QUIZ_MAX rätt per dag. Frågan sparas i kontot (acct.quiz) så att servern vet svaret.
  const QUIZ_COINS = 10;
  const QUIZ_MAX = 15;
  const shuffleWith = (rng, list) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  function quizQuestion(rng) {
    const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !isLimited(r) && !r.mimic && r.id !== 'wildcard' && RARITY[r.rarity].weight > 0);
    const r = pool[Math.floor(rng() * pool.length)];
    const others = (fn) => shuffleWith(rng, [...new Set(pool.map(fn).filter((v) => v !== fn(r)))]).slice(0, 3);
    const kinds = [
      () => ({ q: `Vilken typ är ${r.name}?`, right: TYPES[r.types[0]].label, wrong: shuffleWith(rng, Object.keys(TYPES).filter((t) => !r.types.includes(t))).slice(0, 3).map((t) => TYPES[t].label) }),
      () => ({ q: `Hur sällsynt är ${r.name}?`, right: RARITY[r.rarity].label, wrong: ['common', 'rare', 'epic', 'legendary', 'divine', 'super'].filter((k) => k !== r.rarity).slice(0, 3).map((k) => RARITY[k].label) }),
      () => ({ q: `Vad heter ${r.name}s specialattack?`, right: r.special.name, wrong: others((x) => x.special.name) }),
      () => ({ q: `Vilken robot har specialattacken "${r.special.name}"?`, right: r.name, wrong: others((x) => x.name).filter((n) => !pool.some((x) => x.name === n && x.special.name === r.special.name)) }),
      () => {
        const [a, b] = shuffleWith(rng, pool.filter((x) => x.hp !== r.hp)).slice(0, 2);
        const all = [r, a, b];
        const best = all.reduce((m, x) => (x.hp > m.hp ? x : m));
        return { q: 'Vilken av de här robotarna har mest liv (HP)?', right: best.name, wrong: all.filter((x) => x !== best).map((x) => x.name) };
      },
    ];
    const k = kinds[Math.floor(rng() * kinds.length)]();
    const options = shuffleWith(rng, [k.right, ...k.wrong.slice(0, 3)]);
    return { q: k.q, options, answer: options.indexOf(k.right), robot: r.id };
  }

  function newQuiz(acct, rng, today) {
    if (acct.quizDay === today && (acct.quizRight || 0) >= QUIZ_MAX) return { error: `Du har svarat rätt ${QUIZ_MAX} gånger i dag — kom tillbaka i morgon!` };
    acct.quiz = quizQuestion(rng);
    return { quiz: { q: acct.quiz.q, options: acct.quiz.options, robot: acct.quiz.robot } };
  }

  function answerQuiz(acct, pick, today) {
    if (!acct.quiz) return { error: 'Ingen fråga just nu.' };
    if (acct.quizDay !== today) { acct.quizDay = today; acct.quizRight = 0; }
    const q = acct.quiz;
    acct.quiz = null;
    const right = pick === q.answer;
    let coins = 0;
    if (right && (acct.quizRight || 0) < QUIZ_MAX) {
      acct.quizRight = (acct.quizRight || 0) + 1;
      coins = addCoins(acct, QUIZ_COINS);
    }
    return { right, answer: q.answer, coins, left: QUIZ_MAX - (acct.quizRight || 0) };
  }

  // ---------- Utmaningstornet (från nivå TOWER_LEVEL) ----------
  // TOWER_TOP våningar, var och en med en bestämd motståndare som blir sällsyntare (och, i
  // game.js, starkare) ju högre upp man kommer. Var tionde våning vaktas av en mystisk robot.
  // Vinst tar en upp en våning och ger mynt; var femte våning ger dessutom en låda och
  // våningens robot. Förlust kostar inget — man står kvar och kan försöka igen.
  const TOWER_LEVEL = 20;
  const TOWER_TOP = 50;
  const TOWER_PRIZE_EVERY = 5;
  const TOWER_TOP_COINS = 1000;
  const towerCoins = (floor) => 20 + floor * 4;

  function towerOpponent(floor) {
    if (floor % 10 === 0) return BOSS_IDS[floor / 10 % BOSS_IDS.length];
    let s = hashName(`torn-${floor}`) >>> 0;
    const rng = () => { // mulberry32
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const floorRarity = floor < 10 ? 'rare' : floor < 20 ? 'epic' : floor < 35 ? 'legendary' : 'divine';
    const below = floor > 1 ? towerOpponent(floor - 1) : null; // aldrig samma robot två våningar i rad
    for (;;) {
      const r = rollBoxFrom(rng, floorRarity);
      if (r.id !== 'wildcard' && r.id !== below) return r.id;
    }
  }

  // ---------- Veckans torn (från nivå TOWER_LEVEL) ----------
  // Tio våningar med nya motståndare varje vecka (samma för alla, bestämda av veckan), episka
  // längst ner och gudomliga högst upp. Vinst = en våning upp och mynt; den som klarar alla tio
  // får en minst legendarisk robot, WEEKLY_TOP_COINS mynt och WEEKLY_TOP_BOXES lådor. Börjar om
  // på måndag. Veckan räknas ur tiden i UTC, så klient och server alltid är överens.
  const WEEKLY_TOP = 10;
  const WEEKLY_TOP_COINS = 500;
  const WEEKLY_TOP_BOXES = 2;
  const weeklyCoins = (floor) => 40 + floor * 10;
  const weekOf = (now) => weekKey(new Date(now).toISOString().slice(0, 10));

  function weeklyOpponent(week, floor) {
    let s = hashName(`vecka-${week}-${floor}`) >>> 0;
    const rng = () => { // mulberry32
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const floorRarity = floor <= 3 ? 'epic' : floor <= 7 ? 'legendary' : 'divine';
    const below = floor > 1 ? weeklyOpponent(week, floor - 1) : null;
    for (;;) {
      const r = rollBoxFrom(rng, floorRarity);
      if (r.id !== 'wildcard' && r.id !== below) return r.id;
    }
  }

  // Våningen man står på i veckans torn just nu (1 när en ny vecka börjat).
  const weeklyFloor = (acct, week) => (acct.weekly && acct.weekly.week === week ? acct.weekly.floor : 1);

  // ---------- Husdjursrobotar ----------
  // Små robotdjur som följer med i matcher mot AI och hjälper till (se updatePet i game.js).
  // Köps i Butiken; man kan äga alla men bara ha ett med sig (acct.pet). Går bra ihop med drönaren.
  const PETS = [
    { id: 'hund', icon: '🐕', name: 'Robothunden', price: 600, desc: 'Springer fram till motståndaren och biter den.' },
    { id: 'katt', icon: '🐈', name: 'Robotkatten', price: 600, desc: 'Supersnabb — klöser ofta men lite.' },
    { id: 'drakunge', icon: '🐲', name: 'Drakungen', price: 900, desc: 'Flyger bredvid dig och sprutar eldklot.' },
    { id: 'pingvin', icon: '🐧', name: 'Robotpingvinen', price: 700, desc: 'Nafsar motståndaren så att den fryser fast en liten stund.' },
    { id: 'uggla', icon: '🦉', name: 'Robotugglan', price: 800, desc: 'Flyger över dig och skjuter fjädrar. Ser skatter på långt håll!' },
  ];
  const petById = Object.fromEntries(PETS.map((d) => [d.id, d]));
  function setPet(acct, id) {
    if (id === null) { acct.pet = null; return { pet: null }; }
    const d = petById[id];
    if (!d) return { error: 'Det husdjuret finns inte.' };
    acct.pets = acct.pets || [];
    if (!acct.pets.includes(id)) {
      if ((acct.coins || 0) < d.price) return { error: `Du behöver ${d.price - (acct.coins || 0)} mynt till.` };
      acct.coins -= d.price;
      acct.pets.push(id);
    }
    acct.pet = id;
    return { pet: id };
  }

  // ---------- Typmästarna ----------
  // En mästare för varje typ: den starkaste roboten av den typen (som en boss, se MASTER_TIER i
  // game.js). Första vinsten mot en mästare ger mynt, en låda och mästarens märke
  // (acct.masters). Alla märken ger Stormästare-priset.
  const MASTER_COINS = 200;
  const MASTER_BOXES = 1;
  const GRANDMASTER_COINS = 2000;
  const GRANDMASTER_BOXES = 5;
  function masterFor(type) {
    const ok = (r) => r.types.includes(type) && !r.monster && !r.boss && !r.secret && !isLimited(r) && !r.mimic && !r.royal
      && r.id !== 'wildcard' && r.rarity !== 'super' && r.rarity !== 'divine';
    const pool = ROBOTS.filter(ok);
    pool.sort((a, b) => (b.types[0] === type) - (a.types[0] === type) || RARITY[b.rarity].rank - RARITY[a.rarity].rank || b.hp - a.hp);
    return pool.length ? pool[0].id : null;
  }
  const MASTERS = Object.keys(TYPES).map((type) => ({ type, opp: masterFor(type) })).filter((m) => m.opp);

  // ---------- Segerdanser ----------
  // Roboten dansar när man vinner. Jubel har alla; de andra köps i Butiken (acct.dances), och
  // man väljer en (acct.dance).
  const DANCES = [
    { id: 'jubel', icon: '🙌', name: 'Jubel', price: 0, desc: 'Båda armarna upp i luften.' },
    { id: 'snurr', icon: '🌀', name: 'Snurren', price: 300, desc: 'Snurrar runt, runt, runt.' },
    { id: 'hopp', icon: '🦘', name: 'Hoppdansen', price: 400, desc: 'Studsar upp och ner av glädje.' },
    { id: 'vinka', icon: '👋', name: 'Vinka', price: 300, desc: 'Vinkar till publiken.' },
    { id: 'flex', icon: '💪', name: 'Muskler', price: 500, desc: 'Visar hur stark den är.' },
    { id: 'robot', icon: '🤖', name: 'Robotdansen', price: 600, desc: 'Den klassiska ryckiga robotdansen.' },
  ];
  const danceById = Object.fromEntries(DANCES.map((d) => [d.id, d]));
  function setDance(acct, id) {
    const d = danceById[id];
    if (!d) return { error: 'Den dansen finns inte.' };
    acct.dances = acct.dances || [];
    if (d.price > 0 && !acct.dances.includes(id)) {
      if ((acct.coins || 0) < d.price) return { error: `Du behöver ${d.price - (acct.coins || 0)} mynt till.` };
      acct.coins -= d.price;
      acct.dances.push(id);
    }
    acct.dance = id;
    return { dance: id };
  }

  // ---------- Dagens hjälte ----------
  // Varje dag är en robot dagens hjälte (samma för alla). Spelar man med den blir den starkare
  // i matchen (game.js) och man får dubbel XP.
  function dailyHero(day) {
    const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !isLimited(r) && !r.mimic && !r.royal && r.id !== 'wildcard');
    return pool[hashName(`hjälte-${day}`) % pool.length].id;
  }

  // ---------- Drönare ----------
  // Köps i Butiken och flyger bredvid ens robot i alla matcher mot AI (se updateDrone i game.js).
  // Man kan äga alla men bara ha en med sig åt gången (acct.drone).
  const DRONES = [
    { id: 'skytt', icon: '🔫', name: 'Skyttedrönaren', price: 500, desc: 'Skjuter ett litet skott mot motståndaren var tredje sekund.' },
    { id: 'lakare', icon: '💚', name: 'Läkardrönaren', price: 500, desc: 'Lagar lite av din robot var fjärde sekund.' },
    { id: 'skold', icon: '🛡', name: 'Sköldrönaren', price: 700, desc: 'Var tionde sekund stoppar den en hel träff åt dig.' },
  ];
  const droneById = Object.fromEntries(DRONES.map((d) => [d.id, d]));
  // id: köp drönaren om man inte har den, annars ta med den (null = ingen drönare).
  function setDrone(acct, id) {
    if (id === null) { acct.drone = null; return { drone: null }; }
    const d = droneById[id];
    if (!d) return { error: 'Den drönaren finns inte.' };
    acct.drones = acct.drones || [];
    if (!acct.drones.includes(id)) {
      if ((acct.coins || 0) < d.price) return { error: `Du behöver ${d.price - (acct.coins || 0)} mynt till.` };
      acct.coins -= d.price;
      acct.drones.push(id);
    }
    acct.drone = id;
    return { drone: id };
  }

  // ---------- Hemliga robotar ----------
  // Hur man låser upp dem. ev kommer från finishMatch (extra = vad klienten säger hände i matchen).
  const SECRET_JUMPS = 100;
  const SECRET_LOSSES = 3;
  const SECRETS = [
    { id: 'skuggis', hint: 'Vinn en match där du slår högst 5 vanliga slag (använd specialattacken!).', check: (a, ev) => ev.won && ev.noPunch },
    { id: 'fenix', hint: 'Vinn en match med mindre än en fjärdedel av livet kvar.', check: (a, ev) => ev.won && ev.lowHp },
    { id: 'hoppsan', hint: `Hoppa ${SECRET_JUMPS} gånger i matcher.`, check: (a) => (a.secretJumps || 0) >= SECRET_JUMPS },
    { id: 'glitch', hint: `Förlora ${SECRET_LOSSES} matcher i rad. (Det är inte så farligt!)`, check: (a) => (a.lossRow || 0) >= SECRET_LOSSES },
    { id: 'karnvakt', hint: 'Rädda Robotstad i Berättelsen.', check: (a) => (a.story || 1) > STORY_TOP || !!a.storyBeaten },
  ];
  function unlockSecrets(acct, ev) {
    acct.secrets = acct.secrets || [];
    const got = [];
    for (const sc of SECRETS) {
      if (acct.secrets.includes(sc.id) || !sc.check(acct, ev)) continue;
      acct.secrets.push(sc.id);
      addRobot(acct, sc.id);
      got.push(sc.id);
    }
    return got;
  }

  // ---------- Överlevnad och minispel ----------
  // Överlevnad: vågor av robotar, fler och starkare för varje våg (sköts i game.js). Klienten
  // säger hur många vågor man klarade; servern begränsar det efter hur lång tid matchen tog.
  const SURVIVAL_COINS = 12;     // per våg
  const SURVIVAL_BOX_EVERY = 5;  // en låda var femte våg
  const SURVIVAL_MAX = 60;
  const SURVIVAL_WAVE_MS = 6000; // en våg tar minst så lång tid
  // Bossrush: alla mystiska bossar efter varandra, och livet kommer inte tillbaka emellan.
  // Klienten säger hur många man besegrade; servern begränsar det efter tiden.
  const BOSSRUSH = ['flicker', 'specter', 'warden', 'nemesis', 'colossus', 'behemoth'];
  const BOSSRUSH_COINS = 60;        // per besegrad boss
  const BOSSRUSH_TOP_COINS = 1000;  // alla besegrade
  const BOSSRUSH_TOP_BOXES = 3;
  const BOSSRUSH_MS = 8000;         // en boss tar minst så lång tid
  const MINIGAMES = [
    { id: 'hinder', icon: '🧗', name: 'Hinderbanan', desc: 'En lång bana full av lava, sågar och studsmattor! Ramlar du i lavan börjar du om från senaste flaggan. Först i mål vinner.' },
    { id: 'sumo', icon: '🥋', name: 'Sumo', desc: 'Putta ner motståndaren från plattformen! Den som ramlar av förlorar.' },
    { id: 'soccer', icon: '⚽', name: 'Robotfotboll', desc: 'Tre mot tre på en stor plan! Slå in bollen i motståndarnas mål — och slåss! Den som dör kommer tillbaka. Först till 3 mål.' },
    { id: 'race', icon: '🏁', name: 'Robotrace', desc: 'Fyra robotar springer mot målet! Hoppa över lådor, studsa på trampoliner och undvik lavan. Knuffa de andra — först i mål vinner.' },
    { id: 'flag', icon: '🚩', name: 'Fånga flaggan', desc: 'Tre mot tre på ett stort fält! Ta den röda flaggan och spring hem. Blir du träffad tappar du den, och den som dör kommer tillbaka. Först till 3.' },
  ];
  const MINIGAME_COINS = 30;

  // ---------- Veckans utmaning ----------
  // Varje vecka en ny regel som gäller båda robotarna (samma för alla, bestämd av veckan) och en
  // stark motståndare. Vinner man får man CHALLENGE_COINS mynt och CHALLENGE_BOXES låda, en gång
  // per vecka (challengeWon = veckan). Själva regeln (storlek, fart, liv ...) sköts i game.js.
  const CHALLENGE_COINS = 300;
  const CHALLENGE_BOXES = 1;
  const CHALLENGE_RULES = [
    { id: 'mini', icon: '🐜', name: 'Pyttestrid', desc: 'Alla robotar är pyttesmå och supersnabba.' },
    { id: 'giant', icon: '🗿', name: 'Jättestrid', desc: 'Alla robotar är jättar med mycket mer liv.' },
    { id: 'common', icon: '⚙', name: 'Bara vanliga', desc: 'Bara vanliga robotar får vara med — både din och motståndarens.' },
    { id: 'energy', icon: '⚡', name: 'Oändlig energi', desc: 'Energin tar aldrig slut: specialattacker hela tiden!' },
    { id: 'glass', icon: '🥚', name: 'Glasrobotar', desc: 'Alla har halva livet. En miss kan avgöra!' },
    { id: 'moon', icon: '🌙', name: 'Månstrid', desc: 'Nästan ingen tyngdkraft — man hoppar jättehögt.' },
    { id: 'turbo', icon: '💨', name: 'Turbo', desc: 'Allt går dubbelt så fort.' },
  ];
  const challengeRule = (week) => CHALLENGE_RULES[(hashName(`regel-${week}`) >>> 0) % CHALLENGE_RULES.length];
  function challengeOpponent(week) {
    const rule = challengeRule(week);
    const pool = ROBOTS.filter((r) => !r.monster && !r.boss && !r.secret && !isLimited(r) && !r.mimic && r.id !== 'wildcard'
      && (rule.id === 'common' ? r.rarity === 'common' : r.rarity === 'epic' || r.rarity === 'legendary'));
    return pool[(hashName(`utmaning-${week}`) >>> 0) % pool.length].id;
  }

  // ---------- Berättelsen ----------
  // Ett äventyr i kapitel: en bit berättelse, en strid, och sedan nästa kapitel. Man spelar dem i
  // ordning (acct.story = nästa kapitel, 1 från början). Varje kapitel ger mynt första gången;
  // sista kapitlet ger också en legendarisk robot och lådor. tier styr hur svår motståndaren är
  // (som tornets våning, se game.js).
  const STORY = [
    { title: 'Larmet i Robotstad', opp: 'pip', tier: 2,
      intro: 'En natt tjuter alla larm i Robotstad. Någon har stulit Kraftkärnan — stenen som ger hela staden ström! Lilla Pip springer därifrån med en blinkande bit i handen.',
      outro: 'Pip piper förskräckt: "Det var inte jag som tog den! Rostkungen tvingade mig att hålla vakt. Han har delat kärnan i sju bitar och gömt dem över hela världen!"' },
    { title: 'Hamnen i dimman', opp: 'ankra', tier: 5,
      intro: 'Första spåret leder till hamnen. I dimman väntar Ankra, Rostkungens tunga vakt, med en kärnbit fastkedjad vid sin ankarkätting.',
      outro: 'Kedjan går av och kärnbiten rullar fram till dina fötter. Ankra muttrar: "Nästa bit finns i Viskande skogen ... om du vågar."' },
    { title: 'Viskande skogen', opp: 'kvist', tier: 8,
      intro: 'Träden viskar och grenarna rör sig. Kvist har vuxit ihop med skogen och gömmer kärnbiten högt uppe i en trädkrona.',
      outro: 'Skogen blir tyst. Kvist böjer sig ner och ger dig biten: "Rostkungen lovade oss evig solsken. Han ljög."' },
    { title: 'Spegelgrottan', opp: 'spegla', tier: 12,
      intro: 'I grottan ser du hundra av dig själv. Bara en av spegelbilderna är Spegla — och den härmar varje rörelse du gör.',
      outro: 'Speglarna spricker en efter en. Längst in, där den sista spegeln satt, lyser nästa kärnbit.' },
    { title: 'Vulkanens hjärta', opp: 'magma', tier: 16,
      intro: 'Det är så varmt att plåten glöder. Magma simmar i lavan och har smält in kärnbiten i sitt eget bröst.',
      outro: 'Magma svalnar och blir till sten. Kärnbiten är varm, men hel. Fem av sju!' },
    { title: 'Stormberget', opp: 'stormdrake', tier: 20,
      intro: 'På bergets topp blixtrar det utan uppehåll. Stormdraken cirklar runt toppen med den sjätte biten fast i klorna.',
      outro: 'Draken landar trött och släpper biten. "Rostkungen väntar i Nattens torn," säger den. "Han har den sista biten — och han vet att du kommer."' },
    { title: 'Nattens torn', opp: 'nattdrake', tier: 26,
      intro: 'Tornet är svart som natten. Vid porten vaktar Nattdraken, Rostkungens allra starkaste krigare.',
      outro: 'Porten öppnas med ett gnisslande. Högst upp i tornet hör du ett långsamt, rostigt skratt ...' },
    { title: 'Rostkungen', opp: 'colossus', tier: 32, boss: true,
      intro: 'Rostkungen reser sig ur sin tron, stor som ett hus. "Du har samlat sex bitar åt mig," mullrar han. "Tack! Nu tar jag dem."',
      outro: 'Rostkungen rasar ihop i en hög av rostiga bultar. Du sätter ihop alla sju bitarna — och Kraftkärnan lyser igen! Hela Robotstad tänds och alla robotar jublar ditt namn. Du är stadens hjälte!' },
  ];
  const STORY_TOP = STORY.length;
  const storyCoins = (ch) => 50 + ch * 25;
  const STORY_TOP_BOXES = 3;
  // Spela berättelsen igen från kapitel 1 (bara när man klarat den). Slutpriset ges bara första
  // gången (storyBeaten), kapitlens mynt varje gång.
  function restartStory(acct) {
    if (!((acct.story || 1) > STORY_TOP)) return { error: 'Du måste klara berättelsen först.' };
    unlockSecrets(acct, {});
    acct.storyBeaten = true;
    acct.story = 1;
    return { story: 1 };
  }

  // ---------- Säsonger ----------
  // Var tredje månad en ny säsong (vinter dec–feb, vår mar–maj, sommar jun–aug, höst sep–nov,
  // i UTC så att klient och server är överens). Varje match ger säsongs-XP (lika mycket som
  // vanlig XP); SEASON_LEVELS nivåer med ett pris var, och allt börjar om nästa säsong.
  const SEASON_LEVELS = 20;
  const SEASON_XP = 100; // per säsongsnivå
  const SEASON_NAMES = { 0: 'Vintern', 1: 'Våren', 2: 'Sommaren', 3: 'Hösten' };

  function seasonOf(now) {
    const d = new Date(now);
    const m = d.getUTCMonth(); // 0 = januari
    const q = Math.floor(((m + 1) % 12) / 3); // dec–feb = 0, mar–maj = 1, ...
    const year = m === 11 ? d.getUTCFullYear() + 1 : d.getUTCFullYear(); // december hör till nästa års vinter
    const endMonth = q * 3 + 2; // första månaden i nästa säsong, räknat från december året innan
    const ends = Date.UTC(year, endMonth, 1);
    return { id: `${year}-${q}`, name: `${SEASON_NAMES[q]} ${year}`, endsInMs: ends - now };
  }

  // Priset för en säsongsnivå: nivå 20 = säsongsskinnet, nivå 10 = en guldlåda, jämna nivåer en
  // låda, udda nivåer mynt.
  function seasonReward(level) {
    if (level === SEASON_LEVELS) return { skin: 'sasong' };
    if (level === 10) return { gold: 1 };
    if (level % 2 === 0) return { boxes: 1 };
    return { coins: 50 + level * 5 };
  }

  function seasonState(acct, now) {
    const s = seasonOf(now);
    if (!acct.season || acct.season.id !== s.id) acct.season = { id: s.id, xp: 0, level: 0 };
    return acct.season;
  }

  // Lägger till säsongs-XP och delar ut priserna för de nivåer man når. Ger [{ level, reward }].
  function addSeasonXp(acct, amount, now) {
    const st = seasonState(acct, now);
    const ups = [];
    st.xp += amount;
    while (st.level < SEASON_LEVELS && st.xp >= SEASON_XP) {
      st.xp -= SEASON_XP;
      st.level += 1;
      const reward = seasonReward(st.level);
      if (reward.coins) addCoins(acct, reward.coins);
      if (reward.boxes) acct.boxes += reward.boxes;
      if (reward.gold) { acct.boxes += 1; acct.goldBoxes = (acct.goldBoxes || 0) + 1; }
      if (reward.skin) { acct.skins = acct.skins || []; if (!acct.skins.includes(reward.skin)) acct.skins.push(reward.skin); }
      ups.push({ level: st.level, reward });
    }
    if (st.level >= SEASON_LEVELS) st.xp = 0;
    return ups;
  }

  function seasonView(acct, now) {
    const s = seasonOf(now);
    const st = acct.season && acct.season.id === s.id ? acct.season : { xp: 0, level: 0 };
    return {
      id: s.id, name: s.name, daysLeft: Math.max(1, Math.ceil(s.endsInMs / 86400000)),
      level: st.level, xp: st.xp, need: SEASON_XP, max: SEASON_LEVELS,
      next: st.level < SEASON_LEVELS ? seasonReward(st.level + 1) : null,
    };
  }

  // ---------- Händelse: Jättebossen ----------
  // De första EVENT_OPEN_MS av varje EVENT_PERIOD_MS kommer en jättebosss till Robotstaden (samma
  // för alla, bestämd av tiden i UTC). Man slåss mot den tillsammans med fyra AI-kompisar (som
  // i en kungastrid, se game.js). Den går bara att besegra en gång per besök (eventBeaten).
  const EVENT_PERIOD_MS = 10 * 60 * 1000; // kommer var tionde minut
  const EVENT_OPEN_MS = 5 * 60 * 1000;    // ... och stannar i fem minuter
  const EVENT_COINS = 150;
  const EVENT_BOXES = 1;

  function eventWindow(now) {
    const id = Math.floor(now / EVENT_PERIOD_MS);
    const into = now - id * EVENT_PERIOD_MS;
    return { id, open: into < EVENT_OPEN_MS, endsInMs: EVENT_OPEN_MS - into, startsInMs: EVENT_PERIOD_MS - into };
  }

  // Vilken gudomlig robot som är jättebossen den här gången.
  function eventBoss(id) {
    const pool = ROBOTS.filter((r) => r.rarity === 'divine' && !r.monster && !r.boss && !r.secret && !isLimited(r));
    return pool[hashName(`jatte-${id}`) % pool.length].id;
  }

  // ---------- Eventpasset ----------
  // Under varje event (se HOLIDAYS) klättrar man på en egen belöningsstege genom att spela:
  // HPASS_LEVELS steg med ett pris var, och sista steget ger eventets gudomliga robot. Passet
  // börjar om när nästa event börjar (id = år + event).
  const HPASS_LEVELS = 12;
  const HPASS_NEED = 10; // poäng per steg
  const HPASS_POINTS = { loss: 1, win: 2, boss: 4 };
  const hpassId = (today, h) => `${today.slice(0, 4)}-${h.id}`;

  function hpassReward(level, h) {
    if (level === HPASS_LEVELS) return { robot: h.prizes.find((p) => p.robot && robotById[p.robot].rarity === 'divine').robot };
    if (level === 6) return { gold: 1 };
    if (level % 3 === 0) return { boxes: 1 };
    if (level % 2 === 1) return { gifts: 1 };
    return { coins: 40 + level * 10 };
  }

  // Ger poäng i passet för eventet som pågår (om något gör det). Ger [{ level, reward }].
  function addHpassPoints(acct, today, points) {
    const h = holidayFor(today);
    if (!h || !isDay(today)) return [];
    const id = hpassId(today, h);
    if (!acct.hpass || acct.hpass.id !== id) acct.hpass = { id, pts: 0, level: 0 };
    const st = acct.hpass;
    const ups = [];
    st.pts += points;
    while (st.level < HPASS_LEVELS && st.pts >= HPASS_NEED) {
      st.pts -= HPASS_NEED;
      st.level += 1;
      const reward = hpassReward(st.level, h);
      if (reward.coins) addCoins(acct, reward.coins);
      if (reward.boxes) acct.boxes += reward.boxes;
      if (reward.gold) { acct.boxes += 1; acct.goldBoxes = (acct.goldBoxes || 0) + 1; }
      if (reward.gifts) addHolidayGift(acct, h.id);
      if (reward.robot) addRobot(acct, reward.robot);
      if (st.level === HPASS_LEVELS) { ensureStats(acct); acct.stats.passes += 1; }
      ups.push({ level: st.level, reward });
    }
    if (st.level >= HPASS_LEVELS) st.pts = 0;
    return ups;
  }

  function hpassView(acct, today, h) {
    const id = hpassId(today, h);
    const st = acct.hpass && acct.hpass.id === id ? acct.hpass : { pts: 0, level: 0 };
    return {
      level: st.level, pts: st.pts, need: HPASS_NEED, max: HPASS_LEVELS,
      steps: Array.from({ length: HPASS_LEVELS }, (_, i) => hpassReward(i + 1, h)),
    };
  }

  // ---------- Världsbossen ----------
  // Varje vecka (måndag–söndag, UTC) kommer en världsboss som ALLA spelare slåss mot
  // tillsammans. Den har WORLDBOSS_HP liv totalt; varje match man spelar mot den drar av den
  // skada man gjorde (servern räknar, se api/match och api/world). När den fallit får alla som
  // hjälpt till hämta ett pris. Bara för inloggade — som gäst finns ingen gemensam boss.
  const WORLDBOSS_HP = 20000;
  const WORLDBOSS_FIGHT_MAX = 1500; // högst så mycket skada per match
  const WORLDBOSS_DPS_MAX = 40;     // ... och högst så mycket per sekund matchen pågick
  const WORLDBOSS_FIGHT_COINS = 15;
  const WORLDBOSS_COINS = 300;
  const WORLDBOSS_BOXES = 2;

  function worldBossOf(week) {
    const pool = ROBOTS.filter((r) => r.rarity === 'divine' && !r.monster && !r.boss && !r.secret && !isLimited(r));
    return pool[hashName(`varldsboss-${week}`) % pool.length].id;
  }

  // Priset när bossen fallit (anropas av servern när den kontrollerat att man hjälpt till).
  function claimWorldBoss(acct, week) {
    acct.wbClaimed = Array.isArray(acct.wbClaimed) ? acct.wbClaimed : [];
    if (acct.wbClaimed.includes(week)) return { error: 'Du har redan hämtat priset för den världsbossen.' };
    acct.wbClaimed = [...acct.wbClaimed, week].slice(-4);
    addCoins(acct, WORLDBOSS_COINS);
    acct.boxes += WORLDBOSS_BOXES;
    ensureStats(acct);
    acct.stats.worldBosses += 1;
    return { medals: awardMedals(acct) };
  }

  // ---------- Turneringen ----------
  // Åtta robotar: du och sju andra (field). Kvartsfinal, semifinal och final, allt svårare (se
  // tourneyTier i game.js) — man möter field[0], field[1] och field[2] i tur och ordning, resten
  // finns med i lottningen. Förlorar man är turneringen slut; vinner man finalen får man pokalen.
  const TOURNEY_ROUNDS = ['Kvartsfinal', 'Semifinal', 'Final'];
  const TOURNEY_COINS = [40, 80]; // för att vinna kvartsfinalen och semifinalen
  const TOURNEY_WIN_COINS = 400;
  const TOURNEY_WIN_BOXES = 2;
  // En ny turnering kan bara startas en gång per TOURNEY_EVERY_MS (samma för alla, i UTC);
  // en som redan pågår kan man spela klart.
  const TOURNEY_EVERY_MS = 5 * 60 * 1000;
  const tourneySlot = (now) => Math.floor(now / TOURNEY_EVERY_MS);

  function newTourney(robotId, rng) {
    const field = [];
    const add = (floor) => {
      for (;;) {
        const r = rollBoxFrom(rng, floor);
        if (r.id !== 'wildcard' && r.id !== robotId && !field.includes(r.id)) { field.push(r.id); return; }
      }
    };
    for (const floor of ['rare', 'epic', 'legendary', 'common', 'common', 'rare', 'rare']) add(floor);
    return { round: 0, field };
  }

  // Efter matchen: en runda vidare, ut, eller pokalen.
  function tourneyResult(acct, match, won, rng, result) {
    const t = acct.tourney;
    if (!t || t.round + 1 !== match.tourney) return; // en gammal match räknas inte
    if (!won) {
      acct.tourney = null;
      result.tourneyOut = match.tourney;
      return;
    }
    result.tourney = match.tourney;
    if (match.tourney < TOURNEY_ROUNDS.length) {
      t.round += 1;
      result.coins += addCoins(acct, TOURNEY_COINS[match.tourney - 1]);
      return;
    }
    let prize = rollBoxFrom(rng, 'legendary'); // pokalen: en legendarisk eller gudomlig robot
    while (prize.id === 'wildcard') prize = rollBoxFrom(rng, 'legendary');
    addRobot(acct, prize.id);
    acct.boxes += TOURNEY_WIN_BOXES;
    result.coins += addCoins(acct, TOURNEY_WIN_COINS);
    result.gained = prize.id;
    result.tourneyWon = true;
    acct.stats.trophies += 1;
    acct.tourney = null;
  }

  // ---------- Medaljer ----------
  // Rena hedersbetygelser — de ger inga mynt eller robotar, bara äran (och en fest). Därför
  // går det bra att "Felfri" bygger på klientens uppgift om att man inte blev träffad.
  // stats räknar vinster av olika slag, se countWin().
  const MEDALS = [
    { id: 'first_win', icon: '🥉', name: 'Första vinsten', desc: 'Vinn din första match.', check: (a) => a.stats.wins >= 1 },
    { id: 'wins50', icon: '🥈', name: 'Rutinerad', desc: 'Vinn 50 matcher.', check: (a) => a.stats.wins >= 50 },
    { id: 'wins250', icon: '🥇', name: 'Veteran', desc: 'Vinn 250 matcher.', check: (a) => a.stats.wins >= 250 },
    { id: 'perfect', icon: '✨', name: 'Felfri', desc: 'Vinn en match utan att bli träffad en enda gång.', check: (a, ev) => ev.won && ev.perfect },
    { id: 'street1', icon: '🚶', name: 'Gatuslagsmål', desc: 'Vinn en robot som går omkring i staden.', check: (a) => a.stats.street >= 1 },
    { id: 'street10', icon: '🏙', name: 'Gatans kung', desc: 'Vinn 10 robotar i staden.', check: (a) => a.stats.street >= 10 },
    { id: 'elite1', icon: '⭐', name: 'Elitjägare', desc: 'Besegra en elitrobot i staden.', check: (a) => a.stats.elite >= 1 },
    { id: 'champion', icon: '👑', name: 'Stadens mästare', desc: 'Besegra stadens mästare.', check: (a) => a.stats.champion >= 1 },
    { id: 'boss', icon: '🔮', name: 'Mystiker', desc: 'Besegra en mystisk robot.', check: (a) => a.stats.boss >= 1 },
    { id: 'royal', icon: '🗡', name: 'Kungadråpare', desc: 'Besegra en kung eller drottningen.', check: (a) => a.stats.royal >= 1 },
    { id: 'tower10', icon: '🗼', name: 'Tornklättrare', desc: 'Klara våning 10 i Utmaningstornet.', check: (a) => (a.tower || 1) > 10 },
    { id: 'tower25', icon: '🌆', name: 'Halvvägs', desc: 'Klara våning 25 i Utmaningstornet.', check: (a) => (a.tower || 1) > 25 },
    { id: 'tower50', icon: '🏆', name: 'Toppen av tornet', desc: 'Klara alla 50 våningar.', check: (a) => (a.tower || 1) > TOWER_TOP },
    { id: 'weekly', icon: '📅', name: 'Veckans hjälte', desc: 'Klara alla 10 våningar i veckans torn.', check: (a, ev) => !!ev.weeklyDone },
    { id: 'tourney', icon: '🏆', name: 'Turneringsvinnare', desc: 'Vinn en hel turnering.', check: (a) => a.stats.trophies >= 1 },
    { id: 'giant', icon: '👹', name: 'Jättedödare', desc: 'Besegra jättebossen i staden.', check: (a) => a.stats.giants >= 1 },
    { id: 'underdog', icon: '💪', name: 'Underdog', desc: 'Besegra en elitrobot, mästaren eller en tornboss med en vanlig robot.', check: (a, ev) => ev.won && ev.underdog },
    { id: 'collector', icon: '📦', name: 'Samlare', desc: 'Äg 25 olika robotar.', check: (a) => Object.keys(a.inv).filter((id) => a.inv[id] > 0).length >= 25 },
    { id: 'level30', icon: '🔥', name: 'Nivå 30', desc: 'Nå nivå 30.', check: (a) => (a.level || 1) >= 30 },
    { id: 'story', icon: '📚', name: 'Robotstads räddare', desc: 'Klara hela Berättelsen.', check: (a) => (a.story || 1) > STORY_TOP || !!a.storyBeaten },
    { id: 'goldleague', icon: '🥇', name: 'Guldliga', desc: 'Nå Guld i ligan.', check: (a) => (a.bestLeague || 0) >= 2 },
    { id: 'holidayboss', icon: '🎉', name: 'Eventjägare', desc: 'Besegra en eventboss (Robottomten, Påskharen, Pumpakungen...).', check: (a) => a.stats.holidayBoss >= 1 },
    { id: 'holidayset', icon: '🎁', name: 'Eventsamlare', desc: 'Äg alla fem robotar från ett event.', check: (a) => HOLIDAYS.some((h) => holidaySet(h).every((id) => (a.inv[id] || 0) > 0)) },
    { id: 'pass', icon: '🎟', name: 'Hela passet', desc: `Klara alla ${HPASS_LEVELS} steg i ett eventpass.`, check: (a) => a.stats.passes >= 1 },
    { id: 'cave', icon: '🕳', name: 'Grottforskare', desc: 'Besegra grottbossen längst in i grottan.', check: (a) => a.stats.caves >= 1 },
    { id: 'night', icon: '🌙', name: 'Nattuggla', desc: 'Vinn en nattrobot i staden.', check: (a) => ROBOTS.some((r) => r.night && (a.inv[r.id] || 0) > 0) },
    { id: 'leviatan', icon: '🌊', name: 'Havets hjälte', desc: 'Besegra Leviatan i undervattensvärlden.', check: (a) => a.stats.leviatan >= 1 },
    { id: 'fisher', icon: '🎣', name: 'Mästerfiskare', desc: 'Fiska upp en havsrobot.', check: (a) => ROBOTS.some((r) => r.sea && (a.inv[r.id] || 0) > 0) },
    { id: 'cards', icon: '🃏', name: 'Kortkung', desc: 'Vinn 10 omgångar i kortspelet.', check: (a) => a.stats.cardWins >= 10 },
    { id: 'haunted', icon: '👻', name: 'Spökjägare', desc: 'Besegra Spökkungen i Spökslottet.', check: (a) => a.stats.hauntedBoss >= 1 },
    { id: 'pirate', icon: '🏴‍☠️', name: 'Piratjägare', desc: 'Besegra Kapten Järnskägg på Skattön.', check: (a) => a.stats.pirateBoss >= 1 },
    { id: 'hatch', icon: '🐲', name: 'Drakmamma', desc: 'Kläck en drake ur ett drakägg.', check: (a) => a.stats.hatched >= 1 },
    { id: 'jungle', icon: '🦖', name: 'Dinojägare', desc: 'Besegra T-Rexus i Dinodjungeln.', check: (a) => a.stats.jungleBoss >= 1 },
    { id: 'time', icon: '⏳', name: 'Tidsresenären', desc: 'Besegra både Svarta riddaren och Omega-AI.', check: (a) => a.stats.pastBoss >= 1 && a.stats.futureBoss >= 1 },
    { id: 'museum', icon: '🦴', name: 'Paleontologen', desc: 'Väck ett skelett i Robotmuseet.', check: (a) => !!(a.museum && a.museum.woken.length) },
    { id: 'ninja', icon: '🥷', name: 'Ninjamästare', desc: 'Ta svart bälte i Ninjaskolan.', check: (a) => (a.ninja || 0) >= 5 },
    { id: 'escape', icon: '🧩', name: 'Utbrytarkungen', desc: 'Ta dig ut ur Flyktrummet.', check: (a) => !!(a.escape && a.escape.done) },
    { id: 'titan', icon: '🗿', name: 'Titanfällare', desc: 'Besegra Titanen, jättebossen i Världsporten.', check: (a) => a.stats.titanBoss >= 1 },
    { id: 'fusion', icon: '⚛️', name: 'Fusionsforskare', desc: 'Hitta tre fusionsrecept i Fusionslabbet.', check: (a) => (a.fusions || []).length >= 3 },
    { id: 'stars5', icon: '🌟', name: 'Femstjärnig', desc: 'Ge en robot fem stjärnor (100 vinster).', check: (a) => Object.values(a.rw || {}).some((w) => w >= STAR_WINS[4]) },
    { id: 'mutant', icon: '🧪', name: 'Mutant', desc: 'Få en robot att mutera.', check: (a) => Object.keys(a.mut || {}).length >= 1 },
    { id: 'finalist', icon: '🏟', name: 'Söndagsmästare', desc: 'Vinn Söndagsfinalen.', check: (a) => (a.finalTrophies || 0) >= 1 },
    { id: 'clanboss', icon: '👥', name: 'Klanhjälte', desc: 'Hjälp din klan att fälla klanbossen.', check: (a) => !!a.cbClaimed },
    { id: 'babygrown', icon: '🍼', name: 'Robotförälder', desc: 'Låt en robotunge växa upp till vuxen.', check: (a) => !!(a.baby && babyStage(a.baby.xp) >= 3) },
    { id: 'chain', icon: '🐉', name: 'Bossjägare', desc: 'Klara alla fem bossar i bossjakten.', check: (a) => count(a, 'bossjagaren') > 0 },
    { id: 'superform', icon: '⚙️', name: 'Superform', desc: 'Lås upp en robots superform.', check: (a) => (a.sf || []).length > 0 },
    { id: 'newyear', icon: '🎆', name: 'Gott nytt år', desc: 'Vinn en nyårsrobot i Nyårsstriden.', check: (a) => ['smallaren', 'konfettibot', 'raketkungen', 'tolvslaget'].some((id) => count(a, id) > 0) },
    { id: 'hill', icon: '👑', name: 'Kullens kung', desc: 'Stå 60 sekunder på kullen i en match.', check: (a) => (a.hillBest || 0) >= 60 },
    { id: 'monthboss', icon: '📅', name: 'Månadsjägare', desc: 'Vinn en av månadens bossar.', check: (a) => ROBOTS.some((r) => r.monthBoss && r.monthBoss <= 12 && count(a, r.id) > 0) },
    { id: 'mtour', icon: '🏆', name: 'Mästarnas mästare', desc: 'Vinn Mästarnas turnering — fem specialmatcher i rad.', check: (a) => ((a.mtour && a.mtour.wins) || 0) >= 1 },
    { id: 'revenge', icon: '😤', name: 'Bosshämnaren', desc: 'Slå en boss som kom tillbaka för att hämnas.', check: (a) => (a.revengeWins || 0) >= 1 },
    { id: 'garden', icon: '🌻', name: 'Trädgårdsmästare', desc: 'Skörda fem gånger i Robotträdgården.', check: (a) => a.stats.harvests >= 5 },
    { id: 'detective', icon: '🕵', name: 'Mästerdetektiven', desc: 'Lös tre mysterier.', check: (a) => a.stats.solved >= 3 },
    { id: 'volcano', icon: '🌋', name: 'Vulkanhjälte', desc: 'Besegra Vulkandraken på Vulkanön.', check: (a) => a.stats.volcanoBoss >= 1 },
    { id: 'petking', icon: '🐾', name: 'Djurtränare', desc: 'Låt ett husdjur växa till sin största form.', check: (a) => Object.values(a.petXp || {}).some((x) => petStage(x) >= 2) },
    { id: 'racer', icon: '🏎', name: 'Racerförare', desc: 'Vinn ett race på Racerbanan.', check: (a) => a.stats.carWins >= 1 },
    { id: 'saga', icon: '📖', name: 'Äventyrare', desc: 'Klara hela Robotens berättelse.', check: (a) => !!a.sagaDone },
    { id: 'ufo', icon: '🛸', name: 'UFO-jägare', desc: 'Jaga bort 10 UFO:n från staden.', check: (a) => a.stats.ufos >= 10 },
    { id: 'evolve', icon: '🧬', name: 'Mega!', desc: 'Utveckla en robot till Mega-form.', check: (a) => Object.values(a.evo || {}).some((s) => s >= 2) },
    { id: 'smith', icon: '⚒', name: 'Smed', desc: 'Smid något i Robotsmedjan.', check: (a) => !!a.forged },
    { id: 'raider', icon: '⚔', name: 'Raidkung', desc: 'Vinn 10 raider mot kompisar.', check: (a) => a.stats.raids >= 10 },
    { id: 'secrets', icon: '🚪', name: 'Hemlighetsjägare', desc: 'Hitta alla hemliga rum i Robotstaden.', check: (a) => SECRET_ROOMS.every((r) => a.rooms && a.rooms[r.id]) },
    { id: 'weather', icon: '⛈', name: 'Vädergud', desc: 'Ha alla fyra väderrobotarna.', check: (a) => ROBOTS.filter((r) => r.weatherBot).every((r) => count(a, r.id) > 0) },
    { id: 'school', icon: '🎓', name: 'Toppelev', desc: 'Träna en robot fullt i alla tre ämnen i Robotskolan.', check: (a) => Object.values(a.school || {}).some((s) => s.str >= SCHOOL_MAX && s.spd >= SCHOOL_MAX && s.hp >= SCHOOL_MAX) },
    { id: 'moon', icon: '🌙', name: 'Månfarare', desc: 'Besegra Månedraken på månen.', check: (a) => a.stats.moonBoss >= 1 },
    { id: 'olympics', icon: '🏅', name: 'Olympisk mästare', desc: 'Ta guld i Robotolympiaden.', check: (a) => a.stats.olympicGold >= 1 },
    { id: 'worldboss', icon: '🌋', name: 'Världsräddare', desc: 'Var med och fäll en världsboss.', check: (a) => a.stats.worldBosses >= 1 },
  ];
  const MEDAL_IDS = new Set(MEDALS.map((m) => m.id));
  const STAT_KEYS = ['wins', 'street', 'elite', 'champion', 'boss', 'royal', 'trophies', 'giants', 'holidayBoss', 'worldBosses', 'passes', 'caves', 'leviatan', 'cardWins', 'moonBoss', 'olympicGold', 'hinder', 'raids', 'volcanoBoss', 'carWins', 'ufos', 'hauntedBoss', 'pirateBoss', 'hatched', 'jungleBoss', 'harvests', 'solved', 'pastBoss', 'futureBoss', 'titanBoss'];
  // (museets skelett räknas i acct.museum.woken)

  function ensureStats(acct) {
    acct.medals = acct.medals || [];
    acct.stats = acct.stats || {};
    for (const k of STAT_KEYS) acct.stats[k] = acct.stats[k] || 0;
  }

  function countWin(acct, match) {
    const s = acct.stats;
    s.wins += 1;
    if (match.street !== undefined) s.street += 1;
    if (match.elite) s.elite += 1;
    if (match.champion) s.champion += 1;
    if (match.boss) s.boss += 1;
    const opp = robotById[match.opp];
    if (match.monster && opp && opp.royal) s.royal += 1;
  }

  // Delar ut de medaljer man just förtjänat. ev: { won, perfect, underdog }. Ger deras id:n.
  function awardMedals(acct, ev = {}) {
    ensureStats(acct);
    const got = MEDALS.filter((m) => !acct.medals.includes(m.id) && m.check(acct, ev)).map((m) => m.id);
    acct.medals.push(...got);
    return got;
  }

  // Startar en match. Insatsen dras direkt, så det går inte att smita undan en förlust. Alla
  // bossar går att utmana när som helst, oavsett nivå, och om och om igen — vilken av dem
  // man möter slumpas. Ingen insats sätts på spel mot en boss. Monster fungerar likadant
  // (monsterId väljer vilket) — helt skild meny, egen ekonomi (se finishMatch), ingen insats.
  // En stadsrobot (mode 'street', target = vilken) går att utmana en stund efter att gänget
  // bytts, så att den man just gått fram till inte försvinner mitt i utmaningen.
  // Trolldrycken (acct.potionOn) dricks i början av matchen, om man har en kvar.
  function startMatch(acct, robotId, mode, rng, target, now = Date.now()) {
    const m = startMatchInner(acct, robotId, mode, rng, target, now);
    if (!m.error && acct.potionOn && mode !== 'mini' && mode !== 'olympics') {
      const left = (acct.potions && acct.potions[acct.potionOn]) || 0;
      if (left > 0) {
        acct.potions[acct.potionOn] = left - 1;
        m.potion = acct.potionOn;
      }
      if (left <= 1) acct.potionOn = null;
    }
    // Robotlotteriets powerup gäller i nästa match.
    if (!m.error && acct.nextPower && mode !== 'mini' && mode !== 'olympics') { m.power = acct.nextPower; acct.nextPower = null; }
    return m;
  }
  function startMatchInner(acct, robotId, mode, rng, target, now = Date.now()) {
    unlockSecrets(acct, {}); // t.ex. Kärnväktaren för den som redan klarat berättelsen
    if (!robotById[robotId] || count(acct, robotId) < 1) return { error: 'Du äger inte den roboten.' };
    if (mode === 'cave') {
      const c = acct.cave;
      if (!c) return { error: 'Gå in i grottan först.' };
      const room = c.rooms[c.at];
      if (room === 'chest') return { error: 'Här finns en kista — öppna den!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: c.opps[c.at], cave: { at: c.at, room } };
    }
    if (SPECIAL_MATCHES.includes(mode)) {
      // Specialmatcherna: en vanlig motståndare men egna regler (se game.js).
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: mode === 'mirror' ? robotId : pickOpponent(robotId, false, rng).id, [mode]: true };
    }
    if (mode === 'masters') {
      const stage = Math.min(MASTERS_MODES.length - 1, (acct.mtour && acct.mtour.stage) || 0);
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: pickOpponent(robotId, false, rng).id, masters: stage + 1, [MASTERS_MODES[stage]]: true };
    }
    if (mode === 'revenge') {
      const rv = revengeOf(acct, now);
      if (!rv) return { error: 'Ingen boss väntar på hämnd just nu.' };
      if (!rv.ready) return { error: `${robotById[rv.id].name} samlar kraft... den kommer snart!` };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: rv.id, revenge: true };
    }
    if (mode === 'month') {
      const mb = monthBossOf(now);
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: mb.boss, month: mb.key, monthArena: mb.arena };
    }
    if (mode === 'hill') {
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: pickOpponent(robotId, false, rng).id, hill: true };
    }
    if (mode === 'newyear') {
      if (!isNewYear(now)) return { error: 'Nyårsstriden är bara mellan 28 december och 6 januari.' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: 'raketkungen', newyear: true, midnight: isMidnightNY(now) };
    }
    if (mode === 'chain') {
      const week = weekOf(now);
      const c = chainState(acct, week);
      if (c.done) return { error: 'Du har klarat veckans bossjakt! En ny jakt börjar på måndag.' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: chainBosses(week)[c.at], chain: c.at + 1, chainWeek: week, chainHp: c.hp };
    }
    if (mode === 'clanboss') {
      const week = weekOf(now);
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: clanBossOf(week), clanboss: week };
    }
    if (mode === 'chaos') {
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: pickOpponent(robotId, false, rng).id, chaos: true };
    }
    if (mode === 'worldboss') {
      const week = weekOf(now);
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: worldBossOf(week), worldboss: week, invasion: bossInvasionAt(now).open };
    }
    if (mode === 'holiday' || mode === 'xmas') {
      const d = new Date(now);
      const h = holidayFor(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`);
      if (!h) return { error: 'Inget event just nu.' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: h.boss, holiday: h.id };
    }
    if (mode === 'street') {
      for (const slot of [now, now - 60 * 1000].map(streetSlot)) {
        const hit = streetChallengers(acct, now, slot).find((r) => r.id === target);
        if (!hit) continue;
        acct.selected = robotId;
        return { robot: robotId, stake: false, opp: target, street: slot, elite: hit.elite, champion: hit.champion };
      }
      return { error: 'Den roboten har gått vidare.' };
    }
    if (mode === 'daily') {
      if (!isDay(target)) return { error: 'Ingen utmaning i dag.' };
      if (acct.dailyWon === target) return { error: 'Du har redan klarat dagens utmaning — en ny kommer i morgon!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: dailyChallenge(target), daily: target };
    }
    if (mode === 'event') {
      const ev = eventWindow(now);
      if (!ev.open) return { error: 'Jättebossen är inte i staden just nu.' };
      if (acct.eventBeaten === ev.id) return { error: 'Du har redan besegrat jättebossen den här gången — den kommer tillbaka om några minuter!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: eventBoss(ev.id), event: ev.id };
    }
    if (mode === 'final') {
      if (!isFinalDay(now)) return { error: 'Söndagsfinalen spelas bara på söndagar.' };
      if (leagueIndex(acct.lp || 0) < FINAL_MIN_LEAGUE) return { error: 'Du måste vara i Guld eller högre i ligan för att få spela finalen.' };
      const week = weekOf(now);
      if (!acct.final || acct.final.week !== week) acct.final = { week, round: 0, field: finalField(rng), out: false, won: false };
      const f = acct.final;
      if (f.out || f.won) return { error: 'Du har redan spelat veckans final. Kom tillbaka nästa söndag!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: f.field[f.round], final: f.round + 1, finalWeek: week };
    }
    if (mode === 'tourney') {
      if (!acct.tourney) {
        const slot = tourneySlot(now);
        if (acct.tourneyStarted === slot) {
          const min = Math.ceil(((slot + 1) * TOURNEY_EVERY_MS - now) / 60000);
          return { error: `Nästa turnering börjar om ${min} ${min === 1 ? 'minut' : 'minuter'}.` };
        }
        acct.tourneyStarted = slot;
        acct.tourney = newTourney(robotId, rng);
      }
      const t = acct.tourney;
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: t.field[t.round], tourney: t.round + 1 };
    }
    if (mode === 'weekly') {
      if (!(acct.level >= TOWER_LEVEL)) return { error: `Veckans torn öppnar på nivå ${TOWER_LEVEL}.` };
      const week = weekOf(now);
      if (!acct.weekly || acct.weekly.week !== week) acct.weekly = { week, floor: 1 }; // ny vecka
      const { floor } = acct.weekly;
      if (floor > WEEKLY_TOP) return { error: 'Du har redan klarat veckans torn — ett nytt kommer på måndag!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: weeklyOpponent(week, floor), weekly: { week, floor } };
    }
    if (mode === 'bossrush') {
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: BOSSRUSH[0], bossrush: true };
    }
    if (mode === 'survival') {
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: pickOpponent(robotId, false, rng).id, survival: true };
    }
    if (mode === 'raid') return { error: 'Logga in för att raida kompisar.' };
    if (mode === 'saga') {
      const ch = acct.saga || 1;
      if (ch > SAGA_TOP) return { error: 'Du har klarat hela äventyret!' };
      const choice = Math.floor(Number(target)) || 0;
      const opt = SAGA[ch - 1].opts[choice];
      if (!opt) return { error: 'Välj vad du vill göra.' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: opt.opp, saga: { ch, choice } };
    }
    if (mode === 'ufo') {
      const inv = invasionAt(now);
      const i = Math.floor(Number(target));
      if (!inv.active) return { error: 'UFO:na har flugit iväg! Nästa invasion kommer snart.' };
      if (!inv.ufos[i]) return { error: 'Det UFO:t finns inte.' };
      if (ufoHits(acct, inv.slot).includes(i)) return { error: 'Det UFO:t har du redan jagat bort!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: 'ufobot', ufo: { slot: inv.slot, i } };
    }
    if (mode === 'champ') {
      const w = champWeekend(now);
      if (!w.active) return { error: 'Helgmästerskapet är bara på lördagar och söndagar.' };
      const st = champState(acct, w.key);
      if (st.played >= CHAMP_MATCHES) return { error: `Du har spelat alla ${CHAMP_MATCHES} matcher den här helgen. Bra kämpat!` };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: champOpponent(w.key, st.played), champ: { key: w.key, n: st.played } };
    }
    if (mode === 'olympics') {
      if (!acct.olympics) acct.olympics = { at: 0, points: 0, results: [] };
      const at = acct.olympics.at;
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: pickOpponent(robotId, false, rng).id, mini: OLYMPICS[at], olympics: at };
    }
    if (mode === 'mini') {
      if (!MINIGAMES.some((m) => m.id === target)) return { error: 'Okänt minispel.' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: pickOpponent(robotId, false, rng).id, mini: target };
    }
    if (mode === 'wchallenge') {
      const week = weekOf(now);
      if (acct.challengeWon === week) return { error: 'Du har redan klarat veckans utmaning — en ny kommer på måndag!' };
      const rule = challengeRule(week);
      if (rule.id === 'common' && robotById[robotId].rarity !== 'common') return { error: 'Den här veckan får bara vanliga robotar vara med. Välj en vanlig robot!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: challengeOpponent(week), wchallenge: { week, rule: rule.id } };
    }
    if (mode === 'master') {
      const m = MASTERS.find((x) => x.type === target);
      if (!m) return { error: 'Den mästaren finns inte.' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: m.opp, master: m.type };
    }
    if (mode === 'story') {
      const ch = acct.story || 1;
      if (ch > STORY_TOP) return { error: 'Du har redan klarat hela berättelsen!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: STORY[ch - 1].opp, story: ch };
    }
    if (mode === 'tower') {
      if (!(acct.level >= TOWER_LEVEL)) return { error: `Utmaningstornet öppnar på nivå ${TOWER_LEVEL}.` };
      const floor = acct.tower || 1;
      if (floor > TOWER_TOP) return { error: 'Du har redan klarat hela tornet!' };
      acct.selected = robotId;
      return { robot: robotId, stake: false, opp: towerOpponent(floor), tower: floor };
    }
    const monsterId = target;
    acct.selected = robotId;
    if (mode === 'boss') {
      return { robot: robotId, stake: false, opp: BOSS_IDS[Math.floor(rng() * BOSS_IDS.length)], boss: true };
    }
    // Lagstrid (target = '3' eller '5'): du och dina AI-kompisar mot lika många motståndare.
    // Servern väljer motståndarlaget (opp + foes), som i en vanlig match.
    if (mode === 'team') {
      const size = Number(target);
      if (!TEAM_SIZES.includes(size)) return { error: 'Lagstrider är 3 mot 3 eller 5 mot 5.' };
      acct.selected = robotId;
      const team = [];
      for (let i = 0; i < size; i++) team.push(pickOpponent(robotId, false, rng).id);
      return { robot: robotId, stake: false, opp: team[0], foes: team.slice(1), team: size };
    }
    if (mode === 'monster') {
      if (!MONSTER_IDS.includes(monsterId)) return { error: 'Okänt monster.' };
      if (robotById[monsterId].moonMonster && !acct.rocket) return { error: 'Du behöver en raket för att komma till månen!' };
      return { robot: robotId, stake: false, opp: monsterId, monster: true };
    }
    // Bolt går aldrig att sätta i insats som sista kopian — man ska alltid ha minst en kvar.
    // Robotbygget sätts aldrig på spel (det är ens eget, och skulle försvinna för gott).
    const canStakeThis = !(robotId === 'bolt' && count(acct, robotId) <= 1) && robotId !== 'bygge' && robotId !== 'ungen';
    const stake = mode === 'stake' && canStake(acct) && canStakeThis;
    if (stake) removeRobot(acct, robotId);
    return { robot: robotId, stake, opp: pickOpponent(robotId, stake, rng).id };
  }

  // Avslutar en match. Varje match ger XP (se xpFor(): mer för svårare motståndare, lite även
  // för en förlust), och vinst ger en låda; i en insatsmatch får du tillbaka insatsen plus
  // motståndarens robot. En bossvinst ger i stället bossens robot (utan den stridstillfälliga
  // boostern) — bossen går att utmana igen när du vill, om och om igen. Förlorar du mot bossen
  // kostar det inget — bara en ny chans.
  // En monstervinst ger varken låda eller robot — bara det bestämda föremålet just det monstret
  // ger (def.drop, aldrig slumpat), plus en chans (SUPER_PIECE_CHANCE) att ÄVEN hitta en del av
  // ett supervapen. Förlorar man kostar det inget, precis som mot en boss.
  // rng behövs för nivåpris/föremål/supervapendel — vänmatcher
  // anropar aldrig den här funktionen. perfect: klienten säger att man inte blev träffad (bara
  // för medaljen Felfri, som inte ger något annat än äran).
  function finishMatch(acct, match, won, rng, today, perfect = false, extra = {}) {
    extra = extra && typeof extra === 'object' ? extra : {};
    if (match.survival) won = Math.floor(Number(extra.waves)) >= 1;
    if (match.bossrush) won = Math.floor(Number(extra.rush)) >= BOSSRUSH.length;
    // Uppdragen: vad hände i matchen?
    const robotDef = robotById[match.robot];
    const oppDef = robotById[match.opp];
    const events = ['play'];
    if (won) {
      events.push('win');
      if (match.monster) events.push('monster');
      if (match.monster && oppDef && oppDef.royal) events.push('royal');
      if (match.boss) events.push('boss');
      if (match.stake) events.push('stake');
      if (match.street !== undefined) events.push('street');
      if (match.elite) events.push('elite');
      if (match.champion) events.push('champion');
      if (match.tower || match.weekly) events.push('tower');
      events.push('typewin', 'raritywin');
      if (robotDef && robotDef.rarity === 'divine') events.push('divinewin');
    }
    const quest = questEvent(acct, events, robotDef);
    const result = finishMatchInner(acct, match, won, rng, today, extra);
    // Ligan: vanliga matcher (mot AI, bossar, insats, torn, stadsrobotar och riktiga spelare).
    if (!match.survival && !match.mini && !match.bossrush && !match.monster && !match.holiday && !match.tourney && !match.worldboss && !match.cave && !match.final) {
      rollLeagueWeek(acct, today);
      const lg = addLeaguePoints(acct, !won ? LEAGUE_POINTS.loss : match.boss ? LEAGUE_POINTS.bossWin : match.stake ? LEAGUE_POINTS.stakeWin : LEAGUE_POINTS.win);
      result.lp = lg.lp;
      result.leagueUp = lg.leagueUp;
    }
    // Vecko- och månadsuppdragen (bara när dagens datum är känt).
    for (const period of ['week', 'month']) {
      if (!today) break;
      const r = periodEvent(acct, today, period, events);
      quest.completed.push(...r.completed);
      if (r.bonusBoxes) result.periodBonus = (result.periodBonus || 0) + r.bonusBoxes;
    }
    result.quests = quest.completed;
    result.newQuests = quest.added;
    result.questBonus = quest.bonus;
    ensureStats(acct);
    if (won) countWin(acct, match);
    if (match.tourney) tourneyResult(acct, match, won, rng, result);
    if (match.final) finalResult(acct, match, won, result);
    // Stjärnor och mutationer: bara riktiga strider med en egen robot.
    if (won && !match.mini && !match.olympics && match.robot) { addRobotWin(acct, match.robot, result); maybeMutate(acct, match.robot, rng, result); }
    // Husdjuret får erfarenhet av att slåss med en, och robotungen växer när den vinner.
    if (won && !match.mini && acct.pet && petById[acct.pet]) {
      acct.petXp = acct.petXp || {};
      const before = petStage(acct.petXp[acct.pet]);
      acct.petXp[acct.pet] = Math.min(1e6, (acct.petXp[acct.pet] || 0) + 2);
      if (petStage(acct.petXp[acct.pet]) > before) result.petGrew = PET_NAMES[acct.pet][petStage(acct.petXp[acct.pet])];
    }
    if (won && match.robot === 'ungen' && acct.baby) {
      const before = babyStage(acct.baby.xp);
      acct.baby.xp = Math.min(100000, acct.baby.xp + 1);
      if (babyStage(acct.baby.xp) > before) result.babyGrew = BABY_STAGES[babyStage(acct.baby.xp)].name;
    }
    if (won && match.chaos) result.coins += addCoins(acct, CHAOS_COINS);
    if (won && SPECIAL_MATCHES.some((k) => match[k])) result.coins += addCoins(acct, FLOOR_COINS);
    // Bossens hämnd: en besegrad boss kommer tillbaka senare (om ingen annan redan väntar).
    if (won && !match.mini && !match.revenge && isBossDef(robotById[match.opp]) && !revengeOf(acct, Date.now())) {
      acct.revenge = { id: match.opp, at: Date.now() + REVENGE_DELAY_MS };
      result.revengeSoon = match.opp;
    }
    if (won && !match.mini && !match.olympics) { const spin = spinLotto(acct, today, rng); if (spin) result.lotto = spin; }
    if (match.olympics !== undefined) olympicsResult(acct, match, won, result);
    if (match.champ) champResult(acct, match, won, perfect === true, result);
    if (match.ufo && won) {
      if (!acct.ufo || acct.ufo.slot !== match.ufo.slot) acct.ufo = { slot: match.ufo.slot, hits: [], claimed: false };
      if (!acct.ufo.hits.includes(match.ufo.i)) {
        acct.ufo.hits.push(match.ufo.i);
        result.coins += addCoins(acct, UFO_COINS);
        result.ufo = match.ufo;
        acct.stats.ufos += 1;
      }
    }
    if (match.saga && won && (acct.saga || 1) === match.saga.ch) {
      const opt = SAGA[match.saga.ch - 1].opts[match.saga.choice];
      acct.saga = match.saga.ch + 1;
      acct.sagaPath = (acct.sagaPath || '') + match.saga.choice;
      result.coins += addCoins(acct, opt.coins);
      if (opt.boxes) acct.boxes += opt.boxes;
      result.saga = { ch: match.saga.ch, coins: opt.coins, boxes: opt.boxes || 0, after: opt.after };
      if (match.saga.ch === SAGA_TOP) acct.sagaDone = true;
    }
    // Husdjuret växer lite av varje vinst det var med på.
    if (won && acct.pet && !match.mini) result.petGrew = addPetXp(acct, acct.pet, 1).grew;
    if (match.event !== undefined && won && acct.eventBeaten !== match.event) {
      acct.eventBeaten = match.event;
      acct.boxes += EVENT_BOXES;
      result.coins += addCoins(acct, EVENT_COINS);
      result.eventWon = true;
      acct.stats.giants += 1;
    }
    const underdog = robotDef && robotDef.rarity === 'common' && (match.elite || (match.tower && oppDef && oppDef.boss));
    // XP och nivåer: varje match ger XP (mer för svårare motståndare), se xpFor().
    ensureXp(acct);
    result.xp = xpFor(match, won);
    if (isDay(today) && match.robot === dailyHero(today)) { result.xp *= 2; result.hero = true; } // dagens hjälte
    result.levelUps = addXp(acct, result.xp, rng);
    result.seasonUps = addSeasonXp(acct, result.xp, Date.now());
    result.passUps = addHpassPoints(acct, today, !won ? HPASS_POINTS.loss : match.holiday ? HPASS_POINTS.boss : HPASS_POINTS.win);
    const weeklyDone = result.weekly === WEEKLY_TOP;
    // Hemliga robotar: hopp räknas (högst 80 per match), och förluster i rad.
    acct.secretJumps = Math.min(1e6, (acct.secretJumps || 0) + Math.max(0, Math.min(80, Math.floor(Number(extra.jumps)) || 0)));
    acct.lossRow = won ? 0 : (acct.lossRow || 0) + 1;
    const fair = !match.survival && !match.mini && !match.bossrush;
    result.secrets = unlockSecrets(acct, { won, noPunch: fair && extra.noPunch === true, lowHp: fair && extra.lowHp === true });
    result.medals = awardMedals(acct, { won, perfect: perfect === true, underdog: !!underdog, weeklyDone });
    return result;
  }

  function finishMatchInner(acct, match, won, rng, today, extra = {}) {
    if (match.cave) {
      // Grottan: vinst = mynt och vidare till nästa rum; förlust = äventyret är slut.
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, cave: match.cave.room };
      const c = acct.cave;
      if (!c || c.at !== match.cave.at) return result; // en gammal match räknas inte
      if (!won) { acct.cave = null; result.caveOver = true; return result; }
      if (match.cave.room === 'boss') {
        result.coins = addCoins(acct, CAVE_BOSS_COINS);
        acct.boxes += CAVE_BOSS_BOXES;
        result.caveDone = true;
        ensureStats(acct);
        acct.stats.caves += 1;
        acct.cave = null;
      } else {
        result.coins = addCoins(acct, CAVE_FIGHT_COINS * (match.cave.room === 'trap' ? 2 : 1));
        c.at += 1;
      }
      return result;
    }
    if (match.worldboss || match.clanboss) {
      // Världsbossen (och klanbossen): lite mynt för att man var med; skadan räknas av servern (api/match).
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0 };
      result.coins = addCoins(acct, WORLDBOSS_FIGHT_COINS * (won ? 3 : 1));
      result.wbDmg = Math.max(0, Math.min(WORLDBOSS_FIGHT_MAX, Math.floor(Number(extra.wbDmg)) || 0));
      return result;
    }
    if (match.masters) {
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, masters: match.masters };
      const ms = acct.mtour || (acct.mtour = { stage: 0, wins: 0 });
      if (!won) { ms.stage = 0; return result; }
      ms.stage = match.masters;
      if (ms.stage >= MASTERS_MODES.length) {
        ms.stage = 0;
        ms.wins = (ms.wins || 0) + 1;
        result.coins = addCoins(acct, MASTERS_COINS);
        acct.boxes += MASTERS_BOXES;
        result.box = true;
        result.mastersDone = true;
      }
      return result;
    }
    if (match.revenge) {
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, revenge: true };
      if (won) {
        acct.revenge = null;
        result.coins = addCoins(acct, REVENGE_COINS);
        acct.boxes += 1;
        result.box = true;
        acct.revengeWins = (acct.revengeWins || 0) + 1;
      }
      return result;
    }
    if (match.month) {
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, month: match.month };
      if (won) {
        result.coins = addCoins(acct, MONTH_COINS);
        if (rng() < MONTH_DIVINE_CHANCE) { addRobot(acct, 'arshjulet'); result.bossWon = 'arshjulet'; }
        else if (rng() < MONTH_BOSS_CHANCE) { addRobot(acct, match.opp); result.bossWon = match.opp; }
      }
      return result;
    }
    if (match.hill) {
      const secs = Math.max(0, Math.min(HILL_TIME, Math.floor(Number(extra.hill)) || 0));
      const result = { won: secs >= HILL_WIN, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, hill: secs };
      result.coins = addCoins(acct, secs * HILL_COINS);
      if (secs >= HILL_BOX_AT) { acct.boxes += 1; result.box = true; }
      if (secs > (acct.hillBest || 0)) { acct.hillBest = secs; result.hillBest = true; }
      return result;
    }
    if (match.newyear) {
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, newyear: true };
      if (won) {
        result.coins = addCoins(acct, NEWYEAR_COINS);
        const prize = newYearPrize(!!match.midnight, rng);
        if (prize) { addRobot(acct, prize); result.bossWon = prize; }
      }
      return result;
    }
    if (match.chain) {
      const c = chainState(acct, match.chainWeek);
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, chain: match.chain };
      if (c.at !== match.chain - 1) return result; // en gammal match
      if (!won) {
        result.chainLost = true;
        acct.chain = { week: c.week, at: 0, hp: 1, best: c.best, done: false };
        return result;
      }
      c.at = match.chain;
      c.hp = Math.max(0.05, Math.min(1, Number(extra.hpLeft) || 0.05));
      if (c.at > c.best) { c.best = c.at; result.coins = addCoins(acct, CHAIN_COINS[c.at - 1]); }
      if (c.at >= CHAIN_LEN) {
        c.done = true;
        acct.boxes += CHAIN_BOXES;
        result.chainDone = true;
        if (count(acct, 'bossjagaren') < 1) { addRobot(acct, 'bossjagaren'); result.gained = 'bossjagaren'; }
      }
      return result;
    }
    if (match.holiday) {
      // Eventbossen: en gåva och mynt vid vinst, och ibland följer bossen med hem.
      const h = holidayById[match.holiday];
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, gifts: 0 };
      if (won && h) {
        result.coins = addCoins(acct, HOLIDAY_COINS);
        addHolidayGift(acct, h.id);
        result.gifts = 1;
        ensureStats(acct);
        acct.stats.holidayBoss += 1;
        if (rng() < HOLIDAY_BOSS_CHANCE) {
          addRobot(acct, h.boss);
          result.bossWon = h.boss;
        }
      }
      return result;
    }
    if (match.bossrush) {
      const n = Math.max(0, Math.min(BOSSRUSH.length, Math.floor(Number(extra.rush)) || 0));
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, bossrush: n };
      result.coins = addCoins(acct, n * BOSSRUSH_COINS);
      if (n > (acct.rushBest || 0)) { acct.rushBest = n; result.rushBest = true; }
      if (n >= BOSSRUSH.length) {
        result.coins += addCoins(acct, BOSSRUSH_TOP_COINS);
        acct.boxes += BOSSRUSH_TOP_BOXES;
        if (!acct.rushBeaten) {
          acct.rushBeaten = true;
          let prize = rollBoxFrom(rng, 'legendary');
          while (prize.id === 'wildcard') prize = rollBoxFrom(rng, 'legendary');
          addRobot(acct, prize.id);
          result.gained = prize.id;
        }
      }
      return result;
    }
    if (match.survival) {
      const waves = Math.max(0, Math.min(SURVIVAL_MAX, Math.floor(Number(extra.waves)) || 0));
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, survival: waves };
      result.coins = addCoins(acct, waves * SURVIVAL_COINS);
      const boxes = Math.floor(waves / SURVIVAL_BOX_EVERY);
      if (boxes) { acct.boxes += boxes; result.survivalBoxes = boxes; }
      if (waves > (acct.survivalBest || 0)) { acct.survivalBest = waves; result.survivalBest = true; }
      return result;
    }
    if (match.mini) {
      const result = { won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null, itemWon: null, coins: 0, mini: match.mini };
      result.coins = addCoins(acct, won ? MINIGAME_COINS : COINS.loss);
      return result;
    }
    if (match.monster) {
      const result = {
        won, stake: false, gained: null, lost: null, box: false, levelUps: [], bossWon: null,
        itemWon: null, superPiece: null, superPieces: 0, superAssembled: null, coins: 0,
      };
      if (won) {
        result.coins = addCoins(acct, robotById[match.opp] && robotById[match.opp].royal ? COINS.royalWin : COINS.monsterWin);
        // Månen: månmonstren ger ibland en rymdrobot, Månedraken oftare (och bara de finaste).
        const oppM = robotById[match.opp];
        if (oppM && oppM.moonMonster && rng() < (oppM.moonBoss ? MOON_BOSS_CHANCE : MOON_ROBOT_CHANCE)) {
          const prize = pickMoonRobot(rng, oppM.moonBoss);
          addRobot(acct, prize);
          result.bossWon = prize;
        }
        if (oppM && oppM.moonBoss) { ensureStats(acct); acct.stats.moonBoss += 1; }
        // Världarna i Världsporten: monstren ger ibland en av världens robotar, bossen oftare.
        for (const w of WORLD_PRIZES) {
          if (!oppM || !oppM[w.monster]) continue;
          if (rng() < (oppM[w.boss] ? w.bossChance : w.chance)) {
            const prize = pickWorldRobot(w.robot, rng, !!oppM[w.boss]);
            addRobot(acct, prize);
            result.bossWon = prize;
          }
          if (oppM[w.boss]) { ensureStats(acct); acct.stats[w.stat] += 1; }
        }
        // Havsmonstren ger ibland en havsrobot (förr fick man dem vid Fiskesjön).
        if (oppM && oppM.ocean && !oppM.oceanBoss && rng() < 0.12) {
          const prize = pickWorldRobot('sea', rng, false);
          addRobot(acct, prize);
          result.bossWon = prize;
        }
        // Alla monster ger lite skrot till Robotsmedjan.
        if (oppM && oppM.monster) result.scrap = addScrap(acct, oppM.boss || oppM.oceanBoss ? 12 : 3);
        // Leviatan, havets boss: 20 % Havskejsaren, annars 40 % Hammarhajen.
        if (robotById[match.opp] && robotById[match.opp].oceanBoss) {
          const roll = rng();
          const prize = roll < 0.2 ? 'havskejsaren' : roll < 0.6 ? 'hammarhajen' : null;
          if (prize) { addRobot(acct, prize); result.bossWon = prize; }
          ensureStats(acct);
          acct.stats.leviatan += 1;
        }
        const drop = robotById[match.opp] && robotById[match.opp].drop;
        if (drop) {
          addEquipment(acct, drop);
          result.itemWon = drop;
        }
        // Kungar, drottningen och dagens jaktbyte ger alltid en supervapendel, de vanliga
        // monstren bara ibland.
        const royal = robotById[match.opp] && robotById[match.opp].royal;
        const hunt = today && match.opp === huntFor(today) && acct.huntDay !== today;
        if (hunt) {
          acct.huntDay = today;
          result.coins += addCoins(acct, HUNT_COINS);
          result.hunt = HUNT_COINS;
        }
        if (royal || hunt || rng() < SUPER_PIECE_CHANCE) {
          // Delen hör till ett supervapen man inte har än (eller, har man alla, vilket som helst).
          const missing = SUPER_WEAPONS.filter((w) => !(acct.equipmentInv[w.id] > 0));
          const pool = missing.length ? missing : SUPER_WEAPONS;
          const w = pool[Math.floor(rng() * pool.length)];
          acct.superPieces = acct.superPieces || {};
          const n = (acct.superPieces[w.id] || 0) + 1;
          result.superPiece = w.id;
          if (n >= w.pieces) {
            delete acct.superPieces[w.id];
            addEquipment(acct, w.id);
            result.superAssembled = w.id;
            result.superPieces = w.pieces;
          } else {
            acct.superPieces[w.id] = n;
            result.superPieces = n;
          }
        }
      }
      return result;
    }
    const result = { won, stake: match.stake, gained: null, lost: null, box: won && match.street === undefined, levelUps: [], bossWon: null, itemWon: null, coins: 0 };
    const teamWin = match.team === 5 ? COINS.team5Win : COINS.team3Win;
    result.coins = addCoins(acct, !won ? COINS.loss : match.boss ? COINS.bossWin : match.stake ? COINS.stakeWin : match.team ? teamWin : COINS.win);
    if (won) {
      // En låda varannan vinst (winsToBox räknar). Stadsrobotarna ger roboten i stället.
      if (match.street === undefined) {
        acct.winsToBox = (acct.winsToBox || 0) + 1;
        if (acct.winsToBox >= WINS_PER_BOX) { acct.winsToBox = 0; acct.boxes += 1; } else result.box = false;
      }
      if (match.master) {
        acct.masters = acct.masters || [];
        result.master = match.master;
        if (!acct.masters.includes(match.master)) {
          acct.masters.push(match.master);
          acct.boxes += MASTER_BOXES;
          result.coins += addCoins(acct, MASTER_COINS);
          result.masterNew = true;
          if (MASTERS.every((m) => acct.masters.includes(m.type))) {
            acct.boxes += GRANDMASTER_BOXES;
            result.coins += addCoins(acct, GRANDMASTER_COINS);
            result.grandmaster = true;
          }
        }
      } else if (match.wchallenge) {
        const { week } = match.wchallenge;
        if (acct.challengeWon !== week) {
          acct.challengeWon = week;
          acct.boxes += CHALLENGE_BOXES;
          result.coins += addCoins(acct, CHALLENGE_COINS);
          result.wchallenge = true;
        }
      } else if (match.story) {
        // Bara om man står på det kapitlet (en gammal match räknas inte två gånger).
        if ((acct.story || 1) === match.story) {
          acct.story = match.story + 1;
          result.story = match.story;
          result.coins += addCoins(acct, storyCoins(match.story));
          if (match.story === STORY_TOP && !acct.storyBeaten) {
            acct.storyBeaten = true;
            let prize = rollBoxFrom(rng, 'legendary');
            while (prize.id === 'wildcard') prize = rollBoxFrom(rng, 'legendary');
            addRobot(acct, prize.id);
            result.gained = prize.id;
            acct.boxes += STORY_TOP_BOXES;
          }
        }
      } else if (match.weekly) {
        // Bara om man står på den våningen samma vecka (en gammal match räknas inte två gånger).
        const { week, floor } = match.weekly;
        if (acct.weekly && acct.weekly.week === week && acct.weekly.floor === floor) {
          acct.weekly = { week, floor: floor + 1 };
          result.weekly = floor;
          result.coins += addCoins(acct, weeklyCoins(floor));
          if (floor === WEEKLY_TOP) {
            let prize = rollBoxFrom(rng, 'legendary');
            while (prize.id === 'wildcard') prize = rollBoxFrom(rng, 'legendary');
            addRobot(acct, prize.id);
            result.gained = prize.id;
            acct.boxes += WEEKLY_TOP_BOXES;
            result.coins += addCoins(acct, WEEKLY_TOP_COINS);
          }
        }
      } else if (match.tower) {
        // Bara om man faktiskt står på den våningen (en gammal match räknas inte två gånger).
        if ((acct.tower || 1) === match.tower) {
          acct.tower = match.tower + 1;
          result.tower = match.tower;
          result.coins += addCoins(acct, match.tower === TOWER_TOP ? TOWER_TOP_COINS : towerCoins(match.tower));
          if (match.tower % TOWER_PRIZE_EVERY === 0) {
            acct.boxes += 1;
            addRobot(acct, match.opp);
            result.gained = match.opp;
          }
        }
      } else if (match.daily) {
        // Bara en gång per dag (en gammal match räknas inte två gånger).
        if (acct.dailyWon !== match.daily) {
          acct.dailyWon = match.daily;
          addRobot(acct, match.opp);
          result.gained = match.opp;
          result.daily = true;
          result.coins += addCoins(acct, DAILY_COINS);
        }
      } else if (match.boss) {
        addRobot(acct, match.opp);
        result.bossWon = match.opp;
      } else if (match.street !== undefined) {
        addRobot(acct, match.opp);
        result.gained = match.opp;
        result.street = true;
        if (match.champion) {
          result.coins += addCoins(acct, CHAMPION_COINS);
          acct.boxes += CHAMPION_BOXES;
          result.champion = true;
        } else if (match.elite) {
          result.coins += addCoins(acct, ELITE_COINS);
          result.elite = true;
        }
        acct.streetBeaten = [...(acct.streetBeaten || []), `${match.street}:${match.opp}`].slice(-STREET_MAX * 2);
      } else if (match.stake) {
        addRobot(acct, match.robot);
        addRobot(acct, match.opp);
        result.gained = match.opp;
      }
    } else if (match.stake) {
      result.lost = match.robot;
    }
    if (!acct.inv[acct.selected]) acct.selected = Object.keys(acct.inv)[0];
    return result;
  }

  function addEquipment(acct, id) {
    acct.equipmentInv[id] = (acct.equipmentInv[id] || 0) + 1;
  }

  // itemId === null tar av det man bär. Man måste äga minst ett exemplar för att bära det.
  function equipItem(acct, itemId) {
    if (itemId === null) {
      acct.equippedItem = null;
      return { equipped: null };
    }
    if (!EQUIPMENT_IDS.has(itemId)) return { error: 'Okänt föremål.' };
    if (!(acct.equipmentInv[itemId] > 0)) return { error: 'Du äger inte det föremålet.' };
    acct.equippedItem = itemId;
    return { equipped: itemId };
  }

  function openBox(acct, rng, today) {
    unlockSecrets(acct, {});
    if (acct.boxes <= 0) return null;
    acct.boxes -= 1;
    const gold = (acct.goldBoxes || 0) > 0;
    if (gold) acct.goldBoxes -= 1;
    questEvent(acct, ['box']);
    if (today) for (const period of ['week', 'month']) periodEvent(acct, today, period, ['box']);
    const prize = gold ? rollBoxFrom(rng, 'epic') : rollBox(rng);
    addRobot(acct, prize.id);
    awardMedals(acct); // Samlare
    return { id: prize.id, n: count(acct, prize.id), gold };
  }

  function claimDaily(acct, today) {
    unlockSecrets(acct, {});
    if (!(today > acct.daily)) return false;
    acct.boxes += 1;
    addCoins(acct, COINS.daily);
    acct.daily = today;
    // Streak: en dag till i rad, eller börja om.
    const st = acct.streak || { last: '', count: 0, best: 0 };
    st.count = st.last === prevDay(today) ? st.count + 1 : 1;
    st.last = today;
    st.best = Math.max(st.best || 0, st.count);
    const coins = addCoins(acct, Math.min(50, 5 * st.count));
    const milestone = STREAK_MILESTONES[st.count] || null;
    if (milestone) {
      acct.boxes += milestone.boxes;
      addCoins(acct, milestone.coins);
      if (milestone.skin) {
        acct.skins = acct.skins || [];
        if (!acct.skins.includes(milestone.skin)) acct.skins.push(milestone.skin);
      }
    }
    st.reward = { coins, milestone: milestone ? st.count : null };
    acct.streak = st;
    return true;
  }

  // Det klienten får se: kontot plus om dagens låda finns att hämta.
  function view(acct, today, minutesToNext) {
    ensureXp(acct);
    bankUpdate(acct, today); // räntan räknas när man tittar
    const level = acct.level || 1;
    return {
      inv: { ...acct.inv },
      boxes: acct.boxes,
      goldBoxes: Math.min(acct.boxes, acct.goldBoxes || 0),
      selected: acct.selected,
      dailyAvailable: today > acct.daily,
      dailyMinutes: minutesToNext,
      level,
      xp: acct.xp || 0,
      xpNeeded: xpNeeded(level),
      wildcardName: acct.wildcardName || null,
      wildcardSpecialType: acct.wildcardSpecialType || null,
      wildcardCustomSpecial: acct.wildcardCustomSpecial || null,
      wildcardColor: acct.wildcardColor || null,
      wildcardHead: acct.wildcardHead || null,
      wildcardExtra: acct.wildcardExtra || null,
      mimikCustom: acct.mimikCustom || null,
      albumClaimed: Array.isArray(acct.albumClaimed) ? [...acct.albumClaimed] : [],
      bygge: acct.bygge || null,
      home: { show: acct.home && Array.isArray(acct.home.show) ? acct.home.show.filter((id) => !id || count(acct, id) > 0) : [] },
      dailyChallenge: isDay(today) ? { day: today, opp: dailyChallenge(today), won: acct.dailyWon === today } : null,
      equipmentInv: { ...(acct.equipmentInv || {}) },
      equippedItem: acct.equippedItem || null,
      superPieces: { ...(acct.superPieces || {}) },
      coins: acct.coins || 0,
      streetBeaten: [...(acct.streetBeaten || [])],
      tower: acct.tower || 1,
      weekly: { week: weekOf(Date.now()), floor: weeklyFloor(acct, weekOf(Date.now())) },
      story: acct.story || 1,
      storyBeaten: !!acct.storyBeaten,
      drones: [...(acct.drones || [])],
      drone: acct.drone || null,
      masters: [...(acct.masters || [])],
      pets: [...(acct.pets || [])],
      pet: acct.pet || null,
      dances: [...(acct.dances || [])],
      dance: acct.dance || 'jubel',
      hero: isDay(today) ? dailyHero(today) : null,
      secrets: [...(acct.secrets || [])],
      secretJumps: acct.secretJumps || 0,
      lossRow: acct.lossRow || 0,
      survivalBest: acct.survivalBest || 0,
      rushBest: acct.rushBest || 0,
      rushBeaten: !!acct.rushBeaten,
      wchallenge: { week: weekOf(Date.now()), rule: challengeRule(weekOf(Date.now())).id, opp: challengeOpponent(weekOf(Date.now())), won: acct.challengeWon === weekOf(Date.now()) },
      tourney: acct.tourney ? { round: acct.tourney.round, field: [...acct.tourney.field] } : null,
      eventBeaten: acct.eventBeaten || 0,
      tourneyStarted: acct.tourneyStarted || 0,
      winsToBox: acct.winsToBox || 0,
      season: seasonView(acct, Date.now()),
      medals: [...(acct.medals || [])],
      stats: { ...(acct.stats || {}) },
      quests: questView(acct),
      weekQuests: periodView(acct, today, 'week'),
      monthQuests: periodView(acct, today, 'month'),
      streak: acct.streak ? { count: acct.streak.last === today || acct.streak.last === prevDay(today) ? acct.streak.count : 0, best: acct.streak.best || 0, reward: acct.streak.last === today ? acct.streak.reward || null : null } : { count: 0, best: 0, reward: null },
      robotLv: { ...(acct.robotLv || {}) },
      skins: [...(acct.skins || [])],
      robotSkin: { ...(acct.robotSkin || {}) },
      sets: setsStatus(acct),
      hunt: { id: huntFor(today), done: acct.huntDay === today, coins: HUNT_COINS },
      league: leagueView(acct.lp || 0),
      holiday: holidayView(acct, today),
      cave: acct.cave ? { rooms: acct.cave.rooms, opps: acct.cave.opps, at: acct.cave.at } : null,
      quizLeft: QUIZ_MAX - (acct.quizDay === today ? acct.quizRight || 0 : 0),
      night: isNight(Date.now()),
      treasure: isDay(today) ? treasureSpots(today).map((p, i) => ({ ...p, i, found: !!(acct.treasure && acct.treasure.day === today && acct.treasure.found.includes(i)) })) : [],
      fishLeft: FISH_MAX - (acct.fishDay === today ? acct.fishN || 0 : 0),
      cardWinsLeft: CARD_MAX - (acct.cardDay === today ? acct.cardWins || 0 : 0),
      defenseBest: acct.defenseBest || 0,
      cards: acct.cards ? cardsView(acct.cards) : null,
      rocket: !!acct.rocket,
      wheelDone: acct.wheelDay === today,
      mazeDone: acct.mazeDay === today,
      petXp: acct.petXp || {},
      eggs: acct.eggs || 0,
      eggFound: acct.eggDay === today ? acct.eggFound : [],
      hatch: acct.hatch || null,
      games: acct.games || {},
      potions: acct.potions || {},
      potionOn: acct.potionOn || null,
      heliFound: acct.heli && acct.heli.day === today ? acct.heli.found : [],
      dig: acct.dig && acct.dig.day === today ? acct.dig : null,
      nmarket: acct.nmarket || null,
      garden: acct.garden || Array(GARDEN_PLOTS).fill(null),
      car: carView(acct),
      revenge: acct.revenge || null,
      revengeWins: acct.revengeWins || 0,
      mtour: { stage: (acct.mtour && acct.mtour.stage) || 0, wins: (acct.mtour && acct.mtour.wins) || 0 },
      lotto: acct.lotto || null,
      nextPower: acct.nextPower || null,
      hillBest: acct.hillBest || 0,
      sf: acct.sf || [],
      chain: acct.chain || null,
      tw: acct.tw || [],
      twOn: acct.twOn || null,
      cbClaimed: acct.cbClaimed || null,
      baby: acct.baby || null,
      rw: acct.rw || {},
      mut: acct.mut || {},
      aiStyle: acct.aiStyle || AI_STYLE_DEFAULT,
      finalTrophies: acct.finalTrophies || 0,
      final: acct.final || null,
      fusions: acct.fusions || [],
      leagueWeek: leagueWeekView(acct, today),
      santa: santaState(acct, today),
      escape: acct.escape && acct.escape.week === weekKey(today) ? acct.escape : null,
      ninja: acct.ninja || 0,
      ninjaBest: acct.ninjaBest || {},
      fossilDug: acct.fossil && acct.fossil.day === today ? acct.fossil.dug : [],
      museum: museumState(acct),
      detective: acct.detective && acct.detective.day === today ? acct.detective : { day: today, tries: 0, solved: false },
      petPlay: acct.petPlay || {},
      carBest: acct.carBest || null,
      carDone: acct.carDay === today,
      waterBest: acct.waterBest || 0,
      waterDone: acct.waterDay === today,
      ufo: acct.ufo || null,
      champ: acct.champ || null,
      saga: acct.saga || 1,
      sagaPath: acct.sagaPath || '',
      sagaDone: !!acct.sagaDone,
      scrap: acct.scrap || 0,
      evo: acct.evo || {},
      school: acct.school || {},
      rooms: acct.rooms || {},
      olympics: acct.olympics ? { at: acct.olympics.at, points: acct.olympics.points, results: acct.olympics.results } : null,
      bank: acct.bank ? { coins: acct.bank.coins, lastInterest: acct.bank.lastInterest || 0 } : { coins: 0, lastInterest: 0 },
      zoo: acct.zoo || [],
    };
  }

  // Döper jokerroboten — gäller alla kopior man äger, de delar namn precis som alla andra
  // robotar är identiska kopior av sin typ.
  function nameWildcard(acct, name) {
    if (count(acct, 'wildcard') < 1) return { error: 'Du äger inte den roboten än.' };
    const clean = cleanName(name);
    if (!clean) return { error: 'Namnet måste vara 1–20 tecken (bokstäver, siffror, mellanslag).' };
    acct.wildcardName = clean;
    return { name: clean };
  }

  // Väljer jokerns attack rakt av, i stället för att låta namnet avgöra den. type === null
  // (eller 'auto') återställer till namn-styrt läge.
  function chooseWildcardSpecial(acct, type) {
    if (count(acct, 'wildcard') < 1) return { error: 'Du äger inte den roboten än.' };
    if (type === null || type === 'auto') {
      acct.wildcardSpecialType = null;
      return { type: null };
    }
    if (typeof type !== 'string' || !WILDCARD_SPECIAL_TYPES.has(type)) return { error: 'Okänd attack.' };
    acct.wildcardSpecialType = type;
    return { type };
  }

  // Sätter en fritt beskriven attack (tolkad av Claude från spelarens egen text, se game.js) —
  // vinner över både namnet och ett ev. listval. type === null rensar bort den och går
  // tillbaka till namn/listval igen. Bygger och validerar via customWildcardSpecial, så ett
  // ogiltigt eller korrupt förslag kan aldrig komma in i kontot.
  function setCustomWildcardSpecial(acct, type, name, desc, dmg, heal, types) {
    if (count(acct, 'wildcard') < 1) return { error: 'Du äger inte den roboten än.' };
    if (type === null) {
      acct.wildcardCustomSpecial = null;
      return { special: null };
    }
    const special = customWildcardSpecial(type, name, desc, dmg, heal, types);
    if (!special) return { error: 'Kunde inte tolka ett giltigt attackslag.' };
    acct.wildcardCustomSpecial = special;
    return { special };
  }

  // Sätter hur jokern (och därmed dess attackeffekter, som ärver robotens egen färg) ser ut.
  // hex === null återställer till standardfärgen.
  // ---------- Mimik: beskriv din egen ----------
  // Den som äger Mimik beskriver den med egna ord ("en jättestor röd robot med krona och gula
  // ögon som är snabb och skjuter eld"), och describeMimik() läser ut utseende, storlek, styrka
  // och specialattack ur orden. Bara texten sparas; servern läser den på samma sätt, så det går
  // inte att fuska till mer än MIMIK_POINTS styrkepoäng (högst MIMIK_MAX_STAT i varje).
  const MIMIK_POINTS = 12;
  const MIMIK_MAX_STAT = 8;
  const MIMIK_TEXT_MAX = 200;
  const MIMIK_ATTACK_MAX = 100;

  const MIMIK_COLORS = [
    [/röd|rött|röda/, 'röd', '#ff3b3b'], [/blå/, 'blå', '#3b7bff'], [/grön/, 'grön', '#3ddc84'],
    [/gul(?!d)|gult|gula/, 'gul', '#ffd93d'], [/lila|violett/, 'lila', '#b46bff'], [/rosa/, 'rosa', '#ff8ac0'],
    [/orange/, 'orange', '#ff8a1a'], [/svart/, 'svart', '#1e1e28'], [/vit(?!t?en)|vitt|vita/, 'vit', '#f2f4f8'],
    [/guld|gyllene/, 'guld', '#ffcf3a'], [/silver/, 'silver', '#c8ccd4'], [/turkos/, 'turkos', '#3ee8ff'],
    [/brun/, 'brun', '#8a5a2a'], [/grå/, 'grå', '#8a92a6'],
  ];
  const MIMIK_HEADS = [
    [/krona|kung|drottning/, 'crown', 'krona'], [/horn/, 'horn', 'horn'], [/ett öga|enögd|cyklop/, 'cyclops', 'ett stort öga'],
    [/kupol|glashuvud|glaskupa/, 'dome', 'kupol'], [/huva|luva|kåpa/, 'hood', 'huva'],
    [/fyrkant|kantig|låd/, 'box', 'fyrkantigt huvud'], [/rund/, 'round', 'runt huvud'],
  ];
  const MIMIK_EXTRAS = [
    [/kanon/, 'cannon', 'kanon'], [/jetpack|raket|jetmotor/, 'jet', 'jetpack'], [/tagg|pigg/, 'spikes', 'taggar'],
    [/cape|mantel|slänga/, 'cape', 'mantel'], [/antenn/, 'antenna', 'antenn'], [/sköld/, 'shield', 'sköld'],
    [/fena|fenor|haj/, 'fins', 'fenor'], [/axelskydd|stora axlar|axlar/, 'shoulders', 'stora axlar'],
    [/frågetecken/, 'question', 'frågetecken'],
  ];
  const MIMIK_SIZES = [[/jätte|enorm|gigant|gigantisk/, 1.4, 'jättestor'], [/stor(?!m)/, 1.2, 'stor'], [/pytte|mini|minimal/, 0.8, 'pytteliten'], [/liten|små/, 0.9, 'liten']];
  const MIMIK_STAT_WORDS = {
    hp: /tålig|tank|tjock|pansar|hållbar|mycket liv|seg/g,
    speed: /snabb|kvick|flink|rapp|blixtsnabb/g,
    punch: /stark|slår hårt|kraftig|muskl|krossa|farlig|dödlig/g,
  };
  const MIMIK_ATTACK_TYPES = [
    [/eld|brinn|flamm|lava|\bhet\b|hetta/, 'eld'], [/(?:^|\s)is(?!tället)|isig|frost|snö|kyla|frys/, 'is'], [/blixt|åsk|elektr|ström|\bel\b/, 'elektrisk'],
    [/vatten|våg|hav|regn/, 'vatten'], [/gräs|växt|blad|skog|träd/, 'gräs'], [/gift/, 'gift'], [/sten|klipp|berg/, 'sten'],
    [/jord|sand|mark/, 'mark'], [/skugg|mörk|natt/, 'mörk'], [/spöke/, 'spöke'], [/flyg|vind|storm|luft/, 'flygande'],
    [/stål|metall|järn/, 'stål'], [/magi|psyk|tanke|hjärn/, 'psykisk'], [/glitter|regnbåg|älva|\bfe\b/, 'fe'],
    [/karate|kampsport|slåss/, 'strid'], [/insekt|spindel|kryp/, 'kryp'], [/drak/, 'drake'],
  ];

  // Mimiks egna attacker: ett ord om hur attacken fungerar väljer en av spelets attacksorter
  // (TYPE_DEFAULTS), med vanlig skada för den sorten. Mimik får aldrig en annan robots attack —
  // antingen härmar den, eller så får den en egen. word = ordet listan i byggaren skriver in,
  // noun = det attackens namn byggs av ("Eld" + "klot"), desc = vad den gör.
  // Ordningen spelar roll när två ord börjar på samma ställe (laserspår före laser).
  const MIMIK_MECHANICS = [
    { re: /drakandning|andas eld|eldkägla|sprutar eld/, mech: 'firebreath', word: 'drakandning', noun: 'andning', desc: 'Sprutar en kägla framåt som bränner om och om igen.' },
    { re: /laserfält|laserspår|lasermatta/, mech: 'lasertrail', word: 'laserspår', noun: 'laserspår', desc: 'Allt du går på i fyra sekunder blir ett laserfält som bränner.' },
    { re: /laser|stråle/, mech: 'beam', word: 'stråle', noun: 'stråle', desc: 'En blixtsnabb stråle långt fram.' },
    { re: /kulspruta|maskingevär|snabba skott/, mech: 'burst', word: 'kulspruta', noun: 'kulspruta', desc: 'Tre snabba skott i rad.' },
    { re: /hagel|solfjäder|tre skott/, mech: 'spread', word: 'hagel', noun: 'hagel', desc: 'Tre skott i solfjäder.' },
    { re: /prickskott|prickskytt|krypskytt|siktar/, mech: 'snipe', word: 'prickskott', noun: 'prickskott', desc: 'Siktar med laser och träffar hårt.' },
    { re: /stötvåg|markvåg/, mech: 'shockwave', word: 'stötvåg', noun: 'stötvåg', desc: 'Stötvågor längs marken.' },
    { re: /granat|kastar/, mech: 'lob', word: 'granat', noun: 'granat', desc: 'En granat i en båge som exploderar.' },
    { re: /\bmina\b|minor|fälla/, mech: 'mine', word: 'mina', noun: 'mina', desc: 'En mina som smäller när motståndaren kommer nära.' },
    { re: /giftmoln|gasmoln|\bmoln\b/, mech: 'poison', word: 'giftmoln', noun: 'moln', desc: 'Ett moln som skadar hela tiden.' },
    { re: /bumerang|skiva/, mech: 'boomerang', word: 'bumerang', noun: 'bumerang', desc: 'En skiva som svänger tillbaka.' },
    { re: /krok|drar in/, mech: 'grapple', word: 'krok', noun: 'krok', desc: 'Drar in motståndaren och slår till.' },
    { re: /meteorregn|meteorer/, mech: 'meteor', word: 'meteorregn', noun: 'meteorregn', desc: 'Sju meteorer faller där motståndaren står.' },
    { re: /meteor|jättesmäll/, mech: 'meteorslam', word: 'meteor', noun: 'meteor', desc: 'En jättesmäll ovanifrån där motståndaren står.' },
    { re: /svart hål|virvel/, mech: 'blackhole', word: 'svart hål', noun: 'virvel', desc: 'Suger in motståndaren och imploderar.' },
    { re: /vargar|hundar/, mech: 'wolves', word: 'vargar', noun: 'vargar', desc: 'Tre vargar jagar motståndaren.' },
    { re: /rötter|lianer/, mech: 'roots', word: 'rötter', noun: 'rötter', desc: 'Rötter håller fast motståndaren.' },
    { re: /jordbävning/, mech: 'quake', word: 'jordbävning', noun: 'bävning', desc: 'Tre skalv över hela banan — den som står på marken tar skada.' },
    { re: /tidvatten|vattenvägg/, mech: 'tide', word: 'tidvatten', noun: 'flod', desc: 'Vattenväggar sköljer över banan.' },
    { re: /ljuspelare|pelare från himlen/, mech: 'orbital', word: 'ljuspelare', noun: 'pelare', desc: 'Tre ljuspelare slår ner från himlen.' },
    { re: /ljusring/, mech: 'halo', word: 'ljusring', noun: 'ring', desc: 'En ring längs golvet som skadar och läker dig.' },
    { re: /rusar|tacklar|stormar fram/, mech: 'dash', word: 'rusar', noun: 'rusning', desc: 'Rusar fram och slår till.' },
    { re: /teleport|försvinner/, mech: 'teleport', word: 'teleport', noun: 'steg', desc: 'Teleporterar bakom motståndaren.' },
    { re: /fryser|isar fast/, mech: 'freeze', word: 'fryser', noun: 'frysning', desc: 'Fryser motståndaren en stund.' },
    { re: /suger liv|vampyr|blodsug/, mech: 'drain', word: 'vampyr', noun: 'sug', desc: 'Ett slag som lagar dig.' },
    { re: /slagstorm|många slag|slagserie/, mech: 'flurry', word: 'slagserie', noun: 'slagserie', desc: 'Fyra snabba slag i följd.' },
    { re: /krossar|hammare|tungt slag/, mech: 'smash', word: 'hammare', noun: 'krossare', desc: 'Ett tungt slag med lång räckvidd.' },
    { re: /utplån|förinta|superslag/, mech: 'annihilate', word: 'superslag', noun: 'superslag', desc: 'Ett förödande slag som kastar iväg motståndaren.' },
    { re: /kraftfält|skyddsbubbla/, mech: 'barrier', word: 'skyddsbubbla', noun: 'skydd', desc: 'Osårbar en stund och lagar lite liv.' },
    { re: /spegel|studsar tillbaka/, mech: 'reflect', word: 'spegel', noun: 'spegel', desc: 'Skickar tillbaka skott i två sekunder.' },
    { re: /kontring|kontrar|motattack/, mech: 'counter', word: 'kontring', noun: 'kontring', desc: 'Osårbar en kort stund och slår tillbaka.' },
    { re: /överladd|turbo/, mech: 'overdrive', word: 'turbo', noun: 'turbo', desc: 'Snabbare och starkare i fem sekunder.' },
    { re: /tidsstopp|stoppar tiden|urverk/, mech: 'timestop', word: 'tidsstopp', noun: 'tidsstopp', desc: 'Tiden går långsamt för motståndaren i en cirkel.' },
    { re: /kedja/, mech: 'tether', word: 'kedja', noun: 'kedja', desc: 'Binder fast motståndaren med en kedja.' },
    { re: /skott|skjuter|kula|klot|boll/, mech: 'projectile', word: 'skjuter', noun: 'klot', desc: 'Ett stort skott rakt fram.' }, // sist: "skott" finns i andra ord
  ];
  // När attacktexten inte har något av attackorden ovan: vardagliga ord som ändå säger hur
  // den ska fungera ("sparkar", "kastar bananer", "läker sig"). Första träffen i listan vinner.
  const MIMIK_GUESSES = [
    [/läk|hela|plåster|liv tillbaka/, 'drain'],
    [/skydd|sköld|osårbar|bubbla|gömmer/, 'barrier'],
    [/regn|faller|ovanifrån|himlen/, 'meteor'],
    [/explo|bomb|spräng|smäll/, 'lob'],
    [/kasta|släng|slänga|kast/, 'lob'],
    [/suger|drar till sig|magnet/, 'blackhole'],
    [/spark|knytnäv|boxa|slå|slag|bit|klös|klo|nyp/, 'flurry'],
    [/snabb|fart|springer/, 'overdrive'],
    [/fast|fånga|nät|lim|klister/, 'tether'],
    [/sjung|skrik|vrål|ljud|musik/, 'shockwave'],
    [/djur|monster|robotar|kompisar|hjälpare/, 'wolves'],
  ];
  // Listan som visas i Mimik-byggaren.
  const MIMIK_ATTACKS = MIMIK_MECHANICS.map(({ re, mech, word, desc }) => ({ re, mech, word, desc }));
  const ELEMENT_PREFIX = {
    eld: 'Eld', is: 'Is', elektrisk: 'Blixt', vatten: 'Vatten', gräs: 'Löv', gift: 'Gift', sten: 'Sten', mark: 'Jord',
    mörk: 'Skugg', spöke: 'Spök', flygande: 'Vind', stål: 'Stål', psykisk: 'Tanke', fe: 'Glitter', strid: 'Kamp', kryp: 'Insekts', drake: 'Drak', normal: 'Energi',
  };

  function cleanMimikText(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MIMIK_TEXT_MAX);
  }

  // Läser en beskrivning. Ger bygget och en lista över vad som förstods (för att visa).
  function describeMimik(rawText, rawAttack) {
    const text = cleanMimikText(rawText);
    const t = ` ${text.toLowerCase()} `;
    const understood = [];
    const build = { text, scale: 1, hp: 4, speed: 4, punch: 4, special: 'mimic', color: null, accent: null, eye: null, head: null, extra: null, name: null };

    // Färger: "<färg> ögon" blir ögonen, den första andra färgen kroppen och nästa detaljerna.
    const eyeMatch = t.match(/(\S+)\s+ögon/);
    const eyeColor = eyeMatch && MIMIK_COLORS.find(([re]) => re.test(eyeMatch[1]));
    if (eyeColor) { build.eye = eyeColor[2]; understood.push(`${eyeColor[1]}a ögon`); }
    const rest = eyeMatch ? t.replace(eyeMatch[0], ' ') : t;
    const colors = MIMIK_COLORS
      .map(([re, name, hex]) => ({ name, hex, at: rest.search(re) }))
      .filter((c) => c.at >= 0)
      .sort((a, b) => a.at - b.at);
    if (colors[0]) { build.color = colors[0].hex; understood.push(`${colors[0].name} kropp`); }
    if (colors[1]) { build.accent = colors[1].hex; understood.push(`${colors[1].name} detaljer`); }

    const head = MIMIK_HEADS.find(([re]) => re.test(t));
    if (head) { build.head = head[1]; understood.push(head[2]); }
    const extra = MIMIK_EXTRAS.find(([re]) => re.test(t));
    if (extra) { build.extra = extra[1]; understood.push(extra[2]); }
    const size = MIMIK_SIZES.find(([re]) => re.test(t));
    if (size) { build.scale = size[1]; understood.push(size[2]); }

    // Styrka: varje ord om liv, fart eller slag väger lite mer; tolv poäng fördelas efter det.
    const weight = { hp: 1, speed: 1, punch: 1 };
    let any = false;
    for (const k of Object.keys(weight)) {
      const n = (t.match(MIMIK_STAT_WORDS[k]) || []).length;
      weight[k] += n * 2;
      if (n) any = true;
    }
    if (any) {
      const sum = weight.hp + weight.speed + weight.punch;
      for (const k of Object.keys(weight)) build[k] = Math.min(MIMIK_MAX_STAT, Math.round((MIMIK_POINTS * weight[k]) / sum));
      while (build.hp + build.speed + build.punch > MIMIK_POINTS) {
        const k = ['hp', 'speed', 'punch'].sort((a, b) => build[b] - build[a])[0];
        build[k] -= 1;
      }
      understood.push(['tålig', 'snabb', 'slår hårt'].filter((w, i) => build[['hp', 'speed', 'punch'][i]] >= 5).join(' och ') || 'jämn styrka');
    }

    // Specialattack. Med en egen attacktext (rutan "Mimiks attack") blir DET man skrev
    // attacken: namnet, beskrivningen och elementet kommer från texten, och sättet den fungerar
    // på från ett attackord i den — eller en gissning (MIMIK_GUESSES), och annars en av alla
    // attacksorter vald av texten själv, så att vad man än skriver blir en egen attack. Utan
    // attacktext läses attacken ur robotbeskrivningen som förut ("härma", ett attackord, ett element).
    const attackText = cleanMimikText(rawAttack).slice(0, MIMIK_ATTACK_MAX);
    if (attackText) build.attack = attackText;
    const at = ` ${attackText.toLowerCase()} `;
    const src = attackText ? at : t;
    const firstElement = (s) => MIMIK_ATTACK_TYPES
      .map(([re, type]) => [type, s.search(re)])
      .filter(([, i]) => i >= 0)
      .sort((a, b) => a[1] - b[1])
      .map(([type]) => type)[0];
    const element = firstElement(src) || (attackText ? firstElement(t) : null);
    const found = MIMIK_MECHANICS
      .map((m) => ({ m, i: src.search(m.re) }))
      .filter((x) => x.i >= 0)
      .sort((a, b) => a.i - b.i)[0];
    let mech = found ? found.m : null;
    if (!mech && attackText) {
      const guess = MIMIK_GUESSES.find(([re]) => re.test(at));
      mech = guess ? MIMIK_MECHANICS.find((m) => m.mech === guess[1])
        : firstElement(at) ? MIMIK_MECHANICS[MIMIK_MECHANICS.length - 1] // bara "is" = ett isskott
          : MIMIK_MECHANICS[hashName(attackText) % MIMIK_MECHANICS.length];
    }
    if (!mech && element) mech = MIMIK_MECHANICS[MIMIK_MECHANICS.length - 1]; // bara "eld" = ett eldskott
    const nameRe = /attack(?:en)?\s+(?:som\s+)?heter\s+([A-Za-zÅÄÖåäö]{2,16}(?:\s[A-Za-zÅÄÖåäö]{2,16})?)/i;
    const attackName = (attackText && attackText.match(/(?:^|\s)heter\s+([A-Za-zÅÄÖåäö]{2,16}(?:\s[A-Za-zÅÄÖåäö]{2,16})?)/i)) || text.match(nameRe);
    if (/härma/.test(src)) {
      understood.push('härmar motståndarens attack');
    } else if (mech) {
      const type = element || 'normal';
      const cap = (s) => s[0].toUpperCase() + s.slice(1);
      // Utan "heter …" blir de första orden i attacktexten namnet (som får plats).
      let short = '';
      for (const w of attackText.replace(/^(?:(?:jag|en|ett|min|mitt|mina|den|det|attacken|attack)\s+)+/i, '').split(' ')) {
        if (`${short} ${w}`.trim().length > 24) break;
        short = `${short} ${w}`.trim();
      }
      const name = attackName ? cap(attackName[1]) : short ? cap(short) : ELEMENT_PREFIX[type] + mech.noun;
      const base = TYPE_DEFAULTS[mech.mech];
      build.special = 'custom';
      build.customSpecial = customWildcardSpecial(mech.mech, name, attackText || mech.desc, base.dmg, base.heal, [type]);
      understood.push(`egen attack: ${name} (${TYPES[type].label})`);
      if (attackText) understood.push(`fungerar som: ${mech.word}`);
    }

    // Hur den är byggd (ritas i render3d.js buildRobot): kropp, ben, armar, vingar, svans.
    const parts = {};
    const part = (key, value, re, label) => { if (!parts[key] && re.test(t)) { parts[key] = value; understood.push(label); } };
    part('arms', 'four', /fyra armar|många armar|fler armar/, 'fyra armar');
    part('arms', 'long', /långa armar/, 'långa armar');
    part('arms', 'short', /korta armar/, 'korta armar');
    part('legs', 'wheels', /hjul/, 'hjul');
    part('legs', 'tracks', /larvband|bandvagn/, 'larvband');
    part('legs', 'long', /långa ben|\blång\b|\bhög\b/, 'lång (långa ben)');
    part('legs', 'short', /korta ben|\bkort\b|\blåg\b/, 'kort (korta ben)');
    part('body', 'thin', /smal|tunn|mager/, 'smal kropp');
    part('body', 'wide', /tjock|bred|fet|klumpig/, 'tjock kropp');
    part('wings', true, /vinge|vingar/, 'vingar');
    part('tail', true, /svans/, 'svans');
    if (Object.keys(parts).length) build.parts = parts;

    const named = text.match(/(?<!attack\S*\s+(?:som\s+)?)heter\s+([A-Za-zÅÄÖåäö]{2,16})/); // inte attackens namn
    if (named) { build.name = named[1][0].toUpperCase() + named[1].slice(1); understood.push(`heter ${build.name}`); }
    return { build, understood };
  }

  // Ett sparat bygge läses alltid om från texten (så att ingen kan spara egna siffror).
  const cleanMimik = (c) => (c && typeof c.text === 'string' && (c.text.trim() || (typeof c.attack === 'string' && c.attack.trim())) ? describeMimik(c.text, c.attack).build : null);

  // Mimiks def med bygget: utseende, namn, storlek, styrka och specialattack.
  function mimikDef(base, c) {
    if (!c) return base;
    const out = {
      ...base, scale: c.scale * 1.05, hp: 80 + c.hp * 8, speed: 190 + c.speed * 12, punch: 5 + c.punch,
      color: c.color || base.color, accent: c.accent || base.accent, eye: c.eye || base.eye,
      head: c.head || base.head, extra: c.extra || base.extra, name: c.name || base.name,
      shimmer: !c.color, // egen färg = ingen regnbåge
      parts: c.parts || null,
    };
    if (c.special === 'custom' && c.customSpecial) {
      out.special = c.customSpecial; // en egen, påhittad attack
      out.types = c.customSpecial.types || base.types;
      out.mimic = false;
    }
    return out;
  }

  function setMimikCustom(acct, text, attack) {
    if (count(acct, 'mimik') < 1) return { error: 'Du äger inte Mimik än.' };
    const clean = cleanMimikText(text);
    if (!clean && !cleanMimikText(attack)) return { error: 'Skriv en beskrivning av din Mimik först.' };
    const { build, understood } = describeMimik(clean, attack);
    acct.mimikCustom = build;
    return { mimik: build, understood };
  }

  function setWildcardColor(acct, hex) {
    if (count(acct, 'wildcard') < 1) return { error: 'Du äger inte den roboten än.' };
    if (hex === null) {
      acct.wildcardColor = null;
      return { color: null };
    }
    const clean = cleanColor(hex);
    if (!clean) return { error: 'Ogiltig färg.' };
    acct.wildcardColor = clean;
    return { color: clean };
  }

  // Jokerns huvudform/extradetalj — rent kosmetiskt (ritas i game.js' drawRobot, påverkar
  // ingenting i striden). hex === null återställer till standardformen/-detaljen.
  function setWildcardHead(acct, head) {
    if (count(acct, 'wildcard') < 1) return { error: 'Du äger inte den roboten än.' };
    if (head === null) {
      acct.wildcardHead = null;
      return { head: null };
    }
    if (typeof head !== 'string' || !HEAD_SHAPES.includes(head)) return { error: 'Okänd huvudform.' };
    acct.wildcardHead = head;
    return { head };
  }

  function setWildcardExtra(acct, extra) {
    if (count(acct, 'wildcard') < 1) return { error: 'Du äger inte den roboten än.' };
    if (extra === null) {
      acct.wildcardExtra = null;
      return { extra: null };
    }
    if (typeof extra !== 'string' || !EXTRA_FEATURES.includes(extra)) return { error: 'Okänd detalj.' };
    acct.wildcardExtra = extra;
    return { extra };
  }

  // ---------- Världsdelar ----------
  // Varje världsdel kan ha en beskyddare: en riktig spelare, som bara kan bli av med titeln
  // genom att förlora en live-match mot en annan spelare (aldrig mot AI). Världsdelarna låses
  // upp med nivå, så ju högre nivå du har desto mer av världen får du veta om.
  // x/y är var på kartan (i procent) världsdelen ligger.
  const CONTINENTS = [
    { id: 'europa', name: 'Europa', emoji: '🏰', level: 1, x: 47, y: 14 },
    { id: 'afrika', name: 'Afrika', emoji: '🦁', level: 3, x: 47, y: 50 },
    { id: 'asien', name: 'Asien', emoji: '🐉', level: 5, x: 74, y: 22 },
    { id: 'nordamerika', name: 'Nordamerika', emoji: '🗽', level: 8, x: 15, y: 18 },
    { id: 'sydamerika', name: 'Sydamerika', emoji: '🌋', level: 12, x: 23, y: 58 },
    { id: 'oceanien', name: 'Oceanien', emoji: '🦘', level: 16, x: 80, y: 62 },
    { id: 'antarktis', name: 'Antarktis', emoji: '🐧', level: 20, x: 50, y: 86 },
  ];
  const continentById = Object.fromEntries(CONTINENTS.map((c) => [c.id, c]));

  return {
    RARITY, ROBOTS, robotById, rankOf, BOSS_IDS, MONSTER_IDS, trapZ,
    CONTINENTS, continentById,
    EQUIPMENT, SUPER_WEAPONS, SUPER_PIECE_CHANCE, addEquipment, equipItem,
    ARENAS, arenaById, pickArena,
    TYPES, typeMultiplier,
    WILDCARD_SPECIALS, wildcardSpecialFor, TYPE_DEFAULTS, customWildcardSpecial, robotProfile, TYPE_TRAITS,
    HEAD_SHAPES, EXTRA_FEATURES,
    newAccount, sanitize, count, total, canStake, addRobot, removeRobot,
    rollBox, rollBoxFrom, pickOpponent, startMatch, finishMatch, openBox, claimDaily, view, nameWildcard,
    chooseWildcardSpecial, setCustomWildcardSpecial, setWildcardColor, setWildcardHead, setWildcardExtra,
    MIMIK_POINTS, MIMIK_MAX_STAT, MIMIK_TEXT_MAX, MIMIK_ATTACK_MAX, describeMimik, mimikDef, setMimikCustom, MIMIK_ATTACKS, albumPages, claimAlbum, ALBUM_COINS, ALBUM_BOXES, dailyChallenge, DAILY_COINS, setHome, HOME_SLOTS, MEDALS, CLANWAR_COINS, CLANWAR_BOXES, setBygge, byggeDef, BYGGE_ATTACKS,
    xpNeeded, addXp, xpFor, XP,
    TRADE_VALUE, tradeValue, canTradeFor, trade,
    SHOP_ITEMS, COINS, buyItem, BOX_PRICES, buyBox, TEAM_SIZES,
    QUEST_POOL, questEvent, questView,
    STREET_SLOT_MS, ELITE_LEVEL, CHAMPION_LEVEL, streetSlot, streetRobots, streetChallengers,
    TOWER_LEVEL, TOWER_TOP, TOWER_PRIZE_EVERY, towerOpponent, towerCoins,
    MEDALS, awardMedals,
    WEEKLY_TOP, WEEKLY_TOP_COINS, WEEKLY_TOP_BOXES, weekOf, weeklyOpponent, weeklyFloor,
    CHALLENGE_RULES, CHALLENGE_COINS, CHALLENGE_BOXES, challengeRule, challengeOpponent,
    STORY, STORY_TOP, storyCoins, STORY_TOP_BOXES, restartStory,
    PETS, petById, setPet,
    MASTERS, MASTER_COINS, MASTER_BOXES, GRANDMASTER_COINS, GRANDMASTER_BOXES, DANCES, danceById, setDance, dailyHero,
    DRONES, droneById, setDrone, SECRETS, SECRET_JUMPS, SECRET_LOSSES, unlockSecrets,
    BOSSRUSH, BOSSRUSH_COINS, BOSSRUSH_TOP_COINS, BOSSRUSH_TOP_BOXES, BOSSRUSH_MS,
    SURVIVAL_COINS, SURVIVAL_BOX_EVERY, SURVIVAL_MAX, SURVIVAL_WAVE_MS, MINIGAMES, MINIGAME_COINS,
    TOURNEY_ROUNDS, TOURNEY_COINS, TOURNEY_WIN_COINS, TOURNEY_WIN_BOXES,
    TOURNEY_EVERY_MS, tourneySlot,
    WINS_PER_BOX,
    EVENT_COINS, EVENT_BOXES, eventWindow, eventBoss, CHAMPION_BOXES,
    SEASON_LEVELS, seasonOf, seasonReward, seasonView, addSeasonXp,
    ROBOT_MAX_LV, upgradeCost, levelUpDef, upgradeRobot,
    SKINS, skinById, buySkin, setSkin,
    ITEM_LOOK, SETS, setsStatus, huntFor, HUNT_COINS, STREAK_MILESTONES,
    LEAGUES, LEAGUE_POINTS, leagueView, addLeaguePoints,
    HOLIDAYS, holidayById, holidayFor, holidayView, holidaySet, claimAdvent, openGift, HOLIDAY_COINS,
    HPASS_LEVELS, HPASS_POINTS, addHpassPoints,
    isNight, CAVE_ROOMS, CAVE_FIGHT_COINS, CAVE_BOSS_COINS, CAVE_BOSS_BOXES, startCave, leaveCave, openCaveChest,
    QUIZ_COINS, QUIZ_MAX, quizQuestion, newQuiz, answerQuiz,
    EVO_STAGES, EVO_COPIES, canEvolve, evolveRobot, evoDef, friendDef, MELT_SCRAP, FORGE, forgeItem, meltRobot,
    MAZE_COINS, mazeFor, claimMaze, RAID_COINS, RAID_MAX,
    VOLCANO_ROBOT_CHANCE, VOLCANO_BOSS_CHANCE, PET_STAGES, PET_NAMES, PET_PLAY_MS, PET_PLAY_XP, petStage, playPet,
    isLimited, isWorldMonster, SPECIAL_MATCHES, MASTERS_MODES, MASTERS_COINS, MASTERS_BOXES, FLOOR_COINS, REVENGE_COINS, REVENGE_DELAY_MS, revengeOf, isBossDef, MONTH_COINS, MONTH_NAMES, monthBossOf, LOTTO, LOTTO_PER_DAY, HILL_TIME, HILL_WIN, HILL_COINS, HILL_BOX_AT, NEWYEAR_COINS, isNewYear, isMidnightNY, CHAIN_LEN, CHAIN_COINS, CHAIN_BOXES, chainBosses, SUPERFORM_COST, unlockSuperform, ARENA_OWNER_COINS, warArena, shelfOf, TYPE_WEAPONS, TYPE_WEAPON_PRICE, typeWeaponById, buyTypeWeapon, equipTypeWeapon, CLANBOSS_HP, CLANBOSS_COINS, clanBossOf, claimClanBoss, CHAOS_COINS, BABY_COST, BABY_STAGES, babyStage, babyDef, makeBaby, STAR_WINS, starsFor, MUTATIONS, mutationById, AI_STYLE_KEYS, AI_STYLE_DEFAULT, setAiStyle, FINAL_ROUNDS, FINAL_MIN_LEAGUE, FINAL_COINS, FINAL_WIN_COINS, isFinalDay, bossInvasionAt, FUSIONS, FUSION_COST, fusionFor, fuseRobots, LEAGUE_WEEK_REWARDS, LEAGUE_DECAY, claimLeagueWeek, isWarWeekend, isSantaSeason, isChristmasEve, SANTA_RUN_MAX, SANTA_DAY_MAX, SANTA_COIN, santaDeliver, santaOpen, ESCAPE_COINS, escapeRoomFor, escapeFinish, NINJA_BELTS, NINJA_GROUND, NINJA_SPEED, ninjaCourse, ninjaMinSecs, ninjaFinish, FOSSILS_PER_DAY, BONE_PARTS, SKELETONS, fossilsFor, digFossil, wakeSkeleton, CAR_PARTS, CAR_COLORS, CAR_PAINT_COST, buyCarPart, paintCar, GARDEN_PLOTS, SEEDS, seedById, plantSeed, harvestPlot, mysteryFor, detectiveGuess, DETECTIVE_TRIES, DETECTIVE_COINS, WORLD_PRIZES, EGG_SPOTS, EGGS_PER_DAY, EGGS_TO_HATCH, HATCH_MS, eggsFor, findEgg, startHatch, claimHatch,
    SCORE_GAMES, finishScoreGame, POTIONS, potionById, brewPotion, setPotion, HELI_CHESTS, HELI_COINS, heliFor, heliChest,
    ISLAND_W, ISLAND_H, DIG_TRIES, DIG_COINS, islandFor, digIsland, NIGHT_ITEMS, NIGHT_ROLLS, nightKey, nightOffers, nightState, nightBuy, nightDice, isNight,
    CAR_COINS, finishCarRace, WATER_MAX_COINS, finishWaterSlide,
    INVASION_GOAL, UFO_COINS, invasionAt, ufoHits, claimInvasion,
    CHAMP_MATCHES, CHAMP_COINS, champWeekend, champState, champOpponent, SAGA, SAGA_TOP, sagaRestart,
    WEATHER_SLOT_MS, cityWeather, weatherBotFor, WHEEL, spinWheel, SCHOOL_MAX, SCHOOL_SUBJECTS, schoolCost, trainRobot, schoolDef,
    SECRET_ROOMS, SECRET_COINS, enterSecretRoom,
    ROCKET_PRICE, MOON_ROBOT_CHANCE, MOON_BOSS_CHANCE, buildRocket, OLYMPICS, OLYMPIC_MEDALS, redeemCode,
    BANK_RATE, BANK_MAX_INTEREST, bankUpdate, bankMove, ZOO_SIZE, setZoo,
    FISH_TABLE, FISH_MAX, FISH_WINDOW_MS, castFish, reelFish,
    DEFENSE_WAVE_MS, DEFENSE_COINS, DEFENSE_BOX_EVERY, DEFENSE_MAX, startDefense, finishDefense,
    TREASURE_COUNT, TREASURE_COINS, treasureSpots, digTreasure,
    CARD_HAND, CARD_COINS, CARD_MAX, cardPower, startCards, playCard,
    WORLDBOSS_HP, WORLDBOSS_FIGHT_MAX, WORLDBOSS_DPS_MAX, WORLDBOSS_COINS, WORLDBOSS_BOXES, worldBossOf, claimWorldBoss,
  };
});
