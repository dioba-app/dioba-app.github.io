/*
 * Dioba landing stage, in 3D: a glass jar holding one month's revenue tips and pours its coins
 * onto each person's plinth. Amounts come from the calculator engine, so they are exact.
 * Loaded by the stage controller in index.html only when the animation plays.
 *
 * run(opts) returns { freeze, teardown } or null when WebGL is not available.
 *   opts.host, opts.hud, opts.potAmount, opts.potLabel: elements in the stage
 *   opts.onDone(): called when the payout is finished, so the page can show the logo
 *
 * Look: a quiet product shot. Studio reflections, soft grounded shadows, real glass, polished gold,
 * warm ceramic plinths with a thin ring in each person's colour. One continuous pour, one slow camera push.
 */
import * as THREE from './vendor/three.module.min.js';
import { RoomEnvironment } from './vendor/RoomEnvironment.js';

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
    x.got = 0; x.shown = 0; x.landed = 0;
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
  function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
  function clamp01(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }

  // ---------- Renderer ----------
  // ?capture=1 keeps each frame readable so a frame can be saved for review (development only)
  var capture = /[?&]capture=1(&|$)/.test(location.search);
  var renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: capture }); }
  catch (e) { return null; }
  var W = host.clientWidth || window.innerWidth, H = host.clientHeight || 500;
  var small = Math.min(W, H) < 600;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;      // keeps brand colours true
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;           // soft, grounded shadows
  host.appendChild(renderer.domElement);
  if (capture) window.__diobaCanvas = renderer.domElement;

  var PAPER = 0xF6F7F9;
  var scene = new THREE.Scene();
  scene.background = new THREE.Color(PAPER);

  var pmrem = new THREE.PMREMGenerator(renderer);
  var envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.85;

  scene.add(new THREE.HemisphereLight(0xffffff, 0xe9ecf1, 0.35));
  var key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(-4.5, 9, 6.5);
  key.castShadow = true;
  key.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  var kc = key.shadow.camera; kc.left = -6; kc.right = 6; kc.top = 6; kc.bottom = -6; kc.near = 2; kc.far = 26;
  key.shadow.radius = 9; key.shadow.blurSamples = 16; key.shadow.bias = -0.0006;
  scene.add(key);
  var rim = new THREE.DirectionalLight(0xfff3df, 0.9);    // warm back light: gold edges catch it
  rim.position.set(5, 6, -8);
  scene.add(rim);

  var ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ color: 0x1A2740, opacity: 0.16 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

  // ---------- Materials ----------
  function canvasTex(w, h, draw, color) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c); t.colorSpace = color === false ? THREE.NoColorSpace : THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  }
  // Coin face: a raised rim and a raised € (bump only; the colour comes from the metal)
  var coinBump = canvasTex(256, 256, function (g) {
    g.fillStyle = '#7f7f7f'; g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#ffffff'; g.lineWidth = 12; g.beginPath(); g.arc(128, 128, 110, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = '#5a5a5a'; g.lineWidth = 4; g.beginPath(); g.arc(128, 128, 97, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#ffffff'; g.font = '600 128px system-ui, -apple-system, Segoe UI, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('€', 124, 136);
  }, false);
  var reed = canvasTex(512, 8, function (g) {
    for (var i = 0; i < 512; i += 4) { g.fillStyle = i % 8 ? '#606060' : '#ffffff'; g.fillRect(i, 0, 4, 8); }
  }, false);
  reed.wrapS = THREE.RepeatWrapping; reed.repeat.set(6, 1);
  var gold = { color: 0xE8B84E, metalness: 1, roughness: 0.22, envMapIntensity: 1.35 };
  var coinFace = new THREE.MeshStandardMaterial(Object.assign({ bumpMap: coinBump, bumpScale: 2.2 }, gold));
  var coinEdge = new THREE.MeshStandardMaterial(Object.assign({ bumpMap: reed, bumpScale: 1.6 }, gold, { roughness: 0.3 }));
  var coinMats = [coinEdge, coinFace, coinFace];
  var COIN_R = 0.27, COIN_H = 0.075;
  var coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 48);

  // ---------- Layout ----------
  var aspect = W / H;
  var portrait = aspect < 0.95;
  var JAR_Z = portrait ? -0.9 : -0.7;
  // Plinths on a shallow arc in front of the jar (a 2 x 2 arc on narrow screens)
  var spots = portrait
    ? [[-1.28, 1.25], [1.28, 1.25], [-1.34, 3.05], [1.34, 3.05]]
    : [-62, -21, 21, 62].map(function (deg) { var a = deg * Math.PI / 180, R = 4.1; return [R * Math.sin(a), JAR_Z + R * Math.cos(a) - 0.9]; });

  // ---------- Jar ----------
  var jarPivot = new THREE.Group(); jarPivot.position.set(0, 0, JAR_Z + 1.0); scene.add(jarPivot);
  var jar = new THREE.Group(); jar.position.set(0, 0, -1.0); jarPivot.add(jar);
  var profile = [[0, 0.02], [0.86, 0.02], [0.98, 0.1], [1.02, 0.32], [1.02, 2.2], [0.94, 2.5], [0.76, 2.66], [0.73, 2.78], [0.77, 2.82], [0.77, 2.9]]
    .map(function (p) { return new THREE.Vector2(p[0], p[1]); });
  var glass = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 0, roughness: 0.02, transmission: 1, thickness: 0.9, ior: 1.5,
    attenuationColor: new THREE.Color(0x4d6690), attenuationDistance: 3.2,     // ink-blue tinted glass
    specularIntensity: 1, envMapIntensity: 1.35, side: THREE.FrontSide
  });
  // Glass reads as glass on a white page only if it reflects something darker: a grey studio with a few
  // bright softboxes gives it grey edges and crisp highlights (the gold keeps the bright room)
  var glassEnvScene = new THREE.Scene();
  glassEnvScene.add(new THREE.Mesh(new THREE.BoxGeometry(24, 24, 24), new THREE.MeshBasicMaterial({ color: 0x5a6274, side: THREE.BackSide })));
  [[10, 3, 0, 10, 0, 9], [3, 8, -10, 3, 3, 5], [3, 8, 10, 4, -2, 6], [8, 2, 0, 3, 10, 3]].forEach(function (pp) {
    var pm = new THREE.Mesh(new THREE.PlaneGeometry(pp[0], pp[1]), new THREE.MeshBasicMaterial({ color: new THREE.Color(pp[5], pp[5], pp[5]), side: THREE.DoubleSide }));
    pm.position.set(pp[2], pp[3], pp[4]); pm.lookAt(0, 0, 0); glassEnvScene.add(pm);
  });
  var glassEnvRT = pmrem.fromScene(glassEnvScene, 0.02);
  glass.envMap = glassEnvRT.texture;
  var jarMesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 96), glass);
  jarMesh.renderOrder = 2; jar.add(jarMesh);
  // The inside wall, so looking into the opening shows tinted glass rather than a white hole
  var innerWall = new THREE.Mesh(jarMesh.geometry, new THREE.MeshStandardMaterial({
    color: 0x8aa0c4, roughness: 0.1, metalness: 0, transparent: true, opacity: 0.28, side: THREE.BackSide, depthWrite: false }));
  innerWall.scale.set(0.975, 0.995, 0.975); innerWall.renderOrder = 1; jar.add(innerWall);
  var lipMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.05, transmission: 0.9, thickness: 0.3, ior: 1.5, envMap: glassEnvRT.texture });
  var lip = new THREE.Mesh(new THREE.TorusGeometry(0.77, 0.03, 16, 96), lipMat); lip.rotation.x = Math.PI / 2; lip.position.y = 2.9; jar.add(lip);

  // Paper label with the Dioba logo
  function labelPaper(g) {
    g.fillStyle = '#FBF9F4'; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = 'rgba(26,39,64,0.08)'; g.fillRect(0, 0, 1024, 6); g.fillRect(0, 250, 1024, 6);
  }
  var labelTex = canvasTex(1024, 256, function (g) {
    labelPaper(g);
    g.fillStyle = '#1A2740'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 92px system-ui, -apple-system, Segoe UI, sans-serif'; g.fillText('dioba', 512, 132);
  });
  var logoImg = new Image();
  logoImg.onload = function () {
    var g = labelTex.image.getContext('2d'), lh = 118, lw = lh * 318 / 92;
    labelPaper(g);
    g.drawImage(logoImg, 512 - lw / 2, 128 - lh / 2, lw, lh);
    labelTex.needsUpdate = true;
  };
  logoImg.src = new URL('./logo.svg', import.meta.url).href;
  var label = new THREE.Mesh(new THREE.CylinderGeometry(1.032, 1.032, 0.74, 96, 1, true, -0.9, 1.8),
    // transparent (at full opacity) keeps the label out of the glass's refraction pass: no mirrored copy below it
    new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.82, transparent: true, opacity: 1 }));
  label.position.y = 1.05; label.castShadow = true; label.renderOrder = 3; jar.add(label);

  // Coins inside the jar (an instanced pile that drains from the top as the jar pours)
  var inside = [];
  for (var y = 0.1; y < 2.15; y += 0.07) {
    var perLayer = 4 + Math.floor(rnd() * 3);
    for (var k = 0; k < perLayer; k++) {
      var a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * 0.66;
      inside.push({ x: Math.cos(a) * d, y: y + rnd() * 0.03, z: Math.sin(a) * d, rx: (rnd() - 0.5) * 0.9, rz: (rnd() - 0.5) * 0.9, ry: rnd() * Math.PI });
    }
  }
  var pile = new THREE.InstancedMesh(coinGeo, coinMats, inside.length);
  pile.castShadow = true;
  var tmp = new THREE.Object3D();
  inside.forEach(function (it, i) {
    tmp.position.set(it.x, it.y, it.z); tmp.rotation.set(it.rx, it.ry, it.rz); tmp.updateMatrix();
    pile.setMatrixAt(i, tmp.matrix); it.idx = i;
  });
  jar.add(pile);
  inside.sort(function (p, q) { return q.y - p.y; });
  var drained = 0, zero = new THREE.Matrix4().makeScale(0, 0, 0);
  function drainTo(fraction) {
    var target = Math.round(inside.length * fraction);
    while (drained < target) { pile.setMatrixAt(inside[drained++].idx, zero); pile.instanceMatrix.needsUpdate = true; }
  }

  // ---------- Plinths ----------
  var ceramic = new THREE.MeshPhysicalMaterial({ color: 0xF1EEE8, roughness: 0.55, clearcoat: 0.25, clearcoatRoughness: 0.4 });
  var plinthGeo = new THREE.CylinderGeometry(0.72, 0.76, 0.22, 96);
  var ringGeo = new THREE.TorusGeometry(0.722, 0.016, 12, 128);
  list.forEach(function (x, i) {
    var g = new THREE.Group(); g.position.set(spots[i][0], 0, spots[i][1]); scene.add(g);
    var body = new THREE.Mesh(plinthGeo, ceramic); body.position.y = 0.11; body.castShadow = body.receiveShadow = true; g.add(body);
    var ring = new THREE.Mesh(ringGeo, new THREE.MeshStandardMaterial({ color: x.hex, roughness: 0.35, metalness: 0.2 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.222; g.add(ring);
    x.group = g; x.top = 0.22;
    g.position.y = -0.25; g.scale.setScalar(0.9);
  });

  // ---------- Name cards ----------
  // Wide stage: one row along the bottom, each card under its plinth. Narrow stage: a 2 x 2 grid.
  var labelHost = hud;
  if (portrait) { labelHost = document.createElement('div'); labelHost.className = 'hud-grid'; hud.appendChild(labelHost); }
  var hudNodes = portrait ? [labelHost] : [];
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

  // ---------- Timeline (seconds) ----------
  var T_RISE = 0.2, T_TILT = 1.0, T_POUR = 1.45;
  var launchAt = [], tl = T_POUR;
  for (var li = 0; li < queue.length; li++) { launchAt.push(tl); tl += 0.13 - 0.05 * (li / Math.max(1, queue.length - 1)); }
  var T_LAST = launchAt[launchAt.length - 1];
  var T_DONE = T_LAST + 1.1;
  var T_END = T_DONE + 1.2;

  // ---------- Camera ----------
  var camera = new THREE.PerspectiveCamera(portrait ? 36 : 28, aspect, 0.1, 100);
  var target = new THREE.Vector3(0, portrait ? 0.95 : 1.0, portrait ? 1.0 : 0.75);
  var baseDist = 12, ELEV = portrait ? 0.5 : 0.3;
  function cameraPose(t) {     // one slow push in, a little drift; nothing else
    var p = ease(clamp01(t / T_END));
    return { dist: baseDist * (1.06 - 0.06 * p), elev: ELEV + 0.02 * (1 - p), azim: 0.10 - 0.16 * p };
  }
  function placeCamera(c) {
    camera.position.set(target.x + c.dist * Math.cos(c.elev) * Math.sin(c.azim), target.y + c.dist * Math.sin(c.elev), target.z + c.dist * Math.cos(c.elev) * Math.cos(c.azim));
    camera.lookAt(target);
  }
  var cardH = 64, rowTop = 0;
  // Closest camera distance at which the jar, the plinths and the cards all fit, at every moment
  function fit(w, h) {
    var hostBox = host.getBoundingClientRect();
    var pot = hud.querySelector('.hud-pot');
    var potBox = pot ? pot.getBoundingClientRect() : null;
    var beside = !!potBox && potBox.right - hostBox.left < w * 0.35;   // wide screens: the amount sits at the left
    var topLimit = beside ? 18 : potBox ? potBox.bottom - hostBox.top + 14 : h * 0.2;
    list.forEach(function (x) { cardH = Math.max(cardH, x.card.offsetHeight || 0); });
    rowTop = h - 20 - cardH;
    var bottomLimit = portrait && labelHost !== hud ? labelHost.getBoundingClientRect().top - hostBox.top - 12 : rowTop - 14;
    var leftLimit = Math.max(w * (portrait ? 0.05 : 0.04), beside ? potBox.right - hostBox.left + 28 : 0);
    var rightLimit = w - w * (portrait ? 0.05 : 0.04);
    // Centre the scene in the free space (beside the amount, above the name cards). This shifts the view,
    // not the perspective, so the scene can grow into the space instead of bumping into one edge.
    var cx = (leftLimit + rightLimit) / 2 - w / 2, cy = (topLimit + bottomLimit) / 2 - h / 2;
    if (Math.abs(cx) > 0.5 || Math.abs(cy) > 0.5) camera.setViewOffset(w, h, -cx, -cy, w, h); else camera.clearViewOffset();
    var v = new THREE.Vector3();
    var pts = [];
    spots.forEach(function (s) { pts.push([s[0] - 0.8, 0, s[1]], [s[0] + 0.8, 0, s[1]], [s[0], 0, s[1] + 0.8], [s[0], 0.3, s[1] - 0.8]); });
    pts.push([0, 3.05, JAR_Z], [-1.05, 2.9, JAR_Z], [1.05, 2.9, JAR_Z]);
    // the jar's rim when it tips forward to pour (it comes closer and rises), and room for the coins' arcs above it
    var th = 0.5, py = 3.05 * Math.cos(th) + 1.0 * Math.sin(th), pz = JAR_Z + 1.0 + 3.05 * Math.sin(th) - 1.0 * Math.cos(th);
    pts.push([-0.8, py, pz], [0.8, py, pz], [0, py + 0.55, pz + 0.3]);
    var times = [0, T_END * 0.5, T_END];
    function fits(dist) {
      baseDist = dist;
      return times.every(function (t) {
        placeCamera(cameraPose(t)); camera.updateMatrixWorld();
        return pts.every(function (p) {
          v.set(p[0], p[1], p[2]).project(camera);
          var sx = (v.x + 1) / 2 * w, sy = (1 - v.y) / 2 * h;
          return sx >= leftLimit && sx <= rightLimit && sy >= topLimit && sy <= bottomLimit;
        });
      });
    }
    var lo = 4, hi = 60;
    if (!fits(hi)) { baseDist = hi; return; }
    for (var i = 0; i < 30; i++) { var mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; }
    baseDist = hi;
  }
  function resize() {
    var w = host.clientWidth || window.innerWidth, h = host.clientHeight || 500;
    renderer.setSize(w, h, false);
    renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h; camera.updateProjectionMatrix();
    fit(w, h);
  }
  window.addEventListener('resize', resize);

  // ---------- Coins in flight ----------
  var flying = [];
  var G = new THREE.Vector3(0, -14, 0);
  var mouthLocal = new THREE.Vector3(0, 2.86, 0.55);
  function launch(q) {
    var mesh = new THREE.Mesh(coinGeo, coinMats);
    mesh.castShadow = true; scene.add(mesh);
    var p0 = jar.localToWorld(mouthLocal.clone());
    p0.x += (rnd() - 0.5) * 0.25;
    var x = q.x;
    var land = new THREE.Vector3(x.group.position.x + (rnd() - 0.5) * 0.03, x.top + COIN_H / 2 + x.landed * COIN_H, x.group.position.z + (rnd() - 0.5) * 0.03);
    x.landed++;
    var T = 0.62 + p0.distanceTo(land) * 0.045;
    var v = land.clone().sub(p0).sub(G.clone().multiplyScalar(0.5 * T * T)).divideScalar(T);
    var axis = new THREE.Vector3(1, (rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6).normalize();
    var finalQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
    flying.push({ mesh: mesh, p0: p0, v: v, T: T, t: 0, axis: axis, spin: 9 + rnd() * 4, finalQ: finalQ, land: land, q: q, landed: false, settle: -1 });
  }
  var spinQ = new THREE.Quaternion();

  // ---------- Loop ----------
  var launched = 0, left = m.revenue, potShown = m.revenue, finalShown = false, cardsShown = false, ended = false;
  var clock = new THREE.Clock(), running = true, raf = 0, vproj = new THREE.Vector3(), stopAt = Infinity, simT = 0;

  function frame() {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(clock.getDelta(), 1 / 30);
    simT += dt;
    step(dt, simT);
  }

  function step(dt, t) {
    placeCamera(cameraPose(t));

    // Plinths rise a little into place
    list.forEach(function (x, i) {
      var p = easeOut(clamp01((t - T_RISE - i * 0.08) / 0.7));
      x.group.position.y = -0.25 + 0.25 * p; x.group.scale.setScalar(0.9 + 0.1 * p);
      x.shown += (x.got - x.shown) * Math.min(1, dt * 10);
      if (Math.abs(x.got - x.shown) < 0.005) x.shown = x.got;
      x.amtEl.textContent = money(x.shown);
    });
    if (!cardsShown && t > T_RISE + 0.5) { cardsShown = true; list.forEach(function (x) { x.card.classList.add('show'); }); }

    // The jar tips to pour, then stands back up
    var tilt = ease(clamp01((t - T_TILT) / 0.55)) * (1 - ease(clamp01((t - T_LAST - 0.1) / 0.7)));
    jarPivot.rotation.x = 0.5 * tilt;

    while (launched < queue.length && t >= launchAt[launched]) {
      var q = queue[launched]; launched++;
      launch(q);
      left = Math.max(0, Math.round((left - q.v) * 100) / 100);
      drainTo(launched / queue.length);
    }
    potShown += (left - potShown) * Math.min(1, dt * 10);
    if (Math.abs(left - potShown) < 0.005) potShown = left;
    if (!finalShown) potAmount.textContent = money(potShown);

    for (var i = flying.length - 1; i >= 0; i--) {
      var f = flying[i];
      f.t += dt;
      if (!f.landed) {
        var s = Math.min(f.t, f.T);
        f.mesh.position.copy(f.p0).addScaledVector(f.v, s).addScaledVector(G, 0.5 * s * s);
        spinQ.setFromAxisAngle(f.axis, f.spin * s);
        f.mesh.quaternion.copy(spinQ).slerp(f.finalQ, ease(clamp01((s / f.T - 0.55) / 0.45)));
        if (f.t >= f.T) {
          f.landed = true; f.settle = 0;
          f.mesh.position.copy(f.land); f.mesh.quaternion.copy(f.finalQ);
          var x = f.q.x; x.got = Math.round((x.got + f.q.v) * 100) / 100;
        }
      } else if (f.settle >= 0) {
        // one small, damped settle
        f.settle += dt;
        var u = f.settle / 0.32;
        f.mesh.position.y = f.land.y + 0.05 * Math.sin(Math.min(1, u) * Math.PI) * (1 - u);
        if (u >= 1) { f.mesh.position.y = f.land.y; f.settle = -1; flying.splice(i, 1); }
      }
    }

    if (!finalShown && t >= T_DONE) {
      finalShown = true;
      potAmount.textContent = money(0);
      potLabel.textContent = 'Paid out to ' + list.length + ' people. Nothing left to work out.';
      list.forEach(function (x) { x.card.classList.add('done'); x.card.style.borderColor = x.css; });
    }
    if (!ended && t >= T_END) {
      ended = true;
      stopAt = t + 1.0;
      if (opts.onDone) opts.onDone();
    }
    if (t >= stopAt) freeze();

    // Cards sit in a row along the bottom, each under its plinth
    if (!portrait) list.forEach(function (x) {
      vproj.set(x.group.position.x, 0, x.group.position.z).project(camera);
      x.card.style.left = ((vproj.x + 1) / 2 * 100) + '%';
      x.card.style.top = rowTop + 'px';
    });

    renderer.render(scene, camera);
    if (!renderer.domElement.classList.contains('ready')) renderer.domElement.classList.add('ready');
  }

  function freeze() {
    if (!running) return;
    running = false; cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
  }
  function teardown() {
    freeze();
    hudNodes.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    scene.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
    envRT.dispose(); glassEnvRT.dispose(); pmrem.dispose();
    renderer.dispose(); renderer.forceContextLoss();
    if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
  }

  resize();
  if (capture) {
    // Capture mode: no real-time loop. __diobaRenderAt(seconds) advances in fixed 1/60 s ticks and draws that moment.
    window.__diobaRenderAt = function (target) {
      running = true;
      while (simT + 1e-9 < target) { var d = Math.min(1 / 60, target - simT); simT += d; step(d, simT); }
      running = true;
      return simT;
    };
  } else {
    frame();
  }
  return { freeze: freeze, teardown: teardown };
}
