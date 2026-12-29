/**
 * Each person runs for themselves.
 * Whoever runs the collector (menu, monthly trigger, or the run page) has
 * their own mailbox read and gets the draft in their own Gmail. Rows carry
 * the mailbox they came from, so each pack holds only that person's rows,
 * plus the rows of extra mailboxes Settings `extra_mailboxes` adds for them.
 * An extra mailbox is read only by its owner's own runs: connecting is the
 * owner's permission.
 */

var COLLECTED_STATE_PROPERTY = 'COLLECTED_MAILBOXES';
var CONNECTED_STATE_PROPERTY = 'CONNECTED_MAILBOXES';
var LAST_RUN_PROPERTY = 'LAST_RUN';
/** A partial or busy run that has not moved for this long is stalled: its next batch did not run. */
var STALL_AFTER_MS = 15 * 60 * 1000;
var COLLECTED_KEEP_MONTHS = 6;

function normalizeMailbox(email) {
  return String(email || '').trim().toLowerCase();
}

function addressesIn_(text) {
  var parts = String(text || '').split(/[,;\s]+/);
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var email = normalizeMailbox(parts[i]);
    if (email.indexOf('@') > 0 && out.indexOf(email) < 0) out.push(email);
  }
  return out;
}

/**
 * Settings extra_mailboxes, one line per person:
 *   office@x.example: elad@x.example, bar@x.example
 * @param {string[]} lines
 * @return {Object} {person: [extra mailboxes]}
 */
function parseExtraMailboxes(lines) {
  var out = {};
  var list = lines || [];
  for (var i = 0; i < list.length; i++) {
    var line = String(list[i] || '');
    var colon = line.indexOf(':');
    if (colon < 0) continue;
    var person = addressesIn_(line.slice(0, colon))[0];
    if (!person) continue;
    var extras = addressesIn_(line.slice(colon + 1));
    var have = out[person] || [];
    for (var e = 0; e < extras.length; e++) {
      if (extras[e] !== person && have.indexOf(extras[e]) < 0) have.push(extras[e]);
    }
    out[person] = have;
  }
  return out;
}

/**
 * Reads the `?set_extra=` value: addresses separated by commas, or `none`.
 * Only mailboxes of the runner's own domain, never the runner, at most 10.
 * @return {{ok: boolean, list: string[], error: string}}
 */
function parseExtraRequest(value, me) {
  var own = normalizeMailbox(me);
  var domain = own.slice(own.indexOf('@') + 1);
  var text = String(value || '').trim();
  if (!text) return { ok: false, list: [], error: 'set_extra is empty. Give addresses separated by commas, or none.' };
  if (text.toLowerCase() === 'none') return { ok: true, list: [], error: '' };
  var parts = text.split(/[,;\s]+/);
  var list = [];
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    var email = normalizeMailbox(parts[i]);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, list: [], error: 'not an email address: ' + parts[i] };
    if (email.slice(email.indexOf('@') + 1) !== domain) return { ok: false, list: [], error: 'only @' + domain + ' mailboxes: ' + email };
    if (email !== own && list.indexOf(email) < 0) list.push(email);
  }
  if (list.length > 10) return { ok: false, list: [], error: 'at most 10 extra mailboxes' };
  return { ok: true, list: list, error: '' };
}

/**
 * The extra_mailboxes cell after `me` sets their own line. Other people's
 * lines stay exactly as they were. An empty list removes `me`'s line.
 * @return {string}
 */
function withExtraMailboxes(cell, me, extras) {
  var own = normalizeMailbox(me);
  var lines = String(cell || '').split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var colon = line.indexOf(':');
    var person = colon < 0 ? '' : addressesIn_(line.slice(0, colon))[0];
    if (person === own) continue;
    if (String(line).trim()) out.push(line);
  }
  if (extras && extras.length) out.push(own + ': ' + extras.join(', '));
  return out.join('\n');
}

