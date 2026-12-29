/**
 * The review page (TASKS.md 9.18, 9.22): one card per file that was marked
 * for review or is in the pack without a total, with the file itself beside
 * its fields, three buttons that set its status in the sheet, and one pack
 * update at the end. The fields come filled with what was read; a person
 * completes only what is missing, on the card.
 *
 * How it runs: doGet (mailboxes.js) serves reviewPageHtml for ?view=review_page.
 * The page's buttons call setReviewDecision and updateMyPack through
 * google.script.run, so they run on Google's servers as the person who opened
 * the page. Only the status and the fields of that person's own rows
 * change; originals in Drive, Gmail and other people's rows are never touched.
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

/** A cell with nothing in it. A typed 0 is a value. */
function reviewBlank_(value) {
  return value == null || String(value).trim() === '';
}

/** What the card's inputs hold: plain text, the date as YYYY-MM-DD. */
function reviewFieldsOf_(row) {
  var date = canonicalDate_(row.doc_date);
  function text(value) {
    return reviewBlank_(value) ? '' : String(value).trim();
  }
  return {
    vendor_name: text(row.vendor_name),
    doc_number: text(row.doc_number),
    doc_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
    total: text(row.total),
    vat_amount: text(row.vat_amount),
    currency: text(row.currency) || 'ILS'
  };
}

/**
 * The fields a person sent from a card that differ from the row, checked.
 * An empty input changes nothing. Throws, in Hebrew, what to correct. Pure.
 * @return {Object} fields to write
 */
function reviewFieldChanges(row, sent, month) {
  var before = reviewFieldsOf_(row || {});
  var given = sent || {};
  var out = {};
  ['vendor_name', 'doc_number'].forEach(function (key) {
    var text = String(given[key] == null ? '' : given[key]).replace(/\s+/g, ' ').trim().slice(0, 120);
    if (text && text !== before[key]) out[key] = text;
  });
  if (/^(ILS|USD|EUR|GBP)$/.test(given.currency || '') && (given.currency !== before.currency || reviewBlank_(row.currency))) out.currency = given.currency;
  var date = String(given.doc_date || '').trim();
  if (date && date !== before.doc_date) {
    var parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    var real = parts && new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
    if (!real || real.getDate() !== Number(parts[3])) throw new Error('התאריך לא תקין');
    // The mail's month keeps the row in the pack, whatever the document's date.
    if (date.slice(0, 7) !== month && canonicalDate_(row && row.mail_date).slice(0, 7) !== month) {
      throw new Error('התאריך לא בחודש ' + month + ' ומועד המייל עוד לא נשמר, ולכן המסמך ייצא מהחבילה. לחצו "עדכן את החבילה עכשיו", רעננו את הדף ונסו שוב');
    }
    out.doc_date = date;
  }
  [['total', 'סה"כ'], ['vat_amount', 'מע"מ']].forEach(function (pair) {
    var text = String(given[pair[0]] == null ? '' : given[pair[0]]).replace(/[\s,₪$€£]/g, '');
    if (!text) return;
    if (!/^-?\d+(\.\d{1,2})?$/.test(text)) throw new Error('הסכום בשדה ' + pair[1] + ' לא תקין');
    if (before[pair[0]] === '' || Number(text) !== Number(before[pair[0]])) out[pair[0]] = Number(text);
  });
  var total = out.total != null ? out.total : before.total === '' ? null : Number(before.total);
  var vat = out.vat_amount != null ? out.vat_amount : before.vat_amount === '' ? null : Number(before.vat_amount);
  if (total != null && vat != null && Math.abs(vat) > Math.abs(total)) throw new Error('המע"מ גדול מהסה"כ');
  if ((out.total != null || out.vat_amount != null) && total != null && vat != null) {
    out.amount_before_vat = Math.round((total - vat) * 100) / 100;
  }
  return out;
}

/**
 * Cards for the page, from the rows of the runner's pack for the month: every
 * row still waiting for review, and every row that was waiting and a person
 * decided (so a decision can be seen and changed). A row of another mailbox
 * is shown without buttons: its owner decides it. A file in the pack with no
 * total waits too (it would count as 0), and one with no date is shown. Pure.
 * @param {Array<Object>} rows rowsForPack(rowsForMonth(...))
 * @param {string} me the runner
 * @param {function(Object): {fields: Object, choices: Array<number>}=} helpOf
 *   what the saved text gives for the row's empty fields, and `numbers`, the
 *   invoice numbers in it
 * @return {Array<Object>}
 */
