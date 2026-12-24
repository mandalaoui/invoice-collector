/**
 * The review page (TASKS.md 9.18): one card per file that was marked for
 * review, with the file itself beside what was read, three buttons that set
 * its status in the sheet, and one pack update at the end.
 *
 * How it runs: doGet (mailboxes.js) serves reviewPageHtml for ?view=review_page.
 * The page's buttons call setReviewDecision and updateMyPack through
 * google.script.run, so they run on Google's servers as the person who opened
 * the page. Only the status of that person's own rows changes; originals in
 * Drive, Gmail and other people's rows are never touched.
 */

var REVIEW_DECISIONS_ = { invoice: 'OK', not_invoice: 'NOT_INVOICE', review: 'REVIEW' };
var REVIEW_PAGE_URL_PROPERTY = 'WEB_APP_URL';

function reviewManualStatus_(status) {
  var text = String(status || '').trim();
  return text === 'REVIEW' || text === 'NEEDS_MANUAL';
}

/** The status a stored auto_status "<version>:<STATUS>" holds, or ''. */
function reviewAutoStatus_(value) {
  var match = String(value || '').trim().match(/^[^:]+:([A-Z_]+)$/);
  return match ? match[1] : '';
}

/** The sheet status for a page button, or throws. */
function reviewDecisionStatus(decision) {
  var status = REVIEW_DECISIONS_[String(decision || '').trim()];
  if (!status) throw new Error('unknown decision: ' + decision);
  return status;
}

/** The page button that matches a row's status ('' when none does). */
function reviewDecisionOf_(status) {
  var text = String(status || '').trim();
  if (reviewManualStatus_(text)) return 'review';
  if (text === 'NOT_INVOICE') return 'not_invoice';
  if (text === 'OK') return 'invoice';
  return '';
}

/**
 * Cards for the page, from the rows of the runner's pack for the month: every
 * row still waiting for review, and every row that was waiting and a person
 * decided (so a decision can be seen and changed). A row of another mailbox
 * is shown without buttons: its owner decides it. Pure.
 * @param {Array<Object>} rows rowsForPack(rowsForMonth(...))
 * @param {string} me the runner
 * @return {Array<Object>}
 */
function reviewPageItems(rows, me) {
  var owner = String(me || '').trim().toLowerCase();
  var items = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i] || {};
    var status = String(row.status || '').trim();
    var auto = reviewAutoStatus_(row.auto_status);
    var waiting = reviewManualStatus_(status);
    var decided = !waiting && reviewManualStatus_(auto) && status !== auto;
    if (!waiting && !decided) continue;
    var box = String(row.mailbox || '').trim().toLowerCase();
    var view = reviewItemView(row);
    var mine = !box || box === owner;
    var message = messageIdFromSource(row.source);
    items.push({
      source: String(row.source || ''),
      vendor: view.vendor,
      date: /^\d{4}-\d{2}-\d{2}$/.test(view.date) ? view.date.split('-').reverse().join('/') : view.date,
      total: view.total,
      reason: view.reason,
      link: view.link,
      fileId: driveIdFromLink(view.link) || '',
      // The mail itself, in the runner's own Gmail: what came when no file was saved.
      // authuser picks the account; /mail/u/<address>/ answers 404 when the @ is encoded.
      mailLink: mine && message && owner ? 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(owner) + '#all/' + encodeURIComponent(message) : '',
      decision: reviewDecisionOf_(status),
      mailbox: box,
      editable: mine
    });
  }
  return items;
}

/**
 * The sheet change for one page button. Only the status moves; notes stay.
 * A row with no auto_status (saved before 9.16) gets one with the status it
 * had, so the next sort sees the decision as a person's and keeps it. Pure.
 * @return {{source: string, status: string, notes: string, auto_status: string}}
 */