/** EXTRA= and NOT_CONNECTED= lines for the skill. */
function extraLines(extras, connected) {
  var list = extras || [];
  var state = connected || {};
  var off = [];
  for (var i = 0; i < list.length; i++) if (!state[list[i]]) off.push(list[i]);
  var lines = ['EXTRA=' + (list.length ? list.join(',') : 'none')];
  if (off.length) lines.push('NOT_CONNECTED=' + off.join(','));
  return lines;
}

/** The mailboxes in `me`'s pack: their own first, then their extras. */
function packMailboxes(me, config) {
  var own = normalizeMailbox(me);
  var extras = parseExtraMailboxes((config && config.extra_mailboxes) || [])[own] || [];
  return [own].concat(extras);
}

/**
 * Rows of these mailboxes. Rows without a mailbox were saved before rows
 * carried one; they belong to whoever runs.
 */
function rowsForPack(rows, mailboxes) {
  var keep = mailboxes || [];
  var out = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var owner = normalizeMailbox(rows[i] && rows[i].mailbox);
    if (!owner || keep.indexOf(owner) >= 0) out.push(rows[i]);
  }
  return out;
}

/** YYYY-MM_name_merged.pdf, so two people's packs never share a file. */
function mergedPdfNameFor(month, mailbox) {
  var name = normalizeMailbox(mailbox).split('@')[0].replace(/[^a-z0-9._-]/g, '');
  return name ? month + '_' + name + '_merged.pdf' : mergedPdfName(month);
}

/**
 * Records that `email` finished `month`. Keeps the newest months only.
 * @param {Object} state {month: {email: {at: string, scanned: number}}}
 * @return {Object} a new state
 */
function markCollected(state, month, email, at, scanned) {
  var next = {};
  var source = state || {};
  var months = Object.keys(source);
  var i;
  for (i = 0; i < months.length; i++) next[months[i]] = source[months[i]];
  var entry = {};
  var current = next[month] || {};
  var keys = Object.keys(current);
  for (i = 0; i < keys.length; i++) entry[keys[i]] = current[keys[i]];
  entry[normalizeMailbox(email)] = { at: String(at || ''), scanned: Number(scanned) || 0 };
  next[month] = entry;
  var kept = Object.keys(next).sort().reverse().slice(0, COLLECTED_KEEP_MONTHS);
  var out = {};
  for (i = 0; i < kept.length; i++) out[kept[i]] = next[kept[i]];
  return out;
}

/** Mailboxes in `list` that have not collected `month`. */
function missingMailboxes(list, state, month) {
  var done = (state && state[month]) || {};
  var out = [];
  for (var i = 0; i < (list || []).length; i++) {
    if (!done[normalizeMailbox(list[i])]) out.push(normalizeMailbox(list[i]));
  }
  return out;
}

/**
 * The last run as the status shows it. A `partial` or `busy` run whose next
 * batch should have started long ago (no write for STALL_AFTER_MS) shows as
 * `stalled`, with LAST_STATUS and IDLE_MINUTES: opening `?run=` again for the
 * same month continues it.
 * @param {Object|null} run LAST_RUN, with `at` as an ISO time
 * @param {number} nowMs
 * @return {Object|null}
 */
function lastRunView(run, nowMs) {
  if (!run) return run;
  var status = String(run.status || '');
  if (status !== 'partial' && status !== 'busy') return run;
  var at = Date.parse(run.at || '');
  if (!isFinite(at) || !(nowMs - at >= STALL_AFTER_MS)) return run;
  var view = {};
  var keys = Object.keys(run);
  for (var i = 0; i < keys.length; i++) view[keys[i]] = run[keys[i]];
  view.status = 'stalled';
  view.lastStatus = status;
  view.idleMinutes = Math.floor((nowMs - at) / 60000);
  return view;
}

/**
 * The result block the run page shows and the skill reads: KEY=value lines.
 * @param {Object} run {status, month, mailbox, documents, review, draftUrl, pdfUrl, missing, remaining, error, at}
 * @return {string[]}
 */
