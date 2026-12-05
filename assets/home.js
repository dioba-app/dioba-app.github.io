// Homepage: header rule on scroll and the live ledger (same engine as the calculator). Moved out of index.html for the CSP.
(function () {
  // Header: show its bottom rule once the page scrolls
  var top = document.getElementById('top');
  function onScroll() { top.classList.toggle('scrolled', window.scrollY > 4); }
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();

  // Live ledger, computed with the same engine as the calculator
  if (!window.DiobaEngine) return;
  var input = DiobaEngine.exampleInput();
  var r = DiobaEngine.compute(input);
  var STEP = 1900;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'];
  var full = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August'];
  var colors = ['var(--seg-1)', 'var(--seg-2)', 'var(--seg-3)'];
  var ledger = document.getElementById('ledger');
  ledger.style.setProperty('--step', STEP + 'ms');

  // People with a revenue share (the flat-fee-only person is left out of this view)
  var people = [];
  r.team.forEach(function (p, i) { if (p.share > 0) people.push({ p: p, i: i, color: colors[people.length] }); });
  var recoupMonth = -1;
  r.months.forEach(function (m, i) { if (recoupMonth < 0 && m.leftToRecoup === 0) recoupMonth = i; });

  function money(n) { return '€' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function terms(p) {
    var t = Math.round(p.share * 100) + '% ' + (p.starts === 'after' ? 'after recoupment' : 'from first euro');
    if (p.cap) t += ', cap ' + money(p.cap).replace('.00', '');
    return t;
  }

  // Animated number: tweens from the value it shows now
  function setNum(el, value, instant) {
    var from = parseFloat(el.getAttribute('data-n') || '0');
    el.setAttribute('data-n', value);
    if (instant || reduce || from === value) { el.textContent = money(value); return; }
    var start = null, dur = 650;
    function frame(t) {
      if (start === null) start = t;
      var k = Math.min(1, (t - start) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = money(from + (value - from) * e);
      if (k < 1 && el.getAttribute('data-n') == String(value)) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  // Build month tabs, split bar and rows
  var tabs = document.getElementById('monthTabs');
  names.forEach(function (n, i) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = n; b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', full[i] + ' 2026');
    b.addEventListener('click', function () { stop(); show(i); });
    tabs.appendChild(b);
  });
  var split = document.getElementById('split');
  var segs = people.map(function (x) { var s = document.createElement('i'); s.style.background = x.color; split.appendChild(s); return s; });
  var studioSeg = document.createElement('i'); studioSeg.style.background = 'var(--seg-4)'; split.appendChild(studioSeg);

  var tbody = document.getElementById('rows');
  function row(name, role, color, termText) {
    var tr = document.createElement('tr');
    tr.innerHTML = '<td><span class="who"><i class="dot"></i></span><span class="role"></span></td>' +
      '<td class="terms col-terms"></td><td class="num"><span class="amt"></span></td><td class="num sofar col-sofar"></td>';
    tr.querySelector('.who').appendChild(document.createTextNode(name));
    tr.querySelector('.dot').style.background = color;
    tr.querySelector('.role').textContent = role;
    tr.querySelector('.terms').textContent = termText;
    tbody.appendChild(tr);
    return { tr: tr, amt: tr.querySelector('.amt'), sofar: tr.querySelector('.sofar') };
  }
  var rows = people.map(function (x) { return row(x.p.name, x.p.role, x.color, terms(x.p)); });
  var studio = row('Studio', 'Keeps the rest', 'var(--seg-4)', 'Remainder');
  var studioSoFar = r.months.map(function (m, i) { return r.months.slice(0, i + 1).reduce(function (s, x) { return s + x.studio; }, 0); });

  var revEl = ledger.querySelector('[data-v="revenue"]');
  var recEl = ledger.querySelector('[data-v="recouped"]');
  var meter = document.getElementById('meter'), meterNote = document.getElementById('meterNote');
  var current = -1;

  function show(i, instant) {
    var m = r.months[i];
    current = i;
    Array.prototype.forEach.call(tabs.children, function (b, k) { b.setAttribute('aria-pressed', k === i ? 'true' : 'false'); });
    setNum(revEl, m.revenue, instant);
    var paidBack = Math.min(r.advance, m.cumulative);
    setNum(recEl, paidBack, instant);
    meter.firstElementChild.style.width = (paidBack / r.advance * 100) + '%';
    meter.classList.toggle('done', m.leftToRecoup === 0);
    meterNote.textContent = m.leftToRecoup === 0
      ? 'Paid back in ' + full[recoupMonth] + '. Shares after recoupment are now paid.'
      : money(m.leftToRecoup) + ' still to go before shares after recoupment start.';

    people.forEach(function (x, k) {
      var pay = m.payouts[x.i], R = rows[k];
      var waiting = x.p.starts === 'after' && m.available === 0;
      var wasWaiting = R.tr.classList.contains('waiting');
      R.tr.classList.toggle('waiting', waiting);
      if (waiting) { R.amt.removeAttribute('data-n'); R.amt.innerHTML = '<span class="wait">Waiting</span>'; }
      else { if (wasWaiting) R.amt.setAttribute('data-n', '0'); setNum(R.amt, pay.amount, instant); }
      setNum(R.sofar, pay.sharePaidSoFar, instant);
      if (wasWaiting && !waiting && !instant && !reduce) { R.tr.classList.remove('lit'); void R.tr.offsetWidth; R.tr.classList.add('lit'); }
      segs[k].style.flexGrow = pay.amount;
    });
    setNum(studio.amt, m.studio, instant);
    setNum(studio.sofar, studioSoFar[i], instant);
    studioSeg.style.flexGrow = m.studio;
  }

  // Autoplay through the months once, with pause and replay
  var timer = null, playing = false;
  var playBtn = document.getElementById('play'), playLabel = document.getElementById('playLabel'), playIcon = document.getElementById('playIcon');
  var ICON_PAUSE = playIcon.innerHTML, ICON_PLAY = '<path d="M3 1.8v8.4a.6.6 0 0 0 .9.5l6.9-4.2a.6.6 0 0 0 0-1L3.9 1.3a.6.6 0 0 0-.9.5z" fill="currentColor"/>';
  function setButton() {
    var atEnd = current === r.months.length - 1;
    var label = playing ? 'Pause' : (atEnd ? 'Replay' : 'Play');
    playLabel.textContent = label; playBtn.setAttribute('aria-label', label + ' the example');
    playIcon.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    ledger.classList.toggle('playing', playing);
  }
  function tick() {
    if (current >= r.months.length - 1) { stop(); return; }
    show(current + 1);
    restartBar();
    timer = setTimeout(tick, STEP);
  }
  function restartBar() {
    // restart the progress line under the active month
    ledger.classList.remove('playing'); void ledger.offsetWidth;
    if (playing && current < r.months.length - 1) ledger.classList.add('playing');
  }
  function play() {
    if (current >= r.months.length - 1) show(0);
    playing = true; setButton(); restartBar();
    timer = setTimeout(tick, STEP);
  }
  function stop() { playing = false; clearTimeout(timer); setButton(); }
  playBtn.addEventListener('click', function () { playing ? stop() : play(); });

  if (reduce) { show(r.months.length - 1, true); stop(); }
  else {
    show(0, true);
    // Start once the ledger is on screen; pause when it scrolls away
    var started = false;
    // Wait for the landing intro to finish before the ledger starts playing
    (window.diobaIntro || Promise.resolve()).then(function () {
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        var vis = entries[0].isIntersecting;
        if (vis && !started) { started = true; setTimeout(play, 500); }
        else if (!vis && playing) stop();
      }, { threshold: 0.35 }).observe(ledger);
    } else { play(); }
    });
  }
})();
