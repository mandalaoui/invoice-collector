/**
 * Several office mailboxes, one pack.
 * Each listed mailbox connects once (web app, runs as that person) and gets
 * its own monthly trigger, which collects only that mailbox into the shared
 * sheet and folder. owner_email's run publishes one summary, one merged PDF,
 * and one draft once every listed mailbox has collected the month.
 * With an empty `mailboxes` setting nothing here changes a run.
 */

var COLLECTED_STATE_PROPERTY = 'COLLECTED_MAILBOXES';
var CONNECTED_STATE_PROPERTY = 'CONNECTED_MAILBOXES';
var PUBLISH_WAIT_PROPERTY = 'PUBLISH_WAIT';
var PUBLISH_RETRY_HANDLER = 'publishMonthlyJob';
var PUBLISH_RETRY_MS = 60 * 60 * 1000;
var PUBLISH_MAX_WAITS = 24;
var COLLECTED_KEEP_MONTHS = 6;

function normalizeMailbox(email) {
  return String(email || '').trim().toLowerCase();
}

/** Listed mailboxes, lower case, once each, in Settings order. */
function mailboxList(config) {
  var lines = (config && config.mailboxes) || [];
  // One per line, or several on a line split by commas, semicolons or spaces.
  var list = [];
  for (var n = 0; n < lines.length; n++) list = list.concat(String(lines[n] || '').split(/[,;\s]+/));
  var out = [];
  var seen = {};
  for (var i = 0; i < list.length; i++) {
    var email = normalizeMailbox(list[i]);
    if (email.indexOf('@') < 1 || seen[email]) continue;
    seen[email] = true;
    out.push(email);
  }
  return out;
}

function isMultiMailbox(config) {
  return mailboxList(config).length > 0;
}

/**
 * One mailbox (empty list): the runner collects and publishes, as before.
 * Several: a listed mailbox collects; owner_email publishes.
 * @return {{multi: boolean, collects: boolean, publishes: boolean}}
 */