function runResultLines(run) {
  var source = run || {};
  var lines = ['STATUS=' + (source.status || 'none')];
  var keys = [
    ['MONTH', source.month],
    ['MAILBOX', source.mailbox],
    ['DOCUMENTS', source.documents],
    ['REVIEW', source.review],
    ['REMAINING', source.remaining],
    ['LAST_STATUS', source.lastStatus],
    ['IDLE_MINUTES', source.idleMinutes],
    ['NOTE', source.note],
    ['DRAFT_URL', source.draftUrl],
    ['PDF_URL', source.pdfUrl],
    ['MISSING', (source.missing || []).join(', ')],
    ['ERROR', source.error],
    ['STEP', source.step],
    ['FIX', source.fix],
    ['AT', source.at]
  ];
  for (var i = 0; i < keys.length; i++) {
    var value = keys[i][1];
    if (value === undefined || value === null || value === '') continue;
    lines.push(keys[i][0] + '=' + String(value).replace(/\s+/g, ' '));
  }
  return lines;
}

/**
 * What a web app request asks for. The page runs inside a Google iframe that
 * a browser tool cannot read, so the skill uses the plain-text forms:
 *   ?run=YYYY-MM   run that month now and answer with the result lines
 *   ?view=status   answer with the last run's result lines
 *   ?view=diagnose read only: diagnoseMyRun() lines, ending in PASS or FAIL
 *   ?view=review[&month=YYYY-MM]   read only: the REVIEW files of the runner's
 *                  pack (last run's month by default), one ITEM= line each
 *   ?view=missing[&month=YYYY-MM]  read only: the runner's own files with no
 *                  vendor, date or total, one ITEM= line each, no values
 *   ?set_extra=a@x,b@x   set the runner's own extra mailboxes (none clears)
 * @return {{kind: string, month: string, value?: string}} kind is run, status, set_extra, or page
 */
function webRequest(params) {
  var source = params || {};
  if (Object.prototype.hasOwnProperty.call(source, 'set_extra')) {
    return { kind: 'set_extra', month: '', value: String(source.set_extra || '') };
  }
  var run = String(source.run || '').trim();
  if (run) {
    if (!/^\d{4}-\d{2}$/.test(run)) return { kind: 'bad', month: run };
    return { kind: 'run', month: run };
  }
  var view = String(source.view || '').trim();
  if (view === 'status') return { kind: 'status', month: '' };
  if (view === 'diagnose') return { kind: 'diagnose', month: '' };
  if (view === 'review' || view === 'review_page' || view === 'missing') {
    var asked = String(source.month || '').trim();
    return { kind: view, month: /^\d{4}-\d{2}$/.test(asked) ? asked : '' };
  }
  var month = String(source.month || '').trim();
  return { kind: 'page', month: /^\d{4}-\d{2}$/.test(month) ? month : '' };
}

/** One line per connected or collected mailbox, for the menu. */
function mailboxStatusLines(connected, collected, month) {
  var linked = connected || {};
  var done = (collected && collected[month]) || {};
  var all = Object.keys(linked);
  var names = Object.keys(done);
  for (var n = 0; n < names.length; n++) if (all.indexOf(names[n]) < 0) all.push(names[n]);
  all.sort();
  var lines = [];
  for (var i = 0; i < all.length; i++) {
    var email = all[i];
    var link = linked[email] ? 'connected ' + String(linked[email]).slice(0, 10) : 'not connected';
    var got = done[email] ? 'collected ' + String(done[email].at).slice(0, 16).replace('T', ' ') : 'not collected yet';
    lines.push(email + ': ' + link + ', ' + month + ' ' + got);
  }
  return lines;
}

