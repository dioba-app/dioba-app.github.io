'use strict';
/* HTML for the studio web app. Everything a person typed goes through esc(). Styles come from the site's tokens.css. */

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (cents, cur) => (cents < 0 ? '-' : '') + esc(cur) + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = (ym) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4);
const hidden = (csrf) => '<input type="hidden" name="csrf" value="' + esc(csrf) + '">';
const when = (iso) => esc(String(iso || '').replace('T', ' ').replace(/:\d\dZ$/, ' UTC'));
const gameUrl = (g, rest = '') => '/studio/games/' + Number(g.id) + rest;
// itch.io and Epic: their HTML is in pages-stores.js, which uses this file's helpers, so it loads on first use
const ps = () => require('./pages-stores');

const STYLE = `
  .app { padding: var(--s-6) 0 var(--s-8); overflow-wrap: break-word; }
  .app h1 { margin: 0 0 var(--s-2); }
  .app h2 { font-size: 1.15rem; margin: 0 0 var(--s-3); }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--s-5); margin: var(--s-6) 0; }
  .grid > *, .panel { min-width: 0; }
  .panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); padding: var(--s-5); }
  .panel p { margin: 0 0 var(--s-3); }
  .muted { color: var(--ink-soft); font-size: var(--t-small); }
  .notice { background: #E6F1F1; border: 1px solid #BFDCDC; border-radius: var(--r-md); padding: var(--s-3) var(--s-4); margin: var(--s-4) 0; }
  .notice.err { background: #FBEDEB; border-color: #E8C3BD; color: var(--error); }
  .notice.warn { background: #FFF4E0; border-color: #F0D29B; }
  .status { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
  .status i { width: 8px; height: 8px; border-radius: 50%; background: var(--line); }
  .status.ok i { background: var(--primary); } .status.bad i { background: var(--error); }
  .row { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: flex-end; }
  label.f { display: flex; flex-direction: column; gap: 4px; font-size: var(--t-small); font-weight: 600; max-width: 100%; min-width: 0; }
  label.f input, label.f select, label.f .dp { max-width: 100%; }
  label.f input, label.f select { font-weight: 400; }
  .wide input { min-width: 20rem; }
  .wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); }
  table { width: 100%; border-collapse: collapse; font-size: .92rem; }
  th, td { text-align: right; padding: 8px 12px; border-bottom: 1px solid var(--rule); white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; }
  th { font-size: .78rem; color: var(--ink-soft); font-weight: 600; }
  tr:last-child td { border-bottom: none; }
  td input { width: 6.5rem; min-height: 34px; text-align: right; }
  td input.s { width: 4.5rem; }
  td.l, th.l { text-align: left; white-space: normal; }
  .b { font-weight: 700; }
  .danger { border-color: #E8C3BD; }
  .btn-danger { background: var(--error); border-color: var(--error); color: #fff; }
  .btn-danger:hover { background: #8B2F23; border-color: #8B2F23; color: #fff; }
  .steps { margin: 0 0 var(--s-4); padding-left: 1.2rem; }
  .steps li { padding: 2px 0; }
  code { background: var(--paper); border: 1px solid var(--rule); border-radius: 4px; padding: 1px 5px; }
  .gamebar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); margin: 0 0 var(--s-3); font-size: var(--t-small); }
  .gamebar a { text-decoration: none; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink-soft); }
  .gamebar a[aria-current="page"] { color: var(--ink); border-color: var(--ink); font-weight: 600; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0 var(--s-1); border-bottom: 1px solid var(--line); margin: 0 0 var(--s-5); }
  .tabs a { padding: 10px 14px; color: var(--ink-soft); text-decoration: none; font-weight: 600; border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
  .tabs a:hover { color: var(--ink); }
  .tabs a[aria-current="page"] { color: var(--ink); border-bottom-color: var(--primary); }
  .pill { display: inline-block; font-size: .75rem; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--paper); border: 1px solid var(--line); }
  .pill.ok { background: #E6F1F1; border-color: #BFDCDC; } .pill.warn { background: #FFF4E0; border-color: #F0D29B; }
  .demo-bar { background: #FFF4E0; border: 1px solid #F0D29B; border-radius: var(--r-md); padding: var(--s-3) var(--s-4); margin: 0 0 var(--s-5); font-size: var(--t-small); }
  .demo-bar a { font-weight: 600; }
  .beta-bar { background: #FBEDEB; border: 1px solid #E8C3BD; border-radius: var(--r-md); padding: var(--s-3) var(--s-4); margin: 0 0 var(--s-5); font-size: var(--t-small); }
  .beta-bar b { color: var(--error); }
  .beta-warning { background: #FBEDEB; border: 2px solid var(--error); border-radius: var(--r-lg); padding: var(--s-4) var(--s-5); margin: var(--s-5) 0; }
  .beta-warning h2 { color: var(--error); margin: 0 0 var(--s-2); font-size: 1.2rem; }
  .beta-warning p { margin: 0; }
  .hp { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
  .welcome { border-color: var(--primary); margin-bottom: var(--s-5); }
  .welcome .row { align-items: flex-end; }
  details.danger > summary { cursor: pointer; font-weight: 600; }
  /* Viewers: every form that changes something is hidden (the server refuses them too) */
  fieldset.viewonly { border: 0; padding: 0; margin: 0; min-width: 0; }
  .plans { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: var(--s-3); margin-top: var(--s-3); }
  .plan { border: 1px solid var(--line); border-radius: var(--r-md); padding: var(--s-4); background: var(--surface); }
  .plan .price { font-size: 1.3rem; font-weight: 700; margin: var(--s-1) 0; }
  .plan form, .plan > div.muted + div.muted { margin-top: var(--s-2); }
  .plan form .btn { width: 100%; }
  .plan.current { border-color: var(--primary); }
  .locked-bar { background: #FBEFE7; border: 1px solid #EFC9AF; border-radius: var(--r-md); padding: var(--s-3) var(--s-4); margin: 0 0 var(--s-5); font-size: var(--t-small); }
  main.viewonly button[type="submit"]:not(form.keep button), main.viewonly .edit-only, main.viewonly details.danger, main.viewonly details:has(form),
  main.viewonly form:has(input:not([type="hidden"]), select, textarea) { display: none !important; }
  .people td form { display: inline-flex; gap: 6px; align-items: center; margin: 0; }
  .people select { padding: 4px 6px; }
  @media print {
    body { background: #fff; }
    .site-header .site-nav, .no-print, .demo-bar, .gamebar, .tabs { display: none !important; }
    .panel { box-shadow: none; break-inside: avoid; }
    a { color: inherit; text-decoration: none; }
  }
  details.danger[open] > summary { margin-bottom: var(--s-3); }
  td select { min-height: 34px; }
  td input.m { width: 11rem; text-align: left; } td input.n { width: 8rem; text-align: left; }
  .total td { font-weight: 700; border-top: 2px solid var(--line); }
  .start { margin: var(--s-5) 0 0; }
  .checklist { list-style: none; margin: 0; padding: 0; }
  .checklist li { display: flex; gap: var(--s-3); align-items: flex-start; padding: var(--s-2) 0; }
  .checklist .tick { flex: none; width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--line); display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; color: #fff; margin-top: 1px; }
  .checklist li.done .tick { background: var(--primary); border-color: var(--primary); }
  .checklist li.next .tick { border-color: var(--primary); }
  .checklist li.next > span:last-child { font-weight: 600; }
  .checklist li.next .btn { font-weight: 600; }
  /* Team: the extra deal options fold away; each person is a short summary until you edit */
  details.more { margin-top: var(--s-3); }
  details.more > summary, details.edit > summary { cursor: pointer; }
  details.more > summary { color: var(--ink-soft); font-size: var(--t-small); font-weight: 600; padding: 4px 0; }
  details.edit > summary { list-style: none; display: inline-flex; } details.edit > summary::-webkit-details-marker { display: none; }
  details.edit[open] > summary { margin-bottom: var(--s-3); }
  .person-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: var(--s-2) var(--s-4); margin-bottom: var(--s-3); }
  .person-head h3 { margin: 0; }
  .next-steps { display: flex; flex-wrap: wrap; gap: var(--s-2); margin-top: var(--s-6); }
  .person { margin-bottom: var(--s-4); }
  .person.new { border-style: dashed; }
  .person .remove { color: var(--error); }
  .savebar { position: sticky; bottom: 0; z-index: 3; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-4); margin-top: var(--s-5);
    padding: var(--s-3) var(--s-4); background: var(--surface); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: 0 -6px 18px rgba(43, 30, 23, .08); }
  details.linkrow { padding: var(--s-2) 0; border-top: 1px solid var(--rule); }
  details.more-people { margin-bottom: var(--s-4); }
  details.more-people > summary { cursor: pointer; font-weight: 600; padding: var(--s-2) 0; margin-bottom: var(--s-3); }
  details.linkrow > summary { cursor: pointer; font-weight: 600; }
  .checklist li.done > span:last-child { color: var(--ink-soft); text-decoration: line-through; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  /* Checkboxes: a small rounded box with a drawn tick, in the brand colour (not stretched by table input widths) */
  input[type="checkbox"] { appearance: none; -webkit-appearance: none; flex: none; width: 18px; height: 18px; min-height: 0; margin: 0; padding: 0;
    border: 1.5px solid var(--ink-soft); border-radius: 5px; background: var(--surface); display: inline-grid; place-content: center; cursor: pointer; vertical-align: middle; }
  input[type="checkbox"]::before { content: ""; width: 10px; height: 10px; background: #fff; transform: scale(0); transition: transform .12s ease-out;
    clip-path: polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%); }
  input[type="checkbox"]:checked { background: var(--primary); border-color: var(--primary); }
  input[type="checkbox"]:checked::before { transform: scale(1); }
  input[type="checkbox"]:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  label.check { display: inline-flex; align-items: center; gap: 8px; font-size: var(--t-small); white-space: nowrap; cursor: pointer; }
  /* The month page: "Mark as paid" on its own line under each person */
  tr.has-sub td { border-bottom: none; }
  tr.sub td { text-align: left; white-space: normal; padding-top: 0; }
  .paidform { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-3); margin: 0; }
  .paidform .lbl { font-size: var(--t-small); font-weight: 600; color: var(--ink-soft); }
  td .paidform input.n { width: 13rem; } td .paidform input.d { width: 10rem; text-align: left; }
  .grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  @media (max-width: 860px) { .grid, .grid.three { grid-template-columns: minmax(0, 1fr); } .wide input { min-width: 0; width: 100%; } }
`;