function mailboxRole(me, config) {
  var list = mailboxList(config);
  if (!list.length) return { multi: false, collects: true, publishes: true };
  var email = normalizeMailbox(me);
  return {
    multi: true,
    collects: list.indexOf(email) >= 0,
    publishes: email !== '' && email === normalizeMailbox(config.owner_email)
  };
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

/** Listed mailboxes that have not collected `month`. */
function missingMailboxes(list, state, month) {
  var done = (state && state[month]) || {};
  var out = [];
  for (var i = 0; i < (list || []).length; i++) {
    if (!done[normalizeMailbox(list[i])]) out.push(normalizeMailbox(list[i]));
  }
  return out;
}

/** Messages scanned in `month` across every mailbox that collected it. */
function scannedForMonth(state, month) {
  var done = (state && state[month]) || {};
  var total = 0;
  var keys = Object.keys(done);
  for (var i = 0; i < keys.length; i++) total += Number(done[keys[i]] && done[keys[i]].scanned) || 0;
  return total;
}

/**
 * The publisher waits an hour at a time for missing mailboxes.
 * @param {number} attempts waits already spent on this month
 * @return {{action: string, attempts: number}} wait, or give_up after max
 */
function publishWaitStep(attempts, max) {
  var used = Number(attempts) || 0;
  var limit = Number(max) || PUBLISH_MAX_WAITS;
  if (used >= limit) return { action: 'give_up', attempts: used };
  return { action: 'wait', attempts: used + 1 };
}

/** One line per listed mailbox for the owner. */
function mailboxStatusLines(list, connected, collected, month) {
  var lines = [];
  var done = (collected && collected[month]) || {};
  var linked = connected || {};
  for (var i = 0; i < (list || []).length; i++) {
    var email = normalizeMailbox(list[i]);
    var link = linked[email] ? 'connected ' + String(linked[email]).slice(0, 10) : 'NOT connected';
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
 * The page a person opens once to connect their mailbox. The buttons call
 * connectMyMailbox / disconnectMyMailbox, which run as that person.
 * @param {{email: string, listed: boolean, connected: boolean, noAccess?: boolean}} info
 * @return {string}
 */
function connectPageHtml(info) {
  var source = info || {};
  var email = escapeHtml_(source.email || 'unknown');
  var state = source.connected ? 'מחוברת' : 'לא מחוברת';
  var body;
  if (source.noAccess) {
    body = '<p>לתיבה <b dir="ltr">' + email + '</b> אין גישה לגיליון Invoice Collector. בקשו מהבעלים לשתף איתכם את הגיליון ואת התיקייה Invoices כעורכים, ואז פתחו את הקישור שוב.</p>';
  } else if (!source.listed) {
    body = '<p>התיבה <b dir="ltr">' + email + '</b> לא מופיעה ברשימת <code>mailboxes</code> בגיליון. בקשו מהבעלים להוסיף אותה ואז פתחו את הקישור שוב.</p>';
  } else {
    body =
      '<p>התיבה <b dir="ltr">' + email + '</b>: <span id="state">' + state + '</span>.</p>' +
      '<p>חיבור יוצר טריגר חודשי שרץ בשמך ב-2 לחודש, קורא רק את התיבה הזו, ושומר את החשבוניות לגיליון ולתיקייה המשותפים. שום מייל לא נשלח.</p>' +
      '<p><button id="connect">חבר את התיבה שלי</button> <button id="disconnect">נתק</button></p>' +
      '<p id="msg"></p>';
  }
  return (
    '<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>Invoice Collector</title>' +
    '<style>body{font:16px/1.6 Arial,sans-serif;max-width:640px;margin:40px auto;padding:0 16px}' +
    'button{font:inherit;padding:8px 16px;margin-inline-end:8px;cursor:pointer}#msg{white-space:pre-wrap}</style></head><body>' +
    '<h1>Invoice Collector: חיבור תיבה</h1>' + body +
    (source.listed ? connectScript_() : '') +
    '</body></html>'
  );
}

function connectScript_() {
  return (
    '<script>' +
    'function show(t){document.getElementById("msg").textContent=t;}' +
    'function run(name){show("רגע...");google.script.run.withSuccessHandler(function(r){' +
    'document.getElementById("state").textContent=r.connected?"מחוברת":"לא מחוברת";show(r.message);})' +
    '.withFailureHandler(function(e){show("שגיאה: "+(e&&e.message?e.message:e));})[name]();}' +
    'var c=document.getElementById("connect");if(c){c.onclick=function(){run("connectMyMailbox");};' +
    'document.getElementById("disconnect").onclick=function(){run("disconnectMyMailbox");};}' +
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

function readPublishWait_(month) {
  var wait = readJsonProperty_(PropertiesService.getUserProperties(), PUBLISH_WAIT_PROPERTY);
  return wait.month === month ? Number(wait.attempts) || 0 : 0;
}

function writePublishWait_(month, attempts) {
  var props = PropertiesService.getUserProperties();
  if (month) props.setProperty(PUBLISH_WAIT_PROPERTY, JSON.stringify({ month: month, attempts: attempts }));
  else props.deleteProperty(PUBLISH_WAIT_PROPERTY);
}

function removePublishRetryTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() !== PUBLISH_RETRY_HANDLER) continue;
    ScriptApp.deleteTrigger(triggers[i]);
    removed++;
  }
  return removed;
}

function schedulePublishRetry_() {
  removePublishRetryTriggers_();
  ScriptApp.newTrigger(PUBLISH_RETRY_HANDLER).timeBased().after(PUBLISH_RETRY_MS).create();
}

/** Web app entry. Deploy as: execute as the user accessing, anyone in the domain. */
function doGet() {
  var email = currentMailbox_();
  var listed = false;
  var noAccess = false;
  try {
    listed = mailboxList(getConfig()).indexOf(email) >= 0;
  } catch (ignore) {
    noAccess = true;
  }
  var connected = listMonthlyTriggers().length > 0;
  return HtmlService.createHtmlOutput(
    connectPageHtml({ email: email, listed: listed, connected: connected, noAccess: noAccess })
  )
    .setTitle('Invoice Collector');
}

/** Runs as the person who clicked. Checks access, makes the labels, turns on their trigger. */
function connectMyMailbox() {
  var email = currentMailbox_();
  var config;
  try {
    config = getConfig();
  } catch (error) {
    throw new Error('אין לך גישה לגיליון Invoice Collector. בקשו מהבעלים לשתף אותו איתך כעורך/ת.');
  }
  if (mailboxList(config).indexOf(email) < 0) {
    throw new Error(email + ' לא מופיעה ברשימת mailboxes בגיליון. בקשו מהבעלים להוסיף אותה.');
  }
  if (!config.invoices_folder_id) throw new Error('invoices_folder_id ריק. הבעלים צריך להריץ Install קודם.');
  try {
    DriveApp.getFolderById(config.invoices_folder_id).getName();
  } catch (error) {
    throw new Error('אין לך גישה לתיקיית Invoices. בקשו מהבעלים לשתף אותה איתך כעורך/ת.');
  }
  gmailLabel_(config.processed_label || 'invoices/processed');
  gmailLabel_(config.review_label || 'invoices/review');
  var spec = installMonthlyTrigger();
  writeConnected_(email, true);
  return {
    connected: true,
    message: 'מחוברת. האיסוף ירוץ ב-' + spec.day + ' לכל חודש בשעה ' + spec.hour + ':00. אפשר לסגור את הדף.'
  };
}

function disconnectMyMailbox() {
  var email = currentMailbox_();
  removeMonthlyTrigger();
  removeContinueTriggers_();
  writeConnected_(email, false);
  return { connected: false, message: 'נותקה. הטריגר החודשי של התיבה הזו הוסר.' };
}

/** Owner menu: who is connected, who collected this month, and the connect link. */
function showMailboxStatus() {
  var config = getConfig();
  var list = mailboxList(config);
  var month = resolveCollectMonth(config.month, todayYmd_());
  var url = '';
  try {
    url = ScriptApp.getService().getUrl() || '';
  } catch (ignore) {
    url = '';
  }
  var lines = list.length
    ? mailboxStatusLines(list, readConnectedState_(), readCollectedState_(), month)
    : ['mailboxes is empty: only the mailbox that installed the script is collected.'];
  lines.push('');
  lines.push('Connect link: ' + (url || 'not deployed yet (Deploy → New deployment → Web app)'));
  SpreadsheetApp.getUi().alert('Mailbox status', lines.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
  return lines;
}

/** Trigger handler: the owner's hourly check while mailboxes are missing. */
function publishMonthlyJob() {
  removePublishRetryTriggers_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    schedulePublishRetry_();
    return { busy: true };
  }
  try {
    var config = getConfig();
    var month = resolveCollectMonth(config.month, todayYmd_());
    var entry = newRunLogEntry_(config, currentMailbox_());
    var logRow = beginRunLog_(entry);
    try {
      return publishStep_(config, month, entry, logRow, null);
    } catch (error) {
      failRunLog_(logRow, entry, error);
      sendOwnerError_(error, month, config.owner_email);
      throw error;
    }
  } finally {
    lock.releaseLock();
  }
}

if (typeof module !== 'undefined') {
  module.exports = {
    normalizeMailbox: normalizeMailbox,
    mailboxList: mailboxList,
    isMultiMailbox: isMultiMailbox,
    mailboxRole: mailboxRole,
    markCollected: markCollected,
    missingMailboxes: missingMailboxes,
    scannedForMonth: scannedForMonth,
    publishWaitStep: publishWaitStep,
    mailboxStatusLines: mailboxStatusLines,
    connectPageHtml: connectPageHtml,
    PUBLISH_MAX_WAITS: PUBLISH_MAX_WAITS
  };
}
