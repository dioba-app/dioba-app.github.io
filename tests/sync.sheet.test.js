// Runs the Dioba Sync Apps Script files end to end against a small in-memory stand-in for Google services
// (Sheets, properties, triggers, mail) and a fake Steam API. Run: node tests/sync.sheet.test.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const SRC = path.join(__dirname, '..', 'sync', 'src');

// ---- fake spreadsheet ----
function makeSheet(name) {
  const data = []; let hidden = false;
  const sheet = {
    name, data,
    getName: () => name,
    getLastRow: () => { let n = data.length; while (n > 0 && (data[n - 1] || []).every(v => v === '' || v == null)) n--; return n; },
    getMaxRows: () => 1000,
    getRange(a, b, c, d) {
      if (typeof a === 'string') return dummyRange(); // A1 notation for formats/validation
      const r0 = a - 1, c0 = b - 1, nr = c || 1, nc = d || 1;
      const rng = {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (data[r0 + i] || [])[c0 + j]; return v === undefined ? '' : v; })),
        setValues: (vals) => { assert.strictEqual(vals.length, nr, 'rows mismatch in ' + name); vals.forEach((row, i) => { assert.strictEqual(row.length, nc, 'cols mismatch in ' + name); data[r0 + i] = data[r0 + i] || []; row.forEach((v, j) => { data[r0 + i][c0 + j] = v; }); }); return rng; },
        setValue: (v) => { data[r0] = data[r0] || []; data[r0][c0] = v; },
        clearContent: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (data[r0 + i]) data[r0 + i][c0 + j] = ''; },
        getRow: () => a,
        ...dummyRange()
      };
      return rng;
    },
    appendRow: (row) => { data[sheet.getLastRow()] = row.slice(); },
    setFrozenRows() {}, setColumnWidth() {}, hideSheet() { hidden = true; },
    getActiveRange: () => sheet.getRange(sim.activeRow, 1)
  };
  return sheet;
}
function dummyRange() { const r = {}; ['setFontWeight', 'setBackground', 'setNumberFormat', 'setHorizontalAlignment', 'setDataValidation', 'insertCheckboxes'].forEach(k => r[k] = () => r); return r; }

const sim = { sheets: {}, alerts: [], mails: [], triggers: [], props: {}, activeRow: 2, prompts: [], steam: null };
sim.sheets.Sheet1 = makeSheet('Sheet1');
const ss = {
  getSheetByName: n => sim.sheets[n] || null,
  insertSheet: n => (sim.sheets[n] = makeSheet(n)),
  getSheets: () => Object.values(sim.sheets),
  deleteSheet: s => { delete sim.sheets[s.name]; },
  getSpreadsheetTimeZone: () => 'Europe/Zagreb'
};
const ui = {
  alert: (a, b) => { sim.alerts.push(b ? a + ': ' + b : a); return 'OK'; },
  prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => sim.prompts.shift() || '' }),
  ButtonSet: { OK_CANCEL: 1 }, Button: { OK: 'OK' },
  createMenu: () => { const m = { addItem: () => m, addSeparator: () => m, addToUi: () => m }; return m; },
  showModalDialog: (h, t) => sim.alerts.push('DIALOG ' + t)
};
const ctx = {
  console,
  SpreadsheetApp: {
    getActiveSpreadsheet: () => ss, getUi: () => ui, getActiveSheet: () => sim.sheets[sim.activeSheet],
    newDataValidation: () => { const b = { requireValueInList: () => b, build: () => ({}) }; return b; }
  },
  PropertiesService: { getDocumentProperties: () => ({ getProperty: k => sim.props[k] ?? null, setProperty: (k, v) => { sim.props[k] = String(v); }, deleteProperty: k => { delete sim.props[k]; } }) },
  LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  UrlFetchApp: { fetch: (url) => { const j = sim.steam(url); return { getResponseCode: () => 200, getContentText: () => JSON.stringify(j) }; } },
  Utilities: {
    sleep() {},
    formatDate: (d, tz, f) => d.toISOString().slice(0, 10)
  },
  ScriptApp: {
    getProjectTriggers: () => sim.triggers,
    deleteTrigger: t => { sim.triggers = sim.triggers.filter(x => x !== t); },
    newTrigger: (h) => { const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, after: () => b, create: () => { sim.triggers.push({ getHandlerFunction: () => h }); } }; return b; }
  },
  MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (to, subj, body, opts) => sim.mails.push({ to, subj, opts }) },
  HtmlService: {
    createHtmlOutput: (h) => ({ getBlob: () => ({ getAs: () => ({ setName: (n) => ({ name: n }) }) }), setWidth() { return this; }, setHeight() { return this; } }),
    createHtmlOutputFromFile: () => ({ setWidth() { return this; }, setHeight() { return this; } })
  }
};
vm.createContext(ctx);
['Engine.js', 'Logic.js', 'Sheet.js', 'Steam.js', 'Statements.js', 'Menu.js'].forEach(f =>
  vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f }));
assert.ok(ctx.DiobaEngine, 'engine global defined');

// ---- fake Steam ----
const days = {
  '2026/07/15': [{ appid: 0, primary_appid: 480, line_item_type: 'Package', packageid: 1, net_sales_usd: '2000.0000', net_units_sold: 100 }],
  '2026/08/03': [{ primary_appid: 480, line_item_type: 'Package', packageid: 1, net_sales_usd: '4000.0000' },
                 { appid: 480, line_item_type: 'MicroTxn', net_sales_usd: '1000.0000' }],
  '2026/08/20': [{ primary_appid: 999, line_item_type: 'Package', packageid: 2, net_sales_usd: '5000.0000' }]
};
let hwmCalls = 0;
sim.steam = (url) => {
  const q = new URL(url).searchParams;
  if (url.includes('GetChangedDates')) { hwmCalls++; return q.get('highwatermark') === '0' ? { response: { dates: Object.keys(days), result_highwatermark: '42' } } : { response: { dates: [], result_highwatermark: '42' } }; }
  const all = days[q.get('date')] || [];
  if (q.get('highwatermark_id') === '0') return { response: { results: all, max_id: '9', app_info: [{ appid: 480, app_name: 'Space Game' }] } };
  return { response: { results: [], max_id: '9' } };
};