/*
 * opts.studio + opts.csrf: logged in (shows Log out). opts.games + opts.game + opts.tab: a game's page, with the
 * game switcher and the game's tabs. opts.home: the studio home is the current page. opts.css: more styles.
 * opts.readOnlyPage: the page changes nothing (its forms only filter), so viewers keep its forms.
 */
function layout(title, body, opts = {}) {
  const nav = opts.studio
    ? '<nav class="site-nav" aria-label="Account">' + '<span class="muted">' + esc(opts.studio.name) + '</span>' + (opts.studio.demo_until ? '<span class="pill warn">Demo</span>' : opts.studio.is_test ? '<span class="pill warn" title="Made on dioba.app/admin for testing">Test account</span>' : '') +
      (opts.studio.role === 'viewer' ? '<span class="pill" title="You can see everything but change nothing">View only</span>' : '') +
      '<a class="nav-link" href="/studio/finance"' + (opts.finance ? ' aria-current="page"' : '') + '>Finances</a>' +
      '<a class="nav-link" href="/studio/settings"' + (opts.settings ? ' aria-current="page"' : '') + '>Settings</a>' +
      '<form method="post" action="/studio/logout" style="margin:0">' + hidden(opts.csrf) + '<button class="btn btn-sm" type="submit">Log out</button></form></nav>'
    : '<nav class="site-nav" aria-label="Main"><a class="nav-link" href="/sync.html">How Dioba Sync works</a></nav>';
  let top = '';
  if (opts.studio && opts.games) {
    top = '<nav class="gamebar" aria-label="Games"><a href="/studio/"' + (opts.home ? ' aria-current="page"' : '') + '>Studio</a>' +
      opts.games.map((g) => '<a href="' + gameUrl(g) + '"' + (opts.game && opts.game.id === g.id ? ' aria-current="page"' : '') + '>' + esc(g.name) + '</a>').join('') + '</nav>';
    if (opts.game && opts.tab) top += tabs(opts.game, opts.tab);
  }
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>' + esc(title) + ' | Dioba</title>' +
    '<meta name="description" content="' + esc(opts.description || 'Dioba Sync: Steam sales, revenue shares and a statement for everyone you pay, for indie game teams.') + '">' +
    '<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/assets/tokens.css"><style>' + STYLE + (opts.css || '') + '</style>' +
    '<script src="/assets/datepicker.js?v=20261205"></script><script src="/assets/fit-tables.js?v=20261206b"></script>' + (opts.head || '') + '</head>' +
    '<body><div class="container"><header class="site-header"><a class="wordmark" href="' + (opts.studio ? '/studio/' : '/') + '"><img src="/assets/logo.svg" alt="Dioba" width="318" height="92"></a>' + nav + '</header>' +
    '<main class="app' + (opts.studio && opts.studio.role === 'viewer' && !opts.readOnlyPage ? ' viewonly' : '') + '">' + (opts.studio && opts.studio.demo_until ? demoBar(opts.studio) : '') +
    (opts.studio && !opts.studio.demo_until && betaOn() ? betaBar() : '') +
    (opts.studio && opts.studio.locked ? '<div class="locked-bar" role="note"><b>' + esc(opts.studio.name) + ' is read-only</b> until it has a plan. Everything is still here. ' +
      (opts.studio.realRole === 'owner' ? '<a href="/studio/#plan">Choose a plan</a>' : 'Ask the studio\'s owner to choose one.') + '</div>' : '') + top +
    (opts.studio && opts.studio.role === 'viewer' && !opts.readOnlyPage && !(opts.studio.locked && opts.studio.realRole === 'owner') ? '<fieldset class="viewonly" disabled>' + body + '</fieldset>' : body) + '</main></div></body></html>';
}

/** The early-beta warning: on every logged-in page until the app has been tested with real data (DIOBA_BETA_NOTICE=0 hides it). */
const betaOn = () => process.env.DIOBA_BETA_NOTICE !== '0';
function betaBar() {
  return '<div class="beta-bar" role="note"><b>Early beta: expect bugs.</b> This is the very first version of Dioba Sync, still being tested with real data. ' +
    'Check every amount yourself before you pay anyone or send a statement, and keep your own records. Found a problem? <a href="mailto:hello@dioba.app">hello@dioba.app</a></div>';
}

/** /signup: create a studio's account (free during the beta). */
function signupPage(n, o = {}) {
  return layout('Sign up', '<div style="max-width:34rem"><h1 class="h1">Create your Dioba Sync account</h1>' +
    (o.planName ? '<p class="notice">After signing up you go straight on to the ' + esc(o.planName) + ' plan.</p>' : '') +
    (o.required ? '<p class="lead">Steam sales, revenue shares and every person\'s statement in one place. You choose a plan after you sign up.</p>'
      : '<p class="lead">Free during the beta, with no card. Import your revenue, add the people you pay, and send each of them a statement.</p>') +
    (betaOn() ? '<div class="beta-warning" role="note"><h2>Early beta: expect bugs.</h2><p>Dioba Sync is in its earliest version and is still being tested and fixed with real data. ' +
      'Some things will break or show wrong numbers. Use it alongside your own records, check every amount before you pay anyone or send a statement, ' +
      'and tell us what goes wrong at <a href="mailto:hello@dioba.app">hello@dioba.app</a>. Your data is safe to delete with one button at any time.</p></div>' : '') +
    notice(n) +
    '<form method="post" action="/signup" class="panel">' +
    '<label class="f">Studio name<input class="input" name="studio_name" required maxlength="80" autocomplete="organization" value="' + esc(o.name || '') + '" placeholder="e.g. Moth Games"></label>' +
    '<label class="f" style="margin-top:var(--s-3)">Your email<input class="input" type="email" name="email" required maxlength="254" autocomplete="email" value="' + esc(o.email || '') + '"></label>' +
    '<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>' +
    (o.plan ? '<input type="hidden" name="plan" value="' + esc(o.plan) + '">' : '') +
    '<p class="muted" style="margin:var(--s-3) 0 0">We email you a link to confirm; there\'s no password. By signing up you agree to the <a href="/terms.html">terms</a> and the <a href="/privacy.html">privacy policy</a>' +
    (betaOn() ? ', and that this is an early beta' : '') + '.</p>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-primary" type="submit">Create my account</button></p></form>' +
    '<p class="muted" style="margin-top:var(--s-4)">Already have an account? <a href="/studio/login' + (o.plan ? '?plan=' + esc(o.plan) : '') + '">Log in</a>. Just looking? <a href="/studio/demo">Try the demo</a> with sample data.</p></div>',
  { description: 'Create a free Dioba Sync account: import your game\'s revenue, add the people you pay and send each of them a statement. Free during the beta.' });
}

