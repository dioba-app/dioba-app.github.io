/*
 * Dioba landing stage, in 3D: a money jar drops onto the stage, tips, and pours its coins onto
 * each person's stand. Amounts come from the calculator engine, so they are exact.
 * Loaded by the stage controller in index.html only when the animation plays.
 *
 * run(opts) returns { freeze, teardown } or null when WebGL is not available.
 *   opts.host, opts.hud, opts.potAmount, opts.potLabel: elements in the stage
 *   opts.onDone(): called when the payout is finished, so the page can show the logo
 *
 * Look: a stylised game. Toon shading with ink outlines, chunky shapes in each person's colour,
 * squash and stretch on every landing, a cheer at the end.
 */
import * as THREE from './vendor/three.module.min.js';

export function run(opts) {
  var host = opts.host, hud = opts.hud;
  var potAmount = opts.potAmount, potLabel = opts.potLabel;

  // ---------- Data ----------
  var r = window.DiobaEngine.compute(window.DiobaEngine.exampleInput());
  var m = r.months[r.months.length - 1];
  var PERSON = [{ hex: 0x7B44B8, css: '#6E3D7C' }, { hex: 0x1FA3A0, css: '#22797A' }, { hex: 0xF2A531, css: '#D99A2B' }];
  var list = [];
  r.team.forEach(function (p, i) {
    if (p.share > 0) {
      var c = PERSON[list.length];
      list.push({ name: p.name, role: p.role + ', ' + Math.round(p.share * 100) + '%', amount: m.payouts[i].amount, hex: c.hex, css: c.css });
    }
  });
  list.push({ name: 'Studio', role: 'Keeps the rest', amount: m.studio, hex: 0x5B7BD5, css: '#5F6C85' });

  var CHIPS = 20;
  list.forEach(function (x) {
    x.n = Math.max(1, Math.round(x.amount / m.revenue * CHIPS));
    var each = Math.floor(x.amount / x.n * 100) / 100;
    x.values = [];
    for (var k = 0; k < x.n; k++) x.values.push(k === x.n - 1 ? Math.round((x.amount - each * (x.n - 1)) * 100) / 100 : each);
    x.got = 0; x.shown = 0; x.landed = 0; x.stack = 0; x.hitT = -9;
  });
  var queue = [], round = 0, more = true;
  while (more) {
    more = false;
    list.forEach(function (x) { if (round < x.n) { queue.push({ x: x, v: x.values[round] }); more = true; } });
    round++;
  }

  function money(n) { return '€' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  var seed = 11; function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
  function clamp01(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  function ease(t) { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function easeOut(t) { t = clamp01(t); return 1 - Math.pow(1 - t, 3); }
  function backOut(t) { t = clamp01(t); var c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
  // A decaying wobble: 1 at the moment of impact, settling to 0
  function spring(u, k, w) { return u < 0 ? 0 : Math.exp(-k * u) * Math.cos(w * u); }
  function arc(u) { return u <= 0 || u >= 1 ? 0 : 4 * u * (1 - u); }

  // ---------- Renderer ----------
  // ?capture=1 keeps each frame readable so a frame can be saved for review (development only)
  var capture = /[?&]capture=1(&|$)/.test(location.search);
  var renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: capture }); }
  catch (e) { return null; }
  var W = host.clientWidth || window.innerWidth, H = host.clientHeight || 500;
  var small = Math.min(W, H) < 600;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.75 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;          // flat, saturated colour
  host.appendChild(renderer.domElement);
  if (capture) window.__diobaCanvas = renderer.domElement;

  var scene = new THREE.Scene();
  scene.background = null;   // transparent: the page's headline shows behind the scene
  scene.add(new THREE.AmbientLight(0xffffff, 1.35));
  var sun = new THREE.DirectionalLight(0xffffff, 2.0);
  sun.position.set(-4, 9, 6);
  scene.add(sun);

  // ---------- Materials ----------
  var INK = 0x2B1E17;
  var ramp = new THREE.DataTexture(new Uint8Array([150, 210, 255]), 3, 1, THREE.RedFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter; ramp.generateMipmaps = false; ramp.needsUpdate = true;
  function toon(o) { return new THREE.MeshToonMaterial(Object.assign({ gradientMap: ramp }, o)); }
  var inkMat = new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide });
  // Ink outline: the same shape, a little bigger, drawn inside out behind the object
  function outline(mesh, sx, sy, sz) {
    var o = new THREE.Mesh(mesh.geometry, inkMat);
    o.scale.set(sx, sy === undefined ? sx : sy, sz === undefined ? sx : sz);
    mesh.add(o); return o;
  }
  function canvasTex(w, h, draw) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  }
  var font = 'system-ui, -apple-system, Segoe UI, sans-serif';

  // Coins: thick, bright, with a stamped €
  var coinFaceTex = canvasTex(256, 256, function (g) {
    g.fillStyle = '#F4B223'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#FFD650'; g.beginPath(); g.arc(128, 128, 98, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#D98C0B'; g.lineWidth = 9; g.beginPath(); g.arc(128, 128, 98, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#D98C0B'; g.font = '800 132px ' + font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('€', 124, 138);
  });
  var coinFace = toon({ map: coinFaceTex });
  var coinEdge = toon({ color: 0xE89A14 });
  var coinMats = [coinEdge, coinFace, coinFace];
  var COIN_R = 0.3, COIN_H = 0.11;
  var coinGeo = new THREE.CylinderGeometry(COIN_R, COIN_R, COIN_H, 40);

  // Soft round shadows on the page, like a game's blob shadows
  var blobTex = canvasTex(128, 128, function (g) {
    var gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(26,39,64,0.30)'); gr.addColorStop(0.6, 'rgba(26,39,64,0.16)'); gr.addColorStop(1, 'rgba(26,39,64,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  });
  var blobGeo = new THREE.PlaneGeometry(1, 1);
  function blob(size) {
    var b = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
    b.rotation.x = -Math.PI / 2; b.position.y = 0.004; b.scale.setScalar(size); b.renderOrder = -1; scene.add(b); return b;
  }

  // ---------- Layout ----------
  var aspect = W / H;
  var portrait = aspect < 0.95;
  var JAR_Z = portrait ? -0.9 : -0.6;
  var spots = portrait
    ? [[-1.32, 1.2], [1.32, 1.2], [-1.38, 3.05], [1.38, 3.05]]
    : [-60, -20, 20, 60].map(function (deg) { var a = deg * Math.PI / 180, R = 3.75; return [R * Math.sin(a), JAR_Z + R * Math.cos(a) - 0.75]; });

  // ---------- Jar ----------
  var jarPivot = new THREE.Group(); jarPivot.position.set(0, 0, JAR_Z + 1.0); scene.add(jarPivot);
  var jar = new THREE.Group(); jar.position.set(0, 0, -1.0); jarPivot.add(jar);
  var profile = [[0, 0.02], [0.88, 0.02], [1.0, 0.12], [1.05, 0.36], [1.05, 2.15], [0.97, 2.47], [0.78, 2.64], [0.74, 2.76], [0.74, 2.9]]
    .map(function (p) { return new THREE.Vector2(p[0], p[1]); });
  var jarGeo = new THREE.LatheGeometry(profile, 72);
  // Stylised glass: clear in the middle, tinted toward the edges, an ink line on the silhouette and two highlight stripes
  function glassMat(baseA, lines, side) {
    return new THREE.ShaderMaterial({
      uniforms: { tint: { value: new THREE.Color(0xBFE6F2) }, ink: { value: new THREE.Color(INK) }, baseA: { value: baseA }, lines: { value: lines } },
      vertexShader: 'varying vec3 vN; varying vec3 vV;\n' +
        'void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform vec3 tint; uniform vec3 ink; uniform float baseA; uniform float lines; varying vec3 vN; varying vec3 vV;\n' +
        'void main(){\n' +
        '  vec3 n = normalize(vN); vec3 v = normalize(vV); float d = abs(dot(n, v));\n' +
        '  vec3 c = tint; float a = baseA + 0.32 * (1.0 - d) * (1.0 - d);\n' +
        '  float s1 = smoothstep(-0.82, -0.78, n.x) * (1.0 - smoothstep(-0.62, -0.58, n.x));\n' +
        '  float s2 = smoothstep(-0.47, -0.45, n.x) * (1.0 - smoothstep(-0.39, -0.37, n.x));\n' +
        '  float hl = lines * max(s1, 0.8 * s2) * smoothstep(-0.3, 0.1, n.y + 0.2) * (1.0 - smoothstep(0.55, 0.7, n.y));\n' +
        '  c = mix(c, vec3(1.0), hl); a = max(a, 0.9 * hl);\n' +
        '  float edge = lines * (1.0 - smoothstep(0.22, 0.3, d));\n' +
        '  c = mix(c, ink, edge); a = mix(a, 1.0, edge);\n' +
        '  gl_FragColor = vec4(c, a);\n' +
        '  #include <colorspace_fragment>\n' +
        '}',
      transparent: true, depthWrite: false, side: side
    });
  }
  var jarBack = new THREE.Mesh(jarGeo, glassMat(0.16, 0, THREE.BackSide)); jarBack.renderOrder = 1; jar.add(jarBack);
  var jarFront = new THREE.Mesh(jarGeo, glassMat(0.2, 1, THREE.FrontSide)); jarFront.renderOrder = 2; jar.add(jarFront);
  var lip = new THREE.Mesh(new THREE.TorusGeometry(0.76, 0.075, 16, 72), toon({ color: 0xE3F5FA }));
  lip.rotation.x = Math.PI / 2; lip.position.y = 2.9; jar.add(lip);
  var lipInk = new THREE.Mesh(new THREE.TorusGeometry(0.76, 0.1, 12, 72), inkMat);
  lipInk.rotation.x = Math.PI / 2; lipInk.position.y = 2.9; jar.add(lipInk);

  // Label with the Dioba logo, with an ink border
  function labelPaper(g) {
    g.fillStyle = '#FFFDF7'; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = '#1A2740'; g.fillRect(0, 0, 1024, 10); g.fillRect(0, 246, 1024, 10); g.fillRect(0, 0, 10, 256); g.fillRect(1014, 0, 10, 256);
  }
  var labelTex = canvasTex(1024, 256, function (g) {
    labelPaper(g);
    g.fillStyle = '#1A2740'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '800 104px ' + font; g.fillText('dioba', 512, 132);
  });
  var logoImg = new Image();
  logoImg.onload = function () {
    var g = labelTex.image.getContext('2d'), lh = 124, lw = lh * 318 / 92;
    labelPaper(g);
    g.drawImage(logoImg, 512 - lw / 2, 128 - lh / 2, lw, lh);
    labelTex.needsUpdate = true;
  };
  logoImg.src = new URL('./logo.svg', import.meta.url).href;
  var label = new THREE.Mesh(new THREE.CylinderGeometry(1.062, 1.062, 0.78, 72, 1, true, -0.85, 1.7), toon({ map: labelTex }));
  label.position.y = 1.08; label.renderOrder = 3; jar.add(label);

  // Coins inside the jar (an instanced pile that drains from the top as the jar pours)
  var inside = [];
  for (var y = 0.12; y < 2.1; y += 0.1) {
    var perLayer = 4 + Math.floor(rnd() * 3);
    for (var k = 0; k < perLayer; k++) {
      var a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * 0.66;
      inside.push({ x: Math.cos(a) * d, y: y + rnd() * 0.04, z: Math.sin(a) * d, rx: (rnd() - 0.5) * 0.9, rz: (rnd() - 0.5) * 0.9, ry: rnd() * Math.PI });
    }
  }
  var pile = new THREE.InstancedMesh(coinGeo, coinMats, inside.length);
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
  var jarBlob = blob(2.9);

  // ---------- Stands ----------
  var STAND_TOP = 0.47;
  var standGeo = new THREE.CylinderGeometry(0.86, 0.94, 0.42, 56);
  var capGeo = new THREE.CylinderGeometry(0.7, 0.7, 0.05, 56);
  list.forEach(function (x, i) {
    var g = new THREE.Group(); g.position.set(spots[i][0], 0, spots[i][1]); scene.add(g);
    var col = new THREE.Color(x.hex);
    var body = new THREE.Mesh(standGeo, toon({ color: col })); body.position.y = 0.21; g.add(body);
    outline(body, 1.06, 1.12, 1.06);
    var cap = new THREE.Mesh(capGeo, toon({ color: col.clone().lerp(new THREE.Color(0xffffff), 0.55) })); cap.position.y = 0.445; g.add(cap);
    outline(cap, 1.035, 1.5, 1.035);
    x.group = g; x.blob = blob(2.4); x.blob.position.x = spots[i][0]; x.blob.position.z = spots[i][1];
    g.scale.setScalar(0.001);
  });

  // ---------- Name cards ----------
  // Wide stage: one row along the bottom, each card under its stand. Narrow stage: a 2 x 2 grid.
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
  var T_STAND = 0.1;                    // stands pop up
  var T_DROP = 0.35, T_LAND = 0.85;     // the jar falls in and lands
  var T_LEAN = 1.15, T_TIP = 1.38;      // leans back, then tips forward
  var T_POUR = 1.62;
  var launchAt = [], tl = T_POUR;
  for (var li = 0; li < queue.length; li++) { launchAt.push(tl); tl += 0.12 - 0.05 * (li / Math.max(1, queue.length - 1)); }
  var T_LAST = launchAt[launchAt.length - 1];
  var T_UP = T_LAST + 0.15;             // jar swings back upright
  var T_DONE = T_LAST + 1.15;           // last coin has landed
  var T_HOP = T_DONE + 0.05;            // everyone cheers
  var T_END = T_DONE + 1.4;
  var TILT = 0.62;

  function tiltAt(t) {
    if (t < T_LEAN) return 0;
    if (t < T_TIP) return -0.13 * ease((t - T_LEAN) / (T_TIP - T_LEAN));
    if (t < T_UP) {
      var shake = 0.022 * Math.sin((t - T_TIP) * 15) * clamp01((t - T_TIP - 0.3) / 0.15) * clamp01((T_UP - t) / 0.15);
      return -0.13 + (TILT + 0.13) * backOut((t - T_TIP) / 0.32) + shake;
    }
    return TILT * spring(t - T_UP, 4.2, 8.5);
  }
  function jarMotion(t) {
    var y = 0, sy = 1;
    if (t < T_LAND) { var u = clamp01((t - T_DROP) / (T_LAND - T_DROP)); y = 6.5 * (1 - u * u); sy = 1 + 0.1 * u; }
    else sy = 1 - 0.22 * spring(t - T_LAND, 6, 17);
    // anticipation before tipping: a small squash
    sy -= 0.07 * arc(clamp01((t - T_LEAN) / (T_TIP - T_LEAN + 0.1)));
    // the cheer: crouch, jump, land
    var h0 = T_HOP - 0.14, air = 0.5;
    if (t >= h0 && t < T_HOP) sy -= 0.12 * Math.sin(Math.PI / 2 * (t - h0) / 0.14);
    else if (t >= T_HOP && t < T_HOP + air) { var v = (t - T_HOP) / air; y += 0.75 * arc(v); sy = 1.08 - 0.08 * v; }
    else if (t >= T_HOP + air) sy -= 0.16 * spring(t - T_HOP - air, 6, 17);
    return { y: y, sy: sy };
  }
  function standHop(i) { return T_HOP + 0.12 + i * 0.09; }

  // ---------- Camera ----------
  var camera = new THREE.PerspectiveCamera(portrait ? 36 : 28, aspect, 0.1, 100);
  var target = new THREE.Vector3(0, portrait ? 0.95 : 1.05, portrait ? 1.0 : 0.65);
  var baseDist = 12, ELEV = portrait ? 0.55 : 0.4;
  function cameraPose(t) {
    var p = ease(t / T_END);
    var punch = 0.012 * arc(clamp01((t - T_HOP) / 0.6));    // a small push in on the cheer
    return { dist: baseDist * (1.05 - 0.05 * p - punch), elev: ELEV + 0.03 * (1 - p), azim: 0.12 - 0.2 * p };
  }
  function placeCamera(c) {
    camera.position.set(target.x + c.dist * Math.cos(c.elev) * Math.sin(c.azim), target.y + c.dist * Math.sin(c.elev), target.z + c.dist * Math.cos(c.elev) * Math.cos(c.azim));
    camera.lookAt(target);
  }
  var cardH = 64, rowTop = 0;
  // Closest camera distance at which the jar, the stands, the stacks and the cards all fit, at every moment
  function fit(w, h) {
    var hostBox = host.getBoundingClientRect();
    var pot = hud.querySelector('.hud-pot');
    var potBox = pot ? pot.getBoundingClientRect() : null;
    // Wide screens: the copy sits bottom left and the amount bottom right, so keep the scene centred between them
    var copy = document.getElementById('stageCopy');
    var copyBox = copy && getComputedStyle(copy).position === 'absolute' ? copy.getBoundingClientRect() : null;
    var beside = !!copyBox || (!!potBox && potBox.right - hostBox.left < w * 0.35);
    var topLimit = beside ? 26 : potBox ? potBox.bottom - hostBox.top + 14 : h * 0.2;
    list.forEach(function (x) { cardH = Math.max(cardH, x.card.offsetHeight || 0); });
    rowTop = h - 20 - cardH;
    var bottomLimit = portrait && labelHost !== hud ? labelHost.getBoundingClientRect().top - hostBox.top - 12 : rowTop - 14;
    var side = 0;
    if (copyBox) side = Math.max(copyBox.right - hostBox.left + 28, potBox ? hostBox.right - potBox.left + 28 : 0);
    else if (beside) side = potBox.right - hostBox.left + 28;
    var leftLimit = Math.max(w * (portrait ? 0.05 : 0.04), side);
    var rightLimit = w - (copyBox ? leftLimit : w * (portrait ? 0.05 : 0.04));
    // Centre the scene in the free space (beside the amount, above the name cards)
    var cx = (leftLimit + rightLimit) / 2 - w / 2, cy = (topLimit + bottomLimit) / 2 - h / 2;
    if (Math.abs(cx) > 0.5 || Math.abs(cy) > 0.5) camera.setViewOffset(w, h, -cx, -cy, w, h); else camera.clearViewOffset();
    var v = new THREE.Vector3();
    var pts = [];
    list.forEach(function (x, i) {
      var s = spots[i], top = STAND_TOP + x.n * COIN_H + 0.45;
      pts.push([s[0] - 0.95, 0, s[1]], [s[0] + 0.95, 0, s[1]], [s[0], 0, s[1] + 0.95], [s[0], top, s[1]]);
    });
    pts.push([0, 3.0 + 0.75, JAR_Z], [-1.1, 2.9, JAR_Z], [1.1, 2.9, JAR_Z]);
    // the jar's rim when it tips forward (it comes closer and rises), and room for the coins' arcs above it
    var th = TILT + 0.04, py = 3.0 * Math.cos(th) + 1.0 * Math.sin(th), pz = JAR_Z + 1.0 + 3.0 * Math.sin(th) - 1.0 * Math.cos(th);
    pts.push([-0.85, py, pz], [0.85, py, pz], [0, py + 0.6, pz + 0.3]);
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

  // ---------- Pop-ups: "+€612.50" over a stand when a coin lands ----------
  var popups = [];
  function popup(x, value, t) {
    var tex = canvasTex(512, 128, function (g) {
      g.font = '800 78px ' + font; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineJoin = 'round'; g.lineWidth = 20; g.strokeStyle = '#ffffff'; g.strokeText('+' + money(value), 256, 66);
      g.fillStyle = x.css; g.fillText('+' + money(value), 256, 66);
    });
    var s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    s.renderOrder = 10; scene.add(s);
    var top = STAND_TOP + x.stack * COIN_H;
    // a newer pop-up replaces the one still rising over the same stand
    popups.forEach(function (o) { if (o.who === x) o.t0 = Math.min(o.t0, t - 0.55); });
    popups.push({ who: x, s: s, t0: t, x: x.group.position.x, y: top + 0.5, z: x.group.position.z });
  }

  // ---------- Sparkles for the cheer ----------
  var starTex = canvasTex(64, 64, function (g) {
    g.translate(32, 32);
    g.beginPath();
    for (var i = 0; i < 8; i++) { var rr = i % 2 ? 7 : 30, an = i * Math.PI / 4; g.lineTo(Math.cos(an) * rr, Math.sin(an) * rr); }
    g.closePath(); g.fillStyle = '#FFD650'; g.fill(); g.lineWidth = 3; g.strokeStyle = '#E89A14'; g.stroke();
  });
  var stars = [];
  function burst(x, t) {
    var top = STAND_TOP + x.stack * COIN_H;
    for (var i = 0; i < 10; i++) {
      var an = i / 10 * Math.PI * 2 + rnd() * 0.4, sp = 1.4 + rnd() * 1.2;
      var mat = new THREE.SpriteMaterial({ map: starTex, transparent: true, depthWrite: false });
      mat.rotation = rnd() * Math.PI;
      var s = new THREE.Sprite(mat); s.renderOrder = 9; scene.add(s);
      stars.push({ s: s, t0: t, p: new THREE.Vector3(x.group.position.x, top + 0.2, x.group.position.z),
        v: new THREE.Vector3(Math.cos(an) * sp, 3.2 + rnd() * 1.6, Math.sin(an) * sp), spin: (rnd() - 0.5) * 8, size: 0.2 + rnd() * 0.14 });
    }
  }

  // ---------- Coins in flight ----------
  var flying = [];
  var G = new THREE.Vector3(0, -15, 0);
  var mouthLocal = new THREE.Vector3(0, 2.86, 0.5);
  function launch(q, t) {
    var mesh = new THREE.Mesh(coinGeo, coinMats);
    outline(mesh, 1.1, 1.35, 1.1);
    scene.add(mesh);
    var p0 = jar.localToWorld(mouthLocal.clone());
    p0.x += (rnd() - 0.5) * 0.3;
    var x = q.x;
    var jx = (rnd() - 0.5) * 0.05, jz = (rnd() - 0.5) * 0.05;
    var local = new THREE.Vector3(jx, STAND_TOP + COIN_H / 2 + x.landed * COIN_H, jz);
    var land = local.clone().add(x.group.position);
    x.landed++;
    var T = 0.72 + p0.distanceTo(land) * 0.05;
    var v = land.clone().sub(p0).sub(G.clone().multiplyScalar(0.5 * T * T)).divideScalar(T);
    var axis = new THREE.Vector3(1, (rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6).normalize();
    var finalQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
    flying.push({ mesh: mesh, p0: p0, v: v, T: T, t: 0, axis: axis, spin: 11 + rnd() * 5, finalQ: finalQ, local: local, q: q,
      landed: false, settle: -1, shadow: blob(0.7) });
  }
  var spinQ = new THREE.Quaternion();

  // ---------- Loop ----------
  var launched = 0, left = m.revenue, potShown = m.revenue, finalShown = false, cardsShown = false, ended = false, cheered = [];
  // Sound effects (assets/sound.js): silent unless the visitor turned sound on
  var sfx = typeof opts.sound === 'function' ? opts.sound : function () {}, heard = {};
  function once(name) { if (!heard[name]) { heard[name] = true; sfx(name); } }
  var clock = new THREE.Clock(), running = true, raf = 0, vproj = new THREE.Vector3(), stopAt = Infinity, simT = 0;

  function frame() {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    var dt = Math.min(clock.getDelta(), 1 / 30);
    simT += dt;
    try { step(dt, simT); }
    catch (e) { freeze(); if (!ended) { ended = true; if (opts.onDone) opts.onDone(); } }
  }

  function step(dt, t) {
    placeCamera(cameraPose(t));

    // Stands: pop up, squash when a coin lands, hop in the cheer
    list.forEach(function (x, i) {
      var s = backOut((t - T_STAND - i * 0.08) / 0.45);
      var e = spring(t - x.hitT, 9, 22);
      var hop = standHop(i), hy = 0, hs = 0;
      if (t >= hop - 0.1 && t < hop) hs = -0.1 * Math.sin(Math.PI / 2 * (t - hop + 0.1) / 0.1);
      else if (t >= hop && t < hop + 0.42) { hy = 0.42 * arc((t - hop) / 0.42); hs = 0.06; }
      else if (t >= hop + 0.42) hs = -0.14 * spring(t - hop - 0.42, 7, 18);
      x.group.position.y = hy;
      x.group.scale.set(s * (1 + 0.07 * e - 0.4 * hs), Math.max(0.001, s * (1 - 0.16 * e + hs)), s * (1 + 0.07 * e - 0.4 * hs));
      x.blob.scale.setScalar(2.4 * Math.max(0.001, s) * (1 - 0.35 * hy));
      if (t >= hop + 0.21 && !cheered[i]) { cheered[i] = true; burst(x, t); sfx('cheer', { i: i }); }
      x.shown += (x.got - x.shown) * Math.min(1, dt * 10);
      if (Math.abs(x.got - x.shown) < 0.005) x.shown = x.got;
      x.amtEl.textContent = money(x.shown);
    });
    if (!cardsShown && t > T_STAND + 0.45) { cardsShown = true; list.forEach(function (x) { x.card.classList.add('show'); }); }

    // The jar
    jar.visible = t >= T_DROP;
    var jm = jarMotion(t);
    jar.position.y = jm.y;
    var sxz = 1 + 0.5 * (1 - jm.sy);
    jar.scale.set(sxz, jm.sy, sxz);
    jarPivot.rotation.x = tiltAt(t);
    jarBlob.scale.setScalar(t < T_DROP ? 0.001 : 2.9 * (1 - 0.6 * clamp01(jm.y / 6.5)) * sxz);
    jarBlob.material.opacity = 1 - 0.7 * clamp01(jm.y / 6.5);
    if (t >= T_DROP) once('drop');
    if (t >= T_LAND) once('land');
    if (t >= T_TIP) once('tip');

    while (launched < queue.length && t >= launchAt[launched]) {
      var q = queue[launched]; launched++;
      launch(q, t); sfx('launch');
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
        f.mesh.quaternion.copy(spinQ).slerp(f.finalQ, ease((s / f.T - 0.6) / 0.4));
        f.mesh.scale.setScalar(0.55 + 0.45 * backOut(s / 0.2));      // pops out of the jar
        f.shadow.position.set(f.mesh.position.x, 0.006, f.mesh.position.z);
        f.shadow.scale.setScalar(0.75 / (1 + 0.35 * f.mesh.position.y));
        if (f.t >= f.T) {
          f.landed = true; f.settle = 0;
          var x = f.q.x;
          scene.remove(f.shadow); f.shadow.material.dispose();
          x.group.add(f.mesh);                                         // the stack now moves with its stand
          f.mesh.position.copy(f.local); f.mesh.quaternion.copy(f.finalQ); f.mesh.scale.setScalar(1);
          x.got = Math.round((x.got + f.q.v) * 100) / 100;
          x.hitT = t; x.stack++;
          sfx('coin', { stack: x.stack });
          popup(x, f.q.v, t);
          x.card.classList.remove('bump'); void x.card.offsetWidth; x.card.classList.add('bump');
        }
      } else if (f.settle >= 0) {
        // the coin squashes flat and springs back
        f.settle += dt;
        var e = spring(f.settle, 10, 26);
        f.mesh.scale.set(1 + 0.18 * e, 1 - 0.4 * e, 1 + 0.18 * e);
        if (f.settle >= 0.45) { f.mesh.scale.setScalar(1); f.settle = -1; flying.splice(i, 1); }
      }
    }

    for (var pi = popups.length - 1; pi >= 0; pi--) {
      var pp = popups[pi], u = (t - pp.t0) / 0.75;
      if (u >= 1) { scene.remove(pp.s); pp.s.material.map.dispose(); pp.s.material.dispose(); popups.splice(pi, 1); continue; }
      var sc = (portrait ? 0.36 : 0.52) * backOut(u / 0.22);
      pp.s.scale.set(sc * 4, sc, 1);
      pp.s.position.set(pp.x, pp.y + 0.8 * easeOut(u), pp.z);
      pp.s.material.opacity = 1 - clamp01((u - 0.65) / 0.35);
    }
    for (var si = stars.length - 1; si >= 0; si--) {
      var st = stars[si], age = t - st.t0;
      if (age >= 0.9) { scene.remove(st.s); st.s.material.dispose(); stars.splice(si, 1); continue; }
      st.s.position.copy(st.p).addScaledVector(st.v, age).addScaledVector(G, 0.35 * age * age);
      st.s.material.rotation += st.spin * dt;
      var ss = st.size * backOut(age / 0.15) * (1 - clamp01((age - 0.5) / 0.4));
      st.s.scale.set(ss, ss, 1);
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

    // Cards sit in a row along the bottom, each under its stand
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
    scene.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(function (mm) { if (mm.map) mm.map.dispose(); mm.dispose(); });
    });
    ramp.dispose();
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