// ---- run the studio's flow ----
ctx.onOpen();
ctx.DS_setup();
assert.ok(!sim.sheets.Sheet1, 'blank default tab removed');
['Settings', 'Team', 'Revenue', 'Payouts', 'Statements', 'Imports', 'Raw sales', 'Log', 'Sync queue'].forEach(n => assert.ok(sim.sheets[n], n + ' tab exists'));
ctx.DS_setup(); // running twice must not duplicate settings
assert.strictEqual(sim.sheets.Settings.getLastRow(), 11, 'settings not duplicated');

// settings: studio, games filter, rate
const set = (label, v) => { const d = sim.sheets.Settings.data; const i = d.findIndex(r => r && r[0] === label); d[i][1] = v; };
set('Studio name', 'Moth Games'); set('Games (Steam app IDs)', '480'); set('Exchange rate (USD to your currency)', 0.9);
sim.sheets.Team.data.push(['Ana', 'Composer', 'ana@example.com', 10, 'From first euro', '', '', ''],
                          ['Iva', 'Co-developer', '', 25, 'After recoupment', '', '', '']);
set('Amount to recoup', 1000);

sim.prompts.push('ABCDEF0123456789ABCDEF0123456789');
ctx.DS_connectSteam();
assert.strictEqual(sim.props.DIOBA_STEAM_KEY, 'ABCDEF0123456789ABCDEF0123456789');
assert.ok(!JSON.stringify(sim.sheets).includes('ABCDEF0123456789'), 'key never written to a cell');

ctx.DS_syncNow();
assert.strictEqual(sim.props.DIOBA_STEAM_HIGHWATERMARK, '42');
assert.strictEqual(sim.sheets['Raw sales'].getLastRow() - 1, 4, '4 raw rows');
const rev = sim.sheets.Revenue.getRange(2, 1, sim.sheets.Revenue.getLastRow() - 1, 9).getValues();
assert.deepStrictEqual(rev.map(r => r[0]), ['2026-07', '2026-08']);
assert.strictEqual(rev[0][8], 1260);   // 2000 * 0.7 * 0.9
assert.strictEqual(rev[1][8], 3150);   // (4000+1000) * 0.7 * 0.9, app 999 filtered out

// CSV import of another store
const r1 = ctx.DS_importCsv('Date,Net\n2026-08-10,100\n2026-08-11,"50,00"\n', { store: 'itch.io', dateCol: 0, amountCol: 1, format: 'YMD' });
assert.strictEqual(r1.months, 1);
const rev2 = sim.sheets.Revenue.getRange(2, 1, 2, 9).getValues();
assert.strictEqual(rev2[1][6], 150); assert.strictEqual(rev2[1][8], 3300);

// payouts: Ana 10% from first euro; Iva after 1000 recouped
const pay = sim.sheets.Payouts.getRange(2, 1, sim.sheets.Payouts.getLastRow() - 1, 9).getValues();
assert.strictEqual(pay.find(r => r[0] === '2026-07' && r[1] === 'Ana')[5], 126);
assert.strictEqual(pay.find(r => r[0] === '2026-07' && r[1] === 'Iva')[5], 65);   // (1260-1000)*25%
pay[0][6] = true; pay[0][8] = 'Bank'; sim.sheets.Payouts.getRange(2, 1, pay.length, 9).setValues(pay);
ctx.DS_recalculateNow();
assert.strictEqual(sim.sheets.Payouts.getRange(2, 7, 1, 3).getValues()[0][2], 'Bank', 'payment notes kept after recalc');

// statements: draft, approve, send
sim.prompts.push('2026-08');
ctx.DS_draftStatements();
let st = sim.sheets.Statements.getRange(2, 1, sim.sheets.Statements.getLastRow() - 1, 7).getValues();
assert.strictEqual(st.length, 2);
assert.ok(st.every(r => r[4] === 'Draft'));
sim.activeSheet = 'Statements'; sim.activeRow = 2; ctx.DS_previewStatement();
sim.sheets.Statements.data[1][4] = 'Approved';   // Ana
ctx.DS_sendApproved();
assert.strictEqual(sim.mails.length, 1);
assert.strictEqual(sim.mails[0].to, 'ana@example.com');
assert.ok(sim.mails[0].opts.htmlBody.includes('€330.00'));
assert.strictEqual(sim.sheets.Statements.data[1][4], 'Sent');
// Drafting again keeps the Sent row and refreshes the draft only
sim.prompts.push('2026-08'); ctx.DS_draftStatements();
st = sim.sheets.Statements.getRange(2, 1, sim.sheets.Statements.getLastRow() - 1, 7).getValues();
assert.strictEqual(st.length, 2); assert.strictEqual(st.filter(r => r[4] === 'Sent').length, 1);
// Approving a row without email is refused
sim.sheets.Statements.data[2][4] = 'Approved'; const before = sim.mails.length; ctx.DS_sendApproved();
assert.strictEqual(sim.mails.length, before);

// second sync: nothing new
ctx.DS_syncNow();
ctx.DS_turnOnDailySync(); assert.strictEqual(sim.triggers.length, 1);
ctx.DS_dailyRun();
ctx.DS_turnOffDailySync(); assert.strictEqual(sim.triggers.length, 0);
console.log('sync sheet simulation: all checks passed');