function escapeHtml_(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The run page. Every button runs as the person who opened it.
 * @param {{email: string, month: string, connected: boolean, noAccess?: boolean, extras?: string[], lastRun?: Object}} info
 * @return {string}
 */
function runPageHtml(info) {
  var source = info || {};
  var email = escapeHtml_(source.email || 'unknown');
  var head =
    '<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>Invoice Collector</title>' +
    '<style>body{font:16px/1.6 Arial,sans-serif;max-width:680px;margin:32px auto;padding:0 16px}' +
    'button,input{font:inherit;padding:6px 14px;margin-inline-end:8px}button{cursor:pointer}' +
    'pre{direction:ltr;text-align:left;background:#f4f4f4;padding:10px;white-space:pre-wrap;min-height:1.6em}' +
    'h2{font-size:18px;margin-top:28px}</style></head><body><h1>Invoice Collector</h1>';
  if (source.noAccess) {
    return (
      head +
      '<p id="access">לחשבון <b dir="ltr">' + email + '</b> אין גישה לגיליון Invoice Collector. בקשו מהבעלים לשתף איתכם את הגיליון ואת התיקייה Invoices כעורכים, ואז פתחו את הקישור שוב.</p>' +
      '</body></html>'
    );
  }
  var extras = source.extras && source.extras.length
    ? '<p>החבילה כוללת גם: <span dir="ltr">' + escapeHtml_(source.extras.join(', ')) + '</span> (רק מה שבעלי התיבות כבר אספו).</p>'
    : '';
  return (
    head +
    '<p>החשבון: <b dir="ltr" id="email">' + email + '</b>. הסריקה קוראת רק את התיבה הזו, והטיוטה נשמרת בה. שום מייל לא נשלח.</p>' +
    extras +
    '<h2>הרצה</h2>' +
    '<p>חודש: <input id="month" dir="ltr" size="8" value="' + escapeHtml_(source.month || '') + '"> ' +
    '<button id="run">הרץ עכשיו</button> <button id="refresh">רענן סטטוס</button></p>' +
    '<pre id="result">' + escapeHtml_(runResultLines(source.lastRun).join('\n')) + '</pre>' +
    '<h2>הרצה חודשית אוטומטית</h2>' +
    '<p>מצב: <span id="state">' + (source.connected ? 'מחוברת' : 'לא מחוברת') + '</span>. ' +
    'כשמחוברת, ב-2 לכל חודש בשעה 08:00 ההרצה רצה בשמך על החודש הקודם.</p>' +
    '<p><button id="connect">חבר הרצה חודשית</button> <button id="disconnect">נתק</button></p>' +
    '<p id="msg"></p>' +
    runPageScript_() +
    '</body></html>'
  );
}

function runPageScript_() {
  return (
    '<script>' +
    'function $(i){return document.getElementById(i);}' +
    'function busy(b){["run","refresh","connect","disconnect"].forEach(function(i){$(i).disabled=b;});}' +
    'function fail(e){busy(false);$("result").textContent="STATUS=error\\nERROR="+(e&&e.message?e.message:e);}' +
    '$("run").onclick=function(){busy(true);$("result").textContent="STATUS=running\\nMONTH="+$("month").value;' +
    'google.script.run.withSuccessHandler(function(r){busy(false);$("result").textContent=r.join("\\n");})' +
    '.withFailureHandler(fail).runMyMonth($("month").value);};' +
    '$("refresh").onclick=function(){busy(true);google.script.run.withSuccessHandler(function(r){busy(false);' +
    '$("result").textContent=r.join("\\n");}).withFailureHandler(fail).myLastRun();};' +
    'function link(name){busy(true);$("msg").textContent="רגע...";google.script.run.withSuccessHandler(function(r){busy(false);' +
    '$("state").textContent=r.connected?"מחוברת":"לא מחוברת";$("msg").textContent=r.message;})' +
    '.withFailureHandler(function(e){busy(false);$("msg").textContent="שגיאה: "+(e&&e.message?e.message:e);})[name]();}' +
    '$("connect").onclick=function(){link("connectMyMailbox");};' +
    '$("disconnect").onclick=function(){link("disconnectMyMailbox");};' +
    '</script>'
  );
}

/* ---------- Apps Script glue (not unit tested) ---------- */

/** The mailbox this run reads: the person the script runs as. */
function currentMailbox_() {
  var email = '';
  try {
    email = Session.getEffectiveUser().getEmail();
  } catch (ignore) {
    email = '';
  }
  return normalizeMailbox(email);
}

function readJsonProperty_(props, key) {
  var raw = props.getProperty(key);
  if (!raw) return {};
  try {
    return JSON.parse(raw) || {};
  } catch (ignore) {
    return {};
  }
}

function readCollectedState_() {
  return readJsonProperty_(PropertiesService.getScriptProperties(), COLLECTED_STATE_PROPERTY);
}

/** Call while holding the script lock. */
function markMailboxCollected_(month, email, scanned) {
  var state = markCollected(readCollectedState_(), month, email, new Date().toISOString(), scanned);
  PropertiesService.getScriptProperties().setProperty(COLLECTED_STATE_PROPERTY, JSON.stringify(state));
  return state;
}

function readConnectedState_() {
  return readJsonProperty_(PropertiesService.getScriptProperties(), CONNECTED_STATE_PROPERTY);
}

function writeConnected_(email, connected) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20 * 1000)) throw new Error('another run is in progress, try again in a minute');
  try {
    var state = readConnectedState_();
    if (connected) state[email] = new Date().toISOString();
    else delete state[email];
    PropertiesService.getScriptProperties().setProperty(CONNECTED_STATE_PROPERTY, JSON.stringify(state));
  } finally {
    lock.releaseLock();
  }
}