function signupSentPage() {
  return layout('Check your email', '<div style="max-width:32rem"><h1 class="h1">Check your email</h1>' +
    '<p class="lead">We sent you a link. If you\'re new, it creates your account; if you already have one, it logs you in.</p>' +
    '<p class="muted" style="margin-top:var(--s-4)">The link works once, for 60 minutes. Not there after a few minutes? Check spam, or email <a href="mailto:hello@dioba.app">hello@dioba.app</a>.</p></div>');
}

function confirmSignupPage(token) {
  return layout('Sign up', '<div style="max-width:30rem"><h1 class="h1">Create your Dioba Sync account</h1>' +
    '<form method="post" action="/signup/confirm" class="panel"><input type="hidden" name="token" value="' + esc(token) + '">' +
    '<p>Press the button to create your account and log in.</p><button class="btn btn-primary" type="submit">Create my account</button></form></div>');
}

/** The bar on every page of a demo studio. */
function demoBar(studio) {
  const min = Math.max(0, Math.round((Date.parse(studio.demo_until) - Date.now()) / 60000));
  return '<div class="demo-bar" role="note"><b>Demo studio.</b> Change anything: it\'s your own copy. Nothing is emailed, Steam and itch.io can\'t be connected, and this demo is deleted ' +
    (min >= 90 ? 'in about ' + Math.round(min / 60) + ' hours' : 'in ' + min + ' minutes') + '. <a href="/reserve.html">Want it for your game? Reserve a founding spot</a></div>';
}

/** /studio/demo: what the demo is, and the button that starts one (a POST, so links and crawlers never make demos). */
function demoPage({ loggedInAs, hours }) {
  return layout('Try the demo', '<div style="max-width:34rem"><h1 class="h1">Try Dioba Sync</h1>' +
    '<p class="lead">Open a demo studio with a sample game already filled in: six months of revenue, an advance to recoup and three people with different deals.</p>' +
    '<ul class="steps"><li>Change the revenue or a deal and watch every payout update.</li><li>Check a month and "send" its statements: nothing is emailed in the demo.</li>' +
    '<li>Open a person\'s private link to see the statement page they would get.</li></ul>' +
    '<p class="muted">The demo is yours alone, needs no sign-up, and is deleted after ' + Number(hours) + ' hours.' +
    (loggedInAs ? ' Opening it logs you out of ' + esc(loggedInAs) + ' in this browser.' : '') + '</p>' +
    '<form method="post" action="/studio/demo" style="margin-top:var(--s-5)"><button class="btn btn-primary" type="submit">Open the demo</button></form></div>', { description: 'Try Dioba Sync with a sample game: six months of revenue, an advance to recoup and three people with different deals. No sign-up.' });
}

function tabs(game, active) {
  return '<nav class="tabs" aria-label="' + esc(game.name) + '">' + [['revenue', 'Revenue', ''], ['team', 'Team', '/team'], ['payouts', 'Payouts and statements', '/payouts'], ['history', 'History', '/history']]
    .map((t) => '<a href="' + gameUrl(game, t[2]) + '"' + (t[0] === active ? ' aria-current="page"' : '') + '>' + t[1] + '</a>').join('') + '</nav>';
}

function notice(n) {
  if (!n) return '';
  return '<p class="notice' + (n.error ? ' err' : '') + '" role="status">' + esc(n.text) + '</p>';
}

function loginPage(n, forPlan, planKey) {
  return layout('Log in', '<div style="max-width:30rem">' +
    '<h1 class="h1">Log in to Dioba Sync</h1>' + (forPlan ? '<p class="notice">Log in to choose the ' + esc(forPlan) + ' plan. You\'ll come straight back to it.</p>' : '') +
    '<p class="lead" style="margin-bottom:var(--s-5)">Enter your Dioba Sync account\'s email. We\'ll send you a login link; there\'s no password.</p>' + notice(n) +
    '<form method="post" action="/studio/login" class="panel"><label class="f">Email<input class="input" type="email" name="email" required autocomplete="email" maxlength="254"></label>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-primary" type="submit">Email me a login link</button></p></form>' +
    '<p class="muted" style="margin-top:var(--s-4)">No account yet? <a href="/signup' + (planKey ? '?plan=' + esc(planKey) : '') + '">Create one</a>: it\'s free during the beta. Or <a href="/studio/demo">try the demo</a> with sample data.</p></div>', { description: 'Log in to Dioba Sync with a one-time link sent to your email. There is no password.' });
}

function checkEmailPage() {
  return layout('Check your email', '<div style="max-width:32rem"><h1 class="h1">Check your email</h1>' +
    '<p class="lead">If that address has a Dioba Sync account, a login link is on its way. It works once, for 15 minutes.</p>' +
    '<p class="muted" style="margin-top:var(--s-4)">Not there after a few minutes? Check spam, or email <a href="mailto:hello@dioba.app">hello@dioba.app</a>.</p></div>');
}

function confirmLoginPage(token) {
  return layout('Log in', '<div style="max-width:30rem"><h1 class="h1">Log in to Dioba Sync</h1>' +
    '<form method="post" action="/studio/auth" class="panel"><input type="hidden" name="token" value="' + esc(token) + '">' +
    '<p>Press the button to finish logging in on this device.</p><button class="btn btn-primary" type="submit">Log in</button></form></div>');
}

function messagePage(title, text, link, opts) {
  return layout(title, '<div style="max-width:32rem"><h1 class="h1">' + esc(title) + '</h1><p class="lead" style="margin-bottom:var(--s-5)">' + esc(text) + '</p>' +
    (link ? '<a class="btn btn-primary" href="' + esc(link[1]) + '">' + esc(link[0]) + '</a>' : '') + '</div>', opts);
}

/* ---------- Studio home: Steam, games, currency, delete everything ---------- */

