// Homepage: the landing stage (plays the 3D payout from intro3d.js, then shows the logo). Moved out of index.html for the CSP.
// Landing stage controller: plays the 3D payout (assets/intro3d.js) when the stage is on screen, then shows the logo
(function () {
  var stage = document.getElementById('stage');
  var resolveIntro; window.diobaIntro = new Promise(function (r) { resolveIntro = r; });
  if (!stage) { resolveIntro(); return; }
  var sceneEl = document.getElementById('introScene'), hud = document.getElementById('introHud');
  var skipBtn = document.getElementById('skipIntro'), replayBtn = document.getElementById('replayIntro');
  var api = null, state = 'idle', token = 0;

  var watchdog = 0;
  function showLogo(finished) {
    if (state === 'logo') return;
    state = 'logo'; token++; clearTimeout(watchdog);
    if (api && finished !== true) api.freeze();
    stage.classList.remove('logo'); void stage.offsetWidth; stage.classList.add('logo');
    skipBtn.hidden = true;
    replayBtn.hidden = stage.classList.contains('static');
    resolveIntro();
  }
  function goStatic() { stage.classList.add('static'); if (api) { api.teardown(); api = null; } state = 'idle'; showLogo(); }

  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !window.DiobaEngine) { goStatic(); return; }

  function load3D(cb) {
    if (window.diobaLoad3D) return cb(window.diobaLoad3D);
    window.addEventListener('dioba-3d-ready', function () { cb(window.diobaLoad3D); }, { once: true });
  }
  function start() {
    var my = ++token; state = 'loading';
    stage.classList.remove('logo', 'compact', 'static');
    skipBtn.hidden = false; replayBtn.hidden = true;
    var slow = setTimeout(function () { if (token === my && state === 'loading') goStatic(); }, 4000);
    load3D(function (load) {
      load().then(function (mod) {
        if (token !== my) return;
        clearTimeout(slow);
        api = mod.run({
          host: sceneEl, hud: hud,
          potAmount: document.getElementById('potAmount'), potLabel: document.getElementById('potLabel'),
          sound: window.diobaSound ? window.diobaSound.play : null,
          onDone: function () { if (token === my) showLogo(true); }
        });
        if (!api) goStatic();
        else {
          state = 'playing';
          // A safety net: whatever happens (a lost graphics context, a hidden tab), the logo shows in the end
          watchdog = setTimeout(function () { if (token === my && state === 'playing') showLogo(); }, 30000);
        }
      }).catch(function () { if (token === my) goStatic(); });
    });
  }
  skipBtn.addEventListener('click', function () { showLogo(); });
  replayBtn.addEventListener('click', function () {
    if (api) { api.teardown(); api = null; }
    state = 'idle'; replayBtn.hidden = true;
    stage.classList.remove('compact', 'logo');
    setTimeout(start, 850);   // wait for the stage to grow back
  });
  // Play once the stage is on screen
  if (/[?&]capture=1(&|$)/.test(location.search)) start();   // development: frame capture starts at once
  else if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (e) { if (e[0].isIntersecting) { io.disconnect(); start(); } }, { threshold: 0.3 });
    io.observe(stage);
  } else start();
})();