function reviewPageItems(rows, me, helpOf) {
  var owner = String(me || '').trim().toLowerCase();
  var items = [];
  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i] || {};
    var status = String(row.status || '').trim();
    var auto = reviewAutoStatus_(row.auto_status);
    var waiting = reviewManualStatus_(status);
    var decided = !waiting && reviewManualStatus_(auto) && status !== auto;
    var noTotal = status === 'OK' && reviewBlank_(row.total);
    var noDate = status === 'OK' && reviewBlank_(row.doc_date);
    var undone = status === 'NOT_INVOICE' && auto === 'OK';
    if (!waiting && !decided && !noTotal && !noDate && !undone) continue;
    var box = String(row.mailbox || '').trim().toLowerCase();
    var view = reviewItemView(row);
    var mine = !box || box === owner;
    var message = messageIdFromSource(row.source);
    var fields = reviewFieldsOf_(row);
    var help = (mine && helpOf && helpOf(row)) || {};
    var read = [];
    var found = reviewFieldsOf_(help.fields || {});
    ['vendor_name', 'doc_number', 'doc_date', 'total', 'vat_amount'].forEach(function (key) {
      if (fields[key] || !found[key]) return;
      fields[key] = found[key];
      read.push(key);
    });
    if (reviewBlank_(row.currency) && help.fields && help.fields.currency) fields.currency = found.currency;
    var reason = noTotal ? 'חסר סה"כ, ובלעדיו המסמך נספר כ-0' : noDate ? 'חסר תאריך' : view.reason;
    // Said on the card also when a person set the status before this was checked.
    if (help.numbers && help.numbers.length > 1 && reason.indexOf('כמה חשבוניות') < 0) {
      reason = [severalInvoicesText(help.numbers), reason].filter(Boolean).join('; ');
    }
    items.push({
      source: String(row.source || ''),
      vendor: view.vendor,
      date: /^\d{4}-\d{2}-\d{2}$/.test(view.date) ? view.date.split('-').reverse().join('/') : view.date,
      total: view.total,
      reason: reason,
      link: view.link,
      fileId: driveIdFromLink(view.link) || '',
      // The mail itself, in the runner's own Gmail: what came when no file was saved.
      // authuser picks the account; /mail/u/<address>/ answers 404 when the @ is encoded.
      mailLink: mine && message && owner ? 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(owner) + '#all/' + encodeURIComponent(message) : '',
      decision: noTotal ? 'review' : reviewDecisionOf_(status),
      fields: fields,
      read: read,
      choices: help.choices || [],
      mailDate: reviewShownDate_(row.mail_date),
      pages: (pagesFromNote(row.notes) || {}).pages || 0,
      suggested: (pagesFromNote(row.notes) || {}).suggested || [],
      keep: parsePageList(row.pdf_pages) || [],
      mailbox: box,
      editable: mine
    });
  }
  return items;
}