function reviewDecisionChange(row, decision, me, version) {
  var doc = row || {};
  var status = reviewDecisionStatus(decision);
  var box = String(doc.mailbox || '').trim().toLowerCase();
  if (box && box !== String(me || '').trim().toLowerCase()) {
    throw new Error('this file belongs to ' + box + ': only they decide it');
  }
  var current = String(doc.status || '').trim();
  var auto = String(doc.auto_status || '').trim();
  if (!reviewManualStatus_(current) && !reviewManualStatus_(reviewAutoStatus_(auto))) {
    throw new Error('this file was not marked for review');
  }
  return {
    source: String(doc.source || ''),
    status: status,
    notes: doc.notes == null ? '' : doc.notes,
    auto_status: auto || String(version) + ':' + (current || 'REVIEW')
  };
}

/** Whether every card the runner can decide is decided. */
function reviewAllDecided(items) {
  var mine = (items || []).filter(function (item) {
    return item.editable;
  });
  for (var i = 0; i < mine.length; i++) if (mine[i].decision === 'review') return false;
  return true;
}

/** Why the pack cannot be made now, or '' when it can. */
function packUpdateBlocked(progress, month) {
  if (progress && progress.month === month) {
    return 'האיסוף של ' + month + ' עוד רץ. החבילה תתעדכן לבד בסופו.';
  }
  return '';
}

