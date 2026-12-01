/*
 * Dioba Sync: the Dioba menu, first-time setup and CSV import.
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Dioba')
    .addItem('Set up this sheet', 'DS_setup')
    .addSeparator()
    .addItem('Connect Steam', 'DS_connectSteam')
    .addItem('Sync Steam now', 'DS_syncNow')
    .addItem('Turn on daily sync', 'DS_turnOnDailySync')
    .addItem('Turn off daily sync', 'DS_turnOffDailySync')
    .addSeparator()
    .addItem('Import a sales report (CSV)', 'DS_openImport')
    .addItem('Recalculate payouts', 'DS_recalculateNow')
    .addSeparator()
    .addItem('Draft statements', 'DS_draftStatements')
    .addItem('Preview selected statement', 'DS_previewStatement')
    .addItem('Send approved statements', 'DS_sendApproved')
    .addSeparator()
    .addItem('Disconnect Steam', 'DS_disconnectSteam')
    .addToUi();
}

function DS_setup() {
  DS_setupTabs();
  DS_log_('Sheet set up', 'Tabs created or repaired');
  SpreadsheetApp.getUi().alert('Dioba Sync is set up.\n\n' +
    '1. Fill in the Settings tab.\n' +
    '2. Add everyone on the revenue share to the Team tab.\n' +
    '3. Choose Dioba > Connect Steam and paste your Financial API key, or import a CSV report.\n' +
    '4. Choose Dioba > Sync Steam now, then Turn on daily sync.');
}

/* ---------- CSV import ---------- */

function DS_openImport() {
  var html = HtmlService.createHtmlOutputFromFile('ImportDialog').setWidth(560).setHeight(520);
  SpreadsheetApp.getUi().showModalDialog(html, 'Import a sales report');
}

/** Called from the dialog: the header and first rows, so the studio can pick columns */
function DS_previewCsv(text) {
  var rows = DS_parseCsv(text);
  if (!rows.length) throw new Error('The file is empty.');
  return { header: rows[0], sample: rows.slice(1, 6), count: rows.length };
}

/** Called from the dialog: adds monthly totals to the Imports tab, replacing this store's months */
function DS_importCsv(text, opts) {
  var store = String(opts.store || '').trim();
  if (!store) throw new Error('Name the store, for example itch.io.');
  var rows = DS_parseCsv(text);
  var t = DS_csvTotals(rows, { dateCol: Number(opts.dateCol), amountCol: Number(opts.amountCol), format: opts.format, header: true });
  var months = Object.keys(t.totals);
  if (!months.length) throw new Error('No dates could be read in that column. Try another date format.');
  var existing = DS_rows_(DS_TABS.imports, 4).map(function (r) { r[1] = DS_cellText_(r[1], 7); return r; });
  var merged = DS_mergeImport(existing, store, t.totals, new Date());
  DS_writeRows_(DS_TABS.imports, merged, 4);
  DS_log_('CSV imported', store + ': ' + months.length + ' month(s)' + (t.skipped ? ', ' + t.skipped + ' row(s) without a readable date skipped' : ''));
  DS_recalculate_();
  return { months: months.length, skipped: t.skipped, total: months.reduce(function (s, m) { return s + t.totals[m]; }, 0) };
}
