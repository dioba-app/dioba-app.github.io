// Homepage: sound effects for the 3D payout (assets/intro3d.js), made in the browser with the Web Audio API (no audio files).
// Sound is off until the visitor turns it on (browsers only allow sound after a click or key press anyway).
// The choice and the volume are remembered in this browser only.
(function () {
  var KEY = 'dioba-sound';
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { saved = null; }
  var on = !!(saved && saved.on);
  var vol = saved && typeof saved.vol === 'number' ? Math.min(1, Math.max(0, saved.vol)) : 0.6;
  var ctx = null, master = null, noiseBuf = null, voices = 0;
  var AC = window.AudioContext || window.webkitAudioContext;

  function save() { try { localStorage.setItem(KEY, JSON.stringify({ on: on, vol: vol })); } catch (e) { /* private window: not remembered */ } }
  function level() { return on ? vol * vol * 0.9 : 0; }     // squared: the slider feels even from quiet to loud

  // Made as soon as sound is on. Browsers start it straight away if the visitor has used the site before; otherwise it
  // waits for their first click, tap or key press (see unlock below).
  function ensure() {
    if (!AC) return null;
    if (!ctx) {
      // iPhone and iPad: play through the silent switch, like a video would
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older Safari */ }
      ctx = new AC();
      ctx.onstatechange = function () { if (window.diobaSound && window.diobaSound.refresh) window.diobaSound.refresh(); };
      master = ctx.createGain();
      master.gain.value = level();
      var comp = ctx.createDynamicsCompressor();             // many coins at once never clip
      master.connect(comp); comp.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.5), ctx.sampleRate);
      var d = noiseBuf.getChannelData(0);
      for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state !== 'running') { try { ctx.resume(); } catch (e) { /* not allowed yet */ } }
    return ctx;
  }
  function setLevel() { if (master) master.gain.setTargetAtTime(level(), ctx.currentTime, 0.03); }

  // ---------- The building blocks ----------
  function tone(type, f0, f1, t0, dur, peak, attack) {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + (attack || 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(master);
    o.start(t0); o.stop(t0 + dur + 0.02);
    voices++; o.onended = function () { voices--; };
  }
  function noise(t0, dur, peak, freq, q) {
    var s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q || 1;
    g.gain.setValueAtTime(peak, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f); f.connect(g); g.connect(master);
    s.start(t0); s.stop(t0 + dur + 0.02);
  }
  // A coin: a few inharmonic partials that die away fast, plus a tiny click
  function clink(t, f, peak) {
    tone('sine', f, f, t, 0.3, peak);
    tone('sine', f * 2.76, f * 2.76, t, 0.16, peak * 0.45);
    tone('sine', f * 5.4, f * 5.4, t, 0.08, peak * 0.22);
    noise(t, 0.03, peak * 0.6, 6500, 2);
  }
  var NOTES = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];   // C major, one per person

  // ---------- What the animation asks for ----------
  var SOUNDS = {
    drop: function (t) { tone('sine', 880, 240, t, 0.42, 0.1, 0.06); },                       // the jar falls in
    land: function (t) { tone('sine', 150, 45, t, 0.32, 0.55); noise(t, 0.14, 0.22, 380, 0.8); clink(t + 0.01, 1350, 0.07); },
    tip: function (t) { for (var i = 0; i < 4; i++) clink(t + i * 0.05 + Math.random() * 0.02, 1700 + Math.random() * 700, 0.035); },
    launch: function (t) { tone('sine', 320, 780, t, 0.08, 0.05, 0.004); },                   // a coin pops out
    coin: function (t, info) {                                                                // ... and lands: higher as the stack grows
      var k = Math.min(14, (info && info.stack) || 0);
      clink(t, 1850 + k * 70 + Math.random() * 40, 0.11);
    },
    cheer: function (t, info) {                                                                // each person's stand hops: a note each
      var f = NOTES[((info && info.i) || 0) % NOTES.length];
      tone('triangle', f, f, t, 0.38, 0.11, 0.01);
      tone('sine', f * 2, f * 2, t, 0.22, 0.035);
    }
  };
  function play(name, info) {
    if (!on || !SOUNDS[name]) return;
    if (!ctx || ctx.state !== 'running') { ensure(); if (!ctx || ctx.state !== 'running') return; }
    if (voices > 48) return;
    SOUNDS[name](ctx.currentTime + 0.005, info);
  }
  window.diobaSound = { play: play };

  // Sound is on but the browser is still holding it back: the first click, tap or key press anywhere lets it play
  function unlock() { if (on) { ensure(); setLevel(); } }
  ['pointerdown', 'touchend', 'keydown'].forEach(function (e) { window.addEventListener(e, unlock, true); });
  // Back from another tab: browsers may have paused the sound
  document.addEventListener('visibilitychange', function () { if (!document.hidden && on && ctx && ctx.state !== 'running') { try { ctx.resume(); } catch (e) { /* ignore */ } } });
  if (on) ensure();

  // ---------- The control: a speaker button and a volume slider ----------
  function wire() {
    var box = document.getElementById('soundCtl');
    if (!box || !AC) return;
    var btn = document.getElementById('soundToggle'), slider = document.getElementById('soundVol'), label = btn.querySelector('.lbl');
    function show() {
      var held = on && (!ctx || ctx.state !== 'running');             // on, but waiting for a click
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      label.textContent = !on ? 'Sound off' : held ? 'Click for sound' : 'Sound on';
      slider.value = String(Math.round((on ? vol : 0) * 100));
      slider.setAttribute('aria-valuetext', on ? Math.round(vol * 100) + '%' : 'muted');
    }
    btn.addEventListener('click', function () {
      on = !on;
      if (on && vol < 0.05) vol = 0.6;
      if (on) ensure();
      setLevel(); show(); save();
    });
    slider.addEventListener('input', function () {
      var v = Number(slider.value) / 100;
      if (v <= 0.001) { on = false; }
      else { vol = v; if (!on) { on = true; } ensure(); }
      setLevel();
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      label.textContent = on ? 'Sound on' : 'Sound off';
      slider.setAttribute('aria-valuetext', on ? Math.round(vol * 100) + '%' : 'muted');
      save();
    });
    window.diobaSound.refresh = show;
    show();
    box.hidden = false;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();