function homePage(d) {
  const { studio, csrf, key, state, lastRun, syncing, serverIp, games, currency, appNames } = d;
  let steamPanel;
  if (key) {
    const ok = state && state.last_ok_at && !state.last_error;
    steamPanel = '<h2>Steam</h2><p><span class="status ' + (state && state.last_error ? 'bad' : ok ? 'ok' : '') + '"><i></i>' +
      (state && state.last_error ? 'Last sync failed' : ok ? 'Connected' : 'Connected, not synced yet') + '</span></p>' +
      '<p class="muted">Key ending in <code>' + esc(key.key_hint) + '</code>. ' +
      (state && state.last_ok_at ? 'Last successful sync: ' + when(state.last_ok_at) + '.' : '') + '</p>' +
      (state && state.last_error ? '<p class="notice err">' + esc(state.last_error) + '</p>' : '') +
      (lastRun ? '<p class="muted">Last run: ' + esc(lastRun.status) + ', ' + lastRun.dates + ' day(s), ' + lastRun.rows + ' sales rows.</p>' : '') +
      '<div class="row"><form method="post" action="/studio/sync">' + hidden(csrf) + '<button class="btn btn-primary btn-sm" type="submit"' + (syncing ? ' disabled' : '') + '>' + (syncing ? 'Syncing…' : 'Sync now') + '</button></form>' +
      '<details><summary class="muted" style="cursor:pointer;padding:8px 0">Replace the key</summary>' + keyForm(csrf, serverIp, true) + '</details></div>' +
      '<p class="muted" style="margin-top:var(--s-3)">Dioba also syncs every morning by itself. No Steam key? Each game\'s Revenue page can import Steam\'s sales report as a CSV file instead.</p>';
  } else if (studio.demo_until) {
    steamPanel = '<h2>Steam</h2><p>With your own account you connect Steam once, with a read-only key that only works from Dioba\'s server, and Dioba imports your sales every morning.</p>' +
      '<p class="muted">The demo comes with six months of sample Steam sales instead: see them on <a href="/studio/finance">Finances</a>. Its payouts use the amounts typed on the game\'s Revenue page, ' +
      'which can also import a sales report from any store as a CSV file. <a href="/security.html">How Dioba protects the key</a></p>';
  } else {
    steamPanel = '<h2>Connect Steam</h2>' + keyForm(csrf, serverIp, false) +
      '<p class="muted" style="margin-top:var(--s-3)">Rather not share a key? Each game\'s Revenue page can import Steam\'s sales report as a CSV file instead.</p>';
  }
  const several = games.length > 1;
  const gameRows = games.map((g) => '<tr><td class="b"><a href="' + gameUrl(g) + '">' + esc(g.name) + '</a></td><td class="l">' +
    (g.apps ? esc(g.apps.split(/,\s*/).map((a) => appNames[a] ? appNames[a] + ' (' + a + ')' : a).join(', ')) : several ? '<span class="pill warn">All Steam apps: set this game\'s app IDs</span>' : '<span class="muted">All Steam apps</span>') + '</td>' +
    '<td><a href="' + gameUrl(g, '/team') + '">Team</a> · <a href="' + gameUrl(g, '/payouts') + '">Payouts</a></td></tr>').join('');
  const apps = Object.keys(appNames);
  // Getting started: shown until the first statements are sent
  const p = d.progress || {}, first = games[0];
  const step = (done, text, next) => '<li class="' + (done ? 'done' : next ? 'next' : '') + '"><span class="tick" aria-hidden="true">' + (done ? '✓' : '') + '</span><span>' + text + (done ? ' <span class="sr">(done)</span>' : '') +
    (next && studio.role !== 'viewer' ? '<br><a class="btn btn-primary btn-sm" href="' + next[1] + '" style="margin-top:var(--s-2)">' + next[0] + '</a>' : '') + '</span></li>';
  // A brand-new studio first names its game (it starts as "My game") and picks its currency
  const fresh = !studio.demo_until && studio.role !== 'viewer' && games.length === 1 && first.name === 'My game' && !p.revenue && !p.team && !p.sent;
  const welcome = !fresh ? '' : '<section class="panel welcome"><h2>Welcome to Dioba Sync</h2><p class="muted">First, the game whose revenue you share. You can add more games later.</p>' +
    '<form method="post" action="/studio/welcome" class="row">' + hidden(csrf) +
    '<label class="f">Game name<input class="input" name="name" required maxlength="80" placeholder="e.g. Moonlit Harbor" autofocus style="width:16rem;max-width:100%"></label>' +
    '<label class="f">Currency you pay in<input class="input" name="currency" value="' + esc(currency) + '" maxlength="4" style="width:5rem"></label>' +
    '<button class="btn btn-primary" type="submit">Continue</button></form></section>';
  const todo = fresh ? 0 : !p.revenue ? 1 : !p.team ? 2 : 3;   // the step to do next gets a button (a new studio first names its game)
  const start = p.sent ? '' : '<section class="panel start"><h2>Getting started</h2><ol class="checklist">' +
    step(p.revenue, 'Add revenue: <a href="' + gameUrl(first) + '">type a month, import a sales report</a>, or connect Steam below', todo === 1 && ['Add ' + esc(first.name) + '\'s revenue', gameUrl(first)]) +
    step(p.team, 'Add the people you pay and their deal on the <a href="' + gameUrl(first, '/team') + '">Team</a> page', todo === 2 && ['Add the people you pay', gameUrl(first, '/team')]) +
    step(false, 'Check a month on <a href="' + gameUrl(first, '/payouts') + '">Payouts and statements</a> and send the statements', todo === 3 && ['Check and send statements', gameUrl(first, '/payouts')]) +
    '</ol></section>';
  // A brand-new studio sees the first step, the checklist and Steam; games, history and settings come once the game has a name
  if (fresh) {
    return layout('Your studio', '<h1 class="h1">' + esc(studio.name) + '</h1><p class="muted">Logged in as ' + esc(studio.personEmail || studio.email) + '</p>' + notice(d.notice) +
      welcome + start + '<section class="panel" style="margin-top:var(--s-5)">' + steamPanel + '</section>' + (d.itch ? '<div style="margin-top:var(--s-5)">' + ps().homePanels(d) + '</div>' : ''), { studio, csrf, games, home: true });
  }
  return layout('Your studio', '<h1 class="h1">' + esc(studio.name) + '</h1><p class="muted">' + (studio.demo_until ? 'A demo studio with a sample game' : 'Logged in as ' + esc(studio.personEmail || studio.email) + (studio.role && studio.role !== 'owner' ? ' (' + (studio.role === 'viewer' ? 'viewer: you can see everything but change nothing' : 'editor') + ')' : '')) + '</p>' + notice(d.notice) + start +
    '<div class="grid"><section class="panel">' + steamPanel + '</section>' +
    '<section class="panel"><h2>Games</h2><div class="wrap"><table><tr><th>Game</th><th class="l">Steam apps</th><th></th></tr>' + gameRows + '</table></div>' +
    (several && games.some((g) => !g.apps) ? '<p class="muted" style="margin-top:var(--s-3)">With several games, give each one its Steam app IDs (on its Revenue page), or every game counts all your Steam sales.</p>' : '') +
    (apps.length ? '<p class="muted" style="margin-top:var(--s-3)">Steam apps seen in your sales: ' + apps.map((a) => esc(appNames[a]) + ' (' + esc(a) + ')').join(', ') + '.</p>' : '') +
    '<form method="post" action="/studio/games/add" class="row" style="margin-top:var(--s-4)">' + hidden(csrf) +
    '<label class="f">New game<input class="input" name="name" required maxlength="80" placeholder="Game name" style="width:14rem"></label><button class="btn btn-sm" type="submit">Add game</button></form></section></div>' +
    (d.itch ? ps().homePanels(d) : '') +
    '<div class="grid three" style="margin-top:0"><section class="panel"><h2>Finances</h2><p class="muted">Gross sales, refunds, tax and net sales from Steam, itch.io and Epic, by country, platform and product, compared with the period before.</p><a class="btn btn-sm" href="/studio/finance">See your finances</a></section>' +
    '<section class="panel"><h2>History</h2><p class="muted">Every change to revenue, teams, deals, imports and statements, with who made it and when.</p><a class="btn btn-sm" href="/studio/history">See the history</a></section>' +
    '<section class="panel"><h2>Settings</h2><p class="muted">The currency you pay in, the people who can log in, ' + (studio.demo_until ? 'and the studio\'s plan.' : 'your plan, and deleting the studio.') + '</p><a class="btn btn-sm" href="/studio/settings">Open settings</a></section></div>',
  { studio, csrf, games, home: true });
}

/** /studio/settings: the currency, the plan (see it, change it, manage billing), the people, and deleting the studio. */
function settingsPage(d) {
  const { studio, csrf, currency, games } = d;
  return layout('Settings', '<h1 class="h1">Settings</h1><p class="muted">' + esc(studio.name) + '</p>' + notice(d.notice) +
    '<section class="panel edit-only"><h2>Currency</h2><form method="post" action="/studio/currency" class="row">' + hidden(csrf) +
    '<label class="f">Currency you pay in<input class="input" name="currency" value="' + esc(currency) + '" maxlength="4" style="width:5rem"></label><button class="btn btn-sm" type="submit">Save</button></form>' +
    '<p class="muted" style="margin-top:var(--s-3)">Shown on every amount and statement, for example € or USD.</p></section>' +
    planPanel(d) + peoplePanel(d) +
    (studio.role !== 'owner' ? '' : '<details class="panel danger" style="margin-top:var(--s-6)"><summary>Delete everything</summary><p class="muted">Deletes your account, your Steam key, every game and all sales, teams, statements and history from Dioba. This can\'t be undone. You can also revoke the key in Steamworks.' +
      (d.billing && d.billing.live ? ' Cancel your plan under Manage billing first, or Paddle keeps charging it.' : '') + '</p>' +
      '<form method="post" action="/studio/delete" class="row">' + hidden(csrf) + '<label class="f">Type DELETE to confirm<input class="input" name="confirm" autocomplete="off" style="width:10rem"></label><button class="btn btn-danger btn-sm" type="submit">Delete everything</button></form></details>'),
  { studio, csrf, games, settings: true });
}

/** /studio/plans?choice=plan:period, where the website's plan buttons lead: confirm the plan, then Paddle's checkout. */
function planChoicePage({ studio, csrf, choice, plans, message, links, founding }) {
  const [plan, period] = String(choice || '').split(':');
  const p = plans[plan];
  const body = message
    ? '<p class="lead">' + message + '</p>' + (links || []).map((l) => '<a class="btn' + (l[2] ? ' btn-primary' : '') + '" href="' + esc(l[1]) + '" style="margin:0 var(--s-2) var(--s-2) 0">' + esc(l[0]) + '</a>').join('')
    : '<p class="lead">You\'re choosing the <b>' + esc(p.name) + ' plan</b> for ' + esc(studio.name) + ': ' +
      (founding ? '<b>' + esc(p.founding[period]) + '</b> as a founding studio (normally ' + esc(p.prices[period]) + ').</p>' +
        '<p class="notice">You\'re one of the first 10 studios: 50% off, for as long as you keep a plan, even if you change it. ' + Number(founding.left) + ' of 10 founding spots left.</p>'
        : esc(p.prices[period]) + '.</p>') + '<p class="muted">' + esc(p.note) +
      '. Paddle, our payment provider, handles the payment, the VAT and your invoice. You can change or cancel the plan in Settings.</p>' +
      '<form method="post" action="/studio/billing/checkout" class="keep" style="margin-top:var(--s-5)">' + hidden(csrf) + '<input type="hidden" name="choice" value="' + esc(choice) + '">' +
      '<button class="btn btn-primary" type="submit">Continue to payment</button> <a class="text-link" href="/#pricing" style="margin-left:var(--s-3)">Compare plans</a></form>';
  return layout(p ? p.name + ' plan' : 'Plans', '<div style="max-width:36rem"><h1 class="h1">' + (p ? esc(p.name) + ' plan' : 'Plans') + '</h1>' + body + '</div>',
    studio ? { studio, csrf } : {});
}