/** YYYY-MM-DD as DD/MM/YYYY, or ''. */
function reviewShownDate_(value) {
  var date = canonicalDate_(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split('-').reverse().join('/') : '';
}

/**
 * The runner's own files in the merged PDF that have more than one page, for
 * the list under the cards: the person can leave a page out. The page counts
 * come from the notes the last pack wrote. One entry per file. Pure.
 * @param {Array<Object>} rows rowsForPack(rowsForMonth(...))
 * @param {string} me the runner
 */
function packPageItems(rows, me) {
  var owner = String(me || '').trim().toLowerCase();
  var seen = {};
  var items = [];
  (rows || []).forEach(function (row) {
    var box = String(row.mailbox || '').trim().toLowerCase();
    var fileId = driveIdFromLink(row.file_link) || '';
    var pages = pagesFromNote(row.notes);
    if (String(row.status || '').trim() !== 'OK' || (box && box !== owner) || !fileId || !pages || seen[fileId]) return;
    seen[fileId] = true;
    var view = reviewItemView(row);
    items.push({
      source: String(row.source || ''),
      vendor: view.vendor,
      date: reviewShownDate_(row.doc_date),
      total: view.total,
      fileId: fileId,
      pages: pages.pages,
      suggested: pages.suggested,
      keep: parsePageList(row.pdf_pages) || []
    });
  });
  return items;
}

/**
 * The pdf_pages cell for the pages a person ticked. All of them is 'all'.
 * Throws, in Hebrew, when none is left. Pure.
 */
function pdfPagesValue(keep, count) {
  var total = Number(count);
  if (!(total >= 1)) throw new Error('מספר העמודים לא ידוע');
  var list = parsePageList((keep || []).join(',')) || [];
  if (!list.length) throw new Error('צריך להשאיר לפחות עמוד אחד. אם כל הקובץ מיותר, לוחצים "לא חשבונית"');
  if (list[list.length - 1] > total) throw new Error('אין בקובץ עמוד ' + list[list.length - 1]);
  return list.length === total ? 'all' : list.join(',');
}

/**
 * The status change for one page button; notes stay.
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
  var first = reviewAutoStatus_(auto);
  if (!reviewManualStatus_(current) && current !== 'OK' && !reviewManualStatus_(first) && first !== 'OK') {
    throw new Error('this file was not marked for review');
  }
  return {
    source: String(doc.source || ''),
    status: status,
    notes: doc.notes == null ? '' : doc.notes,
    auto_status: auto || String(version) + ':' + (current || 'REVIEW')
  };
}

/**
 * The runner's own files with no vendor, date or total, for the skill, where
 * Claude reads the file and suggests what is missing: one line per file,
 * "n | id | missing fields | link". It holds no value read from a file. Pure.
 * @param {Array<Object>} items reviewPageItems(...)
 * @return {string[]}
 */
function missingItemLines(items) {
  var lines = [];
  var noFile = 0;
  (items || []).forEach(function (item) {
    if (!item.editable || item.decision === 'not_invoice') return;
    var fields = item.fields || {};
    if (fields.vendor_name && fields.doc_date && fields.total) return;
    if (!item.fileId) {
      noFile++;
      return;
    }
    var missing = ['vendor_name', 'doc_date', 'doc_number', 'total', 'vat_amount'].filter(function (key) {
      return !fields[key];
    });
    lines.push('ITEM=' + [lines.length + 1, item.source, missing.join(','), item.link].join(' | '));
  });
  return ['MISSING_COUNT=' + lines.length, 'NO_FILE=' + noFile].concat(lines);
}

/**
 * Claude's suggestions as pasted on the page by the runner, one file per line:
 * "id | vendor | YYYY-MM-DD | number | total | vat | currency"; an empty cell
 * suggests nothing. A value that does not check is dropped and named; a date
 * has to be in the month or the one before. Runs in
 * the page (its source is put in the page's script), so it uses no other
 * function. Pure.
 * @return {Array<{source: string, fields: Object, dropped: string[]}>}
 */
function parseSuggestions(text, month) {
  var out = [];
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var cells = line.split('|').map(function (cell) {
      return cell.replace(/\s+/g, ' ').trim();
    });
    if (!cells[0]) return;
    var fields = {};
    var dropped = [];
    if (cells[1]) fields.vendor_name = cells[1].slice(0, 120);
    if (cells[2]) {
      var before = (Number(month.slice(0, 4)) - Number(cells[2].slice(0, 4))) * 12 + Number(month.slice(5, 7)) - Number(cells[2].slice(5, 7));
      if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(cells[2]) && (before === 0 || before === 1)) fields.doc_date = cells[2];
      else dropped.push('תאריך ' + cells[2]);
    }
    if (cells[3]) fields.doc_number = cells[3].slice(0, 120);
    [['total', cells[4], 'סה"כ'], ['vat_amount', cells[5], 'מע"מ']].forEach(function (money) {
      if (!money[1]) return;
      var value = money[1].replace(/[\s,₪$€£]/g, '');
      if (/^-?\d+(\.\d{1,2})?$/.test(value)) fields[money[0]] = value;
      else dropped.push(money[2] + ' ' + money[1]);
    });
    if (/^(ILS|USD|EUR|GBP)$/.test(cells[6] || '')) fields.currency = cells[6];
    out.push({ source: cells[0], fields: fields, dropped: dropped });
  });
  return out;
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
    '.f{display:block;margin:0 0 8px}.f span{color:#666;font-size:13px;display:block}.f em{color:#2e7d32;font-style:normal}.f em.ai{color:#6a1b9a;font-weight:bold}' +
    '#suggest{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:0 0 16px}#suggest textarea{box-sizing:border-box;width:100%;height:90px;font:13px monospace}' +
    '.f input,.f select{font:inherit;box-sizing:border-box;width:100%;padding:6px 8px;border:1px solid #999;border-radius:4px;background:#fff}' +
    '.f.miss input{border-color:#c62828;background:#fff5f5}.pick{padding:3px 8px;margin:0 0 4px 4px;font-size:14px}' +
    '.state.bad{color:#b71c1c;font-weight:bold}' +
    'button:disabled{opacity:.6;cursor:default}.state{font-size:14px;color:#555;min-height:1.5em}' +
    '#pack{background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:0 0 16px}' +
    '.pages{margin:10px 0;padding:8px;border:1px solid #ddd;border-radius:6px}.pages label{display:inline-block;margin:4px 0 4px 14px}.pages input{width:18px;height:18px;vertical-align:middle}' +
    '#files details{background:#fff;border:1px solid #ddd;border-radius:8px;padding:10px 16px;margin:0 0 8px}#files summary{cursor:pointer}#files iframe{width:100%;height:640px;border:0}' +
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
    '<main><div id="pack"></div><details id="suggest"><summary>הצעות של Claude לשדות חסרים</summary>' +
    '<p>מדביקים כאן את השורות ש-Claude נתן בשיחה, שורה לכל מסמך. ההצעות ממלאות רק שדות ריקים ולא נשמרות, עד שמשווים לקובץ ולוחצים "חשבונית".</p>' +
    '<textarea id="lines" dir="ltr" spellcheck="false"></textarea><br><button type="button" id="fill">מלא את ההצעות בכרטיסים</button><p id="filled"></p></details><div id="cards"></div><div id="files"></div></main>' +
    '<script>var DATA=' + reviewJson_({ month: source.month || '', items: source.items || [], files: source.files || [] }) + ';' +
    reviewPageScript_() +
    '</script></body></html>'
  );
}

