// 3D-rendering med three.js. Spelet räknar fortfarande i samma 2D-koordinater som förut
// (x åt höger, y nedåt, golvet på FLOOR) — den här filen översätter bara varje bildruta till
// en 3D-scen: x blir X, höjden över golvet blir Y, och djupet Z är rent utseende. Simuleringen
// (och därmed vänmatcherna) påverkas inte alls. Saknas WebGL eller three.js ger init() null
// och game.js ritar med den gamla 2D-koden i stället.
(function () {
  'use strict';
  const W = 960;
  const H = 540;
  const FLOOR = 450;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const wx = (x) => x - W / 2;
  const wy = (y) => FLOOR - y;

  // ---------- Robotmodellen ----------
  // Byggs ur samma def som 2D-roboten: färger, huvudform, extra. Framåt är +X lokalt, upp är +Y,
  // fötterna står på Y = 0. Måtten är samma "pixlar" som i 2D-ritningen.
  let ENV_TEX = null;
  function makeMaterials(def) {
    // Ett skin (se SKINS i shared.js) ändrar hur ytan ser ut: blank metall, neonkanter, kristall.
    const sk = (def.skin && def.skin.mat) || {};
    const std = (color) => new THREE.MeshStandardMaterial({
      color, metalness: sk.metalness !== undefined ? sk.metalness : 0.55, roughness: sk.roughness !== undefined ? sk.roughness : 0.3, envMap: ENV_TEX, envMapIntensity: 0.8,
    });
    const additive = (opacity) => new THREE.MeshBasicMaterial({
      color: def.eye, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const M = {
      body: std(def.color),
      dark: std(def.accent),
      eye: new THREE.MeshBasicMaterial({ color: def.eye }),
      gold: std('#ffd93d'),
      glow: new THREE.MeshBasicMaterial({ color: def.eye, transparent: true, opacity: 0.7, depthWrite: false }),
      line: additive(0.9), // energilinjerna på kroppen
      thrust: additive(0.8), // jetflammorna under fötterna
    };
    if (sk.tint) { // guld: lyser svagt i sin egen färg, annars blir blank metall mörk utan något att spegla
      M.body.emissive.set(def.color); M.body.emissiveIntensity = sk.tint;
      M.dark.emissive.set(def.accent); M.dark.emissiveIntensity = sk.tint;
    }
    if (sk.neon) { M.dark.emissive.set(def.accent); M.dark.emissiveIntensity = 1.3; }
    if (sk.crystal) {
      for (const k of ['body', 'dark']) {
        M[k].metalness = 0.1;
        M[k].roughness = 0.05;
        M[k].emissive.set('#7fd8ff');
        M[k].emissiveIntensity = 0.25;
        M[k].userData.baseOpacity = 0.6;
      }
    }
    return M;
  }

  // Det föremål roboten bär syns på den: skor, rustning, handskar, hjälm, krona, vingar,
  // en svävande kärna, en axelkanon eller en hammare (se ITEM_LOOK i shared.js).
  function buildGear(gear, inner, upper, legs, fists, head) {
    const mat = new THREE.MeshStandardMaterial({ color: gear.color, metalness: 0.6, roughness: 0.3, emissive: gear.color, emissiveIntensity: 0.25 });
    const glow = new THREE.MeshBasicMaterial({ color: gear.color, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
    const out = { mat, glow, orb: null };
    switch (gear.look) {
      case 'boots':
        for (const leg of legs) {
          leg.pivot.add(mesh(box(25, 14, 19), mat, 3, -33, 0));
          leg.pivot.add(mesh(box(26, 2.5, 20), glow, 3, -41, 0)); // lysande sula
        }
        break;
      case 'armor':
        upper.add(mesh(box(47, 30, 37), mat, 0, 78, 0));
        upper.add(mesh(box(48, 3, 38), glow, 0, 93, 0));
        for (const z of [-22, 22]) upper.add(mesh(sphere(10), mat, 0, 92, z)); // axelskydd
        break;
      case 'gloves':
        for (const fist of fists) {
          fist.add(mesh(sphere(10), mat));
          const cuff = mesh(new THREE.TorusGeometry(9, 1.6, 6, 16), glow, 0, 6, 0);
          cuff.rotation.x = Math.PI / 2;
          fist.add(cuff);
        }
        break;
      case 'helmet': {
        const cap = mesh(new THREE.SphereGeometry(19, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat, 0, 112, 0);
        head.add(cap);
        head.add(mesh(box(6, 5, 22), glow, 15, 112, 0));
        break;
      }
      case 'crown': {
        head.add(mesh(cyl(13, 13, 6), mat, 0, 128, 0));
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          head.add(mesh(cone(3, 11, 6), mat, Math.cos(a) * 11, 136, Math.sin(a) * 11));
          head.add(mesh(sphere(1.8), glow, Math.cos(a) * 13, 128, Math.sin(a) * 13));
        }
        break;
      }
      case 'wings':
        for (const side of [-1, 1]) {
          const w = mesh(box(2, 40, 22), glow, -22, 100, side * 18);
          w.rotation.x = side * 0.6;
          w.rotation.z = 0.4;
          upper.add(w);
        }
        break;
      case 'cannon': {
        const g = new THREE.Group();
        g.position.set(-10, 100, -20);
        g.rotation.z = 0.6;
        g.add(mesh(cyl(6, 6, 30), mat, 0, 12, 0), mesh(cyl(4, 4, 4), glow, 0, 28, 0));
        upper.add(g);
        break;
      }
      case 'hammer': {
        const g = new THREE.Group();
        g.position.set(-24, 75, 0);
        g.rotation.z = -0.5;
        g.add(mesh(cyl(2, 2, 60, 8), mat, 0, 0, 0), mesh(box(14, 24, 14), mat, 0, 32, 0), mesh(box(15, 3, 15), glow, 0, 32, 0));
        upper.add(g);
        break;
      }
      default: { // orb: en lysande kärna som svävar runt roboten
        const orb = new THREE.Group();
        orb.add(mesh(sphere(5), glow), mesh(new THREE.TorusGeometry(8, 1, 6, 20), mat));
        inner.add(orb);
        out.orb = orb;
      }
    }
    return out;
  }

  function mesh(geo, mat, x = 0, y = 0, z = 0) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    return m;
  }

  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const sphere = (r) => new THREE.SphereGeometry(r, 20, 14);
  const cyl = (rt, rb, h, seg = 16) => new THREE.CylinderGeometry(rt, rb, h, seg);
  const cone = (r, h, seg = 12) => new THREE.ConeGeometry(r, h, seg);

  function questionSprite(color) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const c = cv.getContext('2d');
    c.font = 'bold 54px ui-monospace, Menlo, monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.shadowColor = color;
    c.shadowBlur = 8;
    c.fillStyle = color;
    c.fillText('?', 32, 34);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), transparent: true }));
    s.scale.set(36, 36, 1);
    return s;
  }

  function buildHead(def, M, root) {
    const head = new THREE.Group();
    root.add(head);
    const visor = (x, y, w, h, d) => head.add(mesh(box(w, h, d), M.eye, x, y, 0));
    switch (def.head) {
      case 'box':
        head.add(mesh(box(30, 26, 28), M.body, 0, 109, 0));
        visor(14, 109.5, 4, 9, 20);
        break;
      case 'dome': {
        const g = new THREE.SphereGeometry(18, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
        head.add(mesh(g, M.body, 0, 96, 0));
        visor(13, 105, 6, 7, 16);
        break;
      }
      case 'round':
        head.add(mesh(sphere(15), M.body, 0, 110, 0));
        head.add(mesh(sphere(5), M.eye, 12, 110, 0));
        break;
      case 'cyclops':
        head.add(mesh(box(32, 26, 28), M.body, 0, 109, 0));
        const ring = mesh(cyl(9, 9, 4), M.dark, 16, 109, 0);
        ring.rotation.z = Math.PI / 2;
        head.add(ring);
        head.add(mesh(sphere(6), M.eye, 18, 109, 0));
        break;
      case 'horn': {
        head.add(mesh(box(30, 24, 26), M.body, 0, 108, 0));
        visor(14, 108, 4, 8, 18);
        for (const z of [-8, 8]) {
          const h = mesh(cone(4, 18), M.dark, -2, 128, z);
          h.rotation.x = z > 0 ? 0.25 : -0.25;
          head.add(h);
        }
        break;
      }
      case 'crown': {
        head.add(mesh(sphere(15), M.body, 0, 110, 0));
        visor(12, 112, 6, 6, 14);
        const gold = M.gold;
        head.add(mesh(cyl(12, 12, 6), gold, 0, 124, 0));
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2;
          head.add(mesh(cone(3.5, 12, 6), gold, Math.cos(a) * 10, 132, Math.sin(a) * 10));
        }
        break;
      }
      case 'santa': { // tomteluva: rött huvud, vit kant och en vit tofs
        head.add(mesh(sphere(15), M.body, 0, 108, 0));
        visor(12, 109, 6, 6, 14);
        const brim = mesh(new THREE.TorusGeometry(14, 4, 8, 24), M.dark, 0, 118, 0);
        brim.rotation.x = Math.PI / 2;
        head.add(brim);
        const hat = mesh(cone(13, 30, 16), M.body, -4, 134, 0);
        hat.rotation.z = 0.45;
        head.add(hat);
        head.add(mesh(sphere(5), M.dark, -15, 146, 0));
        break;
      }
      case 'bunny': { // haröron
        head.add(mesh(sphere(15), M.body, 0, 109, 0));
        head.add(mesh(sphere(4.5), M.eye, 12, 111, -5));
        head.add(mesh(sphere(4.5), M.eye, 12, 111, 5));
        for (const z of [-6, 6]) {
          const ear = mesh(cyl(4, 5, 28, 10), M.body, -2, 136, z);
          ear.rotation.x = z * 0.04;
          head.add(ear);
          head.add(mesh(box(1.5, 20, 4), M.dark, 2.5, 136, z));
        }
        break;
      }
      case 'pumpkin': { // pumpahuvud med lysande ögon och stjälk
        const p = mesh(sphere(17), M.body, 0, 110, 0);
        p.scale.set(1, 0.85, 1.1);
        head.add(p);
        visor(15, 114, 3, 6, 5);
        head.add(mesh(box(3, 6, 5), M.eye, 15, 114, 9));
        head.add(mesh(box(3, 6, 5), M.eye, 15, 114, -9));
        head.add(mesh(box(3, 4, 18), M.eye, 15.5, 103, 0));
        head.add(mesh(cyl(2.5, 3, 9, 6), M.dark, 0, 128, 0));
        break;
      }
      default: { // huva
        const g = mesh(cone(19, 40, 16), M.dark, -2, 114, 0);
        g.rotation.z = 0.25;
        head.add(g);
        visor(13, 111, 4, 5, 16);
      }
    }
    return head;
  }


  // ---------- Gudomliga robotar: vingar, gloria, svävande stenar och förmörkelse ----------
  const glowMat = (color, opacity = 0.8) => new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const shiny = (color, emissive, ei = 0.6) => new THREE.MeshStandardMaterial({
    color, emissive, emissiveIntensity: ei, metalness: 0.6, roughness: 0.3, transparent: true,
  });

  // En mjuk rund glöd (för sprites): stops = [[0, 'rgba(...)'], [1, 'rgba(...)']].
  function radialTex(stops) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const c = cv.getContext('2d');
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, col] of stops) g.addColorStop(at, col);
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(cv);
  }
  const glowSprite = (tex, color = '#ffffff') => new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  let CORONA_TEX = null;
  let SOFT_TEX = null;
  const coronaTex = () => CORONA_TEX || (CORONA_TEX = radialTex([
    [0, 'rgba(255,255,255,0)'], [0.32, 'rgba(255,255,255,0)'], [0.36, 'rgba(255,240,255,1)'],
    [0.45, 'rgba(190,110,255,0.8)'], [0.7, 'rgba(110,40,200,0.25)'], [1, 'rgba(60,0,120,0)'],
  ]));
  const softTex = () => SOFT_TEX || (SOFT_TEX = radialTex([
    [0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,0.6)'], [1, 'rgba(255,255,255,0)'],
  ]));

  // En textur som är stark nertill och tonar bort uppåt (för ljusväggar och pelare).
  let FADE_TEX = null;
  function fadeUp(color) {
    if (!FADE_TEX) {
      const cv = document.createElement('canvas');
      cv.width = 4; cv.height = 64;
      const c = cv.getContext('2d');
      const g = c.createLinearGradient(0, 64, 0, 0);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.3, 'rgba(255,255,255,0.5)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, 4, 64);
      FADE_TEX = new THREE.CanvasTexture(cv);
    }
    return new THREE.MeshBasicMaterial({ color, map: FADE_TEX, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  }
  // Ansamlingsskivan runt det svarta hålet: virvlande lila spiralarmar.
  let ACC_TEX = null;
  function accretionTex() {
    if (ACC_TEX) return ACC_TEX;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const c = cv.getContext('2d');
    const g = c.createRadialGradient(128, 128, 20, 128, 128, 128);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.2, 'rgba(255,230,255,1)');
    g.addColorStop(0.35, 'rgba(200,110,255,0.85)');
    g.addColorStop(0.7, 'rgba(110,30,200,0.35)');
    g.addColorStop(1, 'rgba(40,0,90,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 256);
    c.globalCompositeOperation = 'destination-out';
    c.lineWidth = 7;
    for (let arm = 0; arm < 4; arm++) {
      c.beginPath();
      for (let k = 0; k <= 60; k++) {
        const r = 30 + k * 1.6;
        const a = arm * Math.PI / 2 + k * 0.07;
        const x = 128 + Math.cos(a) * r;
        const y = 128 + Math.sin(a) * r;
        if (k === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.strokeStyle = 'rgba(0,0,0,0.55)';
      c.stroke();
    }
    ACC_TEX = new THREE.CanvasTexture(cv);
    return ACC_TEX;
  }

  // Urtavla (för Kronos rygg och golvet i Tidsstopp) och visare, ritade på canvas.
  let CLOCK_TEX = null;
  let HANDS_TEX = null;
  function clockTex() {
    if (CLOCK_TEX) return CLOCK_TEX;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const c = cv.getContext('2d');
    c.translate(128, 128);
    const g = c.createRadialGradient(0, 0, 60, 0, 0, 124);
    g.addColorStop(0, 'rgba(255,226,138,0.05)');
    g.addColorStop(0.85, 'rgba(255,226,138,0.35)');
    g.addColorStop(1, 'rgba(255,226,138,0)');
    c.fillStyle = g;
    c.beginPath(); c.arc(0, 0, 124, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(255,236,170,1)';
    c.lineWidth = 6;
    c.beginPath(); c.arc(0, 0, 110, 0, Math.PI * 2); c.stroke();
    c.lineWidth = 2;
    c.beginPath(); c.arc(0, 0, 96, 0, Math.PI * 2); c.stroke();
    const nums = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
    c.fillStyle = 'rgba(255,236,170,1)';
    c.font = 'bold 18px Georgia, serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2 - Math.PI / 2;
      c.fillText(nums[k], Math.cos(a) * 78, Math.sin(a) * 78);
      c.fillRect(Math.cos(a) * 100 - 3, Math.sin(a) * 100 - 3, 6, 6);
    }
    CLOCK_TEX = new THREE.CanvasTexture(cv);
    return CLOCK_TEX;
  }
  function handsTex() {
    if (HANDS_TEX) return HANDS_TEX;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const c = cv.getContext('2d');
    c.fillStyle = 'rgba(255,240,190,1)';
    c.fillRect(61, 18, 6, 48);   // minutvisare
    c.fillRect(60, 36, 8, 30);   // timvisare
    c.beginPath(); c.arc(64, 64, 7, 0, Math.PI * 2); c.fill();
    HANDS_TEX = new THREE.CanvasTexture(cv);
    return HANDS_TEX;
  }

  function buildDivine(def, upper, inner, fists) {
    const mats = [];
    const reg = (mat) => { mats.push({ mat, color: mat.color.clone(), base: mat.opacity }); return mat; };
    const spin = [];  // grupper som snurrar runt roboten
    const flap = [];  // vingar
    const pulse = []; // saker som lyser upp under specialattacken
    const spinners = []; // sprites (visare) och grupper som snurrar runt en egen axel
    const g = new THREE.Group();
    upper.add(g);

    // Ett gudomligt sken under fötterna.
    const aura = new THREE.Mesh(new THREE.RingGeometry(24, 42, 48), reg(glowMat(def.accent, 0.5)));
    aura.rotation.x = -Math.PI / 2;
    aura.position.y = 1.5;
    inner.add(aura);
    const auraIn = new THREE.Mesh(new THREE.CircleGeometry(24, 40), reg(glowMat(def.accent, 0.18)));
    auraIn.rotation.x = -Math.PI / 2;
    auraIn.position.y = 1.2;
    inner.add(auraIn);
    pulse.push(aura);

    switch (def.royal ? 'royal' : def.special.type) {
      case 'royal': { // Kungar och drottning: guldsken, svävande juveler och en mantel av glöd
        const sheen = glowSprite(softTex(), def.royal === 'queen' ? '#ff5fd2' : '#ffb347');
        sheen.scale.set(150, 190, 1);
        sheen.position.set(0, 80, 0);
        sheen.material.opacity = 0.45;
        g.add(sheen);
        reg(sheen.material);
        pulse.push(sheen);
        const gold = reg(shiny('#ffd93d', '#ffb000', 0.6));
        const gem = reg(glowMat(def.eye, 0.95));
        const jewels = new THREE.Group();
        jewels.position.y = 150;
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const j = new THREE.Mesh(new THREE.OctahedronGeometry(4.5), k % 2 ? gold : gem);
          j.position.set(Math.cos(a) * 30, Math.sin(a * 2) * 6, Math.sin(a) * 30);
          jewels.add(j);
        }
        g.add(jewels);
        spin.push({ g: jewels, speed: 1.1 });
        // Taggar av guld som en krage runt axlarna.
        for (let k = 0; k < 7; k++) {
          const a = (k / 6 - 0.5) * Math.PI;
          const spike = new THREE.Mesh(cone(3.5, 18, 6), gold);
          spike.position.set(-4 + Math.cos(a) * 4, 100, Math.sin(a) * 22);
          spike.rotation.x = Math.sin(a) * 0.6;
          g.add(spike);
        }
        if (def.royal === 'queen') {
          // Drottningen: ett par skimrande skuggvingar.
          const wing = reg(glowMat('#b46bff', 0.45));
          for (const side of [-1, 1]) {
            const pivot = new THREE.Group();
            pivot.position.set(-20, 96, side * 8);
            pivot.rotation.z = 0.35;
            for (let k = 0; k < 4; k++) {
              const arm = new THREE.Group();
              arm.rotation.x = side * (0.35 + k * 0.32);
              const len = 80 - k * 12;
              const fm = new THREE.Mesh(box(2, len, 14), wing);
              fm.position.y = len / 2;
              arm.add(fm);
              pivot.add(arm);
            }
            g.add(pivot);
            flap.push({ pivot, side });
          }
        }
        break;
      }
      case 'halo': { // Seraph: gloria och änglavingar
        const gold = reg(glowMat('#ffe680', 0.95));
        const halo = new THREE.Mesh(new THREE.TorusGeometry(15, 2, 10, 40), gold);
        halo.rotation.x = Math.PI / 2;
        halo.position.y = 150;
        g.add(halo);
        const haloSoft = new THREE.Mesh(new THREE.TorusGeometry(15, 6, 10, 40), reg(glowMat('#ffd04a', 0.25)));
        haloSoft.rotation.x = Math.PI / 2;
        haloSoft.position.y = 150;
        g.add(haloSoft);
        pulse.push(halo, haloSoft);

        const feather = reg(shiny('#ffffff', '#ffe28a', 0.45));
        const tipMat = reg(glowMat('#fff3b0', 0.85));
        for (const side of [-1, 1]) {
          const pivot = new THREE.Group();
          pivot.position.set(-20, 96, side * 8);
          pivot.rotation.z = 0.4;
          for (let k = 0; k < 6; k++) {
            const len = 78 - k * 9;
            const arm = new THREE.Group();
            arm.rotation.x = side * (0.3 + k * 0.26);
            const fm = new THREE.Mesh(box(3, len, 12 - k), feather);
            fm.position.y = len / 2;
            const tip = new THREE.Mesh(sphere(2.6), tipMat);
            tip.position.y = len;
            arm.add(fm, tip);
            pivot.add(arm);
          }
          g.add(pivot);
          flap.push({ pivot, side });
        }
        const motes = new THREE.Group();
        motes.position.y = 70;
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2;
          const m = new THREE.Mesh(sphere(2.2), gold);
          m.position.set(Math.cos(a) * 44, Math.sin(a * 3) * 22, Math.sin(a) * 44);
          motes.add(m);
        }
        g.add(motes);
        spin.push({ g: motes, speed: 1.4 });
        break;
      }
      case 'quake': { // Atlas: lysande sprickor och stenar som svävar runt den
        const crack = reg(glowMat('#3ee8ff', 0.95));
        const zig = [[-14, 92, 0.5], [-4, 80, -0.6], [6, 66, 0.4], [-2, 52, -0.5], [10, 42, 0.3]];
        for (const [x, y, r] of zig) {
          const c = new THREE.Mesh(box(2.5, 15, 1), crack);
          c.position.set(x, y, 17.6);
          c.rotation.z = r;
          g.add(c);
          const c2 = new THREE.Mesh(box(1, 15, 2.5), crack);
          c2.position.set(22.6, y, x * 0.8);
          c2.rotation.x = r;
          g.add(c2);
        }
        for (const fist of fists) {
          const fg = new THREE.Mesh(sphere(11), reg(glowMat('#3ee8ff', 0.35)));
          fist.add(fg);
          pulse.push(fg);
        }
        const rocks = new THREE.Group();
        rocks.position.y = 58;
        const rockMat = reg(shiny('#6a7084', '#3ee8ff', 0.3));
        const runeMat = reg(glowMat('#3ee8ff', 0.9));
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2;
          const r = new THREE.Mesh(new THREE.DodecahedronGeometry(5 + (k % 3) * 2.5), rockMat);
          r.position.set(Math.cos(a) * 50, Math.sin(a * 2) * 10, Math.sin(a) * 50);
          r.rotation.set(k, k * 2, 0);
          const rune = new THREE.Mesh(sphere(1.8), runeMat);
          rune.position.copy(r.position);
          rocks.add(r, rune);
        }
        g.add(rocks);
        spin.push({ g: rocks, speed: 0.9 });
        break;
      }
      case 'wolves': { // Fenrir: frostdis, isskärvor som kretsar och lysande klor
        const mist = glowSprite(softTex(), '#5fb8ff');
        mist.scale.set(140, 170, 1);
        mist.position.set(0, 75, 0);
        mist.material.opacity = 0.4;
        g.add(mist);
        reg(mist.material);
        pulse.push(mist);
        const ice = reg(shiny('#cfefff', '#3ee8ff', 0.5));
        const shards = new THREE.Group();
        shards.position.y = 70;
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const sh = new THREE.Mesh(new THREE.OctahedronGeometry(4), ice);
          sh.scale.y = 2.4;
          sh.position.set(Math.cos(a) * 46, Math.sin(a * 3) * 20, Math.sin(a) * 46);
          shards.add(sh);
        }
        g.add(shards);
        spin.push({ g: shards, speed: 1.5 });
        const claw = reg(glowMat('#9fe8ff', 0.9));
        for (const fist of fists) {
          for (let k = -1; k <= 1; k++) {
            const c = new THREE.Mesh(cone(1.6, 12, 5), claw);
            c.position.set(6, -6, k * 4);
            c.rotation.z = -2.3;
            fist.add(c);
          }
        }
        break;
      }
      case 'roots': { // Gaia: blomkrans, slingrande rankor och löv som svävar
        const flowerA = reg(glowMat('#ff8ac0', 0.95));
        const flowerB = reg(glowMat('#ffe066', 0.95));
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          const fl = new THREE.Mesh(sphere(3.2), k % 2 ? flowerA : flowerB);
          fl.position.set(Math.cos(a) * 16, 112, Math.sin(a) * 16);
          g.add(fl);
        }
        const vine = reg(shiny('#2f7a2a', '#3ddc84', 0.35));
        for (let k = 0; k < 3; k++) {
          const v = new THREE.Mesh(new THREE.TorusGeometry(26, 2.4, 6, 24), vine);
          v.rotation.x = Math.PI / 2 + (k - 1) * 0.35;
          v.position.y = 50 + k * 18;
          g.add(v);
        }
        const leaf = reg(shiny('#5fd06a', '#2faa3a', 0.4));
        const leaves = new THREE.Group();
        leaves.position.y = 80;
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2;
          const l = new THREE.Mesh(box(10, 1.5, 5), leaf);
          l.position.set(Math.cos(a) * 50, Math.sin(a * 2) * 24, Math.sin(a) * 50);
          l.rotation.set(a, a * 2, 0.6);
          leaves.add(l);
        }
        g.add(leaves);
        spin.push({ g: leaves, speed: 0.7 });
        break;
      }
      case 'tether': { // Valkyria: silvervingar, ett spjut och en gyllene kedja runt midjan
        const silver = reg(shiny('#f0f3ff', '#ffd93d', 0.25));
        for (const side of [-1, 1]) {
          const pivot = new THREE.Group();
          pivot.position.set(-18, 96, side * 8);
          pivot.rotation.z = 0.5;
          for (let k = 0; k < 4; k++) {
            const arm = new THREE.Group();
            arm.rotation.x = side * (0.4 + k * 0.3);
            const len = 58 - k * 8;
            const fm = new THREE.Mesh(box(2.5, len, 10), silver);
            fm.position.y = len / 2;
            arm.add(fm);
            pivot.add(arm);
          }
          g.add(pivot);
          flap.push({ pivot, side });
        }
        const gold = reg(shiny('#ffd93d', '#ffb000', 0.6));
        const spear = new THREE.Group();
        spear.add(new THREE.Mesh(cyl(1.6, 1.6, 100, 8), gold));
        const tip = new THREE.Mesh(cone(4, 18, 6), reg(glowMat('#fff3b0', 0.95)));
        tip.position.y = 58;
        spear.add(tip);
        spear.position.y = 24;
        fists[0].add(spear);
        const chain = new THREE.Group();
        chain.position.y = 58;
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2;
          const link = new THREE.Mesh(new THREE.TorusGeometry(3, 0.9, 6, 10), gold);
          link.position.set(Math.cos(a) * 25, 0, Math.sin(a) * 25);
          link.rotation.set(k % 2 ? Math.PI / 2 : 0, a, 0);
          chain.add(link);
        }
        g.add(chain);
        spin.push({ g: chain, speed: 0.6 });
        break;
      }
      case 'timestop': { // Kronos: en lysande urtavla bakom ryggen och snurrande kugghjul
        const face = glowSprite(clockTex(), '#ffe9a8');
        face.scale.set(104, 104, 1);
        face.position.set(-26, 104, 0);
        g.add(face);
        reg(face.material);
        const hands = glowSprite(handsTex(), '#fff3c4');
        hands.scale.set(80, 80, 1);
        hands.position.copy(face.position);
        g.add(hands);
        reg(hands.material);
        spinners.push({ mat: hands.material, speed: -1.6 });
        pulse.push(face);
        const gearMat = reg(shiny('#c9a85a', '#ffcf5a', 0.35));
        const gears = new THREE.Group();
        gears.position.y = 64;
        for (let k = 0; k < 3; k++) {
          const a = (k / 3) * Math.PI * 2;
          const gear = new THREE.Group();
          gear.add(new THREE.Mesh(new THREE.TorusGeometry(7, 2.2, 6, 12), gearMat));
          for (let t = 0; t < 8; t++) {
            const tooth = new THREE.Mesh(box(3, 3, 3), gearMat);
            tooth.position.set(Math.cos(t * Math.PI / 4) * 9.5, Math.sin(t * Math.PI / 4) * 9.5, 0);
            gear.add(tooth);
          }
          gear.position.set(Math.cos(a) * 46, Math.sin(a * 2) * 14, Math.sin(a) * 46);
          gears.add(gear);
        }
        g.add(gears);
        spin.push({ g: gears, speed: 0.8 });
        break;
      }
      case 'meteor': { // Solaris: en flammande sol runt huvudet och eldklot som kretsar
        const sun = glowSprite(softTex(), '#ff9a2a');
        sun.scale.set(110, 110, 1);
        sun.position.set(0, 112, 0);
        g.add(sun);
        reg(sun.material);
        const core = glowSprite(softTex(), '#fff0a0');
        core.scale.set(50, 50, 1);
        core.position.copy(sun.position);
        g.add(core);
        reg(core.material);
        pulse.push(sun, core);
        const rays = new THREE.Group();
        rays.position.set(0, 112, 0);
        const rayMat = reg(glowMat('#ffb347', 0.85));
        for (let k = 0; k < 10; k++) {
          const ray = new THREE.Mesh(cone(3, 16, 5), rayMat);
          const a = (k / 10) * Math.PI * 2;
          ray.position.set(0, Math.cos(a) * 26, Math.sin(a) * 26);
          ray.rotation.x = a;
          rays.add(ray);
        }
        g.add(rays);
        spinners.push({ obj: rays, axis: 'x', speed: 0.9 });
        const balls = new THREE.Group();
        balls.position.y = 70;
        const fire = reg(glowMat('#ff7a1a', 0.95));
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI * 2;
          const b = new THREE.Mesh(sphere(5), fire);
          b.position.set(Math.cos(a) * 48, Math.sin(a * 2) * 18, Math.sin(a) * 48);
          const halo = new THREE.Mesh(sphere(9), reg(glowMat('#ffcf5a', 0.3)));
          halo.position.copy(b.position);
          balls.add(b, halo);
        }
        g.add(balls);
        spin.push({ g: balls, speed: 1.6 });
        break;
      }
      case 'tide': { // Leviatan: en treudd i handen och vattendroppar som virvlar runt den
        const metal = reg(shiny('#cfe9ff', '#3ee8ff', 0.35));
        const trident = new THREE.Group();
        trident.add(new THREE.Mesh(cyl(1.8, 1.8, 92, 8), metal));
        const bar = new THREE.Mesh(box(22, 3, 3), metal);
        bar.position.y = 44;
        trident.add(bar);
        for (const x of [-10, 0, 10]) {
          const prong = new THREE.Mesh(cone(2.6, 16, 6), metal);
          prong.position.set(x, 54, 0);
          trident.add(prong);
        }
        const glow = new THREE.Mesh(sphere(5), reg(glowMat('#7ff9ff', 0.8)));
        glow.position.y = 46;
        trident.add(glow);
        trident.position.y = 26; // handen håller i nedre delen av skaftet
        fists[0].add(trident);
        const water = new THREE.Group();
        water.position.y = 60;
        const drop = reg(glowMat('#5fd0ff', 0.85));
        for (let k = 0; k < 14; k++) {
          const a = (k / 14) * Math.PI * 2;
          const d = new THREE.Mesh(sphere(2.6 + (k % 3)), drop);
          d.position.set(Math.cos(a) * 50, Math.sin(a * 3) * 30, Math.sin(a) * 50);
          water.add(d);
        }
        g.add(water);
        spin.push({ g: water, speed: 1.3 });
        const mist = glowSprite(softTex(), '#2f8fe0');
        mist.scale.set(130, 160, 1);
        mist.position.set(0, 70, 0);
        mist.material.opacity = 0.4;
        g.add(mist);
        reg(mist.material);
        pulse.push(mist);
        break;
      }
      default: { // Eclipse: en förmörkad sol bakom huvudet och svarta kristaller
        const corona = glowSprite(coronaTex());
        corona.scale.set(96, 96, 1);
        corona.position.set(-22, 118, 0);
        g.add(corona);
        reg(corona.material);
        const sun = new THREE.Mesh(sphere(15), reg(new THREE.MeshBasicMaterial({ color: '#05020a', transparent: true })));
        sun.position.copy(corona.position);
        g.add(sun);
        pulse.push(corona);

        const shardMat = reg(shiny('#1a1028', '#9b4dff', 0.65));
        const shards = new THREE.Group();
        shards.position.y = 84;
        shards.rotation.z = 0.35;
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2;
          const sh = new THREE.Mesh(new THREE.OctahedronGeometry(6), shardMat);
          sh.scale.y = 2;
          sh.position.set(Math.cos(a) * 46, 0, Math.sin(a) * 46);
          shards.add(sh);
        }
        g.add(shards);
        spin.push({ g: shards, speed: -1.2 });
        const mist = glowSprite(softTex(), '#7a2fd0');
        mist.scale.set(120, 150, 1);
        mist.position.set(-4, 70, 0);
        mist.material.opacity = 0.35;
        g.add(mist);
        reg(mist.material);
      }
    }

    for (const m of pulse) m.userData.s = m.scale.clone();
    return {
      // power: 0..1 medan specialattacken laddas.
      update(t, power, sil, alpha) {
        g.visible = !sil;
        aura.visible = auraIn.visible = !sil;
        for (const { mat, color, base } of mats) {
          mat.color.copy(color);
          mat.opacity = base * alpha;
        }
        for (const s of spin) s.g.rotation.y = t * s.speed * (1 + power * 3);
        for (const w of flap) w.pivot.rotation.x = w.side * (Math.sin(t * (4 + power * 10)) * 0.18 + power * 0.35);
        const p = 1 + power * 0.8 + Math.sin(t * 5) * 0.06;
        for (const m of pulse) m.scale.copy(m.userData.s).multiplyScalar(p);
        for (const sp of spinners) {
          if (sp.mat) sp.mat.rotation = t * sp.speed * (1 + power * 4);
          else sp.obj.rotation[sp.axis] = t * sp.speed * (1 + power * 3);
        }
      },
    };
  }

  // Bygger en robot. Returnerar en "rigg" med alla delar som poseRobot() rör på.
  // ---------- Mecha-pansar ----------
  // Lägger vinklade pansarplåtar på varje robot: bröstplåtar i V, axelplåtar i lager med en fena,
  // skydd på underarmar och smalben, en kjol av plåtar och en V-kam på hjälmen. Ju ovanligare
  // roboten är, desto mer prakt: vanliga får mörka kanter, sällsynta lysande, episka och uppåt
  // guldkanter och mekaniska vingar på ryggen.
  const ARMOR_RANK = { common: 0, rare: 1, epic: 2, legendary: 3, divine: 4, super: 5, mythic: 3, custom: 2, wildcard: 2, boss: 3, monster: 2 };
  const CREST_AT = { box: [15, 116], horn: [15, 115], cyclops: [16, 116], dome: [12, 108], round: [13, 117] };
  // Robotens nivå (2–5, se Shared.levelUpDef) syns på den: en guldnit per nivå på bältet, från
  // nivå 3 en guldkant över bröstet, från nivå 4 en gloria över huvudet och på nivå 5 ett
  // gyllene sken under fötterna.
  const LEVEL_GOLD = glowMat('#ffd93d', 0.9);
  const LEVEL_RING = glowMat('#ffd93d', 0.45);
  function addLevelLook(def, M, ctx) {
    const lv = def.level || 1;
    if (lv < 2) return;
    const { inner, upper, head, bodyW } = ctx;
    const fx = 22 * bodyW;
    for (let i = 0; i < lv - 1; i++) {
      const z = (i - (lv - 2) / 2) * 7;
      upper.add(mesh(sphere(2.6), M.gold, fx + 3.5, 44, z));
    }
    if (lv >= 3) {
      upper.add(mesh(box(2.5, 2.2, 30), M.gold, fx + 3, 96, 0));
    }
    if (lv >= 4) {
      const halo = new THREE.Mesh(new THREE.TorusGeometry(14, 1.6, 8, 32), LEVEL_GOLD);
      halo.rotation.x = Math.PI / 2;
      halo.position.set(0, 162, 0);
      head.add(halo);
    }
    if (lv >= 5) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(30, 40, 40), LEVEL_RING);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 1;
      inner.add(ring);
    }
  }

  function addMechaArmor(def, M, ctx) {
    const { upper, legs, arms, head, bodyW, parts, wings } = ctx;
    const rank = ARMOR_RANK[def.rarity] ?? 1;
    const trim = rank >= 2 ? M.gold : rank === 1 ? M.line : M.dark;
    const fx = 22 * bodyW; // framsidan av bröstet

    // Bröstplåtar i V ovanför kärnan, med kant längst ner.
    for (const side of [-1, 1]) {
      const g = new THREE.Group();
      g.position.set(fx + 2, 86, side * 9);
      g.rotation.x = side * 0.32;
      g.add(mesh(box(4, 16, 13), M.dark, 0, 0, 0));
      g.add(mesh(box(4.6, 2, 13.4), trim, 0.4, -8, 0));
      upper.add(g);
    }
    // Magplåtar under kärnan och en kjol av plåtar under bältet.
    for (const y of [60, 52]) upper.add(mesh(box(3, 5, 20), M.dark, fx + 1.5, y, 0));
    for (const side of [-1, 1]) {
      const plate = mesh(box(5, 16, 13), M.dark, 18 * bodyW, 32, side * 9);
      plate.rotation.z = -0.15;
      upper.add(plate);
      upper.add(mesh(box(5.4, 1.8, 13.4), trim, 17 * bodyW, 24.5, side * 9));
      const hip = mesh(box(16, 15, 4), M.dark, 0, 33, side * 19.5 * bodyW);
      hip.rotation.x = side * 0.2;
      upper.add(hip);
    }

    // Axelplåtar i två lager med en fena uppåt.
    for (const side of [-1, 1]) {
      const g = new THREE.Group();
      g.position.set(2, 99, side * 25 * bodyW);
      g.rotation.x = side * 0.38;
      g.add(mesh(box(28, 6, 20), M.body, 0, 0, 0));
      g.add(mesh(box(24, 5, 16), M.dark, 0, -5, side * 3));
      g.add(mesh(box(29, 1.8, 2), trim, 0, 2, side * 10));
      if (rank >= 1) {
        const fin = mesh(cone(4, 16, 4), trim, -3, 9, 0);
        fin.rotation.z = 0.35;
        g.add(fin);
      }
      upper.add(g);
    }

    // Underarmsskydd (följer med när armen sträcks).
    for (const a of arms) {
      a.limb.add(mesh(box(12, 15, 12), M.dark, 0, -9, 0));
      a.limb.add(mesh(box(12.6, 2, 12.6), trim, 0, -16, 0));
      if (rank >= 2) {
        const blade = mesh(box(3, 14, 3), trim, -6, -6, 0);
        blade.rotation.z = -0.4;
        a.limb.add(blade);
      }
    }

    // Smalbensskydd med en knäspets.
    if (parts.legs !== 'wheels' && parts.legs !== 'tracks') {
      for (const { pivot } of legs) {
        pivot.add(mesh(box(4, 18, 14), M.body, 8.5, -26, 0));
        pivot.add(mesh(box(1.4, 12, 2.4), M.line, 10.8, -26, 0));
        const spike = mesh(cone(3.5, 10, 4), trim, 9, -14, 0);
        spike.rotation.z = -Math.PI / 2 - 0.5;
        pivot.add(spike);
      }
    }

    // V-kam på hjälmen.
    const at = CREST_AT[def.head];
    if (at && rank >= 1) {
      for (const side of [-1, 1]) {
        const c = mesh(box(2.4, 16, 2.4), trim, at[0], at[1] + 6, side * 4);
        c.rotation.x = side * -0.55;
        head.add(c);
      }
    }

    // Superpansar: ett eldigt sken under fötterna och lysande blixtlinjer över pansaret.
    if (rank >= 5) {
      const ringMat = new THREE.MeshBasicMaterial({ color: '#ff6a1a', transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending });
      const ring = new THREE.Mesh(new THREE.RingGeometry(26, 46, 48), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 1.5;
      ctx.inner.add(ring);
      for (const side of [-1, 1]) {
        for (const y of [70, 84]) {
          const bolt = mesh(box(1.6, 14, 1.6), M.line, fx + 3, y, side * 15);
          bolt.rotation.x = side * (y === 70 ? 0.6 : -0.6);
          upper.add(bolt);
        }
      }
    }

    // Mekaniska vingar på ryggen: tre fjädrar per sida som fläktar ut.
    const backFree = !['jet', 'cannon', 'spikes'].includes(def.extra) && (def.extra !== 'cape' || rank >= 3);
    if (rank >= 2 && backFree && !parts.wings && def.rarity !== 'divine' && !def.royal) {
      const big = rank >= 5 ? 1.5 : rank >= 3 ? 1.35 : 1;
      for (const side of [-1, 1]) {
        const w = new THREE.Group();
        w.position.set(-24 * bodyW, 94, side * 10);
        const fan = new THREE.Group();
        fan.rotation.y = side * 0.45; // svept bakåt
        w.add(fan);
        // Fem breda fjädrar som en riktig vinge: den översta längst och mest uppåt, sedan
        // allt kortare och mer nedåt, med en guldkant ovanpå och en lysande linje.
        for (let k = 0; k < 5; k++) {
          const f = new THREE.Group();
          f.rotation.x = side * (-0.7 + k * 0.26);
          f.position.y = -k * 5;
          const len = [80, 70, 60, 50, 40][k] * big;
          const plate = mesh(box(2.4, 12, len), k % 2 ? M.dark : M.body, 0, 0, side * len / 2);
          f.add(plate);
          f.add(mesh(box(3, 2.2, len), trim, 0, 6.5, side * len / 2));
          f.add(mesh(box(3.2, 1.4, len * 0.6), M.line, 0.3, -2, side * len * 0.55));
          fan.add(f);
        }
        w.add(mesh(box(10, 14, 10), M.dark, 0, 0, 0)); // fästet på ryggen
        upper.add(w);
        wings.push({ w, side });
      }
    }
  }

  function buildCar(def, parent) {
    const car = new THREE.Group();
    const paint = new THREE.MeshStandardMaterial({ color: def.accent, metalness: 0.7, roughness: 0.25, envMap: ENV_TEX });
    const black = new THREE.MeshStandardMaterial({ color: '#15171c', roughness: 0.6 });
    const glass = new THREE.MeshBasicMaterial({ color: def.eye, transparent: true, opacity: 0.35 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(120, 22, 62), paint);
    body.position.y = 22;
    const nose = new THREE.Mesh(new THREE.BoxGeometry(34, 14, 58), paint);
    nose.position.set(68, 18, 0);
    const shield = new THREE.Mesh(new THREE.BoxGeometry(4, 22, 54), glass);
    shield.position.set(34, 42, 0);
    shield.rotation.z = -0.5;
    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(14, 4, 66), black);
    spoiler.position.set(-62, 48, 0);
    const light = new THREE.Mesh(new THREE.BoxGeometry(3, 5, 50), new THREE.MeshBasicMaterial({ color: '#fff6c0' }));
    light.position.set(86, 20, 0);
    const neon = new THREE.Mesh(new THREE.BoxGeometry(124, 2, 66), new THREE.MeshBasicMaterial({ color: def.eye, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
    neon.position.y = 8;
    car.add(body, nose, shield, spoiler, light, neon);
    const wheels = [];
    for (const [x, z] of [[44, 32], [44, -32], [-44, 32], [-44, -32]]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(13, 13, 10, 14), black);
      w.rotation.x = Math.PI / 2;
      w.position.set(x, 13, z);
      const hub = new THREE.Mesh(new THREE.BoxGeometry(14, 3, 11), paint);
      w.add(hub);
      car.add(w);
      wheels.push(w);
    }
    car.userData.wheels = wheels;
    parent.add(car);
    return car;
  }
  function buildRobot(def) {
    const M = makeMaterials(def);
    const root = new THREE.Group();
    const inner = new THREE.Group(); // skala + tippning (skadad, död)
    root.add(inner);
    // Hur roboten är byggd (bara Mimik har det, se describeMimik i shared.js): kropp smal/tjock,
    // ben långa/korta/hjul/larvband, armar långa/korta/fyra, vingar och svans.
    const parts = def.parts || {};
    const legScale = parts.legs === 'long' ? 1.35 : parts.legs === 'short' ? 0.7 : 1;
    const bodyW = parts.body === 'wide' ? 1.3 : parts.body === 'thin' ? 0.75 : 1;
    const armMul = parts.arms === 'long' ? 1.4 : parts.arms === 'short' ? 0.7 : 1;

    const legs = [];
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(0, 40, side * 11);
      pivot.add(mesh(box(12, 34, 12), M.dark, 0, -17, 0));
      pivot.add(mesh(box(22, 10, 16), M.body, 3, -35, 0));
      // Knä med en lysande punkt och en energilinje ner mot foten.
      pivot.add(mesh(sphere(7), M.body, 1, -16, 0));
      pivot.add(mesh(sphere(2.2), M.line, 7.5, -16, 0));
      pivot.add(mesh(box(1.4, 10, 2.4), M.line, 6.4, -27, 0));
      // Jetflamma under foten, syns bara i luften.
      const thrust = new THREE.Group();
      thrust.position.set(3, -40, 0);
      const flameCone = mesh(cone(6, 22, 12), M.thrust, 0, -11, 0);
      flameCone.rotation.z = Math.PI;
      const ring = mesh(new THREE.TorusGeometry(7, 1.5, 6, 18), M.thrust);
      ring.rotation.x = Math.PI / 2;
      thrust.add(flameCone, ring);
      thrust.visible = false;
      if (parts.legs === 'wheels' || parts.legs === 'tracks') {
        pivot.clear(); // hjul eller larvband i stället för ben och fötter
        pivot.add(mesh(box(10, 20, 10), M.dark, 0, -10, 0));
        if (parts.legs === 'wheels') {
          const wheel = mesh(cyl(16, 16, 10, 20), M.dark, 0, -24, 0);
          wheel.rotation.x = Math.PI / 2;
          const hub = mesh(cyl(6, 6, 11, 12), M.line, 0, -24, 0);
          hub.rotation.x = Math.PI / 2;
          pivot.add(wheel, hub);
        } else {
          pivot.add(mesh(box(46, 22, 14), M.dark, 2, -29, 0));
          for (const x of [-16, 2, 20]) {
            const roller = mesh(cyl(7, 7, 15, 12), M.body, x, -29, 0);
            roller.rotation.x = Math.PI / 2;
            pivot.add(roller);
          }
        }
      }
      pivot.add(thrust);
      // Långa eller korta ben: benet sträcks från höften, och resten av roboten flyttas upp/ner.
      pivot.scale.y = legScale;
      pivot.position.y = 40 * legScale;
      inner.add(pivot);
      legs.push({ pivot, side, thrust });
    }

    const upper = new THREE.Group(); // allt ovanför benen, gungar lite när den står still
    inner.add(upper);
    const torso = mesh(box(44, 58, 34), M.body, 0, 67, 0);
    torso.scale.set(bodyW, 1, bodyW);
    upper.add(torso);
    upper.add(mesh(box(4, 22, 24), M.dark, 22 * bodyW, 77, 0));
    const core = mesh(sphere(5), M.eye, 24 * bodyW, 77, 0);
    upper.add(core);
    // Bälte med ett lysande spänne, energilinjer på bröstet och lysande ventiler på sidorna.
    const belt = mesh(box(47, 7, 37), M.dark, 0, 42, 0);
    belt.scale.set(bodyW, 1, bodyW);
    upper.add(belt);
    upper.add(mesh(box(2, 4, 10), M.line, 24, 42, 0));
    for (const z of [-9, 9]) upper.add(mesh(box(1.4, 14, 2.6), M.line, 22.4, 56, z));
    upper.add(mesh(box(1.4, 2.6, 28), M.line, 22.4, 92, 0));
    for (const z of [-17.4, 17.4]) {
      for (const y of [62, 68, 74]) upper.add(mesh(box(18, 2, 1.2), M.line, -4, y, z));
    }

    const arm = (z, mat, y = 88) => {
      const pivot = new THREE.Group();
      pivot.position.set(2, y, z * bodyW);
      const len = 40 * armMul;
      const limb = mesh(cyl(5, 5, 40, 10), mat, 0, -len / 2, 0);
      limb.scale.y = armMul;
      limb.add(mesh(box(1.4, 26, 1.4), M.line, 5, 0, 0)); // följer med när armen sträcks
      const fist = mesh(sphere(7), mat, 0, -len, 0);
      fist.add(mesh(new THREE.TorusGeometry(7.2, 1.2, 6, 18), M.line));
      pivot.add(limb, fist);
      upper.add(pivot);
      return { pivot, limb, fist };
    };
    // Rundade axelskydd (om roboten inte redan har stora axlar).
    if (def.extra !== 'shoulders') {
      for (const z of [-24, 24]) {
        const pad = mesh(new THREE.SphereGeometry(11, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), M.dark, 2, 90, z);
        pad.scale.set(1.1, 0.8, 1);
        upper.add(pad);
        upper.add(mesh(sphere(2), M.line, 2, 99, z));
      }
    }
    const back = arm(-24, M.dark);
    const front = arm(24, M.body);
    // Fyra armar: ett extra par lite längre ner, som rör sig som de vanliga.
    const extraArms = parts.arms === 'four' ? [{ arm: arm(-26, M.dark, 66), like: 'back' }, { arm: arm(26, M.body, 66), like: 'front' }] : [];
    // Vingar på ryggen och en svans, som rör sig lite (se poseRobot).
    const wings = [];
    if (parts.wings) {
      for (const side of [-1, 1]) {
        const w = new THREE.Group();
        w.position.set(-22 * bodyW, 88, side * 10);
        const blade = mesh(box(4, 22, 60), M.dark, 0, 6, side * 30);
        blade.rotation.x = side * -0.35;
        const tip = mesh(box(3, 12, 30), M.body, 0, 18, side * 54);
        w.add(blade, tip, mesh(box(1.4, 2.4, 50), M.line, 2.4, 10, side * 30));
        upper.add(w);
        wings.push({ w, side });
      }
    }
    let tail = null;
    if (parts.tail) {
      tail = new THREE.Group();
      tail.position.set(-20 * bodyW, 46, 0);
      for (let k = 0; k < 5; k++) tail.add(mesh(sphere(6 - k * 0.8), k % 2 ? M.dark : M.body, -8 - k * 9, -k * 4, 0));
      tail.add(mesh(cone(5, 12, 8), M.line, -56, -20, 0));
      upper.add(tail);
    }

    // Stridsvagnsrobotar (parts.turret): ett kanontorn över axeln med en lång pipa framåt.
    if (parts.turret) {
      const t = new THREE.Group();
      t.position.set(-8, 108, -24 * bodyW);
      t.add(mesh(box(28, 12, 22), M.dark, 0, 0, 0));
      t.add(mesh(box(20, 6, 18), M.body, -2, 8, 0));
      const barrel = mesh(cyl(3.2, 3.2, 56, 12), M.body, 40, 2, 0);
      barrel.rotation.z = Math.PI / 2;
      t.add(barrel);
      const muzzle = mesh(cyl(4.6, 4.6, 8, 12), M.dark, 68, 2, 0);
      muzzle.rotation.z = Math.PI / 2;
      t.add(muzzle);
      t.add(mesh(box(1.4, 1.4, 16), M.line, 0, 6.5, 0));
      upper.add(t);
    }

    switch (def.extra) {
      case 'cannon': {
        const g = new THREE.Group();
        g.position.set(-16, 96, -6);
        g.rotation.z = 0.5;
        g.add(mesh(cyl(7, 7, 34), M.dark, 0, 15, 0));
        g.add(mesh(cyl(4, 4, 4), M.eye, 0, 33, 0));
        upper.add(g);
        break;
      }
      case 'jet':
        upper.add(mesh(box(14, 38, 26), M.dark, -28, 77, 0));
        break;
      case 'spikes':
        for (let k = 0; k < 3; k++) {
          const s = mesh(cone(7, 18, 8), M.dark, -30, 88 - k * 16, 0);
          s.rotation.z = Math.PI / 2;
          upper.add(s);
        }
        break;
      case 'question': {
        const s = questionSprite(def.eye);
        s.position.set(26, 72, 0);
        upper.add(s);
        break;
      }
      case 'shoulders':
        for (const z of [-22, 22]) upper.add(mesh(box(22, 18, 16), M.dark, 0, 93, z));
        break;
      case 'shield': {
        const g = new THREE.Group();
        g.position.set(28, 64, 30);
        const disc = mesh(cyl(17, 17, 5, 24), M.dark);
        disc.rotation.z = Math.PI / 2;
        const ring = mesh(new THREE.TorusGeometry(17, 2, 8, 24), M.body);
        ring.rotation.y = Math.PI / 2;
        const boss = mesh(sphere(5), M.eye, 3, 0, 0);
        g.add(disc, ring, boss);
        upper.add(g);
        break;
      }
      default:
    }

    // Evolution: en svävande guldring över huvudet (Super), två ringar och en mantel (Mega).
    if (def.evo) {
      for (let k = 0; k < def.evo; k++) {
        const halo = new THREE.Mesh(new THREE.TorusGeometry(16 + k * 7, 1.6, 6, 32), new THREE.MeshBasicMaterial({ color: k ? '#ff3ee8' : '#ffd93d' }));
        halo.rotation.x = Math.PI / 2;
        halo.position.set(0, 140 + k * 8, 0);
        upper.add(halo);
      }
    }
    let cape = null;
    if (def.extra === 'cape') {
      cape = new THREE.Group();
      cape.position.set(-18, 96, 0);
      cape.add(mesh(box(3, 66, 38), M.dark, 0, -33, 0));
      upper.add(cape);
    }
    let flame = null;
    if (def.extra === 'jet') {
      flame = mesh(cone(6, 16, 10), M.eye, -28, 50, 0);
      flame.rotation.z = Math.PI;
      upper.add(flame);
    }

    // Huvudet sitter på en led i halsen så att det kan spana runt.
    const neck = new THREE.Group();
    neck.position.y = 96;
    upper.add(neck);
    const head = buildHead(def, M, neck);
    head.position.y = -96;
    if (def.extra === 'antenna') {
      const rod = mesh(cyl(1.5, 1.5, 18, 6), M.dark, -6, 131, 0);
      rod.rotation.z = 0.25;
      head.add(rod);
      head.add(mesh(sphere(4), M.eye, -8, 141, 0));
    } else if (def.extra === 'fins') {
      const f = mesh(cone(9, 26, 4), M.dark, -20, 118, 0);
      f.rotation.z = Math.PI / 2 + 0.4;
      f.scale.z = 0.25;
      head.add(f);
    }

    addMechaArmor(def, M, { inner, upper, legs, arms: [front, back, ...extraArms.map((x) => x.arm)], head, bodyW, parts, wings });
    addLevelLook(def, M, { inner, upper, head, bodyW });

    const glow = new THREE.Mesh(sphere(1), M.glow);
    upper.add(glow);
    // Blocket (F): en blå sexkantig sköld framför roboten medan den blockerar.
    const shieldMat = new THREE.MeshBasicMaterial({
      color: '#7fd8ff', transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const shield = new THREE.Mesh(new THREE.CircleGeometry(34, 6), shieldMat);
    shield.position.set(38, 72, 0);
    shield.rotation.y = Math.PI / 2;
    shield.visible = false;
    upper.add(shield);
    // Gudomliga robotar och Monstervärldens kungar/drottning får extra prakt (se buildDivine).
    const divine = def.rarity === 'divine' || def.royal ? buildDivine(def, upper, inner, [front.fist, back.fist]) : null;
    const gear = def.gear ? buildGear(def.gear, inner, upper, legs, [front.fist, back.fist], head) : null;

    root.traverse((o) => { if (o.isMesh) o.castShadow = o.material.blending !== THREE.AdditiveBlending; });
    glow.castShadow = false;
    const upperBase = 40 * (legScale - 1); // långa/korta ben flyttar upp/ner allt ovanför
    upper.position.y = upperBase;
    return { def, root, inner, upper, upperBase, armMul, extraArms, wings, tail, legs, back, front, core, cape, flame, glow, shield, divine, gear, neck, M };
  }

  const SIL_BODY = new THREE.Color('#232c4a');
  const SIL_DARK = new THREE.Color('#1a2240');
  const WHITE = new THREE.Color('#ffffff');
  const FLASH_DARK = new THREE.Color('#e6e6e6');

  // Samma pose-fält som 2D-ritningen tar emot (se fighterPose() i game.js).
  function poseRobot(rig, p, yaw) {
    const { def, M } = rig;
    const sil = !!p.silhouette;
    const flash = p.flash > 0;
    M.body.color.set(sil ? SIL_BODY : flash ? WHITE : def.color);
    M.dark.color.set(sil ? SIL_DARK : flash ? FLASH_DARK : def.accent);
    M.eye.color.set(sil ? SIL_BODY : def.eye);
    M.gold.color.set(sil ? SIL_BODY : '#ffd93d');
    M.glow.color.set(def.eye);
    // Mimik skimrar i alla färger.
    if (def.shimmer && !sil && !flash) {
      const hue = ((p.time || 0) * 0.12) % 1;
      M.body.color.setHSL(hue, 0.45, 0.68);
      M.eye.color.setHSL((hue + 0.5) % 1, 0.9, 0.6);
    }
    const alpha = p.alpha === undefined ? 1 : p.alpha;
    for (const k of ['body', 'dark', 'eye', 'gold']) {
      const op = alpha * (M[k].userData.baseOpacity || 1); // kristallskinnet är alltid lite genomskinligt
      M[k].transparent = op < 1;
      M[k].opacity = op;
    }

    const t = p.time || 0;
    const air = !!p.air;
    // Energilinjerna pulserar lugnt, starkare när specialen är laddad, flimrar vid träff och
    // slocknar när roboten är besegrad. Silhuetter (robotar man inte har) lyser inte alls.
    M.line.color.set(flash ? WHITE : def.eye);
    M.thrust.color.set(def.eye);
    let pulse = p.ready ? 0.75 + 0.25 * Math.sin(t * 9) : 0.6 + 0.25 * Math.sin(t * 3);
    if (p.hurt) pulse = 0.3 + 0.7 * Math.abs(Math.sin(t * 47));
    if (p.dead) pulse = 0.12;
    M.line.opacity = sil ? 0 : pulse * alpha;
    M.line.visible = !sil;
    for (const leg of rig.legs) {
      leg.thrust.visible = air && !sil && !p.dead;
      leg.thrust.scale.set(1, 0.8 + 0.4 * Math.abs(Math.sin(t * 31 + leg.side)), 1);
    }
    M.thrust.opacity = 0.8 * alpha;
    // Står den still spanar huvudet runt lite; i strid tittar den rakt fram.
    const idle = !p.moving && !air && !p.actKind && !p.dead;
    rig.neck.rotation.y = idle ? Math.sin(t * 0.9) * 0.3 : 0;
    rig.neck.rotation.z = idle ? Math.sin(t * 0.6) * 0.06 : 0;
    rig.root.position.set(wx(p.x), wy(p.y), p.z || 0);
    // Roboten tittar mot motståndaren (även snett i djupled), plus en liten vridning mot
    // kameran så att man ser den snett framifrån, inte rakt från sidan.
    if (yaw === undefined) {
      const ax = p.aimX !== undefined ? p.aimX : p.facing;
      const az = p.aimZ || 0;
      const face = Math.atan2(-az, Math.abs(ax) < 1 ? p.facing : ax);
      yaw = face + (Math.cos(face) >= 0 ? -0.35 : 0.35);
    }
    rig.root.rotation.y = yaw;
    // Robotbilen (i staden, tangenten B): en sportbil runt benen.
    if (p.car && (!rig.car || rig.carColor !== p.carColor)) {
      if (rig.car) rig.root.remove(rig.car);
      rig.car = buildCar(p.carColor ? { ...def, accent: p.carColor } : def, rig.root);
      rig.carColor = p.carColor;
    }
    if (rig.car) {
      rig.car.visible = !!p.car;
      if (p.car) for (const w of rig.car.userData.wheels) w.rotation.z -= (p.moving ? 0.5 : 0);
    }
    rig.inner.scale.setScalar(def.scale * (p.sizeMul || 1));
    rig.inner.rotation.z = p.dead ? 1.35 : p.hurt ? 0.16 : 0;

    const swing = air ? 0.5 : p.moving ? Math.sin((p.walkT || 0) * 12) * 0.6 : 0;
    const bob = p.moving || air ? 0 : Math.sin(t * 3) * 1.5;
    for (const leg of rig.legs) leg.pivot.rotation.z = -swing * leg.side;
    rig.upper.position.y = rig.upperBase + bob;

    let front = -0.15 - swing * 0.8;
    let back = 0.15 + swing * 0.8;
    let frontLen = 40 * rig.armMul;
    let glow = 0;
    if (p.actKind === 'punch') {
      const ext = Math.sin(Math.PI * clamp(p.actT / (p.actDur * 0.9), 0, 1));
      front = lerp(-0.15, -1.55, ext);
      frontLen = 40 * rig.armMul + 24 * ext;
    } else if (p.actKind === 'special') {
      front = -1.5;
      back = -1.3;
      glow = clamp(p.actT / p.actDur, 0, 1);
    } else if (p.blocking) {
      front = -1.25; // båda armarna uppe framför kroppen
      back = -1.1;
    }
    if (p.dance) {
      // Segerdanserna (Shared.DANCES).
      const d = p.danceT || 0;
      if (p.dance === 'jubel') { front = -2.8 + Math.sin(d * 10) * 0.25; back = -2.8 + Math.sin(d * 10 + 1.5) * 0.25; }
      else if (p.dance === 'vinka') { front = -2.6 + Math.sin(d * 12) * 0.5; back = 0.15; }
      else if (p.dance === 'flex') { const k = Math.abs(Math.sin(d * 4)); front = -1.5 - k; back = -1.5 - k; }
      else if (p.dance === 'robot') { const k = Math.round(Math.sin(d * 4) * 2) / 2; front = -1 + k; back = -1 - k; rig.root.rotation.y += k * 0.6; }
      else if (p.dance === 'snurr') { front = -1.55; back = -1.55; rig.root.rotation.y += d * 9; }
      else if (p.dance === 'hopp') { front = -2.6; back = -2.6; rig.root.position.y += Math.abs(Math.sin(d * 6)) * 45; }
    }
    rig.shield.visible = !!p.blocking && !sil;
    if (rig.shield.visible) rig.shield.material.opacity = (0.35 + 0.15 * Math.sin(t * 14)) * alpha;
    // 2D vrider medurs med y nedåt; i 3D med y uppåt blir samma vinkel spegelvänd.
    rig.front.pivot.rotation.z = -front;
    rig.back.pivot.rotation.z = -back;
    rig.front.limb.scale.y = frontLen / 40;
    rig.front.limb.position.y = -frontLen / 2;
    rig.front.fist.position.y = -frontLen;
    // Fyra armar: det extra paret gör som de vanliga. Vingarna flaxar och svansen viftar.
    for (const x of rig.extraArms) x.arm.pivot.rotation.z = x.like === 'front' ? -front : -back;
    for (const { w, side } of rig.wings) w.rotation.x = side * (air ? 0.5 + Math.sin(t * 18) * 0.4 : 0.15 + Math.sin(t * 2.5) * 0.08);
    if (rig.tail) rig.tail.rotation.y = Math.sin(t * (p.moving ? 8 : 2.2)) * 0.35;

    rig.core.scale.setScalar(p.ready ? 1.4 : 1);
    if (rig.cape) rig.cape.rotation.z = 0.35 + Math.sin(t * 6) * 0.06;
    if (rig.flame) rig.flame.scale.y = 1 + Math.sin(t * 30) * 0.3;

    if (rig.divine) rig.divine.update(t, glow, sil, alpha);
    // Regnbågsskinnet byter färg hela tiden.
    if (def.skin && def.skin.mat.rainbow && !sil && !flash) {
      M.body.color.setHSL((t * 0.15) % 1, 0.85, 0.55);
      M.dark.color.setHSL((t * 0.15 + 0.5) % 1, 0.85, 0.5);
    }
    if (rig.gear) {
      rig.gear.mat.visible = rig.gear.glow.visible = !sil;
      if (rig.gear.orb) rig.gear.orb.position.set(Math.cos(t * 2.4) * 34, 110 + Math.sin(t * 3) * 6, Math.sin(t * 2.4) * 34);
    }
    rig.glow.visible = glow > 0;
    if (glow > 0) {
      rig.glow.position.set(2 + 50, 88, 24);
      rig.glow.scale.setScalar(6 + glow * 16);
      M.glow.opacity = (0.55 + 0.4 * Math.sin(t * 40)) * alpha;
    }
  }

  // Roboten byggs om bara när något som syns i modellen ändras (t.ex. jokerns huvud).
  const rigKey = (def) => [def.id, def.head, def.extra, def.color, def.accent, def.eye, def.scale, def.skin && def.skin.id, def.gear && def.gear.look, def.gear && def.gear.color, JSON.stringify(def.parts || null), def.level || 1].join('|');

  // ---------- Arenan ----------
  function gradientTexture(top, bottom) {
    const cv = document.createElement('canvas');
    cv.width = 4;
    cv.height = 256;
    const c = cv.getContext('2d');
    const g = c.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    c.fillStyle = g;
    c.fillRect(0, 0, 4, 256);
    return new THREE.CanvasTexture(cv);
  }

  function floorTexture(arena) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const c = cv.getContext('2d');
    c.fillStyle = arena.ground;
    c.fillRect(0, 0, 256, 256);
    c.strokeStyle = arena.line;
    c.globalAlpha = 0.8;
    c.lineWidth = 3;
    c.strokeRect(0, 0, 256, 256);
    c.globalAlpha = 0.3;
    c.lineWidth = 1;
    c.strokeRect(64, 64, 128, 128);
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(16, 13);
    return tex;
  }

  // Bara rutnätets linjer (svart emellan): golvets lysande neonrutor.
  function gridGlowTexture() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const c = cv.getContext('2d');
    c.fillStyle = '#000000';
    c.fillRect(0, 0, 256, 256);
    c.strokeStyle = '#ffffff';
    c.lineWidth = 3;
    c.strokeRect(0, 0, 256, 256);
    c.globalAlpha = 0.35;
    c.lineWidth = 1;
    c.strokeRect(64, 64, 128, 128);
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  // En hologramskylt: lysande text med en ram, ritas genomskinlig och "additiv".
  function holoTexture(text, color) {
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 192;
    const c = cv.getContext('2d');
    c.fillStyle = 'rgba(0,0,0,0)';
    c.fillRect(0, 0, 512, 192);
    c.strokeStyle = color;
    c.lineWidth = 6;
    c.strokeRect(10, 10, 492, 172);
    c.globalAlpha = 0.25;
    for (let y = 14; y < 180; y += 6) { c.fillStyle = color; c.fillRect(12, y, 488, 2); } // scanlinjer
    c.globalAlpha = 1;
    c.fillStyle = color;
    c.font = 'bold 64px Orbitron, ui-monospace, Menlo, monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, 256, 98, 470);
    return new THREE.CanvasTexture(cv);
  }

  function windowsTexture(seedStart) {
    const cv = document.createElement('canvas');
    cv.width = 64;
    cv.height = 128;
    const c = cv.getContext('2d');
    c.fillStyle = '#000000';
    c.fillRect(0, 0, 64, 128);
    let seed = seedStart;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    c.fillStyle = '#ffd978';
    for (let y = 6; y < 122; y += 12) {
      for (let x = 5; x < 60; x += 10) if (rnd() < 0.35) c.fillRect(x, y, 5, 7);
    }
    return new THREE.CanvasTexture(cv);
  }

  function buildArena(arena) {
    const g = new THREE.Group();
    const extra = (arena.width || W) - W; // hur mycket bredare än en vanlig bana (Robotstaden)
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(4000 + extra, 3200),
      new THREE.MeshStandardMaterial({
        map: floorTexture(arena), metalness: 0.35, roughness: arena.id === 'ice' ? 0.15 : 0.45,
        emissive: arena.line, emissiveMap: gridGlowTexture(), emissiveIntensity: 0.55,
      }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.z = -100;
    floor.position.x = extra / 2;
    floor.material.map.repeat.set((4000 + extra) / 250, 13); // samma rutstorlek även på ett bredare golv
    floor.material.emissiveMap.repeat.copy(floor.material.map.repeat);
    floor.receiveShadow = true;
    g.add(floor);

    // En lysande kant längs själva kampbanan, där golvlinjen satt i 2D.
    // Banan är W bred, utom Robotstaden som är en bredare värld (arena.width).
    const width = arena.width || W;
    const midX = width / 2 - W / 2;
    const edge = new THREE.Mesh(box(width + 40, 3, 4), new THREE.MeshBasicMaterial({ color: arena.line }));
    edge.position.set(midX, 1.5, 260);
    g.add(edge);
    const back = new THREE.Mesh(box(width + 40, 3, 4), new THREE.MeshBasicMaterial({ color: arena.line }));
    back.position.set(midX, 1.5, -260);
    g.add(back);

    // Sumoringen: en lysande ellips (utanför den ramlar man ner) och mörk mark runt omkring.
    if (arena.ring) {
      const { x, rx, rz } = arena.ring;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.97, 1.03, 64), new THREE.MeshBasicMaterial({ color: arena.line, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      ring.scale.set(rx, rz, 1);
      ring.position.set(wx(x), 2, 0);
      g.add(ring);
      const mat = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ color: '#3a1838', transparent: true, opacity: 0.6 }));
      mat.rotation.x = -Math.PI / 2;
      mat.scale.set(rx, rz, 1);
      mat.position.set(wx(x), 1, 0);
      g.add(mat);
    }
    // Banans hinder: stenpelare, murar och lådor (se ARENAS i shared.js).
    for (const o of arena.obstacles || []) {
      const mat = o.kind === 'crate'
        ? new THREE.MeshStandardMaterial({ color: '#8a5a2a', roughness: 0.8, emissive: arena.line, emissiveIntensity: 0.08 })
        : new THREE.MeshStandardMaterial({ color: o.kind === 'wall' ? '#4a5a52' : '#6a6478', roughness: 0.7, metalness: 0.1 });
      const geo = o.kind === 'pillar' ? new THREE.CylinderGeometry(o.w / 2, o.w / 2 + 4, o.h, 16) : box(o.w, o.h, o.d);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(o.x - W / 2, o.h / 2, o.z);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      // En lysande kant upptill så man ser hindren tydligt.
      const rim = new THREE.Mesh(o.kind === 'pillar' ? new THREE.TorusGeometry(o.w / 2 + 1, 2, 6, 24) : box(o.w + 2, 3, o.d + 2), new THREE.MeshBasicMaterial({ color: arena.line }));
      if (o.kind === 'pillar') rim.rotation.x = Math.PI / 2;
      rim.position.set(o.x - W / 2, o.h, o.z);
      g.add(rim);
      if (o.kind === 'crate') {
        for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const post = new THREE.Mesh(box(4, o.h, 4), new THREE.MeshStandardMaterial({ color: '#5a3a18' }));
          post.position.set(o.x - W / 2 + sx * (o.w / 2 - 2), o.h / 2, o.z + sz * (o.d / 2 - 2));
          g.add(post);
        }
      }
    }

    // Fällorna: lavapölar, sågklingor (rör sig, se moveSaws) och studsmattor.
    g.userData.saws = [];
    for (const tr of arena.traps || []) {
      const x = tr.x - W / 2;
      if (tr.kind === 'lava') {
        const lava = new THREE.Mesh(new THREE.CircleGeometry(tr.r, 32), new THREE.MeshBasicMaterial({ color: '#ff5a1a' }));
        lava.rotation.x = -Math.PI / 2;
        lava.position.set(x, 1, tr.z);
        const glow = new THREE.Mesh(new THREE.CircleGeometry(tr.r + 14, 32), glowMat('#ff9a2a', 0.35));
        glow.rotation.x = -Math.PI / 2;
        glow.position.set(x, 1.5, tr.z);
        g.add(lava, glow);
      } else if (tr.kind === 'saw') {
        const saw = new THREE.Group();
        const blade = new THREE.Mesh(new THREE.CylinderGeometry(26, 26, 4, 24), new THREE.MeshStandardMaterial({ color: '#d8dce4', metalness: 0.6, roughness: 0.3, emissive: '#ff3b1f', emissiveIntensity: 0.25 }));
        blade.rotation.x = Math.PI / 2; // står upp, vinkelrätt mot banan
        // En glödande röd varningskant, så att man ser sågen i tid och hinner hoppa.
        const warn = new THREE.Mesh(new THREE.TorusGeometry(31, 2.5, 6, 32), glowMat('#ff3b1f', 0.9));
        saw.add(blade, warn);
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2;
          const tooth = new THREE.Mesh(new THREE.ConeGeometry(4, 9, 4), new THREE.MeshStandardMaterial({ color: '#eef0f4', metalness: 0.9, roughness: 0.2 }));
          tooth.position.set(Math.cos(a) * 29, Math.sin(a) * 29, 0);
          tooth.rotation.z = a - Math.PI / 2;
          saw.add(tooth);
        }
        const slot = new THREE.Mesh(box(10, 3, tr.range * 2 + 60), new THREE.MeshBasicMaterial({ color: '#2a2a2a' }));
        slot.position.set(x, 0.8, tr.z);
        g.add(slot);
        saw.position.set(x, 26, tr.z);
        g.add(saw);
        g.userData.saws.push({ saw, trap: tr });
      } else if (tr.kind === 'spring') {
        const pad = new THREE.Mesh(new THREE.CylinderGeometry(tr.r, tr.r + 4, 8, 24), new THREE.MeshStandardMaterial({ color: '#3ddc84', emissive: '#3ddc84', emissiveIntensity: 0.35 }));
        pad.position.set(x, 4, tr.z);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(tr.r - 6, 2.5, 6, 24), glowMat('#b6ff7a', 0.8));
        ring.rotation.x = Math.PI / 2;
        ring.position.set(x, 9, tr.z);
        g.add(pad, ring);
      }
    }

    buildFutureCity(g, arena, extra);
    return g;
  }

  // ---------- Framtidsstaden ----------
  // Bakom varje bana: skyskrapor med neonkanter, spiror med blinkande ljus, hologramskyltar,
  // flygande bilar med ljusspår, och på himlen en planet med ring och stjärnor. Rörelserna
  // (bilar, blink, flimmer) sköts av animateCity varje bildruta, utifrån klockan.
  const NEON = ['#3ee8ff', '#ff3ee8', '#7b5cff', '#ffd93d', '#3ddc84'];
  const HOLO_TEXTS = ['ROBOT BATTLE', 'NEON CUP 2099', 'ROBOSTADEN', 'ENERGI ⚡', 'DRAKARNA KOMMER', 'TORNET 50'];
  function buildFutureCity(g, arena, extra) {
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const neonMats = {};
    const neonMat = (c) => (neonMats[c] = neonMats[c] || new THREE.MeshBasicMaterial({ color: c }));
    const palette = [arena.line, ...NEON];
    const city = { blinkers: [], cars: [], holos: [], x0: -1700, x1: 1700 + extra };
    g.userData.city = city;
    const spireMat = new THREE.MeshStandardMaterial({ color: '#2a3040', metalness: 0.8, roughness: 0.3 });
    const blinkMat = new THREE.MeshBasicMaterial({ color: '#ff3b3b' });

    for (const row of [{ z: -700, base: 0.55, hMul: 1 }, { z: -1100, base: 0.4, hMul: 1.7 }]) {
      for (let x = -1600; x < 1600 + extra;) {
        const bw = 60 + rnd() * 110;
        const bh = (160 + rnd() * 420) * row.hMul;
        const bd = 60 + rnd() * 80;
        const z = row.z - rnd() * 80;
        const cx = x + bw / 2;
        const mat = new THREE.MeshStandardMaterial({
          color: arena.line, emissive: '#ffffff', emissiveMap: windowsTexture(1 + Math.floor(rnd() * 9999)),
          emissiveIntensity: row.base, roughness: 0.35, metalness: 0.6,
        });
        mat.color.multiplyScalar(0.3);
        const b = new THREE.Mesh(box(bw, bh, bd), mat);
        b.position.set(cx, bh / 2, z);
        g.add(b);
        const c = palette[Math.floor(rnd() * palette.length)];
        // Höga hus får en smalare topp, som en framtidsskyskrapa.
        let top = bh;
        if (bh > 420) {
          const th = bh * 0.22;
          const t = new THREE.Mesh(box(bw * 0.6, th, bd * 0.6), mat);
          t.position.set(cx, bh + th / 2, z);
          g.add(t);
          const band2 = new THREE.Mesh(box(bw * 0.6 + 4, 3, bd * 0.6 + 4), neonMat(c));
          band2.position.set(cx, bh + th, z);
          g.add(band2);
          top = bh + th;
        }
        // Neonkanter: en lysande list upptill och (ofta) lysande hörn framtill.
        const band = new THREE.Mesh(box(bw + 4, 4, bd + 4), neonMat(c));
        band.position.set(cx, bh, z);
        g.add(band);
        if (rnd() < 0.6) {
          for (const sx of [-1, 1]) {
            const strip = new THREE.Mesh(box(3, bh, 3), neonMat(c));
            strip.position.set(cx + sx * (bw / 2), bh / 2, z + bd / 2);
            g.add(strip);
          }
        }
        // En spira med ett blinkande ljus på en del av de höga husen.
        if (top > 320 && rnd() < 0.55) {
          const sh = 50 + rnd() * 70;
          const spire = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 4, sh, 6), spireMat);
          spire.position.set(cx, top + sh / 2, z);
          const light = new THREE.Mesh(new THREE.SphereGeometry(5, 8, 6), blinkMat);
          light.position.set(cx, top + sh, z);
          g.add(spire, light);
          city.blinkers.push({ m: light, phase: rnd() * 6 });
        }
        x += bw + 8;
      }
    }

    // Hologramskyltar som svävar framför husen och flimrar ibland.
    const signs = Math.max(3, Math.round((3200 + extra) / 700));
    for (let i = 0; i < signs; i++) {
      const c = NEON[i % NEON.length];
      const mat = new THREE.MeshBasicMaterial({
        map: holoTexture(HOLO_TEXTS[i % HOLO_TEXTS.length], c), transparent: true, opacity: 0.85,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      });
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(200, 75), mat);
      sign.position.set(-1400 + (i + 0.5) * ((3000 + extra) / signs), 88 + rnd() * 18, -600 - rnd() * 15);
      g.add(sign);
      city.holos.push({ m: sign, phase: rnd() * 10, y: sign.position.y });
    }

    // Flygande bilar i tre höjder, åt båda hållen, med ljusspår bakom sig.
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#1a1f2e', metalness: 0.9, roughness: 0.25 });
    for (let i = 0; i < 14; i++) {
      const c = NEON[i % NEON.length];
      const car = new THREE.Group();
      const body = new THREE.Mesh(box(40, 9, 18), bodyMat);
      const cabin = new THREE.Mesh(box(18, 7, 14), new THREE.MeshBasicMaterial({ color: '#9fe8ff' }));
      cabin.position.set(4, 7, 0);
      const front = new THREE.Mesh(box(3, 4, 16), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
      front.position.set(21, 0, 0);
      const trail = new THREE.Mesh(new THREE.PlaneGeometry(150, 6), new THREE.MeshBasicMaterial({
        color: c, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      }));
      trail.position.set(-95, 0, 0);
      const under = new THREE.Mesh(box(30, 2, 14), neonMat(c));
      under.position.set(0, -5, 0);
      car.add(body, cabin, front, trail, under);
      const lane = i % 3;
      const dir = i % 2 ? 1 : -1;
      car.scale.x = dir; // nosen framåt, spåret bakom
      // Låga filer (syns även från sidan) och en hög fil (syns från robotens ögon).
      car.position.set(0, [50, 150, 360][lane] + rnd() * 20, [-540, -585, -620][lane] - rnd() * 20);
      g.add(car);
      city.cars.push({ m: car, dir, speed: 160 + rnd() * 220, start: rnd() });
    }

    // Himlen: en planet med ring, en stor ljusring och stjärnor. Utan dimma, så de syns långt bort.
    const midX = (extra) / 2;
    const planet = new THREE.Mesh(new THREE.SphereGeometry(360, 32, 24), new THREE.MeshBasicMaterial({ color: '#2a1850', fog: false }));
    planet.position.set(midX + 900, 1250, -3600);
    const pRing = new THREE.Mesh(new THREE.TorusGeometry(560, 14, 6, 64), new THREE.MeshBasicMaterial({ color: '#b07bff', fog: false, transparent: true, opacity: 0.8 }));
    pRing.position.copy(planet.position);
    pRing.rotation.set(Math.PI / 2.3, 0.3, 0);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(1500, 5, 6, 96), new THREE.MeshBasicMaterial({ color: arena.line, fog: false, transparent: true, opacity: 0.55 }));
    halo.position.set(midX - 400, 900, -3900);
    halo.rotation.set(0.25, 0.4, 0);
    g.add(planet, pRing, halo);
    city.halo = halo;
    const STARS = 320;
    const starPos = new Float32Array(STARS * 3);
    for (let i = 0; i < STARS; i++) {
      starPos[i * 3] = -3000 + rnd() * (6000 + extra);
      starPos[i * 3 + 1] = 700 + rnd() * 2200;
      starPos[i * 3 + 2] = -3400 - rnd() * 800;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    g.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 6, color: '#dfe8ff', fog: false, transparent: true, opacity: 0.85 })));
  }

  // Rör på staden: bilarna flyger (och börjar om på andra sidan), ljusen blinkar, skyltarna flimrar.
  function animateCity(city, t) {
    if (!city) return;
    const span = city.x1 - city.x0;
    for (const c of city.cars) {
      const d = (c.start * span + t * c.speed) % span;
      c.m.position.x = c.dir > 0 ? city.x0 + d : city.x1 - d;
    }
    for (const b of city.blinkers) b.m.visible = Math.sin(t * 2.4 + b.phase) > 0.55;
    for (const h of city.holos) {
      const glitch = Math.sin(t * 13 + h.phase * 7) > 0.97;
      h.m.material.opacity = glitch ? 0.25 : 0.72 + Math.sin(t * 2 + h.phase) * 0.12;
      h.m.position.y = h.y + Math.sin(t * 0.8 + h.phase) * 6;
    }
    if (city.halo) city.halo.rotation.z = t * 0.03;
  }

  // ---------- Effekter (pooler: samma meshar återanvänds varje bildruta) ----------
  function makePool(scene, factory) {
    const items = [];
    let used = 0;
    return {
      get() {
        if (used >= items.length) { const m = factory(); scene.add(m); items.push(m); }
        const m = items[used++];
        m.visible = true;
        return m;
      },
      finish() {
        for (let i = used; i < items.length; i++) items[i].visible = false;
        used = 0;
      },
    };
  }

  const basic = (color, opacity = 1, additive = false) => new THREE.MeshBasicMaterial({
    color, transparent: opacity < 1 || additive, opacity, depthWrite: !(opacity < 1 || additive),
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });

  function createLights(scene) {
    const hemi = new THREE.HemisphereLight('#b8c8ff', '#202030', 0.75);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight('#ffffff', 0.95);
    sun.position.set(-300, 700, 600);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -650, right: 650, top: 500, bottom: -200, near: 100, far: 2000 });
    scene.add(sun);
    const rim = new THREE.DirectionalLight('#7fb0ff', 0.45);
    rim.position.set(400, 300, -500);
    scene.add(rim);
    return { hemi, sun, rim };
  }

  function init(canvas3d) {
    if (typeof THREE === 'undefined' || !canvas3d) return null;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas3d, antialias: true });
    } catch (e) {
      return null;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W, H, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    // Speglingar: en liten "fotostudio" med lysande skärmar i neonfärger bakas till en
    // omgivningskarta, så att robotarnas metall och banornas golv glänser och speglar ljus.
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const studio = new THREE.Scene();
      studio.background = new THREE.Color('#0a0e1a');
      const panel = (color, w, h, x, y, z, ry, rx) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
        m.position.set(x, y, z);
        m.rotation.set(rx || 0, ry || 0, 0);
        studio.add(m);
      };
      panel('#ffffff', 6, 2, 0, 6, 0, 0, Math.PI / 2); // taklampa
      panel('#3ee8ff', 4, 6, -6, 1, 0, Math.PI / 2);
      panel('#ff3ee8', 4, 6, 6, 1, 0, -Math.PI / 2);
      panel('#ffd9a0', 8, 3, 0, 1, -6, 0);
      panel('#7b5cff', 8, 3, 0, 1, 6, Math.PI);
      panel('#20283a', 20, 20, 0, -3, 0, 0, Math.PI / 2); // golv
      ENV_TEX = pmrem.fromScene(studio, 0.03).texture; // bara robotarna speglar (se makeMaterials)
      pmrem.dispose();
    } catch (e) { /* utan speglingar går det också */ }
    const FOV = 34;
    const camera = new THREE.PerspectiveCamera(FOV, W / H, 10, 6000);
    // Kameran följer kämparna: den siktar mitt emellan dem och går närmare ju närmare de står
    // varandra, men aldrig så nära att någon av dem hamnar utanför bild.
    const cam = { x: 0, z: 0, dist: 1080 };
    let camWorld = W; // hur bred världen är just nu (Robotstaden är bredare än en bana)
    const halfWidthPerDist = Math.tan((FOV / 2) * Math.PI / 180) * (W / H);
    // Kameran tittar snett uppifrån och följer robotarna både åt sidorna och i djupled.
    function aimCamera(fighters, dt) {
      let lo = Infinity;
      let hi = -Infinity;
      let zLo = Infinity;
      let zHi = -Infinity;
      for (const { f } of fighters) {
        lo = Math.min(lo, wx(f.x)); hi = Math.max(hi, wx(f.x));
        zLo = Math.min(zLo, f.z || 0); zHi = Math.max(zHi, f.z || 0);
      }
      let x = 0;
      let z = 0;
      let dist = 1080;
      if (lo <= hi) {
        x = (lo + hi) / 2;
        z = (zLo + zHi) / 2;
        dist = clamp(((hi - lo) / 2 + 160) / halfWidthPerDist + (zHi - zLo) * 0.6, 760, 1150);
        // Kanterna på banan ska aldrig hamna innanför bild: håll kameran inom det x:et tillåter.
        // Kanterna på världen ska aldrig hamna innanför bild.
        const view = dist * halfWidthPerDist;
        const edgeLo = -W / 2 - 40 + view;
        const edgeHi = camWorld - W / 2 + 40 - view;
        x = edgeLo <= edgeHi ? clamp(x, edgeLo, edgeHi) : (camWorld - W) / 2;
      }
      const k = 1 - Math.exp(-dt * 4);
      cam.x += (x - cam.x) * k;
      cam.z += (z - cam.z) * k;
      cam.dist += (dist - cam.dist) * k;
      const lookY = 70;
      camera.position.set(cam.x, lookY + cam.dist * 0.5, cam.z + cam.dist * 0.88);
      camera.lookAt(cam.x, lookY, cam.z);
    }
    // Kameralägen (V i spelet): 'eyes' = genom den egna robotens ögon (då göms den egna
    // roboten), 'side' = från sidan som förr. I en match tittar ögonen mot motståndaren
    // (s.lookAt), annars åt hållet roboten vänder sig.
    let camMode = 'side';
    const EYES_FOV = 72; // bredare än från sidan, så att man ser motståndaren även när den är nära
    const tmpPos = new THREE.Vector3();
    const tmpLook = new THREE.Vector3();
    function eyesCamera(f, target) {
      let dx = f.facing || 1;
      let dz = 0;
      if (target) {
        const tx = wx(target.x) - wx(f.x);
        const tz = (target.z || 0) - (f.z || 0);
        const len = Math.hypot(tx, tz);
        if (len > 1) { dx = tx / len; dz = tz / len; }
      }
      const px = wx(f.x);
      const py = wy(f.y);
      const pz = f.z || 0;
      const head = 108 * f.def.scale;
      tmpPos.set(px + dx * 16, py + head, pz + dz * 16);
      tmpLook.set(px + dx * 500, py + head * 0.65, pz + dz * 500);
      if (camera.fov !== EYES_FOV) { camera.fov = EYES_FOV; camera.updateProjectionMatrix(); }
      camera.position.copy(tmpPos);
      camera.lookAt(tmpLook);
    }
    function setCameraMode(mode) {
      camMode = mode;
    }

    let lastT = performance.now();
    const lights = createLights(scene);

    // Glöd: allt som lyser starkt (attacker, portaler, ögon, gudomliga effekter) får ett sken.
    let composer = null;
    if (THREE.EffectComposer && THREE.RenderPass && THREE.UnrealBloomPass) {
      try {
        composer = new THREE.EffectComposer(renderer);
        composer.addPass(new THREE.RenderPass(scene, camera));
        composer.addPass(new THREE.UnrealBloomPass(new THREE.Vector2(W, H), 0.8, 0.5, 0.82));
      } catch (e) {
        composer = null;
      }
    }

    // Svävande glödkorn i luften på varje bana, i banans färg.
    const MOTES = 180;
    const motePos = new Float32Array(MOTES * 3);
    const moteSpeed = new Float32Array(MOTES);
    for (let i = 0; i < MOTES; i++) {
      motePos[i * 3] = -1400 + Math.random() * 4400;
      motePos[i * 3 + 1] = Math.random() * 420;
      motePos[i * 3 + 2] = -650 + Math.random() * 1000;
      moteSpeed[i] = 8 + Math.random() * 22;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({ size: 7, map: softTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, color: '#3ee8ff', opacity: 0.8 });
    scene.add(new THREE.Points(moteGeo, moteMat));
    // Snö (julevent i december): vita flingor som faller sakta över hela banan.
    // Natten i Robotstaden (s.night): mörk himmel med stjärnor, svagt blått månsken.
    const nightSky = gradientTexture('#01020a', '#0a1030');
    const nightFog = new THREE.Fog('#05081a', 1100, 2500);
    const starPos = new Float32Array(500 * 3);
    for (let i = 0; i < 500; i++) {
      starPos[i * 3] = -1600 + Math.random() * 5200;
      starPos[i * 3 + 1] = 500 + Math.random() * 900;
      starPos[i * 3 + 2] = -1400 + Math.random() * 600;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 4, map: softTex(), transparent: true, depthWrite: false, color: '#ffffff', opacity: 0.85, fog: false }));
    stars.visible = false;
    scene.add(stars);
    let nightOn = false;
    function setNight(on) {
      if (on === nightOn) return;
      nightOn = on;
      lights.hemi.intensity = on ? 0.3 : 0.75;
      lights.sun.intensity = on ? 0.3 : 0.95;
      lights.sun.color.set(on ? '#9fb4ff' : '#ffffff');
      lights.rim.intensity = on ? 0.7 : 0.45;
      stars.visible = on;
    }

    const SNOW = 700;
    const snowPos = new Float32Array(SNOW * 3);
    for (let i = 0; i < SNOW; i++) {
      snowPos[i * 3] = -1400 + Math.random() * 4400;
      snowPos[i * 3 + 1] = Math.random() * 600;
      snowPos[i * 3 + 2] = -700 + Math.random() * 1100;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
    // Samma flingor används för alla event: färg, storlek och fart kommer från s.fall.
    const snowPts = new THREE.Points(snowGeo, new THREE.PointsMaterial({ size: 6, map: softTex(), transparent: true, depthWrite: false, color: '#ffffff', opacity: 0.9 }));
    snowPts.visible = false;
    scene.add(snowPts);
    function fallSnow(dt, speed = 40) {
      for (let i = 0; i < SNOW; i++) {
        snowPos[i * 3 + 1] -= (speed + (i % 7) * 8) * dt;
        snowPos[i * 3] += Math.sin(snowPos[i * 3 + 1] * 0.015 + i) * 14 * dt;
        if (snowPos[i * 3 + 1] < 0) snowPos[i * 3 + 1] = 600;
        else if (snowPos[i * 3 + 1] > 600) snowPos[i * 3 + 1] = 0; // bubblor stiger uppåt
      }
      snowGeo.attributes.position.needsUpdate = true;
    }

    function driftMotes(dt) {
      for (let i = 0; i < MOTES; i++) {
        motePos[i * 3 + 1] += moteSpeed[i] * dt;
        motePos[i * 3] += Math.sin(motePos[i * 3 + 1] * 0.02 + i) * 6 * dt;
        if (motePos[i * 3 + 1] > 440) motePos[i * 3 + 1] = 0;
      }
      moteGeo.attributes.position.needsUpdate = true;
      // Banans strålkastare sveper fram och tillbaka.
      sweepT += dt;
      sweepA.position.set(Math.sin(sweepT * 0.6) * 420, 260, Math.cos(sweepT * 0.9) * 160);
      sweepB.position.set(Math.sin(sweepT * 0.6 + Math.PI) * 420, 260, Math.cos(sweepT * 0.7 + 1) * 160);
    }
    // Två färgade strålkastare som sveper över banan (banans egna färger).
    let sweepT = 0;
    const sweepA = new THREE.PointLight('#ffffff', 0.9, 900, 1.6);
    const sweepB = new THREE.PointLight('#ffffff', 0.9, 900, 1.6);
    scene.add(sweepA, sweepB);

    const arenas = {};
    let currentArena = null;
    function setArena(arena) {
      if (currentArena === arena.id) return;
      if (currentArena) arenas[currentArena].group.visible = false;
      if (!arenas[arena.id]) {
        const group = buildArena(arena);
        scene.add(group);
        arenas[arena.id] = { group, sky: gradientTexture('#0a1024', arena.sky), fog: new THREE.Fog(arena.sky, 1300, 2700) };
      }
      const a = arenas[arena.id];
      a.group.visible = true;
      scene.background = a.sky;
      scene.fog = a.fog;
      lights.hemi.groundColor.set(arena.line);
      moteMat.color.set(arena.line);
      sweepA.color.set(arena.line);
      sweepB.color.set(arena.accent || arena.sky || '#7b5cff');
      sweepA.visible = sweepB.visible = !arena.width; // inte i den stora staden
      currentArena = arena.id;
    }

    // ---------- Robotstadens gator ----------
    // Byggs en gång (och om kvarteren eller portalerna ändras) ovanpå Robotstadens bana: en
    // asfalterad gata med mittlinje, trottoarer, gatlampor och träd, en färgad mark och en stor
    // port med namnskylt för varje kvarter, och en skylt med namn ovanför varje portal.
    function signTexture(icon, text, color, big) {
      const cv = document.createElement('canvas');
      cv.width = 512;
      cv.height = 128;
      const c = cv.getContext('2d');
      c.fillStyle = 'rgba(8,12,24,0.92)';
      c.beginPath();
      c.roundRect(6, 6, 500, 116, 22);
      c.fill();
      c.strokeStyle = color;
      c.lineWidth = 8;
      c.stroke();
      c.fillStyle = '#ffffff';
      c.font = `bold ${big ? 62 : 50}px system-ui, sans-serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(`${icon} ${text}`.trim(), 256, 68, 470);
      const t = new THREE.CanvasTexture(cv);
      t.anisotropy = 4;
      return t;
    }
    let hubDeco = null;
    function ensureHubDeco(info) {
      const key = JSON.stringify([info.season, info.statue && info.statue.name + info.statue.robot, info.districts.map((d) => d.name + d.from), info.stations.map((s) => s.id + s.name + s.x + s.z)]);
      if (hubDeco && hubDeco.key === key) return;
      const parent = arenas.hub.group;
      if (hubDeco) parent.remove(hubDeco.group);
      const g = new THREE.Group();
      const billboards = [];
      const fades = []; // skyltar som tonas bort när kameran är alldeles intill
      const width = info.width;
      const x0 = wx(0);
      // Gatan: asfalt, mittlinje och trottoarer.
      const asphalt = new THREE.Mesh(new THREE.PlaneGeometry(width + 200, 200), new THREE.MeshStandardMaterial({ color: '#1b1f27', roughness: 0.95, metalness: 0.05 }));
      asphalt.rotation.x = -Math.PI / 2;
      asphalt.position.set(x0 + width / 2, 0.6, 0);
      g.add(asphalt);
      const dashMat = new THREE.MeshBasicMaterial({ color: '#e8e8e0' });
      for (let x = 20; x < width; x += 90) {
        const dash = new THREE.Mesh(box(46, 0.5, 5), dashMat);
        dash.position.set(x0 + x, 1.2, 0);
        g.add(dash);
      }
      const winter = info.season === 'winter';
      const walkMat = new THREE.MeshStandardMaterial({ color: winter ? '#8e9aae' : '#545a66', roughness: 0.8 }); // snö på trottoarerna på vintern
      const curbMat = new THREE.MeshStandardMaterial({ color: '#8a909c', roughness: 0.7 });
      for (const side of [-1, 1]) {
        const walk = new THREE.Mesh(box(width + 200, 3, 60), walkMat);
        walk.position.set(x0 + width / 2, 1.5, side * 230);
        const curb = new THREE.Mesh(box(width + 200, 5, 6), curbMat);
        curb.position.set(x0 + width / 2, 2.5, side * 200);
        g.add(walk, curb);
      }
      // Kvarterens mark (svagt färgad), portar och namnskyltar.
      for (const d of info.districts) {
        const to = Math.min(d.to, width);
        const tint = new THREE.Mesh(new THREE.PlaneGeometry(to - d.from, 150), new THREE.MeshBasicMaterial({ color: d.color, transparent: true, opacity: 0.12, depthWrite: false }));
        tint.rotation.x = -Math.PI / 2;
        tint.position.set(x0 + (d.from + to) / 2, 1, -125);
        const tint2 = tint.clone();
        tint2.position.z = 125;
        g.add(tint, tint2);
        if (d.from <= 0) continue;
        const gx = x0 + d.from;
        const pillarMat = new THREE.MeshStandardMaterial({ color: '#2a3040', metalness: 0.7, roughness: 0.35 });
        const glow = new THREE.MeshBasicMaterial({ color: d.color });
        for (const z of [-250, 250]) {
          const pillar = new THREE.Mesh(box(18, 230, 18), pillarMat);
          pillar.position.set(gx, 115, z);
          const strip = new THREE.Mesh(box(20, 230, 3), glow);
          strip.position.set(gx, 115, z + 10);
          g.add(pillar, strip);
        }
        const beam = new THREE.Mesh(box(20, 16, 520), pillarMat);
        beam.position.set(gx, 232, 0);
        const beamGlow = new THREE.Mesh(box(22, 4, 522), glow);
        beamGlow.position.set(gx, 222, 0);
        g.add(beam, beamGlow);
        // Skylten: en mot kameran (vid bortre pelaren) och två på bågen, åt båda hållen längs gatan.
        const mat = new THREE.MeshBasicMaterial({ map: signTexture('', d.name, d.color, true), transparent: true, side: THREE.DoubleSide });
        const front = new THREE.Mesh(new THREE.PlaneGeometry(260, 65), mat);
        front.position.set(gx, 270, -250);
        g.add(front);
        fades.push(front);
        for (const dir of [1, -1]) {
          const s = new THREE.Mesh(new THREE.PlaneGeometry(200, 50), mat);
          s.rotation.y = dir * Math.PI / 2;
          s.position.set(gx + dir * 12, 200, 0);
          g.add(s);
        }
      }
      // Gatlampor på båda trottoarerna och träd längs bortre sidan.
      const poleMat = new THREE.MeshStandardMaterial({ color: '#3a3f4a', metalness: 0.6, roughness: 0.4 });
      const lampMat = new THREE.MeshBasicMaterial({ color: '#fff1c2' });
      const haloMat = new THREE.MeshBasicMaterial({ color: '#ffd98a', transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false });
      const poolMat = new THREE.MeshBasicMaterial({ color: '#ffd98a', transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false });
      for (let x = 75; x < width; x += 225) {
        for (const side of [-1, 1]) {
          const z = side * 238;
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 3.5, 150, 8), poleMat);
          pole.position.set(x0 + x, 75, z);
          const arm = new THREE.Mesh(box(4, 4, 34), poleMat);
          arm.position.set(x0 + x, 148, z - side * 15);
          const lamp = new THREE.Mesh(box(14, 6, 12), lampMat);
          lamp.position.set(x0 + x, 144, z - side * 30);
          const halo = new THREE.Mesh(new THREE.SphereGeometry(22, 12, 8), haloMat);
          halo.position.copy(lamp.position);
          const pool = new THREE.Mesh(new THREE.CircleGeometry(60, 24), poolMat);
          pool.rotation.x = -Math.PI / 2;
          pool.position.set(x0 + x, 1.6, z - side * 40);
          g.add(pole, arm, lamp, halo, pool);
          // Vinter: en slinga med julljus längs stolpen.
          if (winter) {
            for (let k = 0; k < 6; k++) {
              const bulb = new THREE.Mesh(new THREE.SphereGeometry(2.4, 6, 4), new THREE.MeshBasicMaterial({ color: ['#ff3b3b', '#3ddc84', '#ffd93d', '#3ea8ff'][(k + x) % 4] }));
              bulb.position.set(x0 + x + Math.cos(k * 1.3) * 4.5, 20 + k * 22, z + Math.sin(k * 1.3) * 4.5);
              g.add(bulb);
            }
          }
        }
      }
      const trunkMat = new THREE.MeshStandardMaterial({ color: '#5a3d26', roughness: 0.9 });
      const LEAVES = {
        winter: ['#eef4ff', '#dfe8f5', '#ffffff'],
        spring: ['#ffb3d9', '#3aa15a', '#ff8ac0'],
        summer: ['#2f8a4a', '#3aa15a', '#25763e'],
        autumn: ['#e8742a', '#d9452b', '#f2b134'],
      };
      const leafMats = (LEAVES[info.season] || LEAVES.summer).map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }));
      let k = 0;
      for (let x = 190; x < width; x += 225) {
        if (info.districts.some((d) => Math.abs(d.from - x) < 50)) continue; // inte mitt i en port
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(4, 6, 50, 8), trunkMat);
        trunk.position.set(x0 + x, 25, -262);
        const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(30, 1), leafMats[k++ % 3]);
        crown.position.set(x0 + x, 70, -262);
        crown.scale.set(1, 1.15, 1);
        g.add(trunk, crown);
      }
      // Skylt med namn ovanför varje portal.
      for (const st of info.stations) {
        const mat = new THREE.MeshBasicMaterial({ map: signTexture(st.emoji, st.name, st.color, false), transparent: true, side: THREE.DoubleSide });
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(130, 32), mat);
        sign.position.set(wx(st.x), st.z > 0 ? 112 : 150, st.z + (st.z > 0 ? 10 : -10));
        const post = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, st.z > 0 ? 95 : 135, 6), poleMat);
        post.position.set(wx(st.x), (st.z > 0 ? 95 : 135) / 2, st.z + (st.z > 0 ? 12 : -12));
        g.add(post, sign);
        billboards.push(sign);
        fades.push(sign);
      }
      // Drakäggen: ett prickigt, glödande ägg i ett rede.
      const eggs = [];
      for (const st of info.stations.filter((x) => x.id === 'egg')) {
        const e = new THREE.Group();
        const shell = new THREE.Mesh(new THREE.SphereGeometry(16, 20, 14), new THREE.MeshStandardMaterial({ color: '#fff3c4', roughness: 0.4, emissive: '#ffb347', emissiveIntensity: 0.35 }));
        shell.scale.set(1, 1.35, 1);
        shell.position.y = 22;
        e.add(shell);
        for (let k = 0; k < 7; k++) {
          const dot = new THREE.Mesh(new THREE.SphereGeometry(3.2, 6, 4), new THREE.MeshBasicMaterial({ color: ['#2fbf6a', '#2a6aff', '#d81b3a'][k % 3] }));
          const a = k * 2.4;
          dot.position.set(Math.cos(a) * 14, 22 + Math.sin(k * 1.7) * 14, Math.sin(a) * 14);
          e.add(dot);
        }
        const nest = new THREE.Mesh(new THREE.TorusGeometry(16, 6, 8, 16), new THREE.MeshStandardMaterial({ color: '#8a6a3a', roughness: 0.9 }));
        nest.rotation.x = Math.PI / 2;
        nest.position.y = 5;
        const glow = new THREE.Mesh(new THREE.SphereGeometry(34, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffe066', transparent: true, opacity: 0.15, blending: THREE.AdditiveBlending, depthWrite: false }));
        glow.position.y = 22;
        e.add(nest, glow);
        e.position.set(wx(st.x), 0, st.z);
        g.add(e);
        eggs.push(shell);
      }
      // Kurragömma: robotar som kikar fram bakom buskar.
      for (const st of info.stations.filter((x) => x.id === 'hider' && x.def)) {
        const leaf = new THREE.MeshStandardMaterial({ color: '#2f7a3a', roughness: 0.8 });
        const toStreet = st.z > 0 ? -1 : 1;
        for (const [dx, dy, r] of [[0, 30, 38], [-34, 22, 28], [34, 24, 30], [0, 58, 26]]) {
          const b = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), leaf);
          b.position.set(wx(st.x) + dx, dy, st.z + toStreet * 22);
          g.add(b);
        }
        const bot = buildRobot(st.def);
        bot.root.position.set(wx(st.x) + 18, 0, st.z - toStreet * 10);
        bot.inner.scale.setScalar((st.def.scale || 1) * 0.8);
        bot.root.rotation.y = toStreet > 0 ? 0 : Math.PI;
        g.add(bot.root);
      }
      // Rymdinvasionen: ett flygande tefat ovanför varje UFO-portal.
      const ufos = [];
      for (const st of info.stations.filter((x) => x.id === 'ufo')) {
        const u = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.SphereGeometry(48, 24, 10), new THREE.MeshStandardMaterial({ color: '#c0c8d8', metalness: 0.9, roughness: 0.25, envMap: ENV_TEX }));
        hull.scale.set(1, 0.28, 1);
        const dome = new THREE.Mesh(new THREE.SphereGeometry(20, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#7dff8a', transparent: true, opacity: 0.7 }));
        dome.position.y = 8;
        const beam = new THREE.Mesh(new THREE.ConeGeometry(42, 150, 20, 1, true), new THREE.MeshBasicMaterial({ color: '#7dff8a', transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
        beam.position.y = -78;
        u.add(hull, dome, beam);
        for (let k = 0; k < 8; k++) {
          const l = new THREE.Mesh(new THREE.SphereGeometry(3.5, 6, 4), new THREE.MeshBasicMaterial({ color: k % 2 ? '#ffd93d' : '#ff3ee8' }));
          l.position.set(Math.cos(k * Math.PI / 4) * 44, 0, Math.sin(k * Math.PI / 4) * 44);
          u.add(l);
        }
        u.position.set(wx(st.x), 175, st.z);
        g.add(u);
        ufos.push(u);
      }
      // Helgmästarens guldstaty på Torget.
      if (info.statue && info.statue.def) {
        const ped = new THREE.Mesh(new THREE.CylinderGeometry(55, 65, 40, 24), new THREE.MeshStandardMaterial({ color: '#e8e4dc', roughness: 0.5 }));
        ped.position.set(wx(info.statue.x), 20, info.statue.z);
        const gold = buildRobot({ ...info.statue.def, color: '#e6b422', accent: '#b8860b', eye: '#fff6c0', skin: { mat: { metalness: 0.95, roughness: 0.22, tint: 0.3 } } });
        gold.root.position.set(wx(info.statue.x), 40, info.statue.z);
        gold.inner.scale.setScalar((info.statue.def.scale || 1) * 1.6);
        gold.root.rotation.y = -0.4;
        const mat = new THREE.MeshBasicMaterial({ map: signTexture('🏆', `Helgmästare: ${info.statue.name}`, '#ffd93d', true), transparent: true, side: THREE.DoubleSide });
        const plate = new THREE.Mesh(new THREE.PlaneGeometry(190, 46), mat);
        plate.position.set(wx(info.statue.x), 300, info.statue.z);
        g.add(ped, gold.root, plate);
        billboards.push(plate);
      }
      parent.add(g);
      hubDeco = { key, group: g, billboards, fades, ufos, eggs };
    }

    // Robotar per kämpe (ett Fighter-objekt), plus spökkopior för dash.
    // Fotbollen och drönaren (bara en av varje behövs).
    const ball = new THREE.Group();
    ball.add(new THREE.Mesh(new THREE.SphereGeometry(16, 20, 14), new THREE.MeshStandardMaterial({ color: '#f4f4f4', roughness: 0.5 })));
    for (const [x, y, z] of [[16, 0, 0], [-16, 0, 0], [0, 16, 0], [0, -16, 0], [0, 0, 16], [0, 0, -16]]) {
      const spot = new THREE.Mesh(new THREE.SphereGeometry(5.5, 10, 8), new THREE.MeshStandardMaterial({ color: '#1a1a1a' }));
      spot.position.set(x * 0.9, y * 0.9, z * 0.9);
      ball.add(spot);
    }
    ball.visible = false;
    scene.add(ball);
    const drone = new THREE.Group();
    drone.add(new THREE.Mesh(new THREE.BoxGeometry(18, 8, 14), new THREE.MeshStandardMaterial({ color: '#c9d2e6', metalness: 0.6, roughness: 0.35 })));
    const droneEye = new THREE.Mesh(new THREE.SphereGeometry(3.2, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffd93d' }));
    droneEye.position.set(9, 0, 0);
    drone.add(droneEye);
    const droneRotor = new THREE.Group();
    for (const a of [0, Math.PI / 2]) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(30, 1.2, 3), new THREE.MeshStandardMaterial({ color: '#2a3046' }));
      blade.rotation.y = a;
      droneRotor.add(blade);
    }
    droneRotor.position.y = 7;
    drone.add(droneRotor);
    drone.scale.setScalar(0.65);
    drone.visible = false;
    scene.add(drone);

    // Husdjursrobotarna: en liten kropp med huvud och ben (hund och katt), drakungen med vingar.
    const petMeshes = {};
    function buildPet(id) {
      const look = { hund: ['#c98a4b', '#6a4020'], katt: ['#9aa7c7', '#3a4256'], drakunge: ['#ff6b3d', '#ffd93d'], pingvin: ['#1c2233', '#f4f4f4'], uggla: ['#8a6a4a', '#e8d2a8'] }[id];
      const mat = new THREE.MeshStandardMaterial({ color: look[0], metalness: 0.4, roughness: 0.45 });
      const dark = new THREE.MeshStandardMaterial({ color: look[1], metalness: 0.3, roughness: 0.5 });
      const eyeMat = new THREE.MeshBasicMaterial({ color: id === 'drakunge' ? '#ffffff' : '#3ee8ff' });
      const g = new THREE.Group();
      const body = new THREE.Mesh(box(34, 18, 18), mat);
      body.position.y = 22;
      const head = new THREE.Mesh(box(18, 16, 16), mat);
      head.position.set(22, 32, 0);
      const eye = new THREE.Mesh(box(3, 3, 12), eyeMat);
      eye.position.set(31, 35, 0);
      const tail = new THREE.Mesh(box(14, 4, 4), dark);
      tail.position.set(-22, 28, 0);
      tail.rotation.z = 0.6;
      g.add(body, head, eye, tail);
      const legs = [];
      for (const [x, z] of [[11, 6], [11, -6], [-11, 6], [-11, -6]]) {
        const leg = new THREE.Mesh(box(5, 13, 5), dark);
        leg.position.set(x, 7, z);
        g.add(leg);
        legs.push(leg);
      }
      const ears = [];
      if (id === 'hund' || id === 'katt') {
        for (const z of [5, -5]) {
          const ear = new THREE.Mesh(id === 'katt' ? new THREE.ConeGeometry(3.5, 8, 4) : box(4, 8, 3), dark);
          ear.position.set(id === 'katt' ? 22 : 18, 44, z);
          g.add(ear);
          ears.push(ear);
        }
      }
      const wings = [];
      if (id === 'drakunge' || id === 'uggla' || id === 'pingvin') {
        for (const side of [1, -1]) {
          const wing = new THREE.Mesh(box(20, 2, 22), dark);
          wing.position.set(-2, 32, side * 16);
          g.add(wing);
          wings.push({ wing, side });
        }
      }
      g.userData = { legs, wings, tail };
      g.visible = false;
      scene.add(g);
      return g;
    }
    function updatePet(pet) {
      for (const k in petMeshes) petMeshes[k].visible = false;
      if (!pet) return;
      const g = petMeshes[pet.id] || (petMeshes[pet.id] = buildPet(pet.id));
      g.visible = true;
      g.position.set(wx(pet.x), wy(pet.y), pet.z);
      g.rotation.y = pet.facing > 0 ? 0 : Math.PI;
      g.scale.setScalar(pet.scale || 1); // husdjuret växer (se PET_STAGES)
      const { legs, wings, tail } = g.userData;
      const swing = pet.moving ? Math.sin(pet.t * 18) * 0.6 : 0;
      legs.forEach((l, i) => { l.rotation.z = i % 2 ? swing : -swing; });
      for (const { wing, side } of wings) wing.rotation.x = side * (0.3 + Math.sin(pet.t * 16) * 0.5);
      tail.rotation.y = Math.sin(pet.t * 10) * 0.5;
    }

    const rigs = new Map();
    function rigFor(owner, slot, def) {
      let byOwner = rigs.get(owner);
      if (!byOwner) { byOwner = {}; rigs.set(owner, byOwner); }
      const key = rigKey(def);
      let rig = byOwner[slot];
      if (!rig || rig.key !== key) {
        if (rig) scene.remove(rig.root);
        rig = buildRobot(def);
        rig.key = key;
        scene.add(rig.root);
        byOwner[slot] = rig;
      }
      rig.used = true;
      rig.root.visible = true;
      return rig;
    }

    const booms = new Map();
    const bubble = (color, op) => () => new THREE.Mesh(sphere(1), basic(color, op));
    const pools = {
      buff: makePool(scene, () => new THREE.Mesh(sphere(1), new THREE.MeshBasicMaterial({ color: '#ff4632', wireframe: true, transparent: true, opacity: 0.6 }))),
      reflect: makePool(scene, bubble('#c8ffeb', 0.25)),
      frozen: makePool(scene, bubble('#a0e1ff', 0.55)),
      shield: makePool(scene, bubble('#5fd6c0', 0.28)),
      laser: makePool(scene, () => new THREE.Mesh(box(1, 2, 2), basic('#ff3232', 0.6))),
      marker: makePool(scene, () => { const m = new THREE.Mesh(cone(9, 16, 4), basic('#35d0ff')); m.rotation.z = Math.PI; return m; }),
      projOuter: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#ffffff', 0.85, true))),
      projInner: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#ffffff'))),
      beamOuter: makePool(scene, () => { const m = new THREE.Mesh(cyl(1, 1, 1), basic('#ffffff', 0.8, true)); m.rotation.z = Math.PI / 2; return m; }),
      beamInner: makePool(scene, () => { const m = new THREE.Mesh(cyl(1, 1, 1), basic('#ffffff', 1, true)); m.rotation.z = Math.PI / 2; return m; }),
      strikeRing: makePool(scene, () => { const m = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 32), basic('#ff5a8c', 0.8)); m.rotation.x = -Math.PI / 2; return m; }),
      strikeColumn: makePool(scene, () => new THREE.Mesh(cyl(34, 34, 700, 20), basic('#ffc8e6', 0.85, true))),
      wave: makePool(scene, () => new THREE.Mesh(cone(16, 34, 8), basic('#ffbe5a', 0.85))),
      cloud: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#8fe05a', 0.5))),
      mine: makePool(scene, () => new THREE.Mesh(cyl(14, 14, 6, 16), new THREE.MeshStandardMaterial({ color: '#888888' }))),
      mineLight: makePool(scene, () => new THREE.Mesh(sphere(4), basic('#ffd93d'))),
      // Laserspåret: en glödande platta per bit laserfält, i robotens ögonfärg.
      flag: makePool(scene, () => {
        const g = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.5, 120, 8), new THREE.MeshStandardMaterial({ color: '#dddddd', metalness: 0.5, roughness: 0.4 }));
        pole.position.y = 60;
        const cloth = new THREE.Mesh(new THREE.BoxGeometry(46, 30, 2), new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.35 }));
        cloth.position.set(24, 103, 0);
        const base = new THREE.Mesh(new THREE.TorusGeometry(46, 3, 8, 32), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
        base.rotation.x = Math.PI / 2;
        g.add(pole, cloth, base);
        g.userData = { cloth, base };
        return g;
      }),
      eventWall: makePool(scene, () => new THREE.Mesh(box(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#5a6a80', emissive: '#3ee8ff', emissiveIntensity: 0.15, roughness: 0.6 }))),
      floorPit: makePool(scene, () => {
        const g = new THREE.Group();
        const hole = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#010104' }));
        hole.rotation.x = -Math.PI / 2;
        const edge = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ff7a1a', transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }));
        edge.rotation.x = -Math.PI / 2;
        edge.position.y = -0.5;
        g.add(edge, hole);
        g.userData = { hole, edge };
        return g;
      }),
      floorWarn: makePool(scene, () => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ff2a1a', transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
        m.rotation.x = -Math.PI / 2;
        return m;
      }),
      bigBall: makePool(scene, () => {
        const g = new THREE.Group();
        const m = new THREE.Mesh(new THREE.SphereGeometry(34, 20, 14), new THREE.MeshStandardMaterial({ color: '#ff5a5a', roughness: 0.4 }));
        const band = new THREE.Mesh(new THREE.TorusGeometry(34.5, 4, 6, 24), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.4 }));
        g.add(m, band);
        g.userData = { m, band };
        return g;
      }),
      castle: makePool(scene, () => {
        const g = new THREE.Group();
        const stone = new THREE.MeshStandardMaterial({ color: '#8a8070', roughness: 0.9 });
        const keep = new THREE.Mesh(new THREE.BoxGeometry(70, 110, 110), stone);
        keep.position.y = 55;
        const t1 = new THREE.Mesh(new THREE.CylinderGeometry(20, 22, 150, 10), stone);
        t1.position.set(0, 75, -60);
        const t2 = t1.clone();
        t2.position.z = 60;
        const flagMat = new THREE.MeshBasicMaterial({ color: '#3ee8ff', side: THREE.DoubleSide });
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(36, 22), flagMat);
        flag.position.set(0, 180, 0);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 60, 4), new THREE.MeshBasicMaterial({ color: '#dddddd' }));
        pole.position.set(-18, 160, 0);
        g.add(keep, t1, t2, flag, pole);
        g.userData = { stone, flagMat, flag };
        return g;
      }),
      prankTrap: makePool(scene, () => {
        const g = new THREE.Group();
        const banana = new THREE.Mesh(new THREE.TorusGeometry(12, 4, 6, 12, Math.PI), new THREE.MeshStandardMaterial({ color: '#ffe14d' }));
        banana.rotation.x = -Math.PI / 2;
        banana.position.y = 4;
        const spring = new THREE.Mesh(new THREE.TorusGeometry(10, 2.5, 6, 14), new THREE.MeshStandardMaterial({ color: '#c0c8d8', metalness: 0.6 }));
        spring.rotation.x = -Math.PI / 2;
        const spring2 = spring.clone();
        spring.position.y = 4; spring2.position.y = 12;
        const springGroup = new THREE.Group();
        springGroup.add(spring, spring2);
        const horn = new THREE.Mesh(new THREE.ConeGeometry(12, 30, 12, 1, true), new THREE.MeshStandardMaterial({ color: '#ff4d4d', side: THREE.DoubleSide }));
        horn.rotation.z = Math.PI / 2;
        horn.position.y = 14;
        g.add(banana, springGroup, horn);
        g.userData = { banana, spring: springGroup, horn };
        return g;
      }),
      floodWater: makePool(scene, () => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#2a7ac8', transparent: true, opacity: 0.55, depthWrite: false }));
        m.rotation.x = -Math.PI / 2;
        return m;
      }),
      tornado: makePool(scene, () => {
        // Tre trattar i varandra som snurrar åt olika håll.
        const g = new THREE.Group();
        const layers = [];
        for (let i = 0; i < 3; i++) {
          const m = new THREE.Mesh(new THREE.CylinderGeometry(95 - i * 18, 16 + i * 4, 330 - i * 30, 24, 1, true),
            new THREE.MeshBasicMaterial({ color: i === 1 ? '#9aa7c7' : '#c8d0e0', transparent: true, opacity: 0.22 - i * 0.04, side: THREE.DoubleSide, depthWrite: false }));
          m.position.y = (330 - i * 30) / 2;
          g.add(m);
          layers.push(m);
        }
        g.userData = { layers };
        return g;
      }),
      magnetPlate: makePool(scene, () => {
        const g = new THREE.Group();
        const red = new THREE.Mesh(new THREE.CircleGeometry(48, 24, 0, Math.PI), new THREE.MeshBasicMaterial({ color: '#ff3b5a', transparent: true, opacity: 0.8 }));
        const blue = new THREE.Mesh(new THREE.CircleGeometry(48, 24, Math.PI, Math.PI), new THREE.MeshBasicMaterial({ color: '#3ee8ff', transparent: true, opacity: 0.8 }));
        const ring = new THREE.Mesh(new THREE.RingGeometry(230, 240, 48), new THREE.MeshBasicMaterial({ color: '#b388ff', transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending }));
        for (const m of [red, blue, ring]) m.rotation.x = -Math.PI / 2;
        g.add(red, blue, ring);
        g.userData = { ring };
        return g;
      }),
      lavaFloor: makePool(scene, () => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ff4a1a', transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
        m.rotation.x = -Math.PI / 2;
        return m;
      }),
      powerup: makePool(scene, () => {
        const g = new THREE.Group();
        const m = new THREE.Mesh(new THREE.BoxGeometry(34, 34, 34), new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.45, roughness: 0.4 }));
        const ring = new THREE.Mesh(new THREE.TorusGeometry(30, 2.5, 8, 28), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
        ring.rotation.x = Math.PI / 2;
        g.add(m, ring);
        g.userData = { m, ring };
        return g;
      }),
      trail: makePool(scene, () => new THREE.Mesh(box(26, 3, 26), new THREE.MeshBasicMaterial({ color: '#ff3b3b', transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }))),
      particle: makePool(scene, () => new THREE.Mesh(box(5, 5, 5), basic('#ffffff', 1))),
      halo: makePool(scene, () => { const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 64), basic('#fff3b0', 0.9, true)); m.rotation.x = -Math.PI / 2; return m; }),
      haloWall: makePool(scene, () => new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 64, 1, true), fadeUp('#ffe36b'))),
      quake: makePool(scene, () => { const m = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), basic('#caa968', 0.8, true)); m.rotation.x = -Math.PI / 2; return m; }),
      holeCore: makePool(scene, () => new THREE.Mesh(sphere(1), new THREE.MeshBasicMaterial({ color: '#000000' }))),
      holeRing: makePool(scene, () => new THREE.Mesh(new THREE.TorusGeometry(1, 0.12, 8, 40), basic('#b46bff', 0.85, true))),
      holeDisc: makePool(scene, () => { const m = new THREE.Mesh(new THREE.RingGeometry(0.3, 1, 40), basic('#5a1fa8', 0.45, true)); m.rotation.x = -Math.PI / 2; return m; }),
      haloPillar: makePool(scene, () => new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 24, 1, true), fadeUp('#ffe680'))),
      haloSpark: makePool(scene, () => new THREE.Mesh(new THREE.OctahedronGeometry(3.5), basic('#fff6c8', 1, true))),
      feather: makePool(scene, () => new THREE.Mesh(box(2, 14, 6), basic('#ffffff', 0.9))),
      quakeSpike: makePool(scene, () => {
        const m = new THREE.Mesh(cone(1, 1, 5), new THREE.MeshStandardMaterial({ color: '#5a5260', emissive: '#3ee8ff', emissiveIntensity: 0.15, flatShading: true }));
        m.castShadow = true;
        return m;
      }),
      quakeCrack: makePool(scene, () => new THREE.Mesh(box(1, 2, 6), basic('#3ee8ff', 0.9, true))),
      quakeDust: makePool(scene, () => { const s = glowSprite(softTex(), '#b9a98a'); s.material.blending = THREE.NormalBlending; return s; }),
      holeDisk: makePool(scene, () => new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshBasicMaterial({ map: accretionTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }))),
      holeCorona: makePool(scene, () => glowSprite(coronaTex())),
      holeBit: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#d9a8ff', 1, true))),
      wolf: makePool(scene, () => {
        const w = new THREE.Group();
        const mat = basic('#7fd0ff', 0.75, true);
        const body = new THREE.Mesh(box(34, 14, 14), mat);
        body.position.y = 18;
        const head = new THREE.Mesh(box(14, 12, 12), mat);
        head.position.set(20, 24, 0);
        const snout = new THREE.Mesh(box(8, 6, 7), mat);
        snout.position.set(29, 21, 0);
        w.add(body, head, snout);
        for (const z of [-4, 4]) {
          const ear = new THREE.Mesh(cone(2.5, 7, 4), mat);
          ear.position.set(18, 33, z);
          w.add(ear);
        }
        for (const [x, z] of [[-12, -5], [-12, 5], [10, -5], [10, 5]]) {
          const leg = new THREE.Mesh(box(4, 12, 4), mat);
          leg.position.set(x, 6, z);
          w.add(leg);
        }
        const eyes = new THREE.Mesh(box(2, 2, 9), basic('#ffffff'));
        eyes.position.set(26, 27, 0);
        w.add(eyes);
        w.userData.mat = mat;
        return w;
      }),
      wolfGlow: makePool(scene, () => glowSprite(softTex(), '#5fb8ff')),
      rootSpike: makePool(scene, () => {
        const m = new THREE.Mesh(cone(1, 1, 5), new THREE.MeshStandardMaterial({ color: '#5a3a1e', emissive: '#2faa3a', emissiveIntensity: 0.25, flatShading: true }));
        m.castShadow = true;
        return m;
      }),
      rootLeaf: makePool(scene, () => new THREE.Mesh(box(8, 1.5, 4), basic('#5fd06a', 0.95))),
      chainLink: makePool(scene, () => new THREE.Mesh(new THREE.TorusGeometry(4, 1.2, 6, 10), basic('#ffd93d', 1, true))),
      // Robotstadens portaler: en sockel, en stående ring och en ljuspelare i portalens färg.
      station: makePool(scene, () => {
        const g = new THREE.Group();
        const base = new THREE.Mesh(cyl(46, 52, 10, 32), new THREE.MeshStandardMaterial({ color: '#2a3556', metalness: 0.5, roughness: 0.4 }));
        base.position.y = 5;
        base.receiveShadow = true;
        const ringMat = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.9, metalness: 0.4, roughness: 0.3 });
        const ring = new THREE.Mesh(new THREE.TorusGeometry(40, 5, 12, 40), ringMat);
        ring.position.y = 58;
        const fillMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.25, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
        const fill = new THREE.Mesh(new THREE.CircleGeometry(36, 32), fillMat);
        fill.position.y = 58;
        const beamMat = fadeUp('#ffffff');
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(30, 30, 1, 24, 1, true), beamMat);
        beam.scale.y = 260;
        beam.position.y = 130;
        g.add(base, ring, fill, beam);
        g.userData = { ring, fill, ringMat, fillMat, beamMat };
        return g;
      }),
      clockFace: makePool(scene, () => { const m = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ map: clockTex(), color: '#ffe9a8', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })); m.rotation.x = -Math.PI / 2; return m; }),
      clockHand: makePool(scene, () => new THREE.Mesh(box(1, 3, 1), basic('#fff3c4', 0.95, true))),
      clockDome: makePool(scene, () => new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), basic('#9fd8ff', 0.12, true))),
      meteorWarn: makePool(scene, () => { const m = new THREE.Mesh(new THREE.RingGeometry(0.75, 1, 40), basic('#ff3b1f', 0.85, true)); m.rotation.x = -Math.PI / 2; return m; }),
      meteorRock: makePool(scene, () => new THREE.Mesh(new THREE.DodecahedronGeometry(1), new THREE.MeshStandardMaterial({ color: '#3a2418', emissive: '#ff5a1a', emissiveIntensity: 0.8, flatShading: true }))),
      meteorFire: makePool(scene, () => glowSprite(softTex(), '#ff8a2a')),
      meteorTrail: makePool(scene, () => new THREE.Mesh(new THREE.CylinderGeometry(1, 0.1, 1, 10, 1, true), fadeUp('#ffb347'))),
      tideWall: makePool(scene, () => new THREE.Mesh(box(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#1f7fd0', emissive: '#0f4a8a', emissiveIntensity: 0.5, transparent: true, opacity: 0.72, roughness: 0.15, metalness: 0.1, depthWrite: false }))),
      tideFoam: makePool(scene, () => new THREE.Mesh(box(1, 1, 1), basic('#e8fbff', 0.9))),
      tideGap: makePool(scene, () => new THREE.Mesh(box(1, 1, 1), basic('#7ff9ff', 0.35, true))),
      superGlow: makePool(scene, () => glowSprite(softTex())),
      dragonFlame: makePool(scene, () => new THREE.Mesh(cone(1, 1, 6), basic('#ff8a2a', 0.9, true))),
      mirror: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#dff6ff', 0.3, true))),
      mirrorRing: makePool(scene, () => new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 8, 48), basic('#ffffff', 0.9, true))),
      gravRing: makePool(scene, () => { const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 8, 40), basic('#c47bff', 0.9, true)); m.rotation.x = -Math.PI / 2; return m; }),
      reviveMote: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#a6ffcb', 1, true))),
      megaCharge: makePool(scene, () => glowSprite(softTex(), '#3ee8ff')),
      boltSeg: makePool(scene, () => new THREE.Mesh(box(1, 1, 1), basic('#fff6c0', 1, true))),
      boltGlow: makePool(scene, () => new THREE.Mesh(box(1, 1, 1), basic('#8fb8ff', 0.5, true))),
      boom: makePool(scene, () => new THREE.Mesh(sphere(1), basic('#c47bff', 0.8, true))),
      boomRing: makePool(scene, () => { const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 8, 48), basic('#ffffff', 1, true)); m.rotation.x = -Math.PI / 2; return m; }),
    };

    function fighterEffects(f, isPlayer) {
      const cx = wx(f.x);
      const cy = wy(f.y - f.h / 2);
      const cz = f.z || 0;
      const ell = (pool, sx, sy, color) => {
        const m = pool.get();
        m.position.set(cx, cy, cz);
        m.scale.set(f.w * sx, f.h * sy, f.w * sx);
        if (color) m.material.color.set(color);
        return m;
      };
      if (f.buffT > 0) ell(pools.buff, 0.9, 0.62).material.opacity = 0.45 + 0.25 * Math.sin(f.time * 14);
      if (f.reflectT > 0) ell(pools.reflect, 0.95, 0.6).material.opacity = 0.18 + 0.12 * Math.sin(f.time * 20);
      if (f.frozenT > 0) ell(pools.frozen, 0.85, 0.58);
      if (f.shieldT > 0) ell(pools.shield, 0.95, 0.6);
      if (f.rootT > 0) {
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const sp = pools.rootSpike.get();
          const h = 26 * Math.min(1, f.rootT * 3);
          sp.scale.set(5, h, 5);
          sp.position.set(cx + Math.cos(a) * f.w * 0.45, wy(f.y) + h / 2, cz + Math.sin(a) * f.w * 0.45);
          sp.rotation.set(Math.sin(a) * -0.4, 0, Math.cos(a) * 0.4);
        }
      }
      // Bossens fas 2: ett pulserande rött sken runt hela roboten.
      if (f.phase2 && !f.dead) {
        const rage = pools.superGlow.get();
        rage.position.set(cx, cy, cz);
        rage.scale.set(f.w * 2.4, f.h * 1.7, 1);
        rage.material.color.set('#ff1a1a');
        rage.material.opacity = 0.35 + 0.2 * Math.sin(f.time * 10);
      }
      // ---- Supervapnens superkrafter ----
      if (f.dragonT > 0) {
        // Drakvrede: lågor som slickar uppåt runt hela roboten.
        const aura = pools.superGlow.get();
        aura.position.set(cx, cy, cz);
        aura.scale.set(f.w * 2.6, f.h * 1.9, 1);
        aura.material.color.set('#ff5a1a');
        aura.material.opacity = 0.55 + 0.2 * Math.sin(f.time * 18);
        for (let i = 0; i < 9; i++) {
          const fl = pools.dragonFlame.get();
          const a = (i / 9) * Math.PI * 2 + f.time * 2;
          const k = (f.time * 2.5 + i * 0.37) % 1;
          fl.position.set(cx + Math.cos(a) * f.w * 0.55, wy(f.y) + k * f.h * 1.1, cz + Math.sin(a) * f.w * 0.55);
          fl.scale.set(11 * (1 - k * 0.6), 34 * (1 - k * 0.5), 11 * (1 - k * 0.6));
          fl.material.opacity = 0.9 * (1 - k);
        }
      }
      if (f.mirrorT > 0) {
        // Spegelvärn: en blank spegelbubbla med en ring som snurrar runt den.
        const m = ell(pools.mirror, 1.0, 0.66);
        m.material.opacity = 0.35 + 0.1 * Math.sin(f.time * 10);
        const r = pools.mirrorRing.get();
        r.position.set(cx, cy, cz);
        r.scale.setScalar(f.w * 1.1);
        r.rotation.set(1.1 + Math.sin(f.time * 3) * 0.3, f.time * 4, 0);
      }
      if (f.floatT > 0) {
        // Antigravitation: lila ringar som håller roboten svävande, och ett sken på marken under.
        for (let i = 0; i < 3; i++) {
          const r = pools.gravRing.get();
          const k = (f.time * 1.2 + i / 3) % 1;
          r.position.set(cx, wy(f.y) - 10 + k * (f.h + 20), cz);
          r.scale.setScalar(f.w * (0.9 + 0.3 * Math.sin(k * Math.PI)));
          r.material.opacity = Math.sin(k * Math.PI) * 0.9;
        }
        const d = pools.holeDisc.get();
        d.position.set(cx, 2, cz);
        d.scale.setScalar(70);
        d.rotation.z = f.time * 3;
      }
      if (f.reviveT > 0) {
        // Livsljus: gröna ljus som spiralar uppåt.
        const k0 = 1 - f.reviveT / 1.4;
        for (let i = 0; i < 16; i++) {
          const m = pools.reviveMote.get();
          const k = (k0 * 1.5 + i / 16) % 1;
          const a = i * 0.9 + k * 8;
          m.position.set(cx + Math.cos(a) * f.w * 0.7, wy(f.y) + k * f.h * 1.4, cz + Math.sin(a) * f.w * 0.7);
          m.scale.setScalar(3 * (1 - k) + 1);
        }
        const g = pools.superGlow.get();
        g.position.set(cx, cy, cz);
        g.scale.set(f.w * 2.4, f.h * 1.8, 1);
        g.material.color.set('#7dffb0');
        g.material.opacity = f.reviveT / 1.4 * 0.7;
      }
      const a = f.act;
      if (a && f.def.special.type === 'snipe' && a.t < 0.85) {
        const m = pools.laser.get();
        const x0 = wx(f.x + f.facing * (f.w / 2));
        m.scale.set(900, 1, 1);
        m.position.set(x0 + f.facing * 450, wy(f.y - f.h * 0.55), cz);
        m.material.opacity = 0.25 + 0.6 * (a.t / 0.85);
      }
      if (isPlayer && !f.dead) {
        const m = pools.marker.get();
        m.position.set(cx, wy(f.y - f.h - 22), cz);
        m.rotation.y = f.time * 3;
      }
    }

    function drawFighter(entry) {
      const { f, pose } = entry;
      if (f.dashT > 0 || f.dodgeT > 0) {
        const gx = f.dodgeT > 0 ? f.dodgeX * 40 : f.facing * 32;
        const gz = f.dodgeT > 0 ? f.dodgeZ * 40 : 0;
        for (let i = 1; i <= 3; i++) {
          poseRobot(rigFor(f, `ghost${i}`, f.def), { ...pose, x: f.x - gx * i, z: (f.z || 0) - gz * i, alpha: 0.28 / i, flash: 0 });
        }
      }
      if (f.act && f.act.kind === 'special' && f.def.special.type === 'teleport') {
        const t = f.act.t;
        pose.alpha = t < 0.25 ? 1 - (t / 0.25) * 0.95 : Math.min(1, 0.05 + (t - 0.25) / 0.15);
      }
      if (f.ghostT > 0) pose.alpha = 0.04; // spökmatchen: nästan helt osynlig
      poseRobot(rigFor(f, 'main', f.def), pose);
      fighterEffects(f, entry.isPlayer);
    }

    function drawProjectiles(s) {
      for (const p of s.projectiles || []) {
        const o = pools.projOuter.get();
        o.position.set(wx(p.x), wy(p.y), p.z || 0);
        o.scale.setScalar(p.r * 1.25);
        o.material.color.set(p.color);
        const i = pools.projInner.get();
        i.position.copy(o.position);
        i.scale.setScalar(p.r * 0.5);
      }
      for (const b of s.beams || []) {
        const a = clamp(b.t / b.max, 0, 1);
        const len = Math.abs(b.x1 - b.x0);
        const mid = wx((b.x0 + b.x1) / 2);
        const o = pools.beamOuter.get();
        o.position.set(mid, wy(b.y), b.z || 0);
        o.scale.set(7, len, 7);
        o.material.color.set(b.color);
        o.material.opacity = a * 0.8;
        const i = pools.beamInner.get();
        i.position.copy(o.position);
        i.scale.set(2.5, len, 2.5);
        i.material.opacity = a;
      }
      for (const st of s.strikes || []) {
        if (!st.done) {
          const k = clamp(st.t / st.delay, 0, 1);
          const m = pools.strikeRing.get();
          m.position.set(wx(st.x), 2, st.z || 0);
          m.scale.setScalar(46 * (0.4 + 0.6 * k));
          m.material.opacity = 0.35 + 0.5 * k;
        } else {
          const m = pools.strikeColumn.get();
          m.position.set(wx(st.x), 350, st.z || 0);
          m.material.opacity = clamp(1 - (st.t - st.delay) / 0.25, 0, 1) * 0.85;
        }
      }
      for (const w of s.waves || []) {
        const m = pools.wave.get();
        m.position.set(wx(w.x), 17, w.z || 0);
        m.rotation.z = -w.dir * 0.35;
      }
      for (const c of s.clouds || []) {
        const m = pools.cloud.get();
        m.position.set(wx(c.x), 30, c.z || 0);
        m.scale.set(c.r, 34, c.r * 0.8);
        m.material.opacity = clamp(c.life / 3, 0.25, 0.7) * 0.75;
      }
      for (const tr of s.trails || []) {
        const m = pools.trail.get();
        m.position.set(wx(tr.x), 2, tr.z || 0);
        m.material.color.set(tr.color);
        m.material.opacity = 0.55 + 0.25 * Math.sin(performance.now() / 120 + (tr.x + tr.z) * 0.05); // pulserar längs spåret
      }
      for (const mi of s.mines || []) {
        const m = pools.mine.get();
        m.position.set(wx(mi.x), 3, mi.z || 0);
        m.material.color.set(mi.color);
        const l = pools.mineLight.get();
        l.position.set(wx(mi.x), 8, mi.z || 0);
        l.material.color.set(mi.armT <= 0 && Math.sin(mi.life * 14) > 0 ? '#ff3030' : '#ffd93d');
      }
      for (const h of s.halos || []) {
        const fade = clamp(1 - h.r / h.max, 0, 1);
        const age = (h.r - 20) / h.speed;
        const ring = pools.halo.get();
        ring.position.set(wx(h.x), 3, h.z || 0);
        ring.scale.setScalar(h.r);
        ring.material.opacity = 0.9 * fade + 0.1;
        const wall = pools.haloWall.get();
        wall.position.set(wx(h.x), 40, h.z || 0);
        wall.scale.set(h.r, 80, h.r);
        wall.material.opacity = 0.9 * fade;
        // En ljuspelare från himlen över Seraph när gloria tänds.
        if (age < 0.6) {
          const pil = pools.haloPillar.get();
          const k = age / 0.6;
          pil.position.set(wx(h.owner.x), 450, h.owner.z || 0);
          pil.scale.set(70 * (1 - k * 0.6), 900, 70 * (1 - k * 0.6));
          pil.material.opacity = 1 - k;
        }
        // Gnistor som stiger längs ringen.
        for (let i = 0; i < 36; i++) {
          const a = (i / 36) * Math.PI * 2 + i * 0.4;
          const m = pools.haloSpark.get();
          const up = (age * 140 + i * 17) % 70;
          m.position.set(wx(h.x) + Math.cos(a) * h.r, 6 + up, (h.z || 0) + Math.sin(a) * h.r);
          m.scale.setScalar(fade * (1 - up / 90));
          m.rotation.y = age * 6 + i;
        }
        // Fjädrar som singlar ner runt Seraph.
        for (let i = 0; i < 10; i++) {
          const m = pools.feather.get();
          const a = i * 2.4;
          const fall = age * 60;
          m.position.set(wx(h.owner.x) + Math.cos(a) * (30 + i * 6) + Math.sin(age * 4 + i) * 10,
            170 + (i % 4) * 20 - fall, (h.owner.z || 0) + Math.sin(a) * (30 + i * 6));
          m.rotation.set(Math.sin(age * 5 + i) * 0.8, a, 0.6 + Math.cos(age * 4 + i) * 0.5);
          m.material.opacity = 0.9 * fade;
        }
      }
      for (const q of s.quakes || []) {
        // Varje skalv: en ring rusar ut, stenspjut skjuter upp och sprickor lyser i marken.
        const cx = wx(q.x);
        const cz = q.z || 0;
        const total = q.ticks[q.ticks.length - 1] + 0.3;
        const crackGrow = clamp(q.t / 0.35, 0, 1) * clamp((total - q.t) / 0.3, 0, 1);
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * Math.PI * 2 + 0.3;
          const len = 60 + (i % 3) * 50;
          const m = pools.quakeCrack.get();
          m.scale.set(len * crackGrow, 1, 1);
          m.position.set(cx + Math.cos(a) * len * crackGrow / 2, 1.5, cz - Math.sin(a) * len * crackGrow / 2);
          m.rotation.y = a;
          m.material.opacity = 0.5 + 0.4 * Math.sin(q.t * 20 + i);
        }
        for (let i = 0; i < q.i; i++) {
          const age = q.t - q.ticks[i];
          if (age > 0.6) continue;
          const m = pools.quake.get();
          m.position.set(cx, 2 + i * 0.3, cz);
          m.scale.setScalar(60 + age * 1600);
          m.material.opacity = 0.8 * (1 - age / 0.6);
          for (let ringK = 0; ringK < 5; ringK++) {
            const local = age - ringK * 0.05;
            if (local < 0 || local > 0.45) continue;
            const h = Math.sin(Math.PI * local / 0.45) * (70 - ringK * 6);
            const r = 80 + ringK * 75;
            const n = 8 + ringK * 3;
            for (let j = 0; j < n; j++) {
              const a = (j / n) * Math.PI * 2 + i * 0.7 + ringK;
              const sp = pools.quakeSpike.get();
              const w = 10 + ((j * 7 + ringK) % 3) * 4;
              sp.scale.set(w, h, w);
              sp.position.set(cx + Math.cos(a) * r, h / 2 - 2, cz + Math.sin(a) * r * 0.8);
              sp.rotation.set(Math.sin(j) * 0.25, 0, Math.cos(j) * 0.25);
            }
          }
          for (let j = 0; j < 8; j++) {
            const d = pools.quakeDust.get();
            const a = (j / 8) * Math.PI * 2 + i;
            const r = 60 + age * 500;
            d.position.set(cx + Math.cos(a) * r, 20 + age * 40, cz + Math.sin(a) * r * 0.6);
            d.scale.setScalar(60 + age * 120);
            d.material.opacity = 0.5 * (1 - age / 0.6);
          }
        }
      }
      for (const h of s.holes || []) {
        const grow = clamp((h.max - h.life) / 0.3, 0, 1);
        const shrink = h.life < 0.25 ? h.life / 0.25 : 1;
        const sc = grow * (0.4 + 0.6 * shrink);
        const y = 60;
        const x = wx(h.x);
        const z = h.z || 0;
        const core = pools.holeCore.get();
        core.position.set(x, y, z);
        core.scale.setScalar(24 * sc);
        const corona = pools.holeCorona.get();
        corona.position.set(x, y, z);
        corona.scale.setScalar(160 * sc);
        const disk = pools.holeDisk.get();
        disk.position.set(x, y, z);
        disk.scale.setScalar(110 * sc);
        disk.rotation.set(-1.25, 0, h.life * 5);
        const ring = pools.holeRing.get();
        ring.position.copy(core.position);
        ring.scale.setScalar(40 * sc);
        ring.rotation.set(1.2, h.life * 6, 0);
        const disc = pools.holeDisc.get();
        disc.position.set(x, 2, z);
        disc.scale.setScalar(130 * grow);
        disc.rotation.z = h.life * 3;
        // Bitar som virvlar in mot hålet.
        for (let i = 0; i < 28; i++) {
          const ph = ((h.max - h.life) * 0.9 + i / 28) % 1;
          const r = 170 * (1 - ph) + 12;
          const a = i * 2.1 + ph * 9;
          const b = pools.holeBit.get();
          b.position.set(x + Math.cos(a) * r, y + Math.sin(i * 1.7) * 40 * (1 - ph), z + Math.sin(a) * r);
          b.scale.setScalar(1.5 + ph * 2.5);
        }
        booms.set(h, { x, z, t: 0 });
      }
      // När hålet imploderat finns det inte längre i spelet: rita smällen ett tag till.
      for (const [h, b] of booms) {
        if ((s.holes || []).includes(h)) continue;
        b.t += 1 / 60;
        if (b.t > 0.6) { booms.delete(h); continue; }
        const k = b.t / 0.6;
        const m = pools.boom.get();
        m.position.set(b.x, 60, b.z);
        m.scale.setScalar(20 + k * 170);
        m.material.opacity = 0.8 * (1 - k);
        for (let i = 0; i < 2; i++) {
          const r = pools.boomRing.get();
          r.position.set(b.x, 4 + i * 56, b.z);
          r.scale.setScalar(30 + k * (320 - i * 120));
          r.material.opacity = 1 - k;
        }
      }
      for (const b of s.megabeams || []) {
        const x0 = wx(b.x) + b.dir * 30;
        const y = wy(b.y);
        if (b.t < 0.4) {
          // Laddning: ett växande, flimrande ljusklot framför roboten.
          const c = pools.megaCharge.get();
          c.position.set(x0, y, b.z);
          c.scale.setScalar(30 + (b.t / 0.4) * 90 + Math.sin(b.t * 60) * 8);
        } else {
          const k = (b.t - 0.4) / 0.6;
          const x1 = b.dir > 0 ? W / 2 + 200 : -W / 2 - 200;
          const len = Math.abs(x1 - x0);
          const mid = (x0 + x1) / 2;
          const o = pools.beamOuter.get();
          o.position.set(mid, y, b.z);
          o.scale.set(46 * (1 - k * 0.5), len, 46 * (1 - k * 0.5));
          o.material.color.set('#3ee8ff');
          o.material.opacity = 0.85 * (1 - k);
          const i = pools.beamInner.get();
          i.position.copy(o.position);
          i.scale.set(16 * (1 - k * 0.5), len, 16 * (1 - k * 0.5));
          i.material.opacity = 1 - k;
          const c = pools.megaCharge.get();
          c.position.set(x0, y, b.z);
          c.scale.setScalar(140 * (1 - k));
        }
      }
      // Robotfotbollens boll.
      ball.visible = !!s.ball;
      if (s.ball) {
        ball.position.set(wx(s.ball.x), wy(s.ball.y), s.ball.z);
        ball.rotation.z = -s.ball.spin;
      }
      // Fånga flaggan: flaggorna (bärs de följer de med bäraren) och en ring vid varje bas.
      for (const fl of s.flags || []) {
        const g = pools.flag.get();
        const { cloth, base } = g.userData;
        cloth.visible = true;
        g.children[0].visible = true;
        cloth.material.color.set(fl.color);
        cloth.material.emissive.set(fl.color);
        base.material.color.set(fl.color);
        cloth.rotation.y = Math.sin(performance.now() / 300) * 0.25;
        g.position.set(wx(fl.x), wy(fl.y), fl.z);
        g.scale.setScalar(fl.carrier ? 0.6 : 1);
        base.visible = !fl.carrier;
        const home = pools.flag.get(); // basringen står kvar när flaggan är borta
        home.userData.cloth.visible = false;
        home.children[0].visible = false;
        home.userData.base.material.color.set(fl.color);
        home.position.set(wx(fl.base), wy(FLOOR), 0);
        home.scale.setScalar(1.2);
      }
      // Kartor som ändras: lavan på ena halvan (blinkar först som varning) och väggarna som växer upp.
      const ev = s.mapEvent;
      if (ev && ev.kind === 'lava') {
        const m = pools.lavaFloor.get();
        const on = ev.t >= ev.warn;
        m.material.opacity = on ? 0.55 + Math.sin(ev.t * 8) * 0.15 : (Math.sin(ev.t * 14) > 0 ? 0.35 : 0.05);
        m.scale.set(W / 2, 500, 1);
        m.position.set(wx(W / 2 + ev.side * W / 4), 1.5, 0);
      }
      if (ev && ev.walls) {
        for (const w of ev.walls) {
          if (w.h <= 1) continue;
          const m = pools.eventWall.get();
          m.scale.set(w.w, w.h, w.d);
          m.position.set(wx(w.x), w.h / 2, w.z);
        }
      }
      // Golvet rasar: hål där plattorna fallit, och blinkande rött på den som är på väg att falla.
      for (const t of s.floorTiles || []) {
        if (t.state === 'gone') {
          const g = pools.floorPit.get();
          g.userData.hole.scale.set(t.w, t.d, 1);
          g.userData.edge.scale.set(t.w + 8, t.d + 8, 1);
          g.position.set(wx(t.x), 2.5, t.z);
        } else if (t.state === 'warn') {
          const m = pools.floorWarn.get();
          m.material.opacity = Math.sin(t.t * (8 + t.t * 10)) > 0 ? 0.6 : 0.15;
          m.scale.set(t.w, t.d, 1);
          m.position.set(wx(t.x), 2, t.z);
        }
      }
      for (const b of s.bigBalls || []) {
        const g = pools.bigBall.get();
        g.userData.m.material.color.set(b.color);
        g.position.set(wx(b.x), 34, b.z);
        g.rotation.set(0, 0, -b.spin);
      }
      for (const c of s.castles || []) {
        const g = pools.castle.get();
        const k = Math.max(0.15, c.hp / 160);
        g.scale.set(1, k, 1);
        g.position.set(wx(c.x) + (c.hitT > 0 ? (Math.random() - 0.5) * 8 : 0), 0, 0);
        g.userData.flagMat.color.set(c.side === 'A' ? '#3ee8ff' : '#ff4d6d');
        g.userData.stone.color.set(c.hitT > 0 ? '#c8b090' : '#8a8070');
        g.userData.flag.rotation.y = Math.sin(performance.now() / 300) * 0.3;
      }
      for (const t of s.pranks || []) {
        const g = pools.prankTrap.get();
        g.userData.banana.visible = t.kind === 'banana';
        g.userData.spring.visible = t.kind === 'spring';
        g.userData.horn.visible = t.kind === 'horn';
        g.position.set(wx(t.x), 0, t.z);
        g.scale.setScalar(t.t < t.arm ? 0.5 + (t.t / t.arm) * 0.5 : 1);
      }
      if (s.flood && s.flood.level > 1) {
        const m = pools.floodWater.get();
        m.scale.set(W + 400, 1200, 1);
        m.material.color.set(s.flood.level >= 30 ? '#3a8ae8' : '#2a7ac8');
        m.material.opacity = 0.5 + (s.flood.level >= 30 ? Math.sin(s.flood.t * 12) * 0.08 : 0);
        m.position.set(0, s.flood.level, 0);
      }
      if (ev && ev.tor) {
        const g = pools.tornado.get();
        g.userData.layers.forEach((m, i) => { m.rotation.y = ev.tor.a * (i % 2 ? -1.4 : 1) + i; });
        g.position.set(wx(ev.tor.x), 0, ev.tor.z);
      }
      // Magnetfällorna: röd-blå plattor som snurrar, med en ring som visar hur långt de drar.
      if (ev && ev.plates) {
        for (const pl of ev.plates) {
          const g = pools.magnetPlate.get();
          g.rotation.y = (ev.t || 0) * 3;
          g.userData.ring.material.opacity = 0.15 + Math.sin((ev.t || 0) * 6) * 0.1;
          g.position.set(wx(pl.x), 2.2, pl.z);
        }
      }
      // Husdjuret.
      updatePet(s.pet);
      // Kraftlådorna: en lysande låda som snurrar och guppar, med en ring runt.
      for (const pu of s.powerups || []) {
        const g = pools.powerup.get();
        const { m, ring } = g.userData;
        m.material.color.set(pu.color);
        m.material.emissive.set(pu.color);
        ring.material.color.set(pu.color);
        m.rotation.y = pu.t * 2;
        m.rotation.x = 0.3;
        g.position.set(wx(pu.x), wy(pu.y) + 24 + Math.sin(pu.t * 4) * 6, pu.z);
        ring.position.y = -20 - Math.sin(pu.t * 4) * 6;
      }
      // Drönaren: en liten kropp med en snurrande rotor.
      drone.visible = !!s.drone;
      if (s.drone) {
        drone.position.set(wx(s.drone.x), wy(s.drone.y), s.drone.z);
        droneRotor.rotation.y = s.drone.t * 30;
        droneEye.material.color.set(s.drone.id === 'lakare' ? '#3ddc84' : s.drone.id === 'skold' ? '#3ee8ff' : '#ffd93d');
      }
      for (const [bi, b] of (s.bolts || []).entries()) {
        if (!b.done) continue;
        // En sicksackande blixt från himlen ner på motståndaren.
        const k = b.t / 0.25;
        const gx = wx(b.x);
        const gz = b.z;
        let px = gx;
        let py = 0;
        const segs = 7;
        for (let j = 0; j < segs; j++) {
          const ny = ((j + 1) / segs) * 650;
          const nx = gx + (j === segs - 1 ? 0 : Math.sin(bi * 7.3 + j * 12.1) * 40);
          const len = Math.hypot(nx - px, ny - py);
          for (const [pool, w] of [[pools.boltSeg, 5], [pools.boltGlow, 18]]) {
            const m = pool.get();
            m.position.set((px + nx) / 2, (py + ny) / 2, gz);
            m.scale.set(w, len, w);
            m.rotation.set(0, 0, -Math.atan2(nx - px, ny - py));
            m.material.opacity = (pool === pools.boltSeg ? 1 : 0.5) * (1 - k);
          }
          px = nx;
          py = ny;
        }
        const r = pools.boomRing.get();
        r.position.set(gx, 3, gz);
        r.scale.setScalar(20 + k * 70);
        r.material.opacity = 1 - k;
      }
      for (const st of s.stations || []) {
        if (st.noPortal) continue; // drakägg och UFO:n har egna modeller (ensureHubDeco)
        const m = pools.station.get();
        const u = m.userData;
        m.position.set(wx(st.x), 0, st.z);
        const t = performance.now() / 1000;
        u.ring.rotation.y = t * 0.8 + st.x;
        u.fill.rotation.y = u.ring.rotation.y;
        u.ringMat.color.set(st.color);
        u.ringMat.emissive.set(st.color);
        u.ringMat.emissiveIntensity = st.near ? 1.4 : 0.7;
        u.fillMat.color.set(st.color);
        u.fillMat.opacity = (st.near ? 0.45 : 0.2) + Math.sin(t * 3 + st.x) * 0.06;
        u.beamMat.color.set(st.color);
        u.beamMat.opacity = st.near ? 0.55 : 0.25;
        m.scale.setScalar(st.near ? 1.08 : 1);
      }
      for (const w of s.wolves || []) {
        if (w.t < 0) continue;
        const x = wx(w.x);
        const z = w.z || 0;
        if (w.boom < 0) {
          const m = pools.wolf.get();
          m.position.set(x, 0, z);
          m.rotation.y = w.dir > 0 ? 0 : Math.PI;
          m.position.y = Math.abs(Math.sin(w.t * 14)) * 6; // springer i små skutt
          m.userData.mat.opacity = 0.75;
          const gl = pools.wolfGlow.get();
          gl.position.set(x, 22, z);
          gl.scale.setScalar(70);
          gl.material.opacity = 0.5;
        } else {
          const k = w.boom / 0.35;
          const gl = pools.wolfGlow.get();
          gl.position.set(x, 22, z);
          gl.scale.setScalar(70 + k * 120);
          gl.material.opacity = 0.8 * (1 - k);
        }
      }
      for (const r of s.roots || []) {
        // Rötter som spricker upp längs filen bakom fronten och sjunker tillbaka efter en stund.
        const front = r.x0 + r.dir * 900 * r.t;
        const z = r.z || 0;
        for (let i = 0; i < 40; i++) {
          const gx = r.x0 + r.dir * (30 + i * 24);
          if (r.dir > 0 ? gx > front : gx < front) break;
          const age = r.t - (30 + i * 24) / 900;
          const h = Math.max(0, Math.min(1, age * 6) * (1 - Math.max(0, age - 0.9) * 2)) * (36 + (i % 3) * 12);
          if (h <= 1) continue;
          const sp = pools.rootSpike.get();
          sp.scale.set(8, h, 8);
          sp.position.set(wx(gx), h / 2, z + Math.sin(i * 2.3) * 14);
          sp.rotation.set(Math.sin(i) * 0.35, 0, Math.cos(i * 1.3) * 0.35);
          if (i % 3 === 0) {
            const lf = pools.rootLeaf.get();
            lf.position.set(wx(gx) + 4, h * 0.8, z + Math.sin(i * 2.3) * 14);
            lf.rotation.set(0.5, i, 0.4);
          }
        }
      }
      for (const c of s.tethers || []) {
        // Gyllene kedja mellan Valkyria och motståndaren, som hänger lite i mitten.
        const a = c.owner;
        const b = c.target;
        const ax = wx(a.x); const ay = wy(a.y - a.h * 0.55); const az = a.z || 0;
        const bx = wx(b.x); const by = wy(b.y - b.h * 0.55); const bz = b.z || 0;
        const n = 16;
        const taut = Math.hypot(b.x - a.x, b.z - a.z) > 200;
        for (let i = 1; i < n; i++) {
          const k = i / n;
          const sag = taut ? 0 : Math.sin(k * Math.PI) * 30;
          const l = pools.chainLink.get();
          l.position.set(ax + (bx - ax) * k, ay + (by - ay) * k - sag, az + (bz - az) * k);
          l.rotation.set(i % 2 ? Math.PI / 2 : 0, Math.atan2(bz - az, bx - ax), 0);
          l.material.color.set(taut ? '#ff9a2a' : '#ffd93d');
        }
      }
      for (const c of s.clocks || []) {
        // Urverket: en urtavla på golvet med snurrande visare och en kupol där tiden går långsamt.
        const grow = clamp((c.max - c.life) / 0.3, 0, 1) * clamp(c.life / 0.3, 0, 1);
        const x = wx(c.x);
        const z = c.z || 0;
        const face = pools.clockFace.get();
        face.position.set(x, 2, z);
        face.scale.setScalar(c.r * grow);
        face.rotation.z = (c.max - c.life) * 0.4;
        face.material.opacity = 0.9;
        const dome = pools.clockDome.get();
        dome.position.set(x, 0, z);
        dome.scale.set(c.r * grow, c.r * 0.75 * grow, c.r * grow);
        const age = c.max - c.life;
        for (const [len, speed, w] of [[c.r * 0.8, 3.2, 6], [c.r * 0.5, 0.7, 10]]) {
          const h = pools.clockHand.get();
          const a = age * speed;
          h.scale.set(len * grow, 1, w);
          h.rotation.y = -a;
          h.position.set(x + Math.cos(a) * len * grow / 2, 4, z + Math.sin(a) * len * grow / 2);
        }
      }
      for (const m of s.meteors || []) {
        if (!m.locked) continue;
        const x = wx(m.x);
        const z = m.z || 0;
        if (m.boom < 0) {
          const k = clamp(m.t / m.delay, 0, 1);
          const warn = pools.meteorWarn.get();
          warn.position.set(x, 2, z);
          warn.scale.setScalar(58 * (1.25 - 0.25 * k));
          warn.material.opacity = 0.35 + 0.6 * k;
          // Meteoren kommer snett uppifrån, från bakom banan.
          const y = 20 + (1 - k) * 700;
          const mz = z - (1 - k) * 380;
          const rock = pools.meteorRock.get();
          rock.position.set(x + (1 - k) * 160, y, mz);
          rock.scale.setScalar(16);
          rock.rotation.set(m.t * 7, m.t * 5, 0);
          const fire = pools.meteorFire.get();
          fire.position.copy(rock.position);
          fire.scale.setScalar(70);
          const trail = pools.meteorTrail.get();
          trail.position.set(rock.position.x + 40, y + 110, mz - 60);
          trail.scale.set(14, 230, 14);
          trail.rotation.set(-0.48, 0, -0.38);
          trail.material.opacity = 0.9;
        } else {
          const k = m.boom / 0.45;
          const b = pools.boom.get();
          b.position.set(x, 20, z);
          b.scale.setScalar(20 + k * 90);
          b.material.color.set('#ff8a2a');
          b.material.opacity = 0.9 * (1 - k);
          const r = pools.boomRing.get();
          r.position.set(x, 3, z);
          r.scale.setScalar(30 + k * 120);
          r.material.opacity = 1 - k;
        }
      }
      for (const w of s.tides || []) {
        // En vattenvägg över hela djupet, med en enda lucka (gapZ) att ta sig igenom.
        const x = wx(w.x);
        const lo = -270; // ut till banans kantlinjer (±260)
        const hi = 270;
        const g0 = w.gapZ - w.gapW / 2;
        const g1 = w.gapZ + w.gapW / 2;
        for (const [a, b] of [[lo, g0], [g1, hi]]) {
          if (b - a < 2) continue;
          const wall = pools.tideWall.get();
          wall.scale.set(44, 170, b - a);
          wall.position.set(x, 85, (a + b) / 2);
          const foam = pools.tideFoam.get();
          foam.scale.set(54, 12, b - a);
          foam.position.set(x + w.dir * 6, 172 + Math.sin(w.x * 0.05) * 4, (a + b) / 2);
        }
        const gap = pools.tideGap.get();
        gap.scale.set(48, 4, w.gapW);
        gap.position.set(x, 2, w.gapZ);
      }
      for (const p of s.particles || []) {
        const m = pools.particle.get();
        m.position.set(wx(p.x), wy(p.y), (p.z || 0));
        m.material.color.set(p.color);
        m.material.opacity = clamp(p.life / p.max, 0, 1);
        m.material.transparent = true;
        m.rotation.set(p.life * 9, p.life * 7, 0);
      }
    }

    // s: { arena, shake, fighters: [{ f, pose, isPlayer }], projectiles, beams, ... }
    // Sågklingorna åker fram och tillbaka i djupled (samma formel som spelet, Shared.trapZ) och snurrar.
    function moveSaws(t) {
      for (const { saw, trap } of arenas[currentArena].group.userData.saws || []) {
        saw.position.z = Shared.trapZ(trap, t);
        saw.rotation.z = -t * 12;
      }
    }

    function render(s) {
      setArena(s.arena);
      setNight(!!s.night);
      if (s.night) { scene.background = nightSky; scene.fog = nightFog; }
      else if (scene.background === nightSky) { scene.background = arenas[currentArena].sky; scene.fog = arenas[currentArena].fog; }
      moveSaws(s.trapTime || 0);
      if (s.hub && currentArena === 'hub') {
        ensureHubDeco(s.hub);
        // Portalskyltarna vänder sig alltid mot kameran, så att de aldrig syns bakifrån.
        for (const b of hubDeco.billboards) b.rotation.y = Math.atan2(camera.position.x - b.position.x, camera.position.z - b.position.z);
        const tt = performance.now() / 1000;
        for (const [k, u] of (hubDeco.ufos || []).entries()) { u.rotation.y = tt * 1.5 + k; u.position.y = 175 + Math.sin(tt * 2 + k) * 10; }
        for (const [k, e] of (hubDeco.eggs || []).entries()) e.rotation.z = Math.sin(tt * 6 + k) * 0.12; // äggen gungar lite
        for (const f of hubDeco.fades) {
          const d = camera.position.distanceTo(f.position);
          f.material.opacity = Math.max(0, Math.min(1, (d - 140) / 160));
          f.visible = f.material.opacity > 0.02;
        }
      }
      animateCity(arenas[currentArena].group.userData.city, performance.now() / 1000);
      camWorld = s.arena.width || W;
      for (const byOwner of rigs.values()) for (const k in byOwner) { byOwner[k].used = false; }
      for (const entry of s.fighters || []) drawFighter(entry);
      const me = (s.fighters || []).find((e) => e.isPlayer);
      // I robotens ögon (utom där spelet ber om sidovyn, t.ex. vänmatcher) syns inte den egna
      // roboten — då skulle man se insidan av huvudet.
      const eyes = camMode === 'eyes' && me && s.eyes !== false;
      if (eyes) for (const rig of Object.values(rigs.get(me.f) || {})) rig.root.visible = false;
      drawProjectiles(s);
      // Kämpar som inte längre finns med (förra matchen) göms och släpps.
      for (const [owner, byOwner] of rigs) {
        let any = false;
        for (const k in byOwner) {
          if (byOwner[k].used) any = true;
          else byOwner[k].root.visible = false;
        }
        if (!any) {
          for (const k in byOwner) scene.remove(byOwner[k].root);
          rigs.delete(owner);
        }
      }
      for (const p of Object.values(pools)) p.finish();

      const now = performance.now();
      const frameDt = Math.min((now - lastT) / 1000, 0.1);
      if (eyes) eyesCamera(me.f, s.lookAt);
      else {
        if (camera.fov !== FOV) { camera.fov = FOV; camera.updateProjectionMatrix(); }
        aimCamera(s.focus || s.fighters || [], frameDt);
      }
      lastT = now;
      if (s.shake > 0) {
        camera.position.x += (Math.random() * 2 - 1) * s.shake * 24;
        camera.position.y += (Math.random() * 2 - 1) * s.shake * 24;
      }
      driftMotes(frameDt);
      snowPts.visible = !!s.fall;
      if (s.fall) {
        snowPts.material.color.set(s.fall.color);
        snowPts.material.size = s.fall.size || 6;
        fallSnow(frameDt, s.fall.speed);
      }
      if (composer) composer.render(); else renderer.render(scene, camera);
    }

    // Var på skärmen (i spelets 960x540-koordinater) en spelpunkt hamnar, för text ovanpå 3D:n.
    const tmp = new THREE.Vector3();
    function project(x, y, z = 0) {
      tmp.set(wx(x), wy(y), z).project(camera);
      // behind: punkten ligger bakom kameran (kan hända i de följande kameralägena) — rita
      // ingen text där, den skulle hamna spegelvänd på fel ställe.
      return { x: (tmp.x + 1) * W / 2, y: (1 - tmp.y) * H / 2, behind: tmp.z > 1 };
    }

    // ---------- Kort: en egen liten renderare som ritar robotar till kortens 2D-canvasar ----------
    let card = null;
    function cardRenderer() {
      if (card) return card;
      const cv = document.createElement('canvas');
      const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, preserveDrawingBuffer: true });
      r.setPixelRatio(1);
      r.setSize(260, 340, false);
      const sc = new THREE.Scene();
      const l = createLights(sc);
      l.sun.castShadow = false;
      const cam = new THREE.PerspectiveCamera(30, 130 / 170, 10, 3000);
      cam.position.set(0, 110, 400);
      cam.lookAt(0, 72, 0);
      card = { r, sc, cam, rigs: {} };
      return card;
    }

    function drawCard(ctx2d, def, { silhouette = false } = {}) {
      const c = cardRenderer();
      const key = rigKey(def);
      if (!c.rigs[key]) { c.rigs[key] = buildRobot(def); c.sc.add(c.rigs[key].root); }
      for (const k in c.rigs) c.rigs[k].root.visible = k === key;
      const rig = c.rigs[key];
      poseRobot(rig, { x: W / 2, y: FLOOR, facing: 1, time: 0, silhouette }, -0.6);
      rig.root.position.set(0, 0, 0);
      // Stora robotar ska ändå få plats på kortet.
      rig.root.scale.setScalar(Math.min(1, (def.rarity === 'divine' ? 0.82 : 1.05) / def.scale) * (rig.wings.length ? 0.82 : 1)); // vingar ska också få plats
      c.r.render(c.sc, c.cam);
      ctx2d.drawImage(c.r.domElement, 0, 0, ctx2d.canvas.width, ctx2d.canvas.height);
    }

    return { render, project, drawCard, setCameraMode };
  }

  window.Render3D = { init };
})();