/** An amount in cents, as Paddle gives it: "€35.00". */
function cash(cents, currency) {
  try { return new Intl.NumberFormat('en-IE', { style: 'currency', currency }).format(cents / 100); } catch (e) { return (cents / 100).toFixed(2) + ' ' + currency; }
}

/** Confirming a plan change: what Paddle charges or credits now, and the next payment. Nothing changes until the owner confirms. */
function planChangePage({ studio, csrf, choice, plans, extrasInfo, preview: pv, sendExtras }) {
  const label = (k) => { const [pl, pe] = String(k || '').split(':'); return plans[pl] ? plans[pl].name + ', ' + plans[pl].prices[pe] : 'your current plan'; };
  const period = choice.split(':')[1] === 'yearly' ? 'year' : 'month';
  const charge = pv.now.action === 'charge' && pv.now.amount > 0;
  const now = !pv.now.amount ? '<p>Nothing is charged now.</p>'
    : charge ? '<p>Paddle charges <b>' + esc(cash(pv.now.amount, pv.now.currency)) + '</b> now, to the card or account you pay with. That\'s the difference for the rest of your current period.</p>'
      : '<p>Paddle credits <b>' + esc(cash(pv.now.amount, pv.now.currency)) + '</b> to your Paddle account for the rest of your current period. It\'s taken off your next payments.</p>';
  const next = pv.next ? '<p>After that: <b>' + esc(cash(pv.next.amount, pv.next.currency)) + '</b> on ' + esc(when(pv.next.date)) + ', then every ' + period + '.</p>' : '';
  // Extras: what changes, each with its price; or what happens to them on a plan change
  const x = pv.extras || { before: { games: 0, logins: 0 }, after: { games: 0, logins: 0 } };
  const xp = (kind) => extrasInfo ? extrasInfo[kind][pv.founding ? 'founding' : 'prices'][choice.split(':')[1]] : '';
  const xLine = (kind, b, a) => '<li>Extra ' + kind + 's: ' + b + ' → <b>' + a + '</b>' + (a ? ' (' + esc(xp(kind)) + ' each)' : '') + '</li>';
  const extrasNote = pv.same ? '<ul class="steps">' + xLine('game', x.before.games, x.after.games) + xLine('login', x.before.logins, x.after.logins) + '</ul>'
    : (x.before.games || x.before.logins) ? (pv.extrasOnPlan ? '<p>Your extras come with you: ' + x.after.games + ' extra game(s) and ' + x.after.logins + ' extra login(s).</p>'
      : '<p>The ' + esc(pv.name) + ' plan has unlimited games and logins, so your extras end.</p>') : '';
  return layout(pv.same ? 'Change extras' : 'Change plan', '<div style="max-width:36rem"><h1 class="h1">' + (pv.same ? 'Change your extras' : 'Change to the ' + esc(pv.name) + ' plan') + '</h1>' +
    (pv.same ? '<p class="lead">On your <b>' + esc(label(choice)) + '</b> plan.</p>' : '<p class="lead">From <b>' + esc(label(pv.current)) + '</b> to <b>' + esc(label(choice)) + '</b>.</p>') +
    extrasNote + now + next +
    '<p class="muted">These amounts come from Paddle and include any tax. Paddle emails you the invoice. A smaller plan never removes anything; it only stops you adding more.</p>' +
    '<form method="post" action="/studio/billing/change" class="keep" style="margin-top:var(--s-5)">' + hidden(csrf) +
    '<input type="hidden" name="choice" value="' + esc(choice) + '"><input type="hidden" name="confirm" value="1">' +
    (sendExtras ? '<input type="hidden" name="extra_games" value="' + x.after.games + '"><input type="hidden" name="extra_logins" value="' + x.after.logins + '">' : '') +
    '<button class="btn btn-primary" type="submit">' + (charge ? 'Confirm and pay ' + esc(cash(pv.now.amount, pv.now.currency)) : 'Confirm the change') + '</button>' +
    ' <a class="text-link" href="/studio/settings#plan" style="margin-left:var(--s-3)">' + (pv.same ? 'Keep my extras' : 'Keep my plan') + '</a></form></div>', { studio, csrf, settings: true });
}

/** Manage billing: forwards to Paddle's customer portal. (A form may only lead to dioba.app, so the form comes here and this page moves on.) */
function openBillingPage(url, opts) {
  return layout('Opening billing', '<div style="max-width:32rem"><h1 class="h1">Opening Paddle\'s billing page</h1>' +
    '<p class="lead">Invoices, your payment method and cancelling are there.</p>' +
    '<p><a class="btn btn-primary" href="' + esc(url) + '">Open billing</a></p><p class="muted">If it doesn\'t open by itself, press the button.</p></div>',
    Object.assign({ head: '<meta http-equiv="refresh" content="0;url=' + esc(url) + '">' }, opts));
}