/** The last run of this person, kept for the run page. */
function writeLastRun_(run) {
  var value = {};
  var keys = Object.keys(run || {});
  for (var i = 0; i < keys.length; i++) value[keys[i]] = run[keys[i]];
  value.at = new Date().toISOString();
  PropertiesService.getUserProperties().setProperty(LAST_RUN_PROPERTY, JSON.stringify(value));
  return value;
}

function readLastRun_() {
  var run = readJsonProperty_(PropertiesService.getUserProperties(), LAST_RUN_PROPERTY);
  return run.status ? run : null;
}

/** Gmail link that opens the draft. */
function draftUrl_(draftId) {
  try {
    var id = GmailApp.getDraft(draftId).getMessage().getId();
    return 'https://mail.google.com/mail/u/0/#drafts?compose=' + id;
  } catch (ignore) {
    return 'https://mail.google.com/mail/u/0/#drafts';
  }
}

function textOutput_(lines) {
  return ContentService.createTextOutput(lines.join('\n')).setMimeType(ContentService.MimeType.TEXT);
}

/**
 * Web app entry. Deploy as: execute as the user accessing, anyone in the domain.
 * ?month=YYYY-MM fills the page's month; ?run= and ?view=status answer in plain text.
 */
function doGet(e) {
  var email = currentMailbox_();
  var request = webRequest((e && e.parameter) || {});
  rememberWebAppUrl_();
  if (request.kind === 'review_page') return reviewPageOutput_(request.month);
  if (request.kind === 'bad') return textOutput_(['STATUS=error', 'ERROR=month must be YYYY-MM, for example 2026-11']);
  if (request.kind === 'status') {
    var status = myLastRun();
    try {
      status = status.concat(extraLines(packMailboxes(email, getConfig()).slice(1), readConnectedState_()));
    } catch (ignore) {
      // No access to the sheet: the run lines say so.
    }
    return textOutput_(status);
  }
  if (request.kind === 'review' || request.kind === 'missing') {
    try {
      return textOutput_(request.kind === 'missing' ? myMissingItems(request.month) : myReviewItems(request.month));
    } catch (error) {
      return textOutput_(['STATUS=error', 'ERROR=' + String(error && error.message ? error.message : error).replace(/\s+/g, ' ')]);
    }
  }
  if (request.kind === 'diagnose') {
    try {
      var diagnosis = diagnoseMyRun();
      return textOutput_(['DIAGNOSE=' + diagnosis.result].concat(diagnosis.lines));
    } catch (error) {
      return textOutput_(['DIAGNOSE=FAIL', 'ERROR=' + String(error && error.message ? error.message : error).replace(/\s+/g, ' ')]);
    }
  }
  if (request.kind === 'set_extra') {
    try {
      return textOutput_(setMyExtraMailboxes(request.value));
    } catch (error) {
      return textOutput_(['STATUS=error', 'ERROR=' + String(error && error.message ? error.message : error).replace(/\s+/g, ' ')]);
    }
  }
  if (request.kind === 'run') {
    try {
      return textOutput_(runMyMonth(request.month));
    } catch (error) {
      var runError = String(error && error.message ? error.message : error);
      var runHint = errorFixHint(runError);
      return textOutput_(
        runResultLines({ status: 'error', month: request.month, mailbox: email, error: runError, fix: runHint.text + ' (TROUBLESHOOT: ' + runHint.id + ')' })
      );
    }
  }
  var config = null;
  try {
    config = getConfig();
  } catch (ignore) {
    config = null;
  }
  var info = { email: email, noAccess: !config };
  if (config) {
    info.month = request.month || resolveCollectMonth(config.month, todayYmd_());
    info.connected = listMonthlyTriggers().length > 0;
    info.extras = packMailboxes(email, config).slice(1);
    info.lastRun = lastRunView(readLastRun_(), Date.now());
  }
  return HtmlService.createHtmlOutput(runPageHtml(info)).setTitle('Invoice Collector');
}