function reviewEscape_(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** JSON that is safe inside a <script> element. */
function reviewJson_(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

/**
 * The review page. The cards are drawn by the page's script from `info`, and
 * every button calls back to the server as the person who opened the page.
 * @param {{email: string, month: string, items?: Array<Object>, noAccess?: boolean, error?: string}} info
 * @return {string}
 */
function reviewPageHtml(info) {
  var source = info || {};
  var head =
    '<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">' +
    '<title>בדיקת מסמכים</title><style>' +
    'body{font:16px/1.5 Arial,sans-serif;margin:0;background:#f5f5f5;color:#222}' +
    'header{background:#fff;border-bottom:1px solid #ddd;padding:12px 16px;position:sticky;top:0;z-index:2}' +
    'h1{font-size:20px;margin:0 0 4px}main{max-width:1200px;margin:0 auto;padding:12px}' +
    '.card{background:#fff;border:1px solid #ddd;border-radius:8px;margin:0 0 16px;display:flex;flex-wrap:wrap;overflow:hidden}' +
    '.card.done{border-color:#7cb342}.card.not{border-color:#bbb}' +
    '.preview{flex:1 1 560px;min-height:420px;background:#eee}' +
    '.preview iframe{width:100%;height:640px;border:0;display:block}' +
    '.facts{flex:1 1 280px;padding:16px}.facts dl{margin:0 0 12px}.facts dt{color:#666;font-size:13px}' +
    '.facts dd{margin:0 0 8px;font-weight:bold}.reason{background:#fff8e1;border:1px solid #e0a800;padding:6px 8px;border-radius:4px}' +
    'button{font:inherit;padding:8px 14px;margin:4px 0 4px 8px;border:1px solid #999;border-radius:6px;background:#fff;cursor:pointer}' +
    'button.on{color:#fff}button.invoice.on{background:#43a047;border-color:#43a047}' +
    'button.not_invoice.on{background:#757575;border-color:#757575}button.review.on{background:#e0a800;border-color:#e0a800}' +
    'button:disabled{opacity:.6;cursor:default}.state{font-size:14px;color:#555;min-height:1.5em}' +
    '#pack{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:0 0 16px}' +
    '.open{display:inline-block;margin-top:8px}</style></head><body>';
  var email = reviewEscape_(source.email || '');
  if (source.noAccess) {
    return head + '<main><p>לחשבון <b dir="ltr">' + email + '</b> אין גישה לגיליון Invoice Collector.</p></main></body></html>';
  }
  if (source.error) {
    return head + '<main><p>שגיאה: ' + reviewEscape_(source.error) + '</p></main></body></html>';
  }
  return (
    head +
    '<header><h1>בדיקת מסמכים ל-<span dir="ltr">' + reviewEscape_(source.month || '') + '</span></h1>' +
    '<div>החשבון: <b dir="ltr">' + email + '</b>. <span id="count"></span></div></header>' +
    '<main><div id="pack"></div><div id="cards"></div></main>' +
    '<script>var DATA=' + reviewJson_({ month: source.month || '', items: source.items || [] }) + ';' +
    reviewPageScript_() +
    '</script></body></html>'
  );
}

function reviewPageScript_() {
  return [
    'var LABELS={invoice:"חשבונית",not_invoice:"לא חשבונית",review:"השאר לבדיקה"};',
    'var DONE={invoice:"הוחלט: חשבונית, תיכנס לחבילה",not_invoice:"הוחלט: לא חשבונית, לא תיכנס",review:"מחכה להחלטה"};',
    'var updating=false,updated=false;',
    'function el(tag,attrs,text){var e=document.createElement(tag);for(var k in attrs||{})e.setAttribute(k,attrs[k]);if(text!=null)e.textContent=text;return e;}',
    'function mine(){return DATA.items.filter(function(i){return i.editable;});}',
    'function left(){return mine().filter(function(i){return i.decision==="review";}).length;}',
    'function drawCount(){var n=left();document.getElementById("count").textContent=DATA.items.length?(n?n+" מסמכים מחכים להחלטה.":"כל המסמכים הוחלטו."):"אין מסמכים לבדיקה בחודש הזה.";}',
    'function drawPack(msg,links){var box=document.getElementById("pack");box.innerHTML="";',
    ' var p=el("p",{},msg||(updated?"":"אחרי שמחליטים על כל המסמכים, החבילה מתעדכנת לבד: ה-PDF הממוזג והטיוטה לרואה החשבון."));box.appendChild(p);',
    ' (links||[]).forEach(function(l){if(!l[1])return;var a=el("a",{href:l[1],target:"_blank",rel:"noopener"},l[0]);box.appendChild(a);box.appendChild(document.createTextNode("  "));});',
    ' if(!updating){var b=el("button",{},"עדכן את החבילה עכשיו");b.onclick=updatePack;box.appendChild(el("br"));box.appendChild(b);}}',
    'function card(item){var c=el("div",{"class":"card"});c.id="c_"+item.source;',
    ' var pv=el("div",{"class":"preview"});',
    ' if(item.fileId){pv.appendChild(el("iframe",{src:"https://drive.google.com/file/d/"+encodeURIComponent(item.fileId)+"/preview",loading:"lazy"}));}',
    ' else{var np=el("p",{style:"padding:16px"},item.mailLink?"לא נשמר קובץ מהמייל הזה. אפשר לפתוח את המייל עצמו ולהחליט לפיו: ":"אין תצוגה מקדימה לקובץ הזה.");',
    '  if(item.mailLink)np.appendChild(el("a",{href:item.mailLink,target:"_blank",rel:"noopener"},"פתיחת המייל ב-Gmail"));pv.appendChild(np);}',
    ' c.appendChild(pv);var f=el("div",{"class":"facts"});var dl=el("dl");',
    ' [["ספק",item.vendor],["תאריך",item.date],["סכום",item.total]].forEach(function(p){dl.appendChild(el("dt",{},p[0]));dl.appendChild(el("dd",{},p[1]||"—"));});',
    ' f.appendChild(dl);if(item.reason)f.appendChild(el("p",{"class":"reason"},"למה לבדיקה: "+item.reason));',
    ' if(item.link){f.appendChild(el("a",{href:item.link,target:"_blank",rel:"noopener","class":"open"},"פתיחת הקובץ בלשונית חדשה"));f.appendChild(el("br"));}',
    ' if(item.mailLink){f.appendChild(el("a",{href:item.mailLink,target:"_blank",rel:"noopener","class":"open"},"פתיחת המייל ב-Gmail"));}',
    ' var btns=el("div");btns.style.marginTop="12px";',
    ' if(item.editable){["invoice","not_invoice","review"].forEach(function(d){var b=el("button",{"class":d},LABELS[d]);b.dataset.d=d;b.onclick=function(){decide(item,d,c);};btns.appendChild(b);});}',
    ' else btns.appendChild(el("p",{},"הקובץ של "+item.mailbox+": הוא מחליט עליו."));',
    ' f.appendChild(btns);f.appendChild(el("div",{"class":"state"}));c.appendChild(f);paint(item,c);return c;}',
    'function paint(item,c){c.className="card"+(item.decision==="invoice"?" done":item.decision==="not_invoice"?" not":"");',
    ' Array.prototype.forEach.call(c.querySelectorAll("button"),function(b){b.classList.toggle("on",b.dataset.d===item.decision);});',
    ' c.querySelector(".state").textContent=item.editable?DONE[item.decision]||"":"";}',
    'function decide(item,d,c){if(updating){c.querySelector(".state").textContent="החבילה מתעדכנת עכשיו. אפשר לשנות כשהיא תסתיים.";return;}var before=item.decision;var st=c.querySelector(".state");st.textContent="שומר...";',
    ' Array.prototype.forEach.call(c.querySelectorAll("button"),function(b){b.disabled=true;});',
    ' google.script.run.withSuccessHandler(function(){item.decision=d;done();}).withFailureHandler(function(e){item.decision=before;done();st.textContent="לא נשמר: "+(e&&e.message?e.message:e);})',
    ' .setReviewDecision(DATA.month,item.source,d);',
    ' function done(){Array.prototype.forEach.call(c.querySelectorAll("button"),function(b){b.disabled=false;});paint(item,c);drawCount();',
    '  if(item.decision!==before&&mine().length&&!left())updatePack();}}',
    'function updatePack(){if(updating)return;updating=true;drawPack("מעדכן את החבילה: ה-PDF הממוזג והטיוטה. זה לוקח דקה עד שלוש, אפשר להשאיר את הדף פתוח.");',
    ' google.script.run.withSuccessHandler(function(r){updating=false;updated=!!(r&&r.ok);',
    '  drawPack(r&&r.ok?"החבילה עודכנה: "+r.documents+" מסמכים בחבילה"+(r.review?", "+r.review+" עדיין לבדיקה":"")+". הטיוטה לא נשלחה.":(r&&r.message)||"החבילה לא עודכנה.",r&&r.ok?[["הטיוטה ב-Gmail",r.draftUrl],["ה-PDF הממוזג",r.pdfUrl]]:[]);})',
    ' .withFailureHandler(function(e){updating=false;drawPack("החבילה לא עודכנה: "+(e&&e.message?e.message:e));}).updateMyPack(DATA.month);}',
    'var list=document.getElementById("cards");DATA.items.forEach(function(i){list.appendChild(card(i));});drawCount();drawPack();'
  ].join('\n');
}

/* ---------- Apps Script glue (not unit tested) ---------- */

/** Remembers the run page's address, so the draft and the run report can link the review page. */
function rememberWebAppUrl_() {
  try {
    var url = ScriptApp.getService().getUrl() || '';
    if (!/\/exec$/.test(url)) return;
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(REVIEW_PAGE_URL_PROPERTY) !== url) props.setProperty(REVIEW_PAGE_URL_PROPERTY, url);
  } catch (ignore) {
    // Only a link in the draft; never a reason to fail the page.
  }
}

/** The review page link for `month`, or '' before the web app was ever opened. */
function reviewPageUrl_(month) {
  try {
    var url = PropertiesService.getScriptProperties().getProperty(REVIEW_PAGE_URL_PROPERTY) || '';
    return url ? url + '?view=review_page&month=' + encodeURIComponent(month || '') : '';
  } catch (ignore) {
    return '';
  }
}

/** The month the page shows: the one asked for, or the last run's month. */
function reviewPageMonth_(month) {
  if (/^\d{4}-\d{2}$/.test(String(month || ''))) return String(month);
  var last = String((readLastRun_() || {}).month || '');
  return /^\d{4}-\d{2}$/.test(last) ? last : '';
}

function myPackRows_(month) {
  return rowsForPack(rowsForMonth(readInvoiceRows(), month), packMailboxes(currentMailbox_(), getConfig()));
}

/** doGet: the review page as HTML, served as the person who opened it. */
function reviewPageOutput_(month) {
  var email = currentMailbox_();
  var info = { email: email, month: reviewPageMonth_(month) };
  try {
    checkSharedAccess_();
    if (!info.month) info.error = 'אין חודש: מוסיפים לקישור ‎&month=YYYY-MM';
    else info.items = reviewPageItems(myPackRows_(info.month), email);
  } catch (error) {
    info.noAccess = /גישה|access/i.test(String(error && error.message));
    info.error = String(error && error.message ? error.message : error);
  }
  return HtmlService.createHtmlOutput(reviewPageHtml(info))
    .setTitle('בדיקת מסמכים')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Page button: sets the status of one of the runner's own files that was
 * marked for review. Writes the sheet only.
 */
function setReviewDecision(month, source, decision) {
  var me = currentMailbox_();
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('month must be YYYY-MM');
  checkSharedAccess_();
  var row = null;
  var rows = myPackRows_(month);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].source || '') === String(source || '')) row = rows[i];
  }
  if (!row) throw new Error('the file is not in your pack for ' + month);
  var change = reviewDecisionChange(row, decision, me, CLASSIFY_VERSION);
  if (!writeInvoiceClassification([change])) throw new Error('the row was not found in the sheet');
  return { ok: true, status: change.status };
}