/** The studio's plan (only when Paddle is set up). The owner chooses or changes one, or opens Paddle's billing portal. */
function planPanel(d) {
  const { studio, csrf, billing: b, plans, usage = {} } = d;
  if (!b || !b.configured || studio.demo_until) return '';
  const owner = studio.realRole === 'owner';
  const day = (iso) => esc(String(iso || '').slice(0, 10));
  const periods = { monthly: 'Monthly', yearly: 'Yearly' };
  const current = b.sub && b.sub.status !== 'canceled' ? b.sub.plan + ':' + b.sub.billing_period : null;
  const half = current ? b.founding : b.foundingOpen;                    // the prices to show: founding (50% off) or normal
  const priceOf = (p, period) => (half && plans[p].founding ? plans[p].founding[period] : plans[p].prices[period]);
  const foundingLine = b.foundingOpen ? ' The first 10 studios to choose a plan get <b>50% off it for life</b>: ' + b.foundingLeft + ' of 10 founding spots left.' : '';
  // One card per plan, with a button per billing period it's offered in
  const byPlan = {};
  for (const k of b.offers) { const [plan, period] = k.split(':'); (byPlan[plan] = byPlan[plan] || []).push(period); }
  const action = current ? '/studio/billing/change' : '/studio/billing/checkout';
  const cards = Object.keys(plans).filter((p) => byPlan[p]).map((p) => {
    const buttons = byPlan[p].map((period) => {
      const k = p + ':' + period, here = k === current;
      return owner && !here ? '<form method="post" action="' + action + '" class="keep">' + hidden(csrf) + '<input type="hidden" name="choice" value="' + k + '">' +
        '<button class="btn ' + (current ? '' : 'btn-primary ') + 'btn-sm" type="submit">' + esc(priceOf(p, period)) + '</button></form>'
        : '<div class="muted">' + esc(priceOf(p, period)) + (here ? ' · <b>your plan</b>' : '') + '</div>';
    }).join('');
    return '<div class="plan' + (current && current.startsWith(p + ':') ? ' current' : '') + '"><b>' + esc(plans[p].name) + '</b><div class="muted">' + esc(plans[p].note) +
      (half ? '. Founding price, normally ' + esc(plans[p].prices[byPlan[p][0]]) : '') + '</div>' + buttons + '</div>';
  }).join('');
  const uses = '<p class="muted">This studio has ' + (usage.games || 0) + ' of ' + b.limits.games + ' games and ' + (usage.logins || 0) + ' of ' + b.limits.logins + ' logins' +
    (b.limits.plan ? ' its plan includes.' : '.') + '</p>';
  let body;
  if (current) {
    const p = plans[b.sub.plan] || { name: 'Paid', prices: {}, founding: {} };
    body = '<p><b>' + esc(p.name) + ' plan</b> · ' + esc((b.founding ? p.founding : p.prices)[b.sub.billing_period] || '') + ' · ' +
      (b.founding ? '<span class="pill ok">Founding: 50% off for life</span> ' : '') + (b.sub.status === 'past_due' ? '<span class="pill warn">Payment failed: Paddle is retrying</span>'
      : b.sub.status === 'paused' ? '<span class="pill warn">Paused</span>' : '<span class="pill ok">Active</span>') + '</p>' +
      (b.sub.scheduled_change && /^cancel/.test(b.sub.scheduled_change) ? '<p class="muted">Cancelled: it ends on ' + day(b.sub.scheduled_change.split(' ')[1]) + '.</p>'
        : b.sub.period_ends_at ? '<p class="muted">Renews on ' + day(b.sub.period_ends_at) + '.</p>' : '') + uses +
      // Extras: one more game or login without changing plan (Indie and Studio)
      (owner && b.extrasReady ? '<h3 style="margin-top:var(--s-5)">Extras</h3><p class="muted">One more game or login without changing plan: ' + esc(b.extraPrices.game) + ' per extra game, ' +
        esc(b.extraPrices.login) + ' per extra login. You see the price before anything changes.</p>' +
        '<form method="post" action="/studio/billing/change" class="keep row" style="margin-bottom:var(--s-4)">' + hidden(csrf) + '<input type="hidden" name="choice" value="' + esc(current) + '">' +
        '<label class="f">Extra games<input class="input" type="number" name="extra_games" min="0" max="20" step="1" value="' + (b.sub.extra_games || 0) + '" style="width:6rem"></label>' +
        '<label class="f">Extra logins<input class="input" type="number" name="extra_logins" min="0" max="20" step="1" value="' + (b.sub.extra_logins || 0) + '" style="width:6rem"></label>' +
        '<button class="btn btn-sm" type="submit">See the price</button></form>' : '') +
      (owner ? '<form method="post" action="/studio/billing/portal" class="keep">' + hidden(csrf) + '<button class="btn btn-sm" type="submit">Manage billing</button></form><p class="muted" style="margin-top:var(--s-2)">Invoices, payment method and cancelling, on Paddle.</p>' : '') +
      (cards ? '<h3 style="margin-top:var(--s-5)">Change plan</h3><p class="muted">Pick a plan to see what it costs now and later. Nothing changes until you confirm.</p><div class="plans">' + cards + '</div>' : '');
  } else {
    const intro = b.free ? '<p><b>Free beta</b> · ' + esc(studio.name) + ' doesn\'t need a plan.' + (foundingLine ? ' When you\'re ready to support Dioba:' + foundingLine.replace(/^ The/, ' the') : '') + '</p>'
      : '<p><b>No plan</b> · Choose one to keep using Dioba Sync. Paying yearly gets you two months free.' + foundingLine + '</p>';
    body = intro + uses + '<p style="margin-top:var(--s-3)"><a class="btn btn-sm" href="/#pricing">See the plans</a></p>' +
      (owner ? '' : '<p class="muted" style="margin-top:var(--s-3)">Only the studio\'s owner can choose a plan.</p>');
  }
  return '<section class="panel" id="plan" style="margin-top:var(--s-6)"><h2>Plan</h2>' + body + '</section>';
}

/** The pay page: Paddle.js opens the checkout for ?_ptxn=. All code is in /assets/paddle-pay.js (the CSP allows no inline code). */
function payPage({ sandbox, token, success }) {
  return layout('Checkout', '<div style="max-width:34rem"><h1 class="h1">Checkout</h1>' +
    '<p class="lead">Paddle\'s secure checkout opens on this page. Paddle handles the payment, VAT and your invoice.</p>' +
    '<p class="muted">Nothing opened? <button class="btn btn-sm" type="button" id="paddleOpen">Open the checkout</button></p>' +
    '<p class="muted"><a href="/studio/">Back to your studio</a></p></div>' +
    '<div id="paddle" hidden data-env="' + (sandbox ? 'sandbox' : 'production') + '" data-token="' + esc(token) + '" data-success="' + esc(success) + '"></div>' +
    '<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script><script src="/assets/paddle-pay.js"></script>');
}

/** Who can log in to the studio. The owner invites editors and viewers, changes their role and removes them. */
function peoplePanel(d) {
  const { studio, csrf, people = [], roles = {} } = d;
  if (studio.demo_until) {
    return '<section class="panel" style="margin-top:var(--s-6)"><h2>People</h2><p class="muted">With your own account, invite co-founders, a publisher or an accountant here. ' +
      '<b>Editors</b> can change revenue, teams, deals and statements; <b>viewers</b> see everything but change nothing. Each logs in with their own email, and History shows who changed what.</p></section>';
  }
  const owner = studio.role === 'owner';
  const roleForm = (p) => '<form method="post" action="/studio/people/' + Number(p.id) + '/role">' + hidden(csrf) +
    '<select name="role" aria-label="Role of ' + esc(p.email) + '">' + ['editor', 'viewer'].map((r) => '<option value="' + r + '"' + (p.role === r ? ' selected' : '') + '>' + roles[r] + '</option>').join('') + '</select>' +
    '<button class="btn btn-sm" type="submit">Change</button></form>';
  const rows = people.map((p) => '<tr><td class="l">' + esc(p.email) + (p.id === studio.personId ? ' <span class="muted">(you)</span>' : '') + '</td>' +
    '<td class="l">' + (owner && p.role !== 'owner' ? roleForm(p) : esc(roles[p.role] || p.role)) + '</td>' +
    '<td class="l muted">' + (p.last_login ? 'last login ' + esc(String(p.last_login).slice(0, 10)) : 'not logged in yet') + '</td>' +
    '<td>' + (owner && p.role !== 'owner' ? '<form method="post" action="/studio/people/' + Number(p.id) + '/remove">' + hidden(csrf) + '<button class="btn btn-sm btn-quiet" type="submit">Remove</button></form>' : '') + '</td></tr>').join('');
  return '<section class="panel" style="margin-top:var(--s-6)"><h2>People</h2>' +
    '<p class="muted">Who can log in to ' + esc(studio.name) + '. <b>Editors</b> can change revenue, teams, deals and statements. <b>Viewers</b> see everything but change nothing, which suits a publisher or an accountant. Only the owner invites and removes people.</p>' +
    '<div class="wrap"><table class="people">' + rows + '</table></div>' +
    (owner && !studio.demo_until ? '<form method="post" action="/studio/people/invite" class="row" style="margin-top:var(--s-4)">' + hidden(csrf) +
      '<label class="f">Email<input class="input" type="email" name="email" required maxlength="254" placeholder="name@studio.com" style="width:16rem;max-width:100%"></label>' +
      '<label class="f">Role<select class="input" name="role"><option value="editor">Editor</option><option value="viewer">Viewer</option></select></label>' +
      '<button class="btn btn-sm" type="submit">Invite</button></form><p class="muted" style="margin-top:var(--s-2)">They get an email with a login link. Each email address can belong to one studio.</p>' : '') +
    '</section>';
}

function keyForm(csrf, serverIp, replacing) {
  return (replacing ? '' : '<ol class="steps"><li>In Steamworks, open <b>Users &amp; Permissions &gt; Manage Groups</b> and create a <b>Financial API Group</b>.</li>' +
    '<li>On the group\'s page, under <b>Manage WebAPI Key</b>, add Dioba\'s server address to the allowed IPs: <code>' + esc(serverIp) + '</code></li>' +
    '<li>Paste the group\'s <b>Financial Web API key</b> here. Dioba checks it with Steam, then stores it encrypted.</li></ol>') +
    '<form method="post" action="/studio/steam/key" class="row">' + hidden(csrf) +
    '<label class="f wide">Financial Web API key<input class="input" name="key" required autocomplete="off" spellcheck="false" maxlength="64"></label>' +
    '<button class="btn btn-primary btn-sm" type="submit">' + (replacing ? 'Replace key' : 'Connect Steam') + '</button></form>' +
    '<p class="muted" style="margin-top:var(--s-3)"><a href="/security.html">How Dioba protects the key</a></p>';
}

/* ---------- A game's Revenue page ---------- */