function checkSharedAccess_() {
  var config;
  try {
    config = getConfig();
  } catch (error) {
    throw new Error('אין לך גישה לגיליון Invoice Collector. בקשו מהבעלים לשתף אותו איתך כעורך/ת.');
  }
  if (!config.invoices_folder_id) throw new Error('invoices_folder_id ריק. הבעלים צריך להריץ Install קודם.');
  try {
    DriveApp.getFolderById(config.invoices_folder_id).getName();
  } catch (error) {
    throw new Error('אין לך גישה לתיקיית Invoices. בקשו מהבעלים לשתף אותה איתך כעורך/ת.');
  }
  return config;
}

/**
 * Run page: starts collecting `month` for this person. The page does not run
 * the batch itself: it schedules it, so every batch runs from a time trigger
 * with the full time limit. Returns the result lines.
 * After a code change, update the existing web app deployment to a new
 * version (same link), so the page serves the new code. The executions page
 * labels every past run with the deployment's current version, so it does
 * not show which code a run used.
 */
function runMyMonth(month) {
  var text = String(month || '').trim();
  if (!/^\d{4}-\d{2}$/.test(text)) throw new Error('month must be YYYY-MM, for example 2026-11');
  try {
    var config = checkSharedAccess_();
    gmailLabel_(config.processed_label || 'invoices/processed');
    gmailLabel_(config.review_label || 'invoices/review');
  } catch (error) {
    // Kept as the last run, so the status does not go on showing an older `partial`.
    return runResultLines(
      writeLastRun_({ status: 'error', month: text, mailbox: currentMailbox_(), error: String(error && error.message ? error.message : error) })
    );
  }
  var switched = switchedMonthNote(readMonthlyProgress_(), text);
  queueMonthProgress_(text);
  scheduleContinueRun_(CONTINUE_DELAY_MS);
  var note = 'the first batch starts within a minute or two';
  if (switched) note = 'WARNING: ' + switched + '. ' + note;
  return runResultLines(writeLastRun_({ status: 'partial', month: text, mailbox: currentMailbox_(), note: note }));
}

/**
 * Sets the visitor's own line in Settings extra_mailboxes. Nobody can change
 * another person's line. The extra mailboxes are still read only by their
 * owners' own runs; this only adds their collected rows to this person's pack.
 * @return {string[]} result lines
 */
