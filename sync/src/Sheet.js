/*
 * Dioba Sync: reading and writing the sheet's tabs.
 */

var DS_TABS = {
  settings: 'Settings', team: 'Team', revenue: 'Revenue', payouts: 'Payouts', statements: 'Statements',
  imports: 'Imports', raw: 'Raw sales', log: 'Log', queue: 'Sync queue'
};

var DS_SETTINGS = [
  ['Studio name', 'studio', 'Your studio', 'Shown on every statement and as the email sender name.'],
  ['Currency symbol', 'currency', '€', 'The currency you pay people in.'],
  ['First month', 'startMonth', '', 'YYYY-MM. Sales before this month are left out. Empty = the first month with sales.'],
  ['Amount to recoup', 'advance', 0, 'The advance or your own costs paid back before "after recoupment" shares start.'],
  ['Recoup one-time flat fees', 'recoupFlat', false, 'Tick to add one-time flat fees to the amount to recoup.'],
  ['Games (Steam app IDs)', 'apps', '', 'Comma separated. Empty = every game on the Steam account.'],
  ["Steam's cut %", 'steamCut', 30, "Steam's share taken from net sales. Change it per month on the Revenue tab if it differs."],
  ['Exchange rate (USD to your currency)', 'rate', 1, 'Used when a month on the Revenue tab has no rate of its own.'],
  ['Statement day', 'statementDay', 5, 'Day of the month when last month\'s statements are drafted (with daily sync on).'],
  ['Reply-to email', 'replyTo', '', 'Where collaborators\' replies to statement emails go.']
];

function DS_ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function DS_sheet_(name) { return DS_ss_().getSheetByName(name); }

/** A cell that may hold a Date or text -> 'YYYY-MM' or 'YYYY-MM-DD' text */
function DS_cellText_(v, len) {
  if (v instanceof Date) return Utilities.formatDate(v, DS_ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd').slice(0, len || 10);
  return String(v == null ? '' : v).trim();
}

function DS_ensureTab_(name, header, textCols) {
  var ss = DS_ss_(), sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (header) {
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#F6F7F9');
    sh.setFrozenRows(1);
  }
  (textCols || []).forEach(function (c) { sh.getRange(1, c, sh.getMaxRows(), 1).setNumberFormat('@'); });
  return sh;
}

function DS_rows_(name, width) {
  var sh = DS_sheet_(name);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, width).getValues();
}

/** Replaces everything under the header */
function DS_writeRows_(name, rows, width) {
  var sh = DS_sheet_(name);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, width).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, width).setValues(rows);
}

/** Creates or repairs every tab. Safe to run again: it never deletes what you typed. */
function DS_setupTabs() {
  var ss = DS_ss_();
  var st = DS_ensureTab_(DS_TABS.settings, ['Setting', 'Value', 'What it does']);
  var have = {};
  DS_rows_(DS_TABS.settings, 1).forEach(function (r) { have[String(r[0])] = true; });
  DS_SETTINGS.forEach(function (s) {
    if (!have[s[0]]) st.appendRow([s[0], s[2], s[3]]);
  });
  st.getRange('B:B').setHorizontalAlignment('left');
  // First month must stay text, not become a date
  DS_rows_(DS_TABS.settings, 1).forEach(function (r, i) { if (r[0] === 'First month') st.getRange(i + 2, 2).setNumberFormat('@'); });
  st.setColumnWidth(1, 240); st.setColumnWidth(2, 180); st.setColumnWidth(3, 560);
  var recoupRow = DS_rows_(DS_TABS.settings, 1).map(function (r) { return r[0]; }).indexOf('Recoup one-time flat fees');
  if (recoupRow > -1) st.getRange(recoupRow + 2, 2).insertCheckboxes();

  var team = DS_ensureTab_(DS_TABS.team, DS_TEAM_HEADER);
  team.getRange('E2:E').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(DS_STARTS, true).build());
  team.getRange('H2:H').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(DS_FLAT_WHEN, true).build());

  DS_ensureTab_(DS_TABS.revenue, DS_REVENUE_HEADER, [1]);
  var pay = DS_ensureTab_(DS_TABS.payouts, DS_PAYOUTS_HEADER, [1]);
  pay.getRange('G2:G').insertCheckboxes();
  var stm = DS_ensureTab_(DS_TABS.statements, DS_STATEMENTS_HEADER, [1]);
  stm.getRange('E2:E').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(DS_STATUSES, true).build());
  DS_ensureTab_(DS_TABS.imports, ['Store', 'Month', 'Amount', 'Imported at'], [2]);
  DS_ensureTab_(DS_TABS.raw, DS_RAW_HEADER, [1, 2, 4, 6]);
  DS_ensureTab_(DS_TABS.log, ['Time', 'What', 'Details']);
  var q = DS_ensureTab_(DS_TABS.queue, ['Date waiting to sync'], [1]);
  q.hideSheet();

  // Remove the empty default tab of a new spreadsheet
  var blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
}

function DS_settings_() {
  var out = {};
  var byLabel = {};
  DS_rows_(DS_TABS.settings, 2).forEach(function (r) { byLabel[String(r[0])] = r[1]; });
  DS_SETTINGS.forEach(function (s) {
    var v = byLabel.hasOwnProperty(s[0]) ? byLabel[s[0]] : s[2];
    out[s[1]] = s[1] === 'startMonth' ? DS_cellText_(v, 7) : v;
  });
  if (out.currency === '' || out.currency == null) out.currency = '€';
  if (out.steamCut === '' || out.steamCut == null) out.steamCut = 30;
  if (out.rate === '' || out.rate == null) out.rate = 1;
  return out;
}

function DS_log_(what, details) {
  var sh = DS_sheet_(DS_TABS.log) || DS_ensureTab_(DS_TABS.log, ['Time', 'What', 'Details']);
  sh.appendRow([new Date(), what, details || '']);
}

/* Raw sales */
function DS_rawRows_() {
  return DS_rows_(DS_TABS.raw, DS_RAW_HEADER.length).map(function (r) {
    r[0] = DS_cellText_(r[0], 10); r[1] = DS_cellText_(r[1], 7); return r;
  });
}

/* Sync queue (dates waiting to download) */
function DS_queue_() { return DS_rows_(DS_TABS.queue, 1).map(function (r) { return String(r[0]); }).filter(Boolean); }
function DS_setQueue_(dates) { DS_writeRows_(DS_TABS.queue, dates.map(function (d) { return [d]; }), 1); }
