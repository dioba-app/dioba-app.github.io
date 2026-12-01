/*
 * Dioba Sync: monthly revenue, payouts and statements.
 * Nothing is emailed until the studio marks a statement Approved and confirms sending.
 */

/** Rebuilds Revenue and Payouts from Raw sales, Imports and the Team tab. Returns the calculation. */
function DS_recalculate_() {
  var s = DS_settings_();
  var steam = DS_steamByMonth(DS_rawRows_(), DS_appFilter(s.apps));
  var imports = DS_rows_(DS_TABS.imports, 4).map(function (r) { r[1] = DS_cellText_(r[1], 7); return r; });
  var other = DS_otherByMonth(imports);
  var prevRevenue = DS_rows_(DS_TABS.revenue, DS_REVENUE_HEADER.length).map(function (r) { r[0] = DS_cellText_(r[0], 7); return r; });
  var revenue = DS_revenueRows(steam, other, prevRevenue, s);
  DS_writeRows_(DS_TABS.revenue, revenue, DS_REVENUE_HEADER.length);

  var team = DS_teamFromRows(DS_rows_(DS_TABS.team, DS_TEAM_HEADER.length));
  var months = revenue.map(function (r) { return r[0]; });
  var result = DiobaEngine.compute(DS_engineInput(s, team, revenue));
  var prevPayouts = DS_rows_(DS_TABS.payouts, DS_PAYOUTS_HEADER.length).map(function (r) { r[0] = DS_cellText_(r[0], 7); return r; });
  var payouts = DS_payoutRows(result, months, prevPayouts);
  DS_writeRows_(DS_TABS.payouts, payouts, DS_PAYOUTS_HEADER.length);
  return { result: result, months: months, settings: s, team: team };
}

function DS_recalculateNow() {
  var c = DS_recalculate_();
  var msg = c.months.length
    ? 'Revenue and payouts are updated for ' + c.months.length + ' month(s), ' + DS_monthLabel(c.months[0]) + ' to ' + DS_monthLabel(c.months[c.months.length - 1]) + '.'
    : 'No revenue yet. Sync Steam or import a CSV report first.';
  if (c.result.totals.overAllocated) msg += '\n\nWarning: the shares on the Team tab add up to more than 100%.';
  SpreadsheetApp.getUi().alert(msg);
}

function DS_previousMonth_(d) {
  var y = d.getFullYear(), m = d.getMonth();   // 0-based, so this is already last month
  if (m === 0) { y--; m = 12; }
  return y + '-' + (m < 10 ? '0' : '') + m;
}

/** Creates Draft rows for a month. Approved and Sent rows are left alone. */
function DS_draftStatementsFor_(ym, interactive) {
  var c = DS_recalculate_();
  var i = c.months.indexOf(ym);
  if (i < 0) {
    if (interactive) SpreadsheetApp.getUi().alert('There is no revenue for ' + DS_monthLabel(ym) + ' yet, so there is nothing to draft.');
    return 0;
  }
  var rows = DS_rows_(DS_TABS.statements, DS_STATEMENTS_HEADER.length).map(function (r) { r[0] = DS_cellText_(r[0], 7); return r; });
  var locked = {};
  rows.forEach(function (r) { if (r[0] === ym && r[4] !== 'Draft') locked[r[1]] = true; });
  rows = rows.filter(function (r) { return !(r[0] === ym && r[4] === 'Draft'); });
  var made = 0;
  c.result.team.forEach(function (p, j) {
    if (locked[p.name]) return;
    var pay = c.result.months[i].payouts[j];
    rows.push([ym, p.name, p.email, pay.total, 'Draft', '', p.email ? '' : 'Add an email on the Team tab to send this']);
    made++;
  });
  rows.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : String(a[1]).localeCompare(String(b[1])); });
  DS_writeRows_(DS_TABS.statements, rows, DS_STATEMENTS_HEADER.length);
  DS_log_('Statements drafted', DS_monthLabel(ym) + ': ' + made + ' draft(s)');
  if (interactive) {
    SpreadsheetApp.getUi().alert(made + ' statement(s) for ' + DS_monthLabel(ym) + ' are drafted on the Statements tab.\n\n' +
      'Check them (Dioba > Preview selected statement), set Status to Approved, then choose Dioba > Send approved statements.');
  }
  return made;
}