/**
 * Page button: makes the runner's pack of `month` again from the sheet (no
 * Gmail, no OCR): the merged PDF and the same draft. Writes a RunLog row and
 * the last run; sends no mail.
 */
function updateMyPack(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('month must be YYYY-MM');
  var me = currentMailbox_();
  var config = checkSharedAccess_();
  var blocked = packUpdateBlocked(readMonthlyProgress_(), month);
  if (blocked) return { ok: false, message: blocked };
  var startedMs = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) return { ok: false, message: 'הרצה אחרת רצה עכשיו. נסו שוב בעוד דקה.' };
  var entry = null;
  var logRow = 0;
  try {
    config.month = month;
    entry = newRunLogEntry_(config, me);
    entry.coverage = 'pack from the review page';
    logRow = beginRunLog_(entry);
    beginRunSteps_(logRow, me, startedMs);
    var result = publishMonth_(config, month, { scanned: 0 }, packMailboxes(me, config));
    entry.finishedAt = new Date();
    entry.files = result.pages || 0;
    entry.rows = result.documents || 0;
    entry.status = 'ok';
    entry.coverage += '; pack ' + secondsSince_(startedMs);
    updateRunLog_(logRow, entry);
    writeLastRun_({
      status: 'ok',
      month: month,
      mailbox: me,
      documents: result.documents,
      review: result.review,
      draftUrl: result.draftUrl,
      pdfUrl: result.pdfUrl
    });
    return {
      ok: true,
      documents: result.included,
      review: result.review,
      draftUrl: result.draftUrl,
      pdfUrl: result.pdfUrl
    };
  } catch (error) {
    var described = describeRunError(error, currentRunStep_());
    failRunLog_(logRow, entry || newRunLogEntry_(config, me), error, described);
    return { ok: false, message: 'החבילה לא עודכנה: ' + described.message.slice(0, 300) };
  } finally {
    endRunSteps_();
    lock.releaseLock();
  }
}

if (typeof module !== 'undefined') {
  module.exports = {
    reviewDecisionStatus: reviewDecisionStatus,
    reviewPageItems: reviewPageItems,
    reviewDecisionChange: reviewDecisionChange,
    reviewAllDecided: reviewAllDecided,
    packUpdateBlocked: packUpdateBlocked,
    reviewPageHtml: reviewPageHtml
  };
}