function setMyExtraMailboxes(value) {
  var me = currentMailbox_();
  var request = parseExtraRequest(value, me);
  if (!request.ok) throw new Error(request.error);
  checkSharedAccess_();
  var sheet = openCollectorSpreadsheet_().getSheetByName('Settings');
  var values = sheet.getDataRange().getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0] || '').trim() !== 'extra_mailboxes') continue;
    sheet.getRange(i + 1, 2).setValue(withExtraMailboxes(values[i][1], me, request.list));
    SpreadsheetApp.flush();
    var saved = packMailboxes(me, getConfig()).slice(1);
    return ['STATUS=ok', 'MAILBOX=' + me].concat(extraLines(saved, readConnectedState_()));
  }
  throw new Error('Settings is missing extra_mailboxes. The owner runs Invoice Collector → Install.');
}

/** Run page: the last run, to check on a run that continues in batches. */
function myLastRun() {
  return runResultLines(lastRunView(readLastRun_(), Date.now()));
}

/**
 * Read only. The REVIEW files of the runner's pack for a month (the last
 * run's month when none is given): they are not in the merged PDF, and the
 * skill goes through them with the runner.
 * @return {string[]}
 */
function myReviewItems(month) {
  var email = currentMailbox_();
  var wanted = month || String((readLastRun_() || {}).month || '');
  if (!/^\d{4}-\d{2}$/.test(wanted)) return ['STATUS=error', 'ERROR=no month: add &month=YYYY-MM'];
  var rows = rowsForPack(rowsForMonth(readInvoiceRows(), wanted), packMailboxes(email, getConfig()));
  return ['STATUS=ok', 'MONTH=' + wanted, 'MAILBOX=' + email].concat(reviewItemLines(summarizeMonth(rows).review));
}

/** Runs as the person who clicked. Checks access, makes the labels, turns on their monthly run. */
function connectMyMailbox() {
  var email = currentMailbox_();
  var config = checkSharedAccess_();
  gmailLabel_(config.processed_label || 'invoices/processed');
  gmailLabel_(config.review_label || 'invoices/review');
  var spec = installMonthlyTrigger();
  writeConnected_(email, true);
  return {
    connected: true,
    message: 'מחוברת. ההרצה תרוץ בשמך ב-' + spec.day + ' לכל חודש בשעה ' + spec.hour + ':00. אפשר לסגור את הדף.'
  };
}

function disconnectMyMailbox() {
  var email = currentMailbox_();
  removeMonthlyTrigger();
  removeContinueTriggers_();
  writeConnected_(email, false);
  return { connected: false, message: 'נותקה. ההרצה החודשית שלך הוסרה.' };
}

/** Menu: who is connected, who collected the month, and the run page link. */
function showMailboxStatus() {
  var config = getConfig();
  var month = resolveCollectMonth(config.month, todayYmd_());
  var url = '';
  try {
    url = ScriptApp.getService().getUrl() || '';
  } catch (ignore) {
    url = '';
  }
  var lines = mailboxStatusLines(readConnectedState_(), readCollectedState_(), month);
  if (!lines.length) lines.push('No mailbox is connected and none collected ' + month + ' yet.');
  lines.push('');
  lines.push('Run page: ' + (url || 'not deployed yet (Deploy → New deployment → Web app)'));
  SpreadsheetApp.getUi().alert('Mailbox status', lines.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
  return lines;
}

if (typeof module !== 'undefined') {
  module.exports = {
    normalizeMailbox: normalizeMailbox,
    parseExtraMailboxes: parseExtraMailboxes,
    packMailboxes: packMailboxes,
    rowsForPack: rowsForPack,
    mergedPdfNameFor: mergedPdfNameFor,
    markCollected: markCollected,
    missingMailboxes: missingMailboxes,
    runResultLines: runResultLines,
    lastRunView: lastRunView,
    STALL_AFTER_MS: STALL_AFTER_MS,
    webRequest: webRequest,
    parseExtraRequest: parseExtraRequest,
    withExtraMailboxes: withExtraMailboxes,
    extraLines: extraLines,
    mailboxStatusLines: mailboxStatusLines,
    runPageHtml: runPageHtml
  };
}
