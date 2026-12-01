/*
 * Dioba Sync: Steam financial data.
 * The key lives in this sheet's private script storage (Document Properties), never in a cell,
 * and is only ever sent to partner.steam-api.com.
 */

var DS_KEY_PROP = 'DIOBA_STEAM_KEY';
var DS_HWM_PROP = 'DIOBA_STEAM_HIGHWATERMARK';
var DS_NEXT_HWM_PROP = 'DIOBA_STEAM_NEXT_HIGHWATERMARK';
var DS_TIME_BUDGET_MS = 4.5 * 60 * 1000;   // Google stops a script at 6 minutes

function DS_props_() { return PropertiesService.getDocumentProperties(); }
function DS_hasKey_() { return !!DS_props_().getProperty(DS_KEY_PROP); }

/** Asks for the Financial Web API key and stores it privately */
function DS_connectSteam() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Connect Steam',
    'Paste the Financial Web API key from your Financial API Group in Steamworks (Users & Permissions > Manage Groups).\n\n' +
    'It is stored in this sheet\'s private script storage, never in a cell, and only sent to Steam.',
    ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = r.getResponseText().trim();
  if (!/^[A-Za-z0-9]{16,64}$/.test(key)) { ui.alert('That doesn\'t look like a Steam Web API key. Nothing was saved.'); return; }
  try {
    DS_getChangedDates(DS_fetchJson_, key, '0');   // checks the key works before saving it
  } catch (e) {
    ui.alert('Steam did not accept the key: ' + e.message + '\n\nNothing was saved.');
    return;
  }
  var p = DS_props_();
  p.setProperty(DS_KEY_PROP, key);
  p.deleteProperty(DS_HWM_PROP); p.deleteProperty(DS_NEXT_HWM_PROP);
  DS_setQueue_([]);
  DS_log_('Steam connected', 'Key saved in private script storage');
  ui.alert('Steam is connected. Choose Dioba > Sync Steam now to download your sales.');
}

function DS_disconnectSteam() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Disconnect Steam?', 'This deletes the saved key from this sheet. Your sales data stays.', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  var p = DS_props_();
  p.deleteProperty(DS_KEY_PROP); p.deleteProperty(DS_HWM_PROP); p.deleteProperty(DS_NEXT_HWM_PROP);
  DS_setQueue_([]);
  DS_removeTriggers_();
  DS_log_('Steam disconnected', 'Key deleted, daily sync off');
  ui.alert('Steam is disconnected and daily sync is off.');
}

/** GET a Steam URL and parse the JSON. Error messages never include the key. */
function DS_fetchJson_(url) {
  var res, tries = 0;
  while (true) {
    res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { Accept: 'application/json' } });
    var code = res.getResponseCode();
    if (code === 200) return JSON.parse(res.getContentText());
    if ((code === 429 || code >= 500) && tries++ < 3) { Utilities.sleep(2000 * tries); continue; }
    if (code === 401 || code === 403) throw new Error('Steam refused the key (HTTP ' + code + '). Check it is the Financial API Group key.');
    throw new Error('Steam answered HTTP ' + code + '.');
  }
}

/**
 * One sync run. Downloads every date Steam reports as new or changed, replacing those dates' rows.
 * If time runs out, the remaining dates wait in the queue and a follow-up run is scheduled.
 */
function DS_syncSteam_(interactive) {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(5000)) { if (interactive) SpreadsheetApp.getUi().alert('A sync is already running.'); return; }
  try {
    var p = DS_props_(), key = p.getProperty(DS_KEY_PROP);
    if (!key) { if (interactive) SpreadsheetApp.getUi().alert('Connect Steam first (Dioba > Connect Steam).'); return; }
    var started = Date.now();
    var queue = DS_queue_();
    if (!queue.length) {
      var changed = DS_getChangedDates(DS_fetchJson_, key, p.getProperty(DS_HWM_PROP) || '0');
      if (!changed.dates.length) {
        p.setProperty(DS_HWM_PROP, changed.highwatermark);
        DS_log_('Steam sync', 'No new sales data');
        DS_recalculate_();
        if (interactive) SpreadsheetApp.getUi().alert('Steam has no new sales data. Everything is up to date.');
        return;
      }
      queue = changed.dates;
      p.setProperty(DS_NEXT_HWM_PROP, changed.highwatermark);
      DS_setQueue_(queue);
    }

    var raw = DS_rawRows_(), done = [], rowsAdded = 0;
    var left = DS_drainQueue(queue, function (date) {
      var day = DS_getSalesForDate(DS_fetchJson_, key, date);
      var rows = DS_saleRows(day);
      raw = DS_replaceDates(raw, rows, [date]);
      done.push(date); rowsAdded += rows.length;
    }, function () { return Date.now() - started < DS_TIME_BUDGET_MS; });

    DS_writeRows_(DS_TABS.raw, raw, DS_RAW_HEADER.length);
    DS_setQueue_(left);
    if (!left.length) {
      p.setProperty(DS_HWM_PROP, p.getProperty(DS_NEXT_HWM_PROP) || '0');
      p.deleteProperty(DS_NEXT_HWM_PROP);
    } else {
      ScriptApp.newTrigger('DS_continueSync').timeBased().after(60 * 1000).create();
    }
    DS_log_('Steam sync', done.length + ' date(s) downloaded, ' + rowsAdded + ' sales rows' + (left.length ? ', ' + left.length + ' date(s) continue in a minute' : ''));
    DS_recalculate_();
    if (interactive) {
      SpreadsheetApp.getUi().alert(left.length
        ? 'Downloaded ' + done.length + ' days of sales. ' + left.length + ' more days continue automatically in a minute.'
        : 'Steam sales are up to date (' + done.length + ' days downloaded).');
    }
  } catch (e) {
    DS_log_('Steam sync failed', e.message);
    if (interactive) SpreadsheetApp.getUi().alert('The sync stopped: ' + e.message);
    else throw e;
  } finally {
    lock.releaseLock();
  }
}

function DS_syncNow() { DS_syncSteam_(true); }

/** Follow-up run scheduled when a sync ran out of time */
function DS_continueSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'DS_continueSync') ScriptApp.deleteTrigger(t); });
  DS_syncSteam_(false);
}

/** Runs every morning: sync, then draft last month's statements on the statement day */
function DS_dailyRun() {
  if (DS_hasKey_()) DS_syncSteam_(false); else DS_recalculate_();
  var s = DS_settings_(), today = new Date();
  if (Number(s.statementDay) === today.getDate()) DS_draftStatementsFor_(DS_previousMonth_(today), false);
}

function DS_removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var h = t.getHandlerFunction();
    if (h === 'DS_dailyRun' || h === 'DS_continueSync') ScriptApp.deleteTrigger(t);
  });
}

function DS_turnOnDailySync() {
  DS_removeTriggers_();
  ScriptApp.newTrigger('DS_dailyRun').timeBased().everyDays(1).atHour(6).create();
  DS_log_('Daily sync on', 'Runs every morning around 06:00');
  SpreadsheetApp.getUi().alert('Daily sync is on. Every morning around 06:00 the sheet downloads new Steam sales, and on your statement day it drafts last month\'s statements for you to review.');
}

function DS_turnOffDailySync() {
  DS_removeTriggers_();
  DS_log_('Daily sync off', '');
  SpreadsheetApp.getUi().alert('Daily sync is off.');
}
