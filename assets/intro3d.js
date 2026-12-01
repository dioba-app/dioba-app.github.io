/*
 * Dioba landing stage, in 3D.
 * A glass jar holding one month's revenue opens, tips forward and deals its coins and notes
 * onto each person's pedestal. Amounts come from the calculator engine, so they are exact.
 * Loaded by the stage controller in index.html only when the animation plays.
 *
 * run(opts) returns { freeze, teardown } or null when WebGL is not available.
 *   opts.host, opts.hud, opts.potAmount, opts.potLabel: elements in the stage
 *   opts.onDone(): called when the payout is finished, so the page can show the logo
 */
import * as THREE from './vendor/three.module.min.js';

export function run(opts) {
  var host = opts.host, hud = opts.hud;
  var potAmount = opts.potAmount, potLabel = opts.potLabel;

  // ---------- Data ----------
  var r = window.DiobaEngine.compute(window.DiobaEngine.exampleInput());
  var m = r.months[r.months.length - 1];
  var PERSON = [{ hex: 0x6E3D7C, css: '#6E3D7C' }, { hex: 0x22797A, css: '#22797A' }, { hex: 0xD99A2B, css: '#D99A2B' }];
  var list = [];
  r.team.forEach(function (p, i) {
    if (p.share > 0) {
      var c = PERSON[list.length];
      list.push({ name: p.name, role: p.role + ', ' + Math.round(p.share * 100) + '%', amount: m.payouts[i].amount, hex: c.hex, css: c.css });
    }
  });
  list.push({ name: 'Studio', role: 'Keeps the rest', amount: m.studio, hex: 0x5F6C85, css: '#5F6C85' });

  var CHIPS = 20;
  list.forEach(function (x) {
    x.n = Math.max(1, Math.round(x.amount / m.revenue * CHIPS));
    var each = Math.floor(x.amount / x.n * 100) / 100;
    x.values = [];
    for (var k = 0; k < x.n; k++) x.values.push(k === x.n - 1 ? Math.round((x.amount - each * (x.n - 1)) * 100) / 100 : each);
    x.got = 0; x.shown = 0; x.dipT = -1; x.ringT = -1; x.stackY = 0.31; x.meshes = [];
  });
  var queue = [], round = 0, more = true;
  while (more) {
    more = false;
    list.forEach(function (x) { if (round < x.n) { queue.push({ x: x, v: x.values[round] }); more = true; } });
    round++;
  }

  function money(n) { return '€' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  var seed = 11; function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOutBack(t) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
  function clamp01(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }

  // ---------- Renderer, scene, light ----------
  var renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); }
  catch (e) { return null; }
  var W = host.clientWidth || window.innerWidth, H = host.clientHeight || 500;
  var small = Math.min(W, H) < 600;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);

  var PAPER = 0xF6F7F9;
  var scene = new THREE.Scene();
  scene.background = new THREE.Color(PAPER);
  scene.fog = new THREE.Fog(PAPER, 20, 38);

  // Studio-style reflections for the metal and glass
  var pmrem = new THREE.PMREMGenerator(renderer);
  var envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.BoxGeometry(24, 24, 24), new THREE.MeshBasicMaterial({ color: 0xA7AFBE, side: THREE.BackSide })));
  function panel(w, h, x, y, z, k) {
    var p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k), side: THREE.DoubleSide }));
    p.position.set(x, y, z); p.lookAt(0, 0, 0); envScene.add(p);
  }
  panel(12, 5, 0, 10, 0, 7); panel(5, 9, -10, 3, 4, 3.5); panel(5, 9, 10, 4, -3, 4.5); panel(10, 3, 0, 2, 10, 2.5);
  var envRT = pmrem.fromScene(envScene, 0.04);
  scene.environment = envRT.texture;

  scene.add(new THREE.HemisphereLight(0xffffff, 0xdfe3ea, 0.8));
  var sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(5, 11, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  var sc = sun.shadow.camera; sc.left = -9; sc.right = 9; sc.top = 9; sc.bottom = -9; sc.near = 1; sc.far = 32;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  scene.add(sun);
  var rimLight = new THREE.DirectionalLight(0xfff4e0, 1.2);   // back light so coin edges catch a highlight
  rimLight.position.set(-6, 5, -9); scene.add(rimLight);

  var ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.13 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

  // ---------- Materials ----------
  function canvasTex(w, h, draw) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }
  var coinFace = canvasTex(256, 256, function (g) {
    var grd = g.createRadialGradient(96, 84, 8, 128, 128, 132);
    grd.addColorStop(0, '#FCE6A6'); grd.addColorStop(0.55, '#E5B04A'); grd.addColorStop(1, '#B8801D');
    g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#A9731A'; g.lineWidth = 9; g.beginPath(); g.arc(128, 128, 106, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#A9731A'; g.font = 'bold 132px system-ui, -apple-system, Segoe UI, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('€', 126, 138);
  });
  var noteTex = canvasTex(256, 128, function (g) {
    g.fillStyle = '#2E8C7E'; g.fillRect(0, 0, 256, 128);
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 5; g.strokeRect(10, 10, 236, 108);
    g.beginPath(); g.arc(128, 64, 30, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.7)'; g.font = 'bold 34px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('€', 128, 66); g.font = 'bold 22px system-ui, sans-serif'; g.fillText('100', 40, 34); g.fillText('100', 216, 96);
  });
  var reed = canvasTex(256, 16, function (g) {
    for (var i = 0; i < 256; i += 4) { g.fillStyle = i % 8 ? '#9a9a9a' : '#ffffff'; g.fillRect(i, 0, 4, 16); }
  });
  reed.colorSpace = THREE.NoColorSpace; reed.wrapS = THREE.RepeatWrapping; reed.repeat.set(10, 1);
  var coinEdge = new THREE.MeshStandardMaterial({ color: 0xE6AE45, metalness: 1, roughness: 0.3, bumpMap: reed, bumpScale: 1.5 });
  var coinFaceMat = new THREE.MeshStandardMaterial({ map: coinFace, metalness: 0.65, roughness: 0.28, emissive: 0x3a2400, emissiveIntensity: 0.25 });
  var coinMats = [coinEdge, coinFaceMat, coinFaceMat];
  var coinGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.075, 36);
  var noteMat = new THREE.MeshStandardMaterial({ map: noteTex, roughness: 0.65 });
  var noteGeo = new THREE.BoxGeometry(0.86, 0.026, 0.43);
  var COIN_H = 0.075, NOTE_H = 0.026;
  // Faint copies that trail flying money (a motion-blur feel)
  function ghostMat(base, op) { var g = base.clone(); g.transparent = true; g.opacity = op; g.depthWrite = false; return g; }
  var GHOSTS = [0.32, 0.16];
  var coinGhost = GHOSTS.map(function (op) { return [ghostMat(coinEdge, op), ghostMat(coinFaceMat, op), ghostMat(coinFaceMat, op)]; });
  var noteGhost = GHOSTS.map(function (op) { return ghostMat(noteMat, op); });

  // ---------- Layout ----------
  var aspect = W / H;
  var portrait = aspect < 0.95;
  var JZ = portrait ? -1.2 : -0.9;
  var spots = portrait
    ? [[-1.35, 2.0], [1.35, 2.0], [-1.35, 4.25], [1.35, 4.25]]
    : [[-3.75, 2.4], [-1.25, 2.4], [1.25, 2.4], [3.75, 2.4]];

  // ---------- Jar ----------
  var jarPivot = new THREE.Group(); jarPivot.position.set(0, 0, JZ + 1.12); scene.add(jarPivot);
  var jar = new THREE.Group(); jar.position.set(0, 0, -1.12); jarPivot.add(jar);
  var profile = [[0, 0.02], [0.96, 0.02], [1.09, 0.12], [1.13, 0.36], [1.13, 2.45], [1.03, 2.76], [0.84, 2.93], [0.81, 3.04], [0.85, 3.09], [0.85, 3.2], [0.81, 3.22]]
    .map(function (p) { return new THREE.Vector2(p[0], p[1]); });
  var glass = new THREE.MeshPhysicalMaterial({
    color: 0xE6F2F3, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.2,
    clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.6, side: THREE.DoubleSide, depthWrite: false
  });
  var jarMesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 72), glass);
  jarMesh.renderOrder = 2; jar.add(jarMesh);
  var rimMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, transparent: true, opacity: 0.55, clearcoat: 1 });
  var rim = new THREE.Mesh(new THREE.TorusGeometry(0.84, 0.035, 12, 72), rimMat); rim.rotation.x = Math.PI / 2; rim.position.y = 3.2; jar.add(rim);
  var base = new THREE.Mesh(new THREE.TorusGeometry(1.03, 0.05, 12, 72), rimMat); base.rotation.x = Math.PI / 2; base.position.y = 0.08; jar.add(base);

  // Paper label around the front of the jar
  function labelPaper(g) {
    g.fillStyle = '#FBF8F1'; g.fillRect(0, 0, 1024, 256);
    g.strokeStyle = '#1A2740'; g.lineWidth = 4; g.strokeRect(18, 18, 988, 220);
    g.lineWidth = 1.5; g.strokeRect(30, 30, 964, 196);
  }
  // The jar's label carries the Dioba logo (the word "dioba" until the logo has loaded)
  var labelTex = canvasTex(1024, 256, function (g) {
    labelPaper(g);
    g.fillStyle = '#1A2740'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 96px system-ui, -apple-system, Segoe UI, sans-serif'; g.fillText('dioba', 512, 132);
  });
  var logoImg = new Image();
  logoImg.onload = function () {
    var g = labelTex.image.getContext('2d'), lh = 132, lw = lh * 318 / 92;
    labelPaper(g);
    g.drawImage(logoImg, 512 - lw / 2, 128 - lh / 2, lw, lh);
    labelTex.needsUpdate = true;
  };
  logoImg.src = new URL('./logo.svg', import.meta.url).href;
  var label = new THREE.Mesh(new THREE.CylinderGeometry(1.145, 1.145, 0.95, 64, 1, true, -1.05, 2.1),
    new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.85 }));
  label.position.y = 1.3; jar.add(label);

  // Lid
  var lid = new THREE.Group(); lid.position.set(0, 3.36, 0); jar.add(lid);
  var inkMetal = new THREE.MeshStandardMaterial({ color: 0x1A2740, metalness: 0.55, roughness: 0.3 });
  var lidTop = new THREE.Mesh(new THREE.CylinderGeometry(0.93, 0.93, 0.3, 56), inkMetal); lidTop.castShadow = true; lid.add(lidTop);
  var lidRidge = new THREE.Mesh(new THREE.TorusGeometry(0.93, 0.04, 8, 56), inkMetal); lidRidge.rotation.x = Math.PI / 2; lidRidge.position.y = 0.08; lid.add(lidRidge);

  // Money inside the jar
  var inside = [];
  for (var y = 0.12; y < 2.35; y += 0.085) {
    var perLayer = 3 + Math.floor(rnd() * 3);
    for (var k = 0; k < perLayer; k++) {
      var a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * 0.72;
      inside.push({ note: rnd() < 0.16, x: Math.cos(a) * d, y: y + rnd() * 0.04, z: Math.sin(a) * d, rx: (rnd() - 0.5) * 0.7, rz: (rnd() - 0.5) * 0.7, ry: rnd() * Math.PI });
    }
  }
  var nCoins = inside.filter(function (i) { return !i.note; }).length;
  var coinsIn = new THREE.InstancedMesh(coinGeo, coinMats, nCoins);
  var notesIn = new THREE.InstancedMesh(noteGeo, noteMat, inside.length - nCoins);
  coinsIn.castShadow = notesIn.castShadow = true;
  var tmp = new THREE.Object3D(), ci = 0, ni = 0;
  inside.forEach(function (it) {
    tmp.position.set(it.x, it.y, it.z); tmp.rotation.set(it.rx, it.ry, it.rz); tmp.scale.set(1, 1, 1); tmp.updateMatrix();
    if (it.note) { it.mesh = notesIn; it.idx = ni++; } else { it.mesh = coinsIn; it.idx = ci++; }
    it.mesh.setMatrixAt(it.idx, tmp.matrix);
  });
  jar.add(coinsIn); jar.add(notesIn);
  inside.sort(function (a, b) { return b.y - a.y; });   // top of the pile first
  var hiddenCount = 0, zero = new THREE.Matrix4().makeScale(0, 0, 0);
  function drainTo(fraction) {
    var target = Math.round(inside.length * fraction);
    while (hiddenCount < target) {
      var it = inside[hiddenCount++]; it.mesh.setMatrixAt(it.idx, zero); it.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ---------- Pedestals ----------
  list.forEach(function (x, i) {
    var g = new THREE.Group(); g.position.set(spots[i][0], 0, spots[i][1]); scene.add(g);
    var mat = new THREE.MeshStandardMaterial({ color: x.hex, roughness: 0.42, metalness: 0.12 });
    var body = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.06, 0.28, 64), mat); body.position.y = 0.14; body.castShadow = body.receiveShadow = true; g.add(body);
    var top = new THREE.Mesh(new THREE.CylinderGeometry(0.84, 0.84, 0.03, 64), new THREE.MeshStandardMaterial({ color: 0xFFFFFF, roughness: 0.5 }));
    top.position.y = 0.295; top.receiveShadow = true; g.add(top);
    var ringMat = new THREE.MeshBasicMaterial({ color: x.hex, transparent: true, opacity: 0, depthWrite: false });
    var ring = new THREE.Mesh(new THREE.RingGeometry(0.86, 0.98, 64), ringMat); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.32; g.add(ring);
    x.group = g; x.ring = ring;
    g.position.y = -0.6; g.scale.setScalar(0.6);
  });

  // ---------- HUD labels ----------
  // Wide stage: labels follow the pedestals. Narrow stage: a fixed 2x2 grid at the bottom.
  var labelHost = hud;
  if (portrait) { labelHost = document.createElement('div'); labelHost.className = 'hud-grid'; hud.appendChild(labelHost); }
  var hudNodes = [];
  if (portrait) hudNodes.push(labelHost);
  list.forEach(function (x) {
    var c = document.createElement('div'); c.className = 'hud-card';
    c.innerHTML = '<div class="nm"><i></i><span></span></div><div class="rl"></div><div class="amt">€0.00</div>';
    c.querySelector('i').style.background = x.css;
    c.querySelector('span').textContent = x.name;
    c.querySelector('.rl').textContent = x.role;
    labelHost.appendChild(c); x.card = c; x.amtEl = c.querySelector('.amt');
    if (!portrait) hudNodes.push(c);
  });
  potAmount.textContent = money(m.revenue);
  potLabel.textContent = 'Revenue received in August';

  // ---------- Camera ----------
  var camera = new THREE.PerspectiveCamera(portrait ? 42 : 34, aspect, 0.1, 100);
  var target = new THREE.Vector3(0, portrait ? 1.0 : 1.75, portrait ? 2.3 : 0.9);
  var baseDist = 10, ELEV = portrait ? 0.62 : 0.5;
  function fitDistance() {
    var vf = THREE.MathUtils.degToRad(camera.fov);
    var hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
    var halfW = portrait ? 2.75 : 5.1, halfH = portrait ? 4.4 : 2.9;
    return Math.max(halfW / Math.tan(hf / 2), halfH / Math.tan(vf / 2)) * (portrait ? 1.2 : 1.42);
  }
  function placeCamera(dist, elev, azim) {
    camera.position.set(
      target.x + dist * Math.cos(elev) * Math.sin(azim),
      target.y + dist * Math.sin(elev),
      target.z + dist * Math.cos(elev) * Math.cos(azim));
    camera.lookAt(target);
  }
  function resize() {
    var w = host.clientWidth || window.innerWidth, h = host.clientHeight || 500;
    renderer.setSize(w, h, false);
    renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
    baseDist = fitDistance();
    fitToStage(w, h);
  }

  // Where the camera is at time t (seconds): crane in, slow drift while pouring, gentle push at the end.
  // Used by the animation and by fitToStage, so the fit is checked against the real camera path.
  function cameraPose(t) {
    var intro = ease(clamp01(t / 1.6));
    var drift = clamp01((t - T_TILT) / (T_DONE - T_TILT));
    var push = ease(clamp01((t - T_DONE) / 1.4));
    return {
      dist: baseDist * (1.38 - 0.38 * intro) * (1 - 0.07 * push),
      elev: ELEV + (1 - intro) * 0.28 + 0.05 * push,
      azim: -0.38 * (1 - intro) + 0.12 * Math.sin(drift * Math.PI * 0.5) - 0.05 * push
    };
  }

  // Moves the camera back until the name cards, the pedestals and the jar all fit inside the stage,
  // checked at every moment the cards are on screen (from when they appear until the logo takes over).
  var CARD_LIFT = 12;   // name cards sit this many pixels higher than the pedestal's front edge
  function fitToStage(w, h) {
    var v = new THREE.Vector3(), hostBox = host.getBoundingClientRect();
    var pot = hud.querySelector('.hud-pot');
    var topLimit = pot ? pot.getBoundingClientRect().bottom - hostBox.top + 10 : h * 0.18;
    var cardH = 0;
    list.forEach(function (x) { cardH = Math.max(cardH, x.card.offsetHeight || 0); });
    if (!cardH) cardH = 84;
    var bottomLimit = h - 36;   // clear space under the lowest name card
    if (portrait && labelHost !== hud) bottomLimit = labelHost.getBoundingClientRect().top - hostBox.top - 10;
    var side = portrait ? 8 : 72;   // cards are centred on their pedestal and about 120px wide
    var times = [];
    for (var tt = T_RISE + 0.6; tt <= T_END; tt += 0.2) times.push(tt);
    times.push(T_END);
    for (var k = 0; k < 40; k++) {
      var ok = true;
      times.forEach(function (tt) {
      var cp = cameraPose(tt);
      placeCamera(cp.dist, cp.elev, cp.azim);
      camera.updateMatrixWorld();
      list.forEach(function (x, i) {
        var px = spots[i][0], pz = spots[i][1];
        // the card hangs under the pedestal's front edge; on phones the pedestal itself must clear the card grid
        v.set(px, 0, pz + (portrait ? 1.06 : 1.12)).project(camera);
        var sx = (v.x + 1) / 2 * w, sy = (1 - v.y) / 2 * h;
        if ((portrait ? sy : sy - CARD_LIFT + cardH) > bottomLimit) ok = false;
        if (sx < side || sx > w - side) ok = false;
      });
      v.set(0, 3.75, JZ).project(camera);
      if ((1 - v.y) / 2 * h < topLimit) ok = false;
      });
      if (ok) break;
      baseDist *= 1.05;
    }
  }
  window.addEventListener('resize', resize);

  // ---------- Flying money and effects ----------
  var flying = [], bursts = [];
  var G = new THREE.Vector3(0, -15, 0);
  function spawnBurst(pos, color) {
    var n = 14, positions = new Float32Array(n * 3), vel = [];
    for (var i = 0; i < n; i++) {
      positions[i * 3] = pos.x; positions[i * 3 + 1] = pos.y; positions[i * 3 + 2] = pos.z;
      var a = Math.random() * Math.PI * 2, s = 1.2 + Math.random() * 1.6;
      vel.push(new THREE.Vector3(Math.cos(a) * s, 2 + Math.random() * 2.5, Math.sin(a) * s));
    }
    var geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    var mat = new THREE.PointsMaterial({ color: color, size: 0.09, transparent: true, opacity: 1, depthWrite: false });
    var pts = new THREE.Points(geo, mat); scene.add(pts);
    bursts.push({ pts: pts, vel: vel, t: 0 });
  }
  var mouthLocal = new THREE.Vector3(0, 3.25, 0);
  function launch(q) {
    var isNote = q.k % 3 === 1;
    var mesh = new THREE.Mesh(isNote ? noteGeo : coinGeo, isNote ? noteMat : coinMats);
    mesh.castShadow = true; scene.add(mesh);
    var ghosts = GHOSTS.map(function (op, gi) {
      var gm = new THREE.Mesh(isNote ? noteGeo : coinGeo, isNote ? noteGhost[gi] : coinGhost[gi]);
      gm.visible = false; scene.add(gm); return gm;
    });
    var p0 = jar.localToWorld(mouthLocal.clone());
    p0.x += (Math.random() - 0.5) * 0.5; p0.z += (Math.random() - 0.5) * 0.3;
    var x = q.x, h = isNote ? NOTE_H : COIN_H;
    var land = new THREE.Vector3(x.group.position.x + (Math.random() - 0.5) * 0.05, x.stackY + h / 2, x.group.position.z + (Math.random() - 0.5) * 0.05);
    x.stackY += h;
    var T = 0.8 + p0.distanceTo(land) * 0.035;
    var v = land.clone().sub(p0).sub(G.clone().multiplyScalar(0.5 * T * T)).divideScalar(T);
    var axis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    var finalQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI * 2);
    flying.push({ mesh: mesh, ghosts: ghosts, hist: [], p0: p0, v: v, T: T, t: 0, axis: axis, spin: 11 + Math.random() * 7, finalQ: finalQ, land: land, q: q, landed: false, bounce: -1 });
  }
  var spinQ = new THREE.Quaternion();
  function onLand(f) {
    var x = f.q.x;
    x.got = Math.round((x.got + f.q.v) * 100) / 100;
    x.meshes.push(f.mesh);
    x.card.classList.remove('bump'); void x.card.offsetWidth; x.card.classList.add('bump');
    x.ringT = 0; x.dipT = 0;
    spawnBurst(f.land, f.q.k % 3 === 1 ? 0x7FD1C2 : 0xF5C860);
    f.ghosts.forEach(function (g) { scene.remove(g); });
  }

  // ---------- Timeline (seconds) ----------
  var T_RISE = 0.35, T_LID = 1.5, T_TILT = 1.95, T_POUR = 2.35;
  var launchAt = [], tl = T_POUR;
  for (var li = 0; li < queue.length; li++) { launchAt.push(tl); tl += 0.17 - 0.09 * (li / Math.max(1, queue.length - 1)); }
  var T_LAST = launchAt[launchAt.length - 1];
  var T_DONE = T_LAST + 1.25;            // last coin has landed
  var T_HOP = T_DONE + 0.35;             // stacks hop together
  var T_END = T_DONE + 1.5;              // hand over to the logo
  var launched = 0, left = m.revenue, potShown = m.revenue, shakeT = -1;
  var lidState = { flying: false, v: new THREE.Vector3(), w: new THREE.Vector3(), onGround: false };
  var finalShown = false, cardsShown = false, ended = false;

  // ---------- Loop ----------
  var clock = new THREE.Clock(), running = true, raf = 0, vproj = new THREE.Vector3(), stopAt = Infinity;

  function frame() {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(clock.getDelta(), 1 / 30);
    var t = clock.elapsedTime;

    // Camera: crane in, slow drift while pouring, gentle push at the end
    var cp = cameraPose(t);
    placeCamera(cp.dist, cp.elev, cp.azim);
    if (shakeT >= 0) {
      shakeT += dt; var sk = 1 - shakeT / 0.28;
      if (sk <= 0) shakeT = -1;
      else camera.position.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, 0).multiplyScalar(0.06 * sk));
    }

    // Pedestals rise in, dip on each landing, rings pulse
    list.forEach(function (x, i) {
      var p = clamp01((t - T_RISE - i * 0.12) / 0.7), e = easeOutBack(p);
      var dip = 0;
      if (x.dipT >= 0) { x.dipT += dt; var dp = x.dipT / 0.22; dip = -0.05 * Math.sin(Math.min(1, dp) * Math.PI); if (dp >= 1) x.dipT = -1; }
      x.group.position.y = -0.6 + 0.6 * e + dip; x.group.scale.setScalar(0.6 + 0.4 * e);
      if (x.ringT >= 0) {
        x.ringT += dt;
        var rp = x.ringT / 0.55;
        x.ring.material.opacity = Math.max(0, 0.85 * (1 - rp));
        x.ring.scale.setScalar(1 + rp * 0.45);
        if (rp >= 1) x.ringT = -1;
      }
      // Finale: each stack hops, one after another
      var hp = (t - T_HOP - i * 0.08) / 0.4;
      if (hp > 0 && hp < 1) {
        var lift = Math.sin(hp * Math.PI) * 0.22;
        x.meshes.forEach(function (mm, j) { mm.position.y = mm.userData.baseY + lift * (1 + j * 0.02); });
      } else if (hp >= 1 && !x.hopDone) {
        x.hopDone = true; x.meshes.forEach(function (mm) { mm.position.y = mm.userData.baseY; });
      }
      x.shown += (x.got - x.shown) * Math.min(1, dt * 12);
      if (Math.abs(x.got - x.shown) < 0.005) x.shown = x.got;
      x.amtEl.textContent = money(x.shown);
    });
    if (!cardsShown && t > T_RISE + 0.7) { cardsShown = true; list.forEach(function (x) { x.card.classList.add('show'); }); }

    // Lid pops off and tumbles to the floor behind the jar
    if (t >= T_LID && !lidState.flying) {
      lidState.flying = true;
      lid.updateWorldMatrix(true, false);
      var lp = new THREE.Vector3().setFromMatrixPosition(lid.matrixWorld);
      jar.remove(lid); scene.add(lid); lid.position.copy(lp); lid.rotation.set(0, 0, 0);
      lidState.v.set(-2.6, 6.2, -2.4); lidState.w.set(-5, 1.5, 6); shakeT = 0;
    }
    if (lidState.flying && !lidState.onGround) {
      lidState.v.y -= 15 * dt;
      lid.position.addScaledVector(lidState.v, dt);
      lid.rotation.x += lidState.w.x * dt; lid.rotation.y += lidState.w.y * dt; lid.rotation.z += lidState.w.z * dt;
      if (lid.position.y <= 0.15 && lidState.v.y < 0) {
        if (Math.abs(lidState.v.y) > 2) { lidState.v.y *= -0.35; lidState.v.x *= 0.6; lidState.v.z *= 0.6; lidState.w.multiplyScalar(0.4); lid.position.y = 0.15; }
        else { lidState.onGround = true; lid.position.y = 0.15; }
      }
    }
    if (lidState.onGround) { lid.rotation.x *= 0.85; lid.rotation.z *= 0.85; }

    // Jar tips forward to pour, then stands back up
    var tilt = ease(clamp01((t - T_TILT) / 0.45)) * (1 - ease(clamp01((t - T_LAST - 0.15) / 0.6)));
    jarPivot.rotation.x = 0.42 * tilt;
    jarPivot.rotation.z = Math.sin(t * 7) * 0.012 * tilt;

    // Deal the money: slow at first, then faster
    while (launched < queue.length && t >= launchAt[launched]) {
      var q = queue[launched]; q.k = launched; launched++;
      launch(q);
      left = Math.max(0, Math.round((left - q.v) * 100) / 100);
      drainTo(launched / queue.length);
    }
    potShown += (left - potShown) * Math.min(1, dt * 12);
    if (Math.abs(left - potShown) < 0.005) potShown = left;
    if (!finalShown) potAmount.textContent = money(potShown);

    for (var i = flying.length - 1; i >= 0; i--) {
      var f = flying[i];
      f.t += dt;
      if (!f.landed) {
        var s = Math.min(f.t, f.T);
        f.mesh.position.copy(f.p0).addScaledVector(f.v, s).addScaledVector(G, 0.5 * s * s);
        spinQ.setFromAxisAngle(f.axis, f.spin * s);
        var settle = clamp01((s / f.T - 0.62) / 0.38);
        f.mesh.quaternion.copy(spinQ).slerp(f.finalQ, ease(settle));
        // trail: ghosts sit where the money was a few frames ago
        f.hist.unshift({ p: f.mesh.position.clone(), q: f.mesh.quaternion.clone() });
        if (f.hist.length > 7) f.hist.pop();
        f.ghosts.forEach(function (g, gi) {
          var hh = f.hist[(gi + 1) * 3];
          if (hh && settle < 0.8) { g.visible = true; g.position.copy(hh.p); g.quaternion.copy(hh.q); } else g.visible = false;
        });
        if (f.t >= f.T) {
          f.landed = true; f.mesh.position.copy(f.land); f.mesh.quaternion.copy(f.finalQ);
          f.mesh.userData.baseY = f.land.y; f.bounce = 0; onLand(f);
        }
      } else if (f.bounce >= 0) {
        f.bounce += dt;
        var b = f.bounce / 0.3;
        f.mesh.position.y = f.land.y + Math.sin(Math.min(1, b) * Math.PI) * 0.09 * (1 - b);
        if (b >= 1) { f.mesh.position.y = f.land.y; f.bounce = -1; flying.splice(i, 1); }
      }
    }

    // Sparks
    for (var j = bursts.length - 1; j >= 0; j--) {
      var bu = bursts[j]; bu.t += dt;
      var arr = bu.pts.geometry.attributes.position.array;
      for (var n = 0; n < bu.vel.length; n++) {
        bu.vel[n].y -= 9 * dt;
        arr[n * 3] += bu.vel[n].x * dt; arr[n * 3 + 1] += bu.vel[n].y * dt; arr[n * 3 + 2] += bu.vel[n].z * dt;
      }
      bu.pts.geometry.attributes.position.needsUpdate = true;
      bu.pts.material.opacity = Math.max(0, 1 - bu.t / 0.6);
      if (bu.t > 0.6) { scene.remove(bu.pts); bu.pts.geometry.dispose(); bu.pts.material.dispose(); bursts.splice(j, 1); }
    }

    // Final moment, then hand over to the logo
    if (!finalShown && t >= T_DONE) {
      finalShown = true;
      potAmount.textContent = money(0);
      potLabel.textContent = 'Paid out to ' + list.length + ' people. Nothing left to work out.';
      list.forEach(function (x) { x.ringT = 0; x.card.classList.add('done'); x.card.style.borderColor = x.css; });
    }
    if (!ended && t >= T_END) {
      ended = true;
      stopAt = t + 1.0;       // keep drawing while the scene fades behind the logo
      if (opts.onDone) opts.onDone();
    }
    if (t >= stopAt) freeze();

    // Labels follow the pedestals on a wide stage
    if (!portrait) list.forEach(function (x) {
      vproj.set(x.group.position.x, 0, x.group.position.z + 1.12).project(camera);
      x.card.style.left = ((vproj.x + 1) / 2 * 100) + '%';
      x.card.style.top = 'calc(' + ((1 - vproj.y) / 2 * 100) + '% - ' + CARD_LIFT + 'px)';
    });

    renderer.render(scene, camera);
    if (!renderer.domElement.classList.contains('ready')) renderer.domElement.classList.add('ready');
  }

  // Stop drawing and keep the last frame on screen (used behind the logo)
  function freeze() {
    if (!running) return;
    running = false; cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
  }
  // Remove everything (used before a replay)
  function teardown() {
    freeze();
    hudNodes.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    scene.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
    envRT.dispose(); pmrem.dispose();
    renderer.dispose(); renderer.forceContextLoss();
    if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
  }

  resize();   // sizes the canvas and fits the camera (needs the timeline above)
  frame();
  return { freeze: freeze, teardown: teardown };
}