function reviewPageScript_() {
  return [
    'var LABELS={invoice:"חשבונית",not_invoice:"לא חשבונית",review:"השאר לבדיקה"};',
    'var DONE={invoice:"הוחלט: חשבונית, תיכנס לחבילה",not_invoice:"הוחלט: לא חשבונית, לא תיכנס",review:"מחכה להחלטה"};',
    'var updating=false,updated=false,saving=0,waitingPack=false;',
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
    ' if(item.editable)inputs(item,f);else [["ספק",item.vendor],["תאריך",item.date],["סכום",item.total]].forEach(function(p){dl.appendChild(el("dt",{},p[0]));dl.appendChild(el("dd",{},p[1]||"—"));});',
    ' if(item.mailDate)f.appendChild(el("p",{},"המייל הגיע ב-"+item.mailDate));',
    ' f.appendChild(dl);if(item.reason)f.appendChild(el("p",{"class":"reason"},"למה לבדיקה: "+item.reason));',
    ' if(item.link){f.appendChild(el("a",{href:item.link,target:"_blank",rel:"noopener","class":"open"},"פתיחת הקובץ בלשונית חדשה"));f.appendChild(el("br"));}',
    ' if(item.mailLink){f.appendChild(el("a",{href:item.mailLink,target:"_blank",rel:"noopener","class":"open"},"פתיחת המייל ב-Gmail"));}',
    ' if(item.editable&&item.fileId)f.appendChild(pagesBox(item));',
    ' var btns=el("div");btns.style.marginTop="12px";',
    ' if(item.editable){["invoice","not_invoice","review"].forEach(function(d){var b=el("button",{"class":d},LABELS[d]);b.dataset.d=d;b.onclick=function(){decide(item,d,c);};btns.appendChild(b);});}',
    ' else btns.appendChild(el("p",{},"הקובץ של "+item.mailbox+": הוא מחליט עליו."));',
    ' f.appendChild(btns);f.appendChild(el("div",{"class":"state"}));c.appendChild(f);paint(item,c);return c;}',
    'var FIELDS=[["vendor_name","ספק"],["doc_date","תאריך"],["doc_number","מספר מסמך"],["total","סה\\"כ כולל מע\\"מ"],["vat_amount","מע\\"מ (אם יש)"]];',
    'function inputs(item,f){FIELDS.forEach(function(p){var k=p[0];var w=el("label",{"class":"f"});var s=el("span",{},p[1]);w.appendChild(s);',
    ' if(item.read.indexOf(k)>=0)s.appendChild(el("em",{}," · נקרא מהמסמך, כדאי לוודא"));',
    ' var a={name:k,type:k==="doc_date"?"date":"text",value:item.fields[k]};if(k==="total"||k==="vat_amount"){a.inputmode="decimal";a.dir="ltr";}',
    ' var n=el("input",a);n.oninput=function(){item.warned="";mark();};function mark(){w.className="f"+((k==="total"||k==="doc_date"||k==="vendor_name")&&!n.value.trim()?" miss":"");}mark();w.appendChild(n);f.appendChild(w);',
    ' if(k==="total"){if(!item.fields.total&&item.choices.length){var box=el("div");box.appendChild(el("span",{},"סכומים שמופיעים במסמך, לוחצים על הנכון: "));',
    '   item.choices.forEach(function(v){var b=el("button",{type:"button","class":"pick",dir:"ltr"},v.toFixed(2));b.onclick=function(){n.value=v.toFixed(2);n.oninput();};box.appendChild(b);});f.appendChild(box);}',
    '  var cw=el("label",{"class":"f"});cw.appendChild(el("span",{},"מטבע"));var cs=el("select",{name:"currency"});[["ILS","₪"],["USD","$"],["EUR","€"],["GBP","£"]].forEach(function(o){var op=el("option",{value:o[0]},o[1]);if(item.fields.currency===o[0])op.selected=true;cs.appendChild(op);});',
    '  cw.appendChild(cs);f.appendChild(cw);}});}',
    'function sent(c){var o={};Array.prototype.forEach.call(c.querySelectorAll("input[name],select"),function(n){o[n.name]=n.value;});return o;}',
    'function say(c,text){var s=c.querySelector(".facts>.state");s.className="state bad";s.textContent=text;}',
    'function warnings(item,v){var w=[];if(!item.fileId)w.push("לא נשמר קובץ, ולכן לא יהיה לו עמוד ב-PDF");if(!v.doc_date)w.push("אין תאריך");else if(!near(v.doc_date))w.push("תאריך המסמך לא מהחודש הזה ולא מהקודם לו");return w.join(", ");}',
    'function near(d){var n=(DATA.month.slice(0,4)-d.slice(0,4))*12+(DATA.month.slice(5,7)-d.slice(5,7));return n===0||n===1;}',
    // The pages of one file that go into the merged PDF. Each tick is saved at once.
    'function pagesBox(item){var box=el("div",{"class":"pages"});var note=el("div",{"class":"state"});',
    ' function draw(){box.innerHTML="";box.appendChild(el("div",{},"עמודים ב-PDF לרואה החשבון (הקובץ המקורי נשאר שלם):"));var ticks=[];',
    '  for(var n=1;n<=item.pages;n++){var l=el("label");var t=el("input",{type:"checkbox","data-page":n});t.checked=!item.keep.length||item.keep.indexOf(n)>=0;t.onchange=save;ticks.push(t);l.appendChild(t);l.appendChild(document.createTextNode(" עמוד "+n));box.appendChild(l);}',
    '  if(item.suggested.length&&item.suggested.length<item.pages){var b=el("button",{type:"button","class":"pick"},"השאר רק עמודים "+item.suggested.join(", ")+" (בהם נמצאו פרטי חשבונית)");b.onclick=function(){ticks.forEach(function(t,i){t.checked=item.suggested.indexOf(i+1)>=0;});save();};box.appendChild(el("br"));box.appendChild(b);}',
    '  box.appendChild(note);',
    '  function save(){var keep=[];ticks.forEach(function(t,i){if(t.checked)keep.push(i+1);});var was=item.keep;',
    '   function back(text){ticks.forEach(function(t,i){t.checked=!was.length||was.indexOf(i+1)>=0;});note.className="state bad";note.textContent=text;}',
    '   if(updating){back("החבילה מתעדכנת עכשיו. אפשר לשנות כשהיא תסתיים.");return;}',
    '   if(!keep.length){back("צריך להשאיר לפחות עמוד אחד. אם כל הקובץ מיותר, לוחצים על לא חשבונית.");return;}',
    '   saving++;ticks.forEach(function(t){t.disabled=true;});note.className="state";note.textContent="שומר...";',
    '   function end(){saving--;ticks.forEach(function(t){t.disabled=false;});if(!saving&&waitingPack){waitingPack=false;updatePack();}}',
    '   google.script.run.withSuccessHandler(function(){item.keep=keep.length===item.pages?[]:keep;note.textContent="נשמר. ה-PDF ישתנה כשהחבילה תתעדכן.";end();}).withFailureHandler(function(e){back("לא נשמר: "+(e&&e.message?e.message:e));end();}).setPdfPages(DATA.month,item.source,keep,item.pages);}}',
    ' if(item.pages>1)draw();else{var ask=el("button",{type:"button","class":"pick"},"בחירת עמודים ל-PDF");ask.onclick=function(){ask.disabled=true;note.className="state";note.textContent="סופר עמודים...";',
    '   google.script.run.withSuccessHandler(function(r){item.pages=r.pages;item.suggested=r.suggested;if(r.pages>1){note.textContent="";draw();}else note.textContent="בקובץ יש עמוד אחד.";}).withFailureHandler(function(e){ask.disabled=false;note.className="state bad";note.textContent="לא נקרא: "+(e&&e.message?e.message:e);}).myFilePages(DATA.month,item.source);};box.appendChild(ask);box.appendChild(note);}',
    ' return box;}',
    'function drawFiles(){var shown={};DATA.items.forEach(function(i){if(i.editable&&i.fileId)shown[i.fileId]=true;});var list=DATA.files.filter(function(f){return !shown[f.fileId];});if(!list.length)return;',
    ' var h=document.getElementById("files");h.appendChild(el("h1",{},"קבצים בחבילה עם יותר מעמוד אחד ("+list.length+")"));h.appendChild(el("p",{},"לא חובה. פותחים קובץ כדי להוציא ממנו עמודים מיותרים, ובסוף לוחצים על עדכן את החבילה עכשיו."));',
    ' list.forEach(function(f){var d=el("details");d.appendChild(el("summary",{},[f.vendor||"ללא ספק",f.date,f.total,f.keep.length?f.keep.length+" מתוך "+f.pages+" עמודים":f.pages+" עמודים"].filter(Boolean).join(" · ")));',
    '  d.ontoggle=function(){if(!d.open||d.ready)return;d.ready=true;d.appendChild(pagesBox(f));d.appendChild(el("iframe",{src:"https://drive.google.com/file/d/"+encodeURIComponent(f.fileId)+"/preview"}));};h.appendChild(d);});}',
    parseSuggestions.toString(),
    'function fillSuggestions(){var n=0,off=0;parseSuggestions(document.getElementById("lines").value,DATA.month).forEach(function(s){',
    ' var item=mine().filter(function(i){return i.source===s.source;})[0];var c=item&&document.getElementById("c_"+item.source);if(!c){off++;return;}',
    ' var filled=false;["vendor_name","doc_date","doc_number","total","vat_amount"].forEach(function(k){var i=c.querySelector("input[name="+k+"]");if(!s.fields[k]||i.value.trim())return;',
    '  i.value=s.fields[k];i.oninput();filled=true;i.parentNode.querySelector("span").appendChild(el("em",{"class":"ai"}," · הוצע על ידי Claude, להשוות לקובץ"));',
    '  if(k==="total"&&s.fields.currency)c.querySelector("select[name=currency]").value=s.fields.currency;});',
    ' if(filled)n++;if(s.dropped.length)say(c,"Claude קרא ערך שלא הוכנס: "+s.dropped.join(", "));});',
    ' document.getElementById("filled").textContent="הצעות מולאו ב-"+n+" מסמכים"+(off?". "+off+" שורות לא התאימו לכרטיס":"")+". שום דבר עוד לא נשמר.";}',
    'function paint(item,c){c.className="card"+(item.decision==="invoice"?" done":item.decision==="not_invoice"?" not":"");',
    ' Array.prototype.forEach.call(c.querySelectorAll("button[data-d]"),function(b){b.classList.toggle("on",b.dataset.d===item.decision);});',
    ' var s=c.querySelector(".facts>.state");s.className="state";s.textContent=item.editable?DONE[item.decision]||"":"";}',
    'function decide(item,d,c){if(updating){c.querySelector(".facts>.state").textContent="החבילה מתעדכנת עכשיו. אפשר לשנות כשהיא תסתיים.";return;}var before=item.decision;var values=sent(c);',
    ' if(d==="invoice"){if(!values.total.trim()){say(c,"חסר סה\\"כ. ממלאים אותו ואז לוחצים שוב על חשבונית.");c.querySelector("input[name=total]").focus();return;}',
    '  var warn=warnings(item,values);if(warn&&item.warned!==warn){item.warned=warn;say(c,"שימו לב: "+warn+". כדי לאשר בכל זאת, לוחצים שוב על חשבונית.");return;}}',
    ' var st=c.querySelector(".facts>.state");st.textContent="שומר...";',
    ' Array.prototype.forEach.call(c.querySelectorAll("button"),function(b){b.disabled=true;});',
    ' google.script.run.withSuccessHandler(function(){item.decision=d;item.fields=values;done();if(d==="invoice"&&before===d)st.textContent="הפרטים נשמרו. כדי שייכנסו לטיוטה, מעדכנים את החבילה.";}).withFailureHandler(function(e){item.decision=before;done();say(c,"לא נשמר: "+(e&&e.message?e.message:e));})',
    ' .setReviewDecision(DATA.month,item.source,d,values);',
    ' function done(){Array.prototype.forEach.call(c.querySelectorAll("button"),function(b){b.disabled=false;});paint(item,c);drawCount();',
    '  if(item.decision!==before&&mine().length&&!left())updatePack();}}',
    'function updatePack(){if(updating)return;if(saving){waitingPack=true;return;}updating=true;drawPack("מעדכן את החבילה: ה-PDF הממוזג והטיוטה. זה לוקח דקה עד שלוש, אפשר להשאיר את הדף פתוח.");',
    ' google.script.run.withSuccessHandler(function(r){updating=false;updated=!!(r&&r.ok);',
    '  drawPack(r&&r.ok?"החבילה עודכנה: "+r.documents+" מסמכים בחבילה"+(r.review?", "+r.review+" עדיין לבדיקה":"")+(r.noTotal?". שימו לב: "+r.noTotal+" מסמכים בחבילה בלי סה\\"כ, והם נספרים כ-0":"")+". הטיוטה לא נשלחה."+(r.review>left()?" יש מסמכים לבדיקה שלא מופיעים כאן: צריך לרענן את הדף.":""):(r&&r.message)||"החבילה לא עודכנה.",r&&r.ok?[["הטיוטה ב-Gmail",r.draftUrl],["ה-PDF הממוזג",r.pdfUrl]]:[]);})',
    ' .withFailureHandler(function(e){updating=false;drawPack("החבילה לא עודכנה: "+(e&&e.message?e.message:e));}).updateMyPack(DATA.month);}',
    'var list=document.getElementById("cards");DATA.items.forEach(function(i){list.appendChild(card(i));});drawFiles();drawCount();drawPack();',
    'document.getElementById("fill").onclick=fillSuggestions;if(!mine().length)document.getElementById("suggest").style.display="none";'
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

/** For a card with empty fields: what the saved text gives, and its amounts. Reads the OCR cache only. */
function reviewHelp_(month) {
  var settings = clientExtractConfig_(getConfig(), month);
  return function (row) {
    if (!row.file_link || (!reviewBlank_(row.total) && !reviewBlank_(row.doc_date) && !reviewBlank_(row.doc_number))) return null;
    var cached = readOcrCache_(driveIdFromLink(row.file_link));
    if (!cached || !cached.text) return null;
    var text = inLogicalOrder_(cached.text);
    var fill = fillEmptyFields([row], settings, function () { return text; }, function () { return true; })[0];
    var part = documentTextOf_(row.source, text, settings) || '';
    return { fields: fill ? fill.fields : {}, choices: amountChoices(part), numbers: invoiceNumbersIn(part, settings) };
  };
}

/** ?view=missing: the runner's own files that Claude may read to suggest a missing field. Reads only. */
function myMissingItems(month) {
  var me = currentMailbox_();
  checkSharedAccess_();
  var asked = reviewPageMonth_(month);
  if (!asked) throw new Error('month must be YYYY-MM');
  var items = reviewPageItems(myPackRows_(asked), me, reviewHelp_(asked));
  return ['STATUS=ok', 'MONTH=' + asked, 'MAILBOX=' + me].concat(missingItemLines(items));
}

/** doGet: the review page as HTML, served as the person who opened it. */
function reviewPageOutput_(month) {
  var email = currentMailbox_();
  var info = { email: email, month: reviewPageMonth_(month) };
  try {
    checkSharedAccess_();
    if (!info.month) info.error = 'אין חודש: מוסיפים לקישור ‎&month=YYYY-MM';
    else {
      var rows = myPackRows_(info.month);
      info.items = reviewPageItems(rows, email, reviewHelp_(info.month));
      info.files = packPageItems(rows, email);
    }
  } catch (error) {
    info.noAccess = /גישה|access/i.test(String(error && error.message));
    info.error = String(error && error.message ? error.message : error);
  }
  return HtmlService.createHtmlOutput(reviewPageHtml(info))
    .setTitle('בדיקת מסמכים')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Page button: sets the status of one of the runner's own files, and for an
 * invoice the fields typed on its card. Writes the sheet only.
 */
function setReviewDecision(month, source, decision, sent) {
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
  if (change.status === 'OK') {
    var fields = reviewFieldChanges(row, sent, month);
    if (reviewBlank_(row.total) && fields.total == null) throw new Error('חסר סה"כ');
    if (Object.keys(fields).length) writeFilledFields([{ source: change.source, fields: fields }], true);
  }
  if (!writeInvoiceClassification([change])) throw new Error('the row was not found in the sheet');
  return { ok: true, status: change.status };
}

/** The runner's own row of `source` in the month's pack, with its file, or throws. */
function myFileRow_(month, source) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('month must be YYYY-MM');
  var me = currentMailbox_();
  checkSharedAccess_();
  var row = myPackRows_(month).filter(function (item) {
    var box = String(item.mailbox || '').trim().toLowerCase();
    return String(item.source || '') === String(source || '') && (!box || box === me.toLowerCase());
  })[0];
  if (!row || !driveIdFromLink(row.file_link)) throw new Error('the file is not in your pack for ' + month);
  return row;
}

/** Page button: how many pages the file has, and which hold invoice details. Reads only. */
function myFilePages(month, source) {
  var file = DriveApp.getFileById(driveIdFromLink(myFileRow_(month, source).file_link));
  var bytes = bytesReadyForMerge_(bytesForMergeCopy_(file), file.getName());
  var count = pdfPageCount(bytes);
  var texts = [];
  try {
    texts = extractPdfPageTexts(bytes);
  } catch (ignore) {
    // Only for the suggestion.
  }
  return { pages: count, suggested: texts.length === count ? suggestedPages(texts, keywordPages(texts, getConfig())) : [] };
}

/**
 * Page tick: which pages of a file go into the merged PDF. Writes pdf_pages
 * on the runner's rows of that file (a file with several invoices has a few);
 * the file in Drive is not touched.
 */
function setPdfPages(month, source, keep, count) {
  var fileId = driveIdFromLink(myFileRow_(month, source).file_link);
  var value = pdfPagesValue(keep, count);
  var me = currentMailbox_().toLowerCase();
  var fills = myPackRows_(month)
    .filter(function (row) {
      var box = String(row.mailbox || '').trim().toLowerCase();
      return driveIdFromLink(row.file_link) === fileId && (!box || box === me);
    })
    .map(function (row) {
      return { source: String(row.source || ''), fields: { pdf_pages: value } };
    });
  if (!writeFilledFields(fills, true)) throw new Error('the row was not found in the sheet');
  return { ok: true };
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
      noTotal: (result.packRows || []).filter(function (row) {
        return String(row.status).trim() === 'OK' && reviewBlank_(row.total);
      }).length,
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
    reviewFieldChanges: reviewFieldChanges,
    reviewDecisionChange: reviewDecisionChange,
    missingItemLines: missingItemLines,
    parseSuggestions: parseSuggestions,
    packPageItems: packPageItems,
    pdfPagesValue: pdfPagesValue,
    reviewAllDecided: reviewAllDecided,
    packUpdateBlocked: packUpdateBlocked,
    reviewPageHtml: reviewPageHtml
  };
}