function gamePage(d) {
  const { studio, csrf, games, game, settings: s, revenue, imports, steam } = d;
  const cur = s.currency;
  const anyImports = revenue.some((r) => r.importCents);
  const st = d.stores || {};
  const itch = !!(st.itch && st.itch.has), epic = !!(st.epic && st.epic.has);   // a store's column shows once the studio has its sales
  const thisMonth = new Date().toISOString().slice(0, 7);
  const lastMonth = (() => { const t = new Date(); t.setUTCDate(1); t.setUTCMonth(t.getUTCMonth() - 1); return t.toISOString().slice(0, 7); })();
  const fid = 'revform';                                   // every month's inputs belong to this one form
  const revRows = revenue.map((r) => {
    const label = monthLabel(r.month), n = (k) => k + '.' + r.month;
    return '<tr><td class="b">' + label + '</td>' +
      (steam ? '<td>' + usd(r.steamUsd) + '</td>' +
        '<td><input form="' + fid + '" class="input s" name="' + n('steam_cut_pct') + '" inputmode="decimal" value="' + (r.cutIsDefault ? '' : esc(r.cut)) + '" placeholder="' + esc(r.cut) + '" aria-label="Steam\'s cut % for ' + label + '"></td>' +
        '<td><input form="' + fid + '" class="input s" name="' + n('usd_rate') + '" inputmode="decimal" value="' + (r.rateIsDefault ? '' : esc(r.rate)) + '" placeholder="' + esc(r.rate) + '" aria-label="Exchange rate for ' + label + '"></td>' +
        '<td>' + money(r.steamPayoutCents, cur) + '</td>' : '') +
      (anyImports ? '<td>' + money(r.importCents, cur) + '</td>' : '') +
      (itch ? '<td>' + money(r.itchCents || 0, cur) + '</td>' : '') + (epic ? '<td>' + money(r.epicCents || 0, cur) + '</td>' : '') +
      '<td><input form="' + fid + '" class="input" name="' + n('other') + '" inputmode="decimal" value="' + (r.otherCents ? (r.otherCents / 100).toFixed(2) : '') + '" placeholder="0.00" aria-label="Other stores for ' + label + '"></td>' +
      '<td><input form="' + fid + '" class="input" name="' + n('override') + '" inputmode="decimal" value="' + (r.overrideCents != null ? (r.overrideCents / 100).toFixed(2) : '') + '" placeholder="—" aria-label="Amount received for ' + label + '"></td>' +
      '<td class="b">' + money(r.receivedCents, cur) + '</td></tr>';
  }).join('');

  const importRows = imports.map((i) => '<tr><td class="b">' + esc(i.store) + '</td><td class="l">' + esc(i.file_name) + '</td><td>' + esc(i.first_month ? monthLabel(i.first_month) + (i.last_month !== i.first_month ? ' to ' + monthLabel(i.last_month) : '') : '') + '</td>' +
    '<td>' + money(i.total_cents, cur) + '</td><td>' + when(i.imported_at) + '</td>' +
    '<td><form method="post" action="' + gameUrl(game, '/imports/' + i.id + '/delete') + '">' + hidden(csrf) + '<button class="btn btn-sm" type="submit">Remove</button></form></td></tr>').join('');

  const steamFields = '<div class="row"><label class="f">Steam\'s cut %<input class="input" name="steam_cut_pct" value="' + esc(s.steam_cut_pct) + '" inputmode="decimal" style="width:6rem"></label>' +
    '<label class="f">USD to ' + esc(cur) + '<input class="input" name="usd_rate" value="' + esc(s.usd_rate) + '" inputmode="decimal" style="width:6rem"></label>' +
    '<label class="f">First month<input class="input" name="start_month" value="' + esc(s.start_month) + '" placeholder="2026-01" style="width:7rem"></label></div>' +
    '<div class="row" style="margin-top:var(--s-3)"><label class="f">Steam app IDs of this game (empty = all)<input class="input" name="apps" value="' + esc(s.apps) + '" placeholder="e.g. 480, 481" style="width:16rem;max-width:100%"></label></div>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-sm" type="submit">Save settings</button></p>';
  const settingsPanel = steam
    ? '<section class="panel edit-only"><h2>Steam settings</h2><form method="post" action="' + gameUrl(game, '/settings') + '">' + hidden(csrf) + steamFields + '</form></section>'
    : '';

  // Typing a month's revenue by hand: for studios without Steam, or for a month a report doesn't cover
  const addMonth = '<section class="panel edit-only"><h2>Add a month by hand</h2><p class="muted">What this game brought in for the month, after every store\'s cut: the amount that reached your bank.</p>' +
    '<form method="post" action="' + gameUrl(game, '/revenue/add') + '" class="row">' + hidden(csrf) +
    '<label class="f">Month<input class="input" type="month" name="month" value="' + esc(lastMonth) + '" max="' + esc(thisMonth) + '" required pattern="\\d{4}-\\d{2}" placeholder="2026-08" style="width:10rem"></label>' +
    '<label class="f">Amount received (' + esc(cur) + ')<input class="input" name="amount" inputmode="decimal" required placeholder="0.00" style="width:9rem"></label>' +
    '<button class="btn btn-primary btn-sm" type="submit">Add month</button></form>' +
    '<p class="muted" style="margin:var(--s-3) 0 0">Months in between are filled in as 0, and you can change any month in the table below.</p></section>';

  const importPanel = '<section class="panel edit-only"><h2>Import a sales report</h2><p class="muted">A CSV file from Steam, itch.io, Epic, a console store or a publisher. You pick the date and amount columns next, and see the monthly totals before anything is saved.</p>' +
    '<form method="post" action="' + gameUrl(game, '/import') + '" enctype="multipart/form-data">' + hidden(csrf) +
    '<div class="row"><label class="f">Store<input class="input" name="store" required maxlength="40" placeholder="e.g. itch.io" style="width:10rem"></label>' +
    '<label class="f">CSV file (up to 5 MB)<input class="input" type="file" name="file" accept=".csv,.tsv,.txt,text/csv" required style="max-width:100%"></label></div>' +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-sm" type="submit">Upload and check</button></p></form></section>';

  const head = '<tr><th>Month</th>' + (steam ? '<th>Steam net (USD)</th><th>Steam\'s cut %</th><th>Rate</th><th>Steam payout</th>' : '') +
    (anyImports ? '<th>Imported</th>' : '') + (itch ? '<th>itch.io</th>' : '') + (epic ? '<th>Epic</th>' : '') + '<th>Other stores</th><th>Actually received</th><th>Revenue used</th></tr>';
  const storesText = [itch && 'itch.io', epic && 'Epic'].filter(Boolean).join(' and ');
  const fromStores = storesText ? ', plus ' + storesText + ' net sales less their cut (USD times the rate)' : '';
  const explain = steam
    ? 'Steam\'s net sales less Steam\'s cut, times the exchange rate' + fromStores + ', plus imported reports and other stores. Type a month\'s cut or rate to change only that month, or the amount that actually reached your bank to use it instead.'
    : (storesText ? storesText + ' net sales less their cut (USD times the rate), plus imported' : 'Imported') + ' reports plus other stores, unless you type the amount that actually reached your bank; that amount is then used instead.';

  return layout(game.name, '<h1 class="h1">' + esc(game.name) + '</h1>' + notice(d.notice) +
    '<div class="grid">' + (steam ? settingsPanel + importPanel + '</div><div class="grid" style="margin-top:0">' + addMonth : addMonth + importPanel) + '</div>' +
    (imports.length ? '<h2>Imported reports</h2><div class="wrap" style="margin-bottom:var(--s-6)"><table><tr><th>Store</th><th class="l">File</th><th>Months</th><th>Total</th><th>Imported</th><th></th></tr>' + importRows + '</table></div>' : '') +
    '<h2>Revenue received</h2><p class="muted">' + explain + '</p>' + ps().storeNotices(Object.assign({}, d, { currency: cur })) +
    (revenue.length ? '<form id="' + fid + '" method="post" action="' + gameUrl(game, '/revenue/save') + '">' + hidden(csrf) + '</form>' +
      '<div class="wrap"><table>' + head + revRows + '</table></div>' +
      '<div class="savebar"><button form="' + fid + '" class="btn btn-primary" type="submit">Save revenue</button><span class="muted">Saves every month\'s changes at once. Leave a box empty to use what Dioba works out.</span></div>'
      : '<p class="panel muted">No revenue yet. Add a month by hand or import a sales report above' + (steam ? '' : ', or connect Steam or itch.io on the <a href="/studio/">Studio</a> page') + '.</p>') +
    (revenue.length ? '<div class="next-steps"><a class="btn btn-sm" href="' + gameUrl(game, '/team') + '">Next: the people you pay and their deal →</a><a class="btn btn-sm" href="' + gameUrl(game, '/payouts') + '">Payouts and statements →</a></div>' : '') +
    ps().gameStoresPanel(d) +
    '<section class="panel edit-only" style="margin-top:var(--s-6)"><h2>This game</h2><form method="post" action="' + gameUrl(game, '/rename') + '" class="row">' + hidden(csrf) +
    '<label class="f">Name<input class="input" name="name" value="' + esc(game.name) + '" required maxlength="80" style="width:14rem;max-width:100%"></label><button class="btn btn-sm" type="submit">Rename</button></form>' +
    (steam ? '' : '<details style="margin-top:var(--s-4)"><summary class="muted" style="cursor:pointer">Steam settings (for when you connect Steam)</summary><form method="post" action="' + gameUrl(game, '/settings') + '" style="margin-top:var(--s-3)">' + hidden(csrf) + steamFields + '</form></details>') +
    (games.length > 1 ? '<details style="margin-top:var(--s-4)"><summary class="muted" style="cursor:pointer">Delete this game</summary><form method="post" action="' + gameUrl(game, '/delete') + '" class="row" style="margin-top:var(--s-3)">' + hidden(csrf) +
      '<p class="muted" style="margin:0;flex-basis:100%">Deletes ' + esc(game.name) + ' with its team, statements, imports and corrections. Steam sales stay with the studio. This can\'t be undone.</p>' +
      '<label class="f">Type the game\'s name to confirm<input class="input" name="confirm" autocomplete="off" style="width:14rem;max-width:100%"></label><button class="btn btn-danger btn-sm" type="submit">Delete game</button></form></details>' : '') +
    '</section>',
  { studio, csrf, games, game, tab: 'revenue' });
}