function DS_draftStatements() {
  var ui = SpreadsheetApp.getUi(), def = DS_previousMonth_(new Date());
  var r = ui.prompt('Draft statements', 'Which month? (YYYY-MM)\nLeave empty for ' + DS_monthLabel(def) + '.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var ym = r.getResponseText().trim() || def;
  if (!/^\d{4}-\d{2}$/.test(ym)) { ui.alert('Please type the month as YYYY-MM, for example ' + def + '.'); return; }
  DS_draftStatementsFor_(ym, true);
}

/** Statement data for one Statements row, using the latest calculation */
function DS_statementFor_(c, ym, name) {
  var i = c.months.indexOf(ym);
  var j = c.result.team.map(function (p) { return p.name; }).indexOf(name);
  if (i < 0 || j < 0) return null;
  return DS_statementData(c.result, c.months, i, j, c.settings);
}

function DS_previewStatement() {
  var ui = SpreadsheetApp.getUi(), sh = SpreadsheetApp.getActiveSheet();
  var row = sh.getActiveRange() ? sh.getActiveRange().getRow() : 0;
  if (sh.getName() !== DS_TABS.statements || row < 2) { ui.alert('Click a row on the Statements tab first.'); return; }
  var r = sh.getRange(row, 1, 1, 2).getValues()[0];
  var d = DS_statementFor_(DS_recalculate_(), DS_cellText_(r[0], 7), String(r[1]));
  if (!d) { ui.alert('That person or month is no longer in the calculation.'); return; }
  ui.showModalDialog(HtmlService.createHtmlOutput(DS_statementHtml(d)).setWidth(640).setHeight(560), 'Statement preview');
}

function DS_sendApproved() {
  var ui = SpreadsheetApp.getUi(), sh = DS_sheet_(DS_TABS.statements);
  var rows = DS_rows_(DS_TABS.statements, DS_STATEMENTS_HEADER.length);
  var todo = [];
  rows.forEach(function (r, k) { if (r[4] === 'Approved') todo.push(k); });
  if (!todo.length) { ui.alert('No statements are marked Approved. Set Status to Approved on the Statements tab first.'); return; }
  var noEmail = todo.filter(function (k) { return !String(rows[k][2]).trim(); });
  if (noEmail.length) { ui.alert(noEmail.length + ' approved statement(s) have no email address. Add them on the Team tab and draft again.'); return; }
  var quota = MailApp.getRemainingDailyQuota();
  if (quota < todo.length) { ui.alert('Google allows ' + quota + ' more emails from this account today. Try again tomorrow or approve fewer.'); return; }
  var names = todo.map(function (k) { return rows[k][1] + ' (' + DS_monthLabel(DS_cellText_(rows[k][0], 7)) + ')'; }).join('\n');
  if (ui.alert('Send ' + todo.length + ' statement(s)?', names + '\n\nEach person gets an email with their statement as a PDF.', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;

  var c = DS_recalculate_(), sent = 0;
  todo.forEach(function (k) {
    var r = rows[k], ym = DS_cellText_(r[0], 7);
    var d = DS_statementFor_(c, ym, String(r[1]));
    if (!d) { sh.getRange(k + 2, 7).setValue('Not sent: no longer in the calculation'); return; }
    var html = DS_statementHtml(d);
    var pdf = HtmlService.createHtmlOutput(html).getBlob().getAs('application/pdf')
      .setName('Statement ' + ym + ' ' + d.name.replace(/[^\w\- ]/g, '') + '.pdf');
    var opts = { htmlBody: html, attachments: [pdf], name: String(c.settings.studio || 'Revenue share') };
    if (String(c.settings.replyTo || '').trim()) opts.replyTo = String(c.settings.replyTo).trim();
    MailApp.sendEmail(String(r[2]).trim(), 'Your revenue-share statement for ' + d.monthLabel, 'Your statement for ' + d.monthLabel + ' is attached.', opts);
    sh.getRange(k + 2, 5, 1, 3).setValues([['Sent', new Date(), '']]);
    sent++;
    DS_log_('Statement sent', d.name + ', ' + d.monthLabel + ', ' + DS_money(d.total, d.currency) + ' to ' + r[2]);
  });
  ui.alert(sent + ' statement(s) sent.');
}