/* ---------- Import: pick columns, preview, confirm ---------- */

function importPage(d) {
  const { studio, csrf, games, game, draft, parsed, guess, preview, currency } = d;
  const opt = (v, label, sel) => '<option value="' + esc(v) + '"' + (String(sel) === String(v) ? ' selected' : '') + '>' + esc(label) + '</option>';
  const colSelect = (name, sel, optional) => '<select class="input" name="' + name + '">' + (optional ? opt('', '(none)', sel) : '') + parsed.header.map((h, i) => opt(i, h || 'Column ' + (i + 1), sel)).join('') + '</select>';
  const sample = parsed.rows.slice(0, 6);
  const table = '<div class="wrap" style="margin:var(--s-3) 0 var(--s-5)"><table><tr>' + parsed.header.map((h) => '<th class="l">' + esc(h) + '</th>').join('') + '</tr>' +
    sample.map((r) => '<tr>' + parsed.header.map((_, i) => '<td class="l">' + esc(r[i] == null ? '' : String(r[i]).slice(0, 60)) + '</td>').join('') + '</tr>').join('') + '</table></div>';
  const g = guess;
  const fields = '<div class="row"><label class="f">Date column' + colSelect('date_col', g.date_col) + '</label>' +
    '<label class="f">Date format<select class="input" name="date_format">' + [['auto', 'Work it out'], ['ymd', '2026-08-31'], ['dmy', '31/08/2026 or 31.08.2026'], ['mdy', '08/31/2026']].map((o) => opt(o[0], o[1], g.date_format)).join('') + '</select></label>' +
    '<label class="f">Amount column' + colSelect('amount_col', g.amount_col) + '</label></div>' +
    '<div class="row" style="margin-top:var(--s-3)"><label class="f">Only rows where<span style="display:flex;gap:6px">' + colSelect('filter_col', g.filter_col, true) +
    '<input class="input" name="filter_value" value="' + esc(g.filter_value || '') + '" placeholder="equals, e.g. My Game" maxlength="80" style="width:12rem"></span></label></div>' +
    '<div class="row" style="margin-top:var(--s-3)"><label class="f">Amounts are in<input class="input" name="currency_note" value="' + esc(g.currency_note || '') + '" placeholder="e.g. USD" maxlength="8" style="width:6rem"></label>' +
    '<label class="f">Rate to ' + esc(currency) + '<input class="input" name="rate" value="' + esc(g.rate) + '" inputmode="decimal" style="width:6rem"></label>' +
    '<label class="f">Store\'s cut % still to take off<input class="input" name="cut" value="' + esc(g.cut) + '" inputmode="decimal" style="width:6rem"></label></div>' +
    '<p class="muted" style="margin:var(--s-2) 0 0">If the report already shows what the store pays you, leave the cut at 0.</p>';
  let previewHtml = '';
  if (preview) {
    previewHtml = '<section class="panel" style="margin-top:var(--s-5)"><h2>Monthly totals in ' + esc(currency) + '</h2>' +
      '<p class="muted">' + preview.used + ' row(s) used' + (preview.skipped ? ', ' + preview.skipped + ' skipped (no readable date or amount, or filtered out)' : '') + '.</p>' +
      (preview.overlap.length ? '<p class="notice warn">' + esc(game.name) + ' already has imports from ' + esc(draft.store) + ' for ' + preview.overlap.map(monthLabel).join(', ') + '. Importing again counts those months twice; remove the older import first if this one replaces it.</p>' : '') +
      (preview.months.length ? '<div class="wrap"><table><tr><th>Month</th><th>Rows</th><th>Amount</th></tr>' + preview.months.map((m) => '<tr><td>' + monthLabel(m.month) + '</td><td>' + m.rows + '</td><td>' + money(m.cents, currency) + '</td></tr>').join('') +
        '<tr class="total"><td>Total</td><td>' + preview.used + '</td><td>' + money(preview.total, currency) + '</td></tr></table></div>' +
        '<form method="post" action="' + gameUrl(game, '/import/' + draft.id + '/confirm') + '" style="margin-top:var(--s-4)">' + hidden(csrf) +
        ['date_col', 'date_format', 'amount_col', 'filter_col', 'filter_value', 'currency_note', 'rate', 'cut'].map((k) => '<input type="hidden" name="' + k + '" value="' + esc(g[k] == null ? '' : g[k]) + '">').join('') +
        '<button class="btn btn-primary" type="submit">Import these ' + preview.months.length + ' month(s)</button></form>'
        : '<p class="notice err">No rows could be read with these columns. Check the date and amount columns.</p>') + '</section>';
  }
  return layout('Import', '<p class="muted"><a href="' + gameUrl(game) + '">' + esc(game.name) + '</a> / Import</p><h1 class="h1">Import ' + esc(draft.store) + ' sales</h1>' +
    '<p class="muted">' + esc(draft.file_name) + ' · ' + parsed.rows.length + ' row(s). Nothing is saved until you press Import.</p>' + notice(d.notice) + table +
    '<form method="post" action="' + gameUrl(game, '/import/' + draft.id + '/preview') + '" class="panel">' + hidden(csrf) + fields +
    '<p style="margin:var(--s-4) 0 0"><button class="btn btn-sm" type="submit">Show monthly totals</button> <a class="muted" href="' + gameUrl(game) + '" style="margin-left:var(--s-3)">Cancel</a></p></form>' + previewHtml,
  { studio, csrf, games, game, tab: 'revenue' });
}

/* ---------- History ---------- */

function historyPage(d) {
  const { studio, csrf, games, game, entries, gameNames } = d;
  const rows = entries.map((e) => '<tr><td>' + when(e.at) + '</td><td class="l">' + (e.game_id == null ? '<span class="muted">Studio</span>' : esc(gameNames[e.game_id] || 'Deleted game')) + '</td>' +
    '<td class="l b">' + esc(e.what) + '</td><td class="l">' + esc(e.detail) + '</td><td class="l muted">' + esc(e.who) + '</td></tr>').join('');
  return layout('History', '<h1 class="h1">History' + (game ? ': ' + esc(game.name) : '') + '</h1>' +
    '<p class="muted">Every change, newest first' + (game ? ', for this game and the whole studio' : '') + '. Entries can\'t be edited; they go only when you delete everything.</p>' +
    (entries.length ? '<div class="wrap" style="margin-top:var(--s-4)"><table><tr><th>When</th><th class="l">Game</th><th class="l">What</th><th class="l">Details</th><th class="l">Who</th></tr>' + rows + '</table></div>'
      : '<p class="panel muted" style="margin-top:var(--s-4)">Nothing yet.</p>') +
    (d.more ? '<p style="margin-top:var(--s-4)"><a class="btn btn-sm" href="?before=' + Number(d.more) + '">Older</a></p>' : ''),
  { studio, csrf, games, game, tab: game ? 'history' : null, home: !game });
}

module.exports = { layout, notice, hidden, money, monthLabel, gameUrl, when, loginPage, signupPage, signupSentPage, confirmSignupPage, demoPage, payPage, settingsPage, planChoicePage, planChangePage, openBillingPage, checkEmailPage, confirmLoginPage, messagePage, homePage, gamePage, importPage, historyPage, esc };
