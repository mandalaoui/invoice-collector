/**
 * Accuracy of Invoices against AnswerKey, one row per field.
 * Pairing and scoring do not touch Gmail, Drive, or OCR.
 */

var ACCURACY_FIELDS = [
  'vendor_name',
  'vendor_id',
  'doc_type',
  'doc_number',
  'doc_date',
  'amount_before_vat',
  'vat_amount',
  'total',
  'currency',
  'allocation_number',
  'buyer_name_ok'
];

function pad2Report_(value) {
  var text = String(value);
  return text.length < 2 ? '0' + text : text;
}

function canonicalDate_(value) {
  if (value == null || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return '';
    return value.getFullYear() + '-' + pad2Report_(value.getMonth() + 1) + '-' + pad2Report_(value.getDate());
  }
  var text = String(value).trim();
  var iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return iso[1] + '-' + pad2Report_(iso[2]) + '-' + pad2Report_(iso[3]);
  var dmy = text.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4}|\d{2})(?!\d)/);
  if (dmy) return (dmy[3].length === 2 ? '20' : '') + dmy[3] + '-' + pad2Report_(dmy[2]) + '-' + pad2Report_(dmy[1]);
  return text;
}

function canonicalAmount_(value) {
  if (value == null || value === '') return '';
  var text = String(value).trim().replace(/,/g, '').replace(/\s/g, '');
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    var number = Number(text);
    if (isFinite(number)) return String(number);
  }
  return String(value).trim();
}

function canonicalText_(value) {
  if (value == null) return '';
  return String(value).trim();
}

function canonicalBool_(value) {
  if (value == null || value === '') return '';
  if (value === true) return 'true';
  if (value === false) return 'false';
  var text = String(value).trim().toLowerCase();
  if (text === 'true' || text === 'yes') return 'true';
  if (text === 'false' || text === 'no') return 'false';
  return text;
}

/**
 * @return {boolean}
 */
function fieldValuesEqual(key, actual, expected) {
  if (key === 'doc_date') return canonicalDate_(actual) === canonicalDate_(expected);
  if (key === 'buyer_name_ok') return canonicalBool_(actual) === canonicalBool_(expected);
  if (key === 'amount_before_vat' || key === 'vat_amount' || key === 'total') {
    return canonicalAmount_(actual) === canonicalAmount_(expected);
  }
  return canonicalText_(actual) === canonicalText_(expected);
}

function formatMatchPercent_(matches, total) {
  if (!total) return '';
  var value = Math.round((1000 * matches) / total) / 10;
  return value + '%';
}

/**
 * 1 and "100%" are the same. A number above 1 is a percent, not a fraction.
 * @return {number|null}
 */
function matchPercentNumber(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    if (!isFinite(value)) return null;
    if (value >= 0 && value <= 1) return value;
    return value / 100;
  }
  var text = String(value).trim();
  if (!text) return null;
  var withSign = text.match(/^(\d+(?:\.\d+)?)%$/);
  if (withSign) return Number(withSign[1]) / 100;
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  var parsed = Number(text);
  if (parsed >= 0 && parsed <= 1) return parsed;
  return parsed / 100;
}

function matchPercentsEqual(actual, expected) {
  var left = matchPercentNumber(actual);
  var right = matchPercentNumber(expected);
  if (left == null || right == null) return false;
  return Math.abs(left - right) < 0.0005;
}

function namedFileStem_(value) {
  var text = String(value || '');
  var match = text.match(/([A-Za-z0-9][A-Za-z0-9_-]*\.(?:pdf|html|jpg|jpeg|png))/i);
  if (!match) return '';
  return match[1].replace(/\.[^.]+$/, '').toLowerCase();
}

/** File stem used to pair a row. A bare message id is not a stem. */
function rowFileStem_(row) {
  if (!row) return '';
  if (row.file) {
    var fromName = namedFileStem_(row.file);
    if (fromName) return fromName;
    return String(row.file).replace(/\.[^.]+$/, '').toLowerCase();
  }
  var fromSource = namedFileStem_(row.source);
  if (fromSource) return fromSource;
  var fromLink = namedFileStem_(row.file_link);
  if (fromLink) return fromLink;
  var parts = String(row.source || '').trim().split(/\s+/);
  if (parts.length >= 2 && parts[parts.length - 1]) return parts[parts.length - 1].toLowerCase();
  return '';
}

function rowSourceId_(row) {
  var text = String(row && row.source || '').trim();
  if (!text || text.indexOf(' ') === -1) return '';
  return text.split(/\s+/)[0];
}

function rowDocKey_(row) {
  var vendor = row && row.vendor_id != null ? String(row.vendor_id).trim() : '';
  var number = row && row.doc_number != null ? String(row.doc_number).trim() : '';
  if (!vendor || !number) return '';
  return vendor + '|' + number;
}

function rowSourceText_(row) {
  return String((row && row.source) || '').trim();
}

/** Same source first (rows copied from Invoices), then file stem, message id, vendor id + number. */
function findInvoiceIndex_(invoices, used, answer) {
  var source = rowSourceText_(answer);
  var stem = rowFileStem_(answer);
  var sourceId = rowSourceId_(answer);
  var docKey = rowDocKey_(answer);
  var i;
  if (source) {
    for (i = 0; i < invoices.length; i++) {
      if (used[i]) continue;
      if (rowSourceText_(invoices[i]) === source) return i;
    }
  }
  if (stem) {
    for (i = 0; i < invoices.length; i++) {
      if (used[i]) continue;
      if (rowFileStem_(invoices[i]) === stem) return i;
    }
  }
  if (sourceId) {
    for (i = 0; i < invoices.length; i++) {
      if (used[i]) continue;
      if (rowSourceId_(invoices[i]) === sourceId) return i;
    }
  }
  if (docKey) {
    for (i = 0; i < invoices.length; i++) {
      if (used[i]) continue;
      if (rowDocKey_(invoices[i]) === docKey) return i;
    }
  }
  return -1;
}

function isManualStatus_(status) {
  var text = String(status || '').trim();
  return text === 'REVIEW' || text === 'NEEDS_MANUAL';
}

/**
 * @param {Array<Object>} invoices
 * @param {Array<Object>} answerKey
 * @return {{rows: Array<Object>, pairs: number, unmatched: number}}
 */
function compareInvoicesToAnswerKey(invoices, answerKey) {
  var left = invoices || [];
  var right = answerKey || [];
  var used = {};
  var pairs = [];
  var unmatched = 0;
  var r;
  for (r = 0; r < right.length; r++) {
    var index = findInvoiceIndex_(left, used, right[r]);
    if (index < 0) {
      unmatched++;
      pairs.push({ answer: right[r], invoice: null });
      continue;
    }
    used[index] = true;
    pairs.push({ answer: right[r], invoice: left[index] });
  }
  var manual = 0;
  for (r = 0; r < pairs.length; r++) {
    if (pairs[r].invoice && isManualStatus_(pairs[r].invoice.status)) manual++;
  }
  var rows = [];
  for (var f = 0; f < ACCURACY_FIELDS.length; f++) {
    var key = ACCURACY_FIELDS[f];
    var matches = 0;
    for (r = 0; r < pairs.length; r++) {
      var invoice = pairs[r].invoice;
      if (!invoice) continue;
      if (fieldValuesEqual(key, invoice[key], pairs[r].answer[key])) matches++;
    }
    rows.push({
      field: key,
      answer_key_count: pairs.length,
      deterministic_matches: matches,
      local_ai_matches: '',
      time_ms: '',
      tokens: '',
      manual_count: manual,
      match_percent: formatMatchPercent_(matches, pairs.length)
    });
  }
  return { rows: rows, pairs: pairs.length, unmatched: unmatched };
}

function comparisonGrid(reportRows) {
  var headers = typeof COMPARISON_HEADERS !== 'undefined'
    ? COMPARISON_HEADERS
    : ['field', 'answer_key_count', 'deterministic_matches', 'local_ai_matches', 'time_ms', 'tokens', 'manual_count', 'match_percent'];
  var grid = [headers.slice()];
  var rows = reportRows || [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i] || {};
    grid.push(headers.map(function (key) {
      return row[key] == null ? '' : row[key];
    }));
  }
  return grid;
}

function amountNumber_(value) {
  if (value == null || value === '') return 0;
  var number = Number(String(value).replace(/,/g, '').trim());
  return isFinite(number) ? number : 0;
}

function roundMoney_(value) {
  return Math.round(value * 100) / 100;
}

function statusLabel_(row) {
  var text = row && row.status != null ? String(row.status).trim() : '';
  return text || 'BLANK';
}

/**
 * Left out of the merged PDF, the draft's table and the totals. REVIEW and
 * NEEDS_MANUAL wait for a person: they are listed apart (summary.review).
 */
function excludedFromPack_(status) {
  return status === 'NOT_INVOICE' || status === 'DUPLICATE' || isManualStatus_(status);
}

/**
 * A row belongs to the month its mail arrived in, so each mail is in one
 * month's pack: a bill for October that came in November is in November's.
 * With no mail date (rows of another mailbox saved before it was kept, and
 * the answer key) the document's date decides, and a row with none stays in.
 * @return {boolean}
 */
function rowInMonth_(row, month) {
  if (!month) return true;
  var mail = canonicalDate_(row && row.mail_date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(mail)) return mail.slice(0, 7) === month;
  var iso = canonicalDate_(row && row.doc_date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return true;
  return iso.slice(0, 7) === month;
}

function sourceIdOf_(row) {
  return String(row && row.source != null ? row.source : '')
    .trim()
    .split(/\s+/)[0];
}

/** Source ids of rows the month view includes. Other months stay. */
function sourcesForMonthReset(rows, month) {
  var list = rowsForMonth(rows, month);
  var ids = [];
  var seen = {};
  var i;
  for (i = 0; i < list.length; i++) {
    var id = sourceIdOf_(list[i]);
    if (!id || seen[id]) continue;
    seen[id] = true;
    ids.push(id);
  }
  return ids;
}

function rowsForMonth(rows, month) {
  var source = rows || [];
  var kept = [];
  for (var i = 0; i < source.length; i++) {
    if (rowInMonth_(source[i], month)) kept.push(source[i]);
  }
  return kept;
}

/**
 * Totals and VAT skip NOT_INVOICE, DUPLICATE, REVIEW and NEEDS_MANUAL.
 * Status counts include them. `review` lists the REVIEW and NEEDS_MANUAL
 * rows (also in `excluded`): a person decides on them before they go to the
 * accountant.
 * @return {{documents: number, included: Array<Object>, excluded: Array<Object>, review: Array<Object>, byStatus: Object, byCurrency: Object}}
 */
function summarizeMonth(rows) {
  var list = rows || [];
  var byStatus = {};
  var byCurrency = {};
  var included = [];
  var excluded = [];
  var review = [];
  for (var i = 0; i < list.length; i++) {
    var row = list[i] || {};
    var status = statusLabel_(row);
    byStatus[status] = (byStatus[status] || 0) + 1;
    if (excludedFromPack_(status)) {
      excluded.push(row);
      if (isManualStatus_(status)) review.push(row);
      continue;
    }
    included.push(row);
    var currency = canonicalText_(row.currency) || 'ILS';
    if (!byCurrency[currency]) byCurrency[currency] = { total: 0, vat: 0, count: 0 };
    byCurrency[currency].total = roundMoney_(byCurrency[currency].total + amountNumber_(row.total));
    byCurrency[currency].vat = roundMoney_(byCurrency[currency].vat + amountNumber_(row.vat_amount));
    byCurrency[currency].count++;
  }
  return {
    documents: list.length,
    included: included,
    excluded: excluded,
    review: review,
    byStatus: byStatus,
    byCurrency: byCurrency
  };
}

/** Review reasons written by extract.js, in Hebrew for the run report. */
var RUN_REPORT_REASONS_ = {
  'VAT breakdown was not found': 'לא נמצא פירוט מע"מ',
  'VAT equals total': 'המע"מ שווה לסה"כ',
  'VAT is not the configured rate': 'המע"מ לא לפי השיעור',
  'document date is not in this month or the one before': 'תאריך המסמך לא מהחודש הזה ולא מהקודם לו',
  'document type was not found': 'סוג המסמך לא זוהה',
  'low confidence': 'קריאה לא ודאית',
  'missing allocation number': 'חסר מספר הקצאה',
  'not valid for VAT deduction alone': 'לא מספיק לקיזוז מע"מ לבד',
  'total does not equal amount before VAT plus VAT': 'הסה"כ לא שווה לסכום לפני מע"מ ועוד מע"מ',
  'total was not found': 'לא נמצא סה"כ'
};
var RUN_REPORT_CURRENCY_ = { ILS: '₪', USD: '$', EUR: '€', GBP: '£' };

/** What the runner reads when one file holds several invoices. */
function severalInvoicesText(numbers) {
  return 'יש בקובץ כמה חשבוניות (' + numbers.join(', ') + '), ובגיליון נשמרת שורה אחת';
}

function runReportReason_(notes) {
  var text = String(notes || '').split('\n')[0].replace(/^review:\s*/i, '');
  if (!text) return '';
  return text
    .split(/;\s*/)
    .map(function (part) {
      var item = part.trim();
      var behind = item.match(/^invoice behind link:\s*(.*)$/i);
      if (behind) {
        // drive.js could not save the file behind a link in the mail (a login page, or not a PDF).
        return 'החשבונית מאחורי קישור שלא נשמר: ' + behind[1].replace(/\(fetch failed:/i, '(ההורדה נכשלה:');
      }
      var several = item.match(/^several invoices in one file:\s*(.*)$/i);
      if (several) return severalInvoicesText(several[1].split(/,\s*/));
      return RUN_REPORT_REASONS_[item] || item;
    })
    .filter(Boolean)
    .join('; ');
}

/** One REVIEW file as the runner reads it: vendor, date, total, reason in Hebrew, link. Pure. */
function reviewItemView(row) {
  var doc = row || {};
  return {
    vendor: String(doc.vendor_name || '').trim(),
    date: canonicalDate_(doc.doc_date) || '',
    total: runReportMoney_(doc.total, doc.currency) || '',
    reason: runReportReason_(doc.notes) || '',
    link: String(doc.file_link || '').trim()
  };
}

/**
 * The REVIEW files of a month for the skill, which goes through them with the
 * runner one by one: REVIEW_COUNT=n, then one ITEM= line per file,
 * "n | vendor | date | total | reason | link". Pure.
 * @param {Array<Object>} review summarizeMonth(rows).review
 * @return {string[]}
 */
function reviewItemLines(review) {
  var list = review || [];
  var lines = ['REVIEW_COUNT=' + list.length];
  for (var i = 0; i < list.length; i++) {
    var view = reviewItemView(list[i]);
    var cells = [
      i + 1,
      view.vendor || '—',
      view.date || '—',
      view.total || '—',
      view.reason || '—',
      view.link || '—'
    ].map(function (cell) {
      return String(cell).replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
    });
    lines.push('ITEM=' + cells.join(' | '));
  }
  return lines;
}

function runReportMoney_(value, currency) {
  if (value == null || value === '') return '';
  var amount = amountNumber_(value);
  var fixed = Math.abs(amount).toFixed(2).split('.');
  var code = String(currency || 'ILS').trim().toUpperCase() || 'ILS';
  return (amount < 0 ? '-' : '') + fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + fixed[1] + ' ' + (RUN_REPORT_CURRENCY_[code] || code);
}

function runReportEscape_(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function runReportMonth_(month) {
  var parts = String(month || '').split('-');
  return parts[1] + '/' + parts[0];
}

/**
 * The run report to the person who ran the month, in Hebrew, as text and
 * right-to-left HTML: what was read (mailboxes, messages), documents per
 * mailbox by status, the documents to check by hand and why, totals, and
 * links. Goes only to `to`, the runner. Pure: no Google services.
 * @param {{to: string, month: string, scanned?: number, mailboxes?: string[], missing?: string[],
 *   rows?: Object[], draftUrl?: string, pdfUrl?: string, pages?: number, sheetUrl?: string, folderUrl?: string}} input
 * @return {{to: string, subject: string, body: string, htmlBody: string}}
 */
/** Before the review page link (9.18): one card per file, and the pack updates itself. */
var RUN_REPORT_REVIEW_PAGE_ = 'מחליטים על כל מסמך בדף הבדיקה, עם תצוגה של הקובץ. בסוף החבילה והטיוטה מתעדכנות לבד: ';

function buildRunReportMail(input) {
  var source = input || {};
  var to = String(source.to || '').trim();
  var month = String(source.month || '').trim();
  if (!to) throw new Error('the runner has no address');
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('month must be YYYY-MM');
  var rows = source.rows || [];
  var mailboxes = (source.mailboxes && source.mailboxes.length ? source.mailboxes : [to]).map(function (m) {
    return String(m).toLowerCase();
  });
  var label = runReportMonth_(month);
  var summary = summarizeMonth(rows);
  var counts = {};
  var i;
  for (i = 0; i < mailboxes.length; i++) counts[mailboxes[i]] = { all: 0, pack: 0, review: 0, notInvoice: 0, duplicate: 0 };
  for (i = 0; i < rows.length; i++) {
    var box = String(rows[i].mailbox || mailboxes[0]).toLowerCase();
    if (!counts[box]) counts[box] = { all: 0, pack: 0, review: 0, notInvoice: 0, duplicate: 0 };
    var status = statusLabel_(rows[i]);
    counts[box].all++;
    if (status === 'NOT_INVOICE') counts[box].notInvoice++;
    else if (status === 'DUPLICATE') counts[box].duplicate++;
    else if (isManualStatus_(status)) counts[box].review++;
    else counts[box].pack++;
  }
  // REVIEW rows are not in the pack: the runner decides on each one.
  var review = summary.review;
  var totals = Object.keys(summary.byCurrency)
    .filter(function (code) {
      return summary.byCurrency[code].total !== 0;
    })
    .map(function (code) {
      var bucket = summary.byCurrency[code];
      return 'סה"כ ' + runReportMoney_(bucket.total, code) + (bucket.vat ? ', מתוכו מע"מ ' + runReportMoney_(bucket.vat, code) : '');
    });
  // The address comes last: an English address before a colon and a number
  // turns the Hebrew line around in Gmail.
  var scannedCount = Number(source.scanned) || 0;
  var scannedLead = 'נבדקו ' + scannedCount + ' מיילים של ' + label + ' בתיבה ';
  var scannedLine = scannedLead + to + '.';
  var extras = mailboxes.slice(1);
  var missing = source.missing || [];
  var extraLine = extras.length
    ? 'נכללו גם המסמכים שכבר נאספו מ: ' + extras.join(', ') + '.' + (missing.length ? ' עוד לא נאספו: ' + missing.join(', ') + '.' : '')
    : '';
  var boxHead = ['תיבה', 'מסמכים', 'בחבילה', 'לבדיקה (לא בחבילה)', 'לא חשבונית', 'כפילות'];
  var boxRows = Object.keys(counts).map(function (box) {
    var c = counts[box];
    return [box, c.all, c.pack, c.review, c.notInvoice, c.duplicate];
  });
  var reviewHead = ['ספק', 'מספר מסמך', 'סכום', 'למה לבדוק', 'קובץ'];
  var reviewLinks = [];
  var reviewRows = review.slice(0, 40).map(function (row) {
    reviewLinks.push(String(row.file_link || ''));
    return [
      String(row.vendor_name || '—').replace(/\s+/g, ' ').slice(0, 50),
      String(row.doc_number || '—'),
      runReportMoney_(row.total, row.currency) || '—',
      runReportReason_(row.notes) || '—',
      String(row.file_link || '—')
    ];
  });
  var links = [
    ['הטיוטה לרואה החשבון (לא נשלחה)', source.draftUrl],
    ['ה-PDF הממוזג' + (source.pages ? ' (' + source.pages + ' עמודים)' : ''), source.pdfUrl],
    ['הגיליון', source.sheetUrl],
    ['התיקייה בדרייב', source.folderUrl]
  ].filter(function (link) {
    return link[1];
  });
  var opening =
    'ההרצה של ' + label + ' הסתיימה. ' + summary.included.length + ' מסמכים בחבילה לרואה החשבון.' +
    (review.length ? ' ' + review.length + ' מסמכים לבדיקה ידנית לא נכללו בחבילה: צריך להחליט על כל אחד.' : '');
  var closing = 'המייל הזה נשלח רק אליך. הטיוטה לרואה החשבון לא נשלחה: עוברים עליה ושולחים.';

  var text = ['שלום,', '', opening, '', 'מה נסרק:', scannedLine];
  if (extraLine) text.push(extraLine);
  text.push('', boxHead.join(' | '));
  for (i = 0; i < boxRows.length; i++) text.push(boxRows[i].join(' | '));
  if (totals.length) text.push('', totals.join('\n'));
  var reviewUrl = String(source.reviewUrl || '').trim();
  if (reviewRows.length) {
    text.push('', 'לבדיקה ידנית (לא בחבילה):');
    if (reviewUrl) text.push(RUN_REPORT_REVIEW_PAGE_ + reviewUrl);
    text.push(reviewHead.join(' | '));
    for (i = 0; i < reviewRows.length; i++) text.push(reviewRows[i].join(' | '));
  }
  if (links.length) {
    text.push('', 'מה נוצר:');
    for (i = 0; i < links.length; i++) text.push(links[i][0] + ': ' + links[i][1]);
  }
  text.push('', closing);

  var cell = 'border:1px solid #ccc;padding:4px 8px;text-align:right;';
  function table(head, body, links) {
    var out = ['<table dir="rtl" style="border-collapse:collapse;">'];
    out.push('<tr>' + head.map(function (h) {
      return '<th style="' + cell + 'background:#f3f3f3;">' + runReportEscape_(h) + '</th>';
    }).join('') + '</tr>');
    for (var r = 0; r < body.length; r++) {
      out.push('<tr>' + body[r].map(function (v, c) {
        // The last column of the review table is the file: a link.
        if (links && c === body[r].length - 1) {
          return '<td style="' + cell + '">' + (links[r] ? '<a href="' + runReportEscape_(links[r]) + '">פתיחה</a>' : '—') + '</td>';
        }
        return '<td style="' + cell + '">' + runReportEscape_(v) + '</td>';
      }).join('') + '</tr>');
    }
    out.push('</table>');
    return out.join('\n');
  }
  var html = ['<div dir="rtl" style="font-family:Arial,sans-serif;text-align:right;">'];
  html.push('<p>שלום,</p>', '<p>' + runReportEscape_(opening) + '</p>');
  html.push(
    '<h3>מה נסרק</h3>',
    '<p>' + runReportEscape_(scannedLead) + '<span dir="ltr">' + runReportEscape_(to) + '</span>.' +
      (extraLine ? '<br>' + runReportEscape_(extraLine) : '') + '</p>'
  );
  html.push(table(boxHead, boxRows));
  for (i = 0; i < totals.length; i++) html.push('<p><b>' + runReportEscape_(totals[i]) + '</b></p>');
  if (reviewRows.length) {
    html.push('<h3>לבדיקה ידנית (לא בחבילה)</h3>');
    if (reviewUrl) {
      html.push('<p><b>' + runReportEscape_(RUN_REPORT_REVIEW_PAGE_) + '<a href="' + runReportEscape_(reviewUrl) + '">פתיחת דף הבדיקה</a></b></p>');
    }
    html.push(table(reviewHead, reviewRows, reviewLinks));
  }
  if (links.length) {
    html.push('<h3>מה נוצר</h3><ul>');
    for (i = 0; i < links.length; i++) {
      html.push('<li><a href="' + runReportEscape_(links[i][1]) + '">' + runReportEscape_(links[i][0]) + '</a></li>');
    }
    html.push('</ul>');
  }
  html.push('<p>' + runReportEscape_(closing) + '</p></div>');
  return {
    to: to,
    subject: 'דוח איסוף חשבוניות ' + label + ' – ' + to,
    body: text.join('\n'),
    htmlBody: html.join('\n')
  };
}

function summaryGrid(summary, month) {
  var source = summary || summarizeMonth([]);
  var rows = [
    ['metric', 'value'],
    ['month', month || ''],
    ['documents', source.documents],
    ['included', source.included.length],
    ['excluded', source.excluded.length]
  ];
  var currencies = Object.keys(source.byCurrency).sort();
  var i;
  for (i = 0; i < currencies.length; i++) {
    var bucket = source.byCurrency[currencies[i]];
    rows.push(['total_' + currencies[i], bucket.total]);
    rows.push(['vat_' + currencies[i], bucket.vat]);
  }
  var statuses = Object.keys(source.byStatus).sort();
  for (i = 0; i < statuses.length; i++) {
    rows.push(['status_' + statuses[i], source.byStatus[statuses[i]]]);
  }
  return rows;
}

function gridWidth_(grid) {
  var width = 0;
  var rows = grid || [];
  for (var i = 0; i < rows.length; i++) width = Math.max(width, (rows[i] || []).length);
  return width;
}

function padGrid_(grid) {
  var width = gridWidth_(grid);
  return (grid || []).map(function (row) {
    var copy = (row || []).slice();
    while (copy.length < width) copy.push('');
    return copy;
  });
}

/**
 * Keeps the accuracy table and replaces a previous summary block.
 */
function withMonthlySummary(existingGrid, summary, month) {
  var kept = [];
  var grid = existingGrid || [];
  for (var i = 0; i < grid.length; i++) {
    var label = grid[i] && grid[i][0] != null ? String(grid[i][0]) : '';
    if (label === 'metric') break;
    kept.push(grid[i]);
  }
  while (kept.length) {
    var last = kept[kept.length - 1] || [];
    var blank = true;
    for (var c = 0; c < last.length; c++) {
      if (last[c] !== '' && last[c] != null) blank = false;
    }
    if (!blank) break;
    kept.pop();
  }
  if (kept.length) kept.push(['', '']);
  return padGrid_(kept.concat(summaryGrid(summary, month)));
}

function driveIdFromLink(link) {
  var text = String(link || '').trim();
  var slash = text.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (slash) return slash[1];
  var query = text.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (query) return query[1];
  if (/^[a-zA-Z0-9_-]{10,}$/.test(text)) return text;
  return '';
}

/** A pdf_pages cell as page numbers, or null when every page is kept. Pure. */
function parsePageList(value) {
  var text = String(value == null ? '' : value).trim();
  if (!/^\d+(\s*,\s*\d+)*$/.test(text)) return null;
  var seen = {};
  return text
    .split(',')
    .map(Number)
    .filter(function (n) {
      if (n < 1 || seen[n]) return false;
      seen[n] = true;
      return true;
    })
    .sort(function (a, b) {
      return a - b;
    });
}

/** The pages of a file with `count` pages that go into the merged PDF. Never none. Pure. */
function pagesKept_(keep, count) {
  var kept = (keep || []).filter(function (n) {
    return n >= 1 && n <= count;
  });
  if (kept.length && kept.length < count) return kept;
  return null;
}

/**
 * Pages worth keeping by their text: those with an invoice word or an amount
 * label, without a page that repeats an earlier one word for word. Only a
 * suggestion: a person chooses. Pure.
 * @param {string[]} texts one per page
 * @param {number[]} withKeywords keywordPages(texts)
 */
function suggestedPages(texts, withKeywords) {
  var seen = {};
  return (withKeywords || []).filter(function (n) {
    var flat = String(texts[n - 1] || '').replace(/\s+/g, '');
    if (flat.length < 40) return true;
    if (seen[flat]) return false;
    seen[flat] = true;
    return true;
  });
}

/**
 * How many pages a file has and which are suggested, from the note the last
 * pack wrote (multipageNote), or null for one page or no note. Pure.
 */
function pagesFromNote(notes) {
  var found = /^File .+ has (\d+) pages; pages to keep: (.*?); merged PDF pages (\d+)/m.exec(String(notes || ''));
  if (!found || !(Number(found[1]) > 1)) return null;
  var pages = Number(found[1]);
  var start = Number(found[3]);
  var local = (parsePageList(found[2]) || []).map(function (n) {
    return n - start + 1;
  });
  return { pages: pages, suggested: pagesKept_(local, pages) || [] };
}

/**
 * Notice for one file inside the merged PDF. Page numbers are the merged PDF.
 * keepLocal null, or no keyword page, means check manually.
 * @return {string}
 */
function multipageNote(file) {
  var source = file || {};
  var pages = Number(source.pages);
  if (!(pages > 1)) return '';
  var start = Number(source.start);
  if (!isFinite(start) || start < 1) start = 1;
  if (source.kept) {
    // Page numbers of the file itself: the others are not in the merged PDF.
    return (
      'File ' + source.name + ' has ' + pages + ' pages; pages to keep: file pages ' + source.kept.join(', ') +
      ' (chosen by a person); merged PDF pages ' + start + '-' + (start + source.kept.length - 1)
    );
  }
  var end = start + pages - 1;
  var range = start + '-' + end;
  var z = 'check manually';
  var local = source.keepLocal;
  if (local && local.length) {
    var merged = [];
    var i;
    for (i = 0; i < local.length; i++) {
      var n = Number(local[i]);
      if (n >= 1 && n <= pages) merged.push(String(start + n - 1));
    }
    if (merged.length) z = merged.join(', ');
  }
  return (
    'File ' +
    source.name +
    ' has ' +
    pages +
    ' pages; pages to keep: ' +
    z +
    '; merged PDF pages ' +
    range
  );
}

/**
 * @param {Array<{id?: string, name: string, pages: number, keepLocal?: number[]|null}>} files
 * @return {Array<{id: string, name: string, note: string}>}
 */
function multipageNotes(files) {
  var start = 1;
  var notes = [];
  var list = files || [];
  for (var i = 0; i < list.length; i++) {
    var pages = Number(list[i].pages) || 0;
    var note = multipageNote({
      name: list[i].name,
      pages: pages,
      start: start,
      keepLocal: list[i].keepLocal,
      kept: list[i].kept
    });
    if (note) notes.push({ id: list[i].id || '', name: list[i].name || '', note: note });
    start += list[i].kept ? list[i].kept.length : pages > 0 ? pages : 0;
  }
  return notes;
}

function noticeLines_(notices) {
  var lines = [];
  var list = notices || [];
  for (var i = 0; i < list.length; i++) {
    var line = list[i] && list[i].note ? list[i].note : list[i];
    if (line) lines.push(String(line));
  }
  return lines;
}

/** Files for the merged PDF. NOT_INVOICE and DUPLICATE are left out. */
function selectMergeFiles(rows) {
  var included = summarizeMonth(rows).included;
  var files = [];
  var seen = {};
  for (var i = 0; i < included.length; i++) {
    var id = driveIdFromLink(included[i].file_link);
    if (!id || seen[id]) continue;
    seen[id] = true;
    files.push({ id: id, file_link: included[i].file_link, keep: parsePageList(included[i].pdf_pages) });
  }
  return files;
}

function mergedPdfName(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new Error('month must be YYYY-MM');
  return month + '_merged.pdf';
}

function toByteArray_(bytes) {
  if (!bytes) return [];
  if (typeof bytes === 'string') {
    var chars = [];
    for (var i = 0; i < bytes.length; i++) chars.push(bytes.charCodeAt(i) & 255);
    return chars;
  }
  var list = [];
  for (var n = 0; n < bytes.length; n++) list.push(bytes[n] & 255);
  return list;
}

function bytesToLatin1_(bytes) {
  var data = toByteArray_(bytes);
  var chunks = [];
  for (var i = 0; i < data.length; i += 8192) {
    chunks.push(String.fromCharCode.apply(null, data.slice(i, i + 8192)));
  }
  return chunks.join('');
}

function isPdfHeader_(bytes) {
  var data = toByteArray_(bytes);
  return data.length >= 5 && data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46;
}

function dictHead_(body) {
  var cut = String(body || '').indexOf('stream');
  return cut === -1 ? String(body || '') : String(body).slice(0, cut);
}

function pdfType_(dict, name) {
  return new RegExp('/Type\\s*/' + name + '(?![A-Za-z])').test(dict || '');
}

/** A4 in points: the page size when a PDF gives none (readers assume one too). */
var A4_PAGE_BOX = '0 0 595.28 841.89';

/**
 * The four numbers of a page box (`key` is MediaBox or CropBox), written in
 * the dict as an array or as a reference to an array object. '' when it is
 * missing or is not four numbers.
 * @param {Object<number, string>} objects
 * @param {string} dict
 * @param {string} key
 * @return {string}
 */
function pdfBoxText_(objects, dict, key) {
  var found = String(dict || '').match(new RegExp('/' + key + '(?![A-Za-z])\\s*(\\[[^\\]]*\\]|(\\d+)\\s+\\d+\\s+R)'));
  if (!found) return '';
  var array = found[2] ? String((objects || {})[Number(found[2])] || '').trim() : found[1];
  var inner = array.match(/^\[([^\]]*)\]/);
  if (!inner) return '';
  var parts = inner[1].trim().split(/\s+/);
  if (parts.length !== 4) return '';
  for (var i = 0; i < 4; i++) {
    if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(parts[i])) return '';
  }
  return parts.join(' ');
}

/**
 * The box a page is shown with, and where it came from: page (its own
 * array), page-ref (its own, by reference), parent (inherited), crop (no
 * MediaBox anywhere, the CropBox), default (no box at all: A4).
 */
function pageBoxEntry_(id, objects, dict, inherited) {
  var entry = pageBoxOnly_(id, objects, dict, inherited);
  var own = pdfRotateText_(objects, dict);
  entry.rotate = own || inherited.rotate || '';
  return entry;
}

/**
 * How far a page is turned when shown (`/Rotate`), as written or by
 * reference; '' when the dict does not say. Pages inherit it like their box.
 */
function pdfRotateText_(objects, dict) {
  var found = String(dict || '').match(/\/Rotate\s+(?:(\d+)\s+\d+\s+R|([-+]?\d+))/);
  if (!found) return '';
  var value = found[1] ? String((objects || {})[Number(found[1])] || '').trim() : found[2];
  return /^[-+]?\d+$/.test(value) && Number(value) % 90 === 0 ? String(Number(value)) : '';
}

function pageBoxOnly_(id, objects, dict, inherited) {
  var own = pdfBoxText_(objects, dict, 'MediaBox');
  if (own) return { id: id, mediaBox: own, boxFrom: /\/MediaBox\s*\[/.test(dict) ? 'page' : 'page-ref' };
  if (inherited.media) return { id: id, mediaBox: inherited.media, boxFrom: 'parent' };
  var crop = pdfBoxText_(objects, dict, 'CropBox') || inherited.crop;
  if (crop) return { id: id, mediaBox: crop, boxFrom: 'crop' };
  return { id: id, mediaBox: A4_PAGE_BOX, boxFrom: 'default' };
}

function refsInArray_(dict, key) {
  var text = String(dict || '');
  var at = text.search(new RegExp('/' + key + '\\s*\\['));
  var slice = text;
  if (at >= 0) {
    var end = text.indexOf(']', at);
    slice = text.slice(at, end === -1 ? text.length : end);
  } else {
    var one = text.match(new RegExp('/' + key + '\\s+(\\d+)\\s+\\d+\\s+R'));
    return one ? [Number(one[1])] : [];
  }
  var refs = [];
  var re = /(\d+)\s+\d+\s+R/g;
  var match;
  while ((match = re.exec(slice))) refs.push(Number(match[1]));
  return refs;
}

function reverseBits_(code, length) {
  var out = 0;
  for (var i = 0; i < length; i++) {
    out = (out << 1) | (code & 1);
    code >>>= 1;
  }
  return out;
}

function huffman_(lengths) {
  var counts = [];
  var max = 0;
  var i;
  for (i = 0; i < lengths.length; i++) {
    var len = lengths[i] || 0;
    if (!len) continue;
    counts[len] = (counts[len] || 0) + 1;
    if (len > max) max = len;
  }
  if (!max) return { table: [], max: 0 };
  var next = [];
  var code = 0;
  for (var bits = 1; bits <= max; bits++) {
    code = (code + (counts[bits - 1] || 0)) << 1;
    next[bits] = code;
  }
  var table = new Array(1 << max);
  for (var sym = 0; sym < lengths.length; sym++) {
    var length = lengths[sym] || 0;
    if (!length) continue;
    var reversed = reverseBits_(next[length]++, length);
    var step = 1 << length;
    for (var fill = reversed; fill < table.length; fill += step) table[fill] = { sym: sym, len: length };
  }
  return { table: table, max: max };
}

function BitReader_(data) {
  this.data = data;
  this.i = 0;
  this.bit = 0;
  this.acc = 0;
}

BitReader_.prototype.pull = function (n) {
  while (this.bit < n) {
    if (this.i >= this.data.length) throw new Error('pdf flate ended early');
    this.acc |= this.data[this.i++] << this.bit;
    this.bit += 8;
  }
  var value = this.acc & ((1 << n) - 1);
  this.acc >>>= n;
  this.bit -= n;
  return value;
};

BitReader_.prototype.align = function () {
  this.bit = 0;
  this.acc = 0;
};

function decodeSymbol_(reader, huff) {
  if (!huff.max) throw new Error('pdf flate huffman is empty');
  while (reader.bit < huff.max && reader.i < reader.data.length) {
    reader.acc |= reader.data[reader.i++] << reader.bit;
    reader.bit += 8;
  }
  var found = huff.table[reader.acc & ((1 << huff.max) - 1)];
  if (!found) throw new Error('pdf flate symbol was not found');
  reader.acc >>>= found.len;
  reader.bit -= found.len;
  return found.sym;
}

var FLATE_LEN_BASE_ = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
var FLATE_LEN_EXTRA_ = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
var FLATE_DIST_BASE_ = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var FLATE_DIST_EXTRA_ = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
var FLATE_CLEN_ORDER_ = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function fixedLitTree_() {
  if (fixedLitTree_.cached) return fixedLitTree_.cached;
  var lengths = [];
  var i;
  for (i = 0; i <= 143; i++) lengths.push(8);
  for (i = 144; i <= 255; i++) lengths.push(9);
  for (i = 256; i <= 279; i++) lengths.push(7);
  for (i = 280; i <= 287; i++) lengths.push(8);
  fixedLitTree_.cached = huffman_(lengths);
  return fixedLitTree_.cached;
}

function fixedDistTree_() {
  if (fixedDistTree_.cached) return fixedDistTree_.cached;
  var lengths = [];
  for (var i = 0; i < 32; i++) lengths.push(5);
  fixedDistTree_.cached = huffman_(lengths);
  return fixedDistTree_.cached;
}

function dynamicTrees_(reader) {
  var hlit = reader.pull(5) + 257;
  var hdist = reader.pull(5) + 1;
  var hclen = reader.pull(4) + 4;
  var clens = [];
  var i;
  for (i = 0; i < 19; i++) clens.push(0);
  for (i = 0; i < hclen; i++) clens[FLATE_CLEN_ORDER_[i]] = reader.pull(3);
  var clenTree = huffman_(clens);
  var lengths = [];
  while (lengths.length < hlit + hdist) {
    var sym = decodeSymbol_(reader, clenTree);
    if (sym < 16) lengths.push(sym);
    else if (sym === 16) {
      var prev = lengths.length ? lengths[lengths.length - 1] : 0;
      var repeat = reader.pull(2) + 3;
      for (i = 0; i < repeat; i++) lengths.push(prev);
    } else if (sym === 17) {
      var zeros = reader.pull(3) + 3;
      for (i = 0; i < zeros; i++) lengths.push(0);
    } else if (sym === 18) {
      var more = reader.pull(7) + 11;
      for (i = 0; i < more; i++) lengths.push(0);
    } else throw new Error('pdf flate code length is invalid');
  }
  return { lit: huffman_(lengths.slice(0, hlit)), dist: huffman_(lengths.slice(hlit, hlit + hdist)) };
}

function inflateBlock_(reader, output, lit, dist) {
  while (true) {
    var sym = decodeSymbol_(reader, lit);
    if (sym < 256) {
      output.push(sym);
      continue;
    }
    if (sym === 256) return;
    var length = FLATE_LEN_BASE_[sym - 257] + (FLATE_LEN_EXTRA_[sym - 257] ? reader.pull(FLATE_LEN_EXTRA_[sym - 257]) : 0);
    var dsym = decodeSymbol_(reader, dist);
    var distance = FLATE_DIST_BASE_[dsym] + (FLATE_DIST_EXTRA_[dsym] ? reader.pull(FLATE_DIST_EXTRA_[dsym]) : 0);
    if (!distance || distance > output.length) throw new Error('pdf flate distance is invalid');
    for (var n = 0; n < length; n++) output.push(output[output.length - distance]);
  }
}

function inflateRaw_(data) {
  var reader = new BitReader_(data);
  var output = [];
  while (true) {
    var bfinal = reader.pull(1);
    var btype = reader.pull(2);
    if (btype === 0) {
      reader.align();
      if (reader.i + 4 > reader.data.length) throw new Error('pdf flate ended early');
      var len = reader.data[reader.i] | (reader.data[reader.i + 1] << 8);
      var nlen = reader.data[reader.i + 2] | (reader.data[reader.i + 3] << 8);
      if ((len ^ 0xffff) !== nlen) throw new Error('pdf stored block length mismatch');
      reader.i += 4;
      for (var s = 0; s < len; s++) output.push(reader.data[reader.i++]);
    } else if (btype === 1) inflateBlock_(reader, output, fixedLitTree_(), fixedDistTree_());
    else if (btype === 2) {
      var trees = dynamicTrees_(reader);
      inflateBlock_(reader, output, trees.lit, trees.dist);
    } else throw new Error('pdf flate block type is invalid');
    if (bfinal) break;
  }
  reader.align();
  return { output: output, offset: reader.i };
}

function adler32_(bytes) {
  var a = 1;
  var b = 0;
  for (var i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Inflate a PDF FlateDecode stream (zlib wrapper). */
function inflateZlib_(bytes) {
  var data = toByteArray_(bytes);
  if (data.length < 6) throw new Error('pdf flate stream is empty');
  var cmf = data[0];
  var flg = data[1];
  if ((cmf & 15) !== 8 || ((cmf << 8) + flg) % 31 !== 0) throw new Error('pdf flate header is invalid');
  if (flg & 32) throw new Error('pdf flate preset dictionary is not supported');
  var raw = inflateRaw_(data.slice(2));
  if (raw.offset + 4 > data.length) throw new Error('pdf flate checksum is missing');
  var expect = 0;
  for (var i = 0; i < 4; i++) expect = (expect << 8) + data[2 + raw.offset + i];
  if ((expect >>> 0) !== adler32_(raw.output)) throw new Error('pdf flate checksum failed');
  return raw.output;
}

function paeth_(left, up, upLeft) {
  var estimate = left + up - upLeft;
  var pa = Math.abs(estimate - left);
  var pb = Math.abs(estimate - up);
  var pc = Math.abs(estimate - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return up;
  return upLeft;
}

/** Undo a PDF PNG predictor. columns is the sample width, without the filter byte. */
function pngUnpredict_(bytes, columns, predictor) {
  var data = toByteArray_(bytes);
  var pred = Number(predictor) || 1;
  if (pred === 1) return data;
  var rowSize = columns + 1;
  if (!columns || data.length % rowSize !== 0) throw new Error('pdf predictor row is invalid');
  var out = [];
  var prev = [];
  var c;
  for (c = 0; c < columns; c++) prev.push(0);
  for (var at = 0; at < data.length; at += rowSize) {
    var filter = data[at];
    if (pred >= 10 && pred <= 14) filter = pred - 10;
    var row = [];
    for (c = 0; c < columns; c++) {
      var left = c ? row[c - 1] : 0;
      var up = prev[c];
      var upLeft = c ? prev[c - 1] : 0;
      var value = data[at + 1 + c];
      if (filter === 1) value = (value + left) & 255;
      else if (filter === 2) value = (value + up) & 255;
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 255;
      else if (filter === 4) value = (value + paeth_(left, up, upLeft)) & 255;
      else if (filter !== 0) throw new Error('pdf predictor ' + filter + ' is not supported');
      row.push(value);
    }
    for (c = 0; c < row.length; c++) out.push(row[c]);
    prev = row;
  }
  return out;
}

function readPdfObject_(text, offset, lengthOf) {
  var slice = text.slice(offset);
  var skipped = slice.match(/^[\s\0]*/);
  var start = skipped && skipped[0].length <= 32 ? skipped[0].length : 0;
  var head = slice.slice(start).match(/^(\d+)\s+(\d+)\s+obj\s*/);
  if (!head) throw new Error('bad pdf object at ' + offset);
  var bodyAt = offset + start + head[0].length;
  var preview = text.slice(bodyAt, bodyAt + 8000);
  var streamAt = preview.indexOf('stream');
  var endEarly = preview.indexOf('endobj');
  if (streamAt >= 0 && (endEarly === -1 || streamAt < endEarly)) {
    var dict = preview.slice(0, streamAt);
    var directLength = dict.match(/\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/);
    var indirectLength = dict.match(/\/Length\s+(\d+)\s+\d+\s+R/);
    var length = directLength ? Number(directLength[1]) : null;
    if (length == null && indirectLength && lengthOf) length = lengthOf(Number(indirectLength[1]));
    if (length == null) throw new Error('pdf stream length is not a direct number');
    var dataAt = bodyAt + streamAt + 'stream'.length;
    if (text.charCodeAt(dataAt) === 13) dataAt++;
    if (text.charCodeAt(dataAt) === 10) dataAt++;
    var after = dataAt + length;
    var tail = text.slice(after, after + 30);
    if (/^\s*endobj/.test(tail)) {
      // Some writers leave out `endstream`; viewers accept it, so the copy gets it back.
      return { num: Number(head[1]), body: text.slice(bodyAt, after) + '\nendstream' };
    }
    if (!/^\s*endstream/.test(tail)) throw new Error('pdf stream did not end');
    var endObj = text.indexOf('endobj', after);
    if (endObj < 0) throw new Error('pdf object did not end');
    return { num: Number(head[1]), body: text.slice(bodyAt, endObj).replace(/\s*$/, '') };
  }
  var endObjPlain = text.indexOf('endobj', bodyAt);
  if (endObjPlain < 0) throw new Error('pdf object did not end');
  return { num: Number(head[1]), body: text.slice(bodyAt, endObjPlain).replace(/\s*$/, '') };
}

function streamBytesFromBody_(body) {
  var dict = dictHead_(body);
  var lengthMatch = dict.match(/\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/);
  if (!lengthMatch) throw new Error('pdf stream length is not a direct number');
  var length = Number(lengthMatch[1]);
  var at = body.indexOf('stream');
  if (at < 0) throw new Error('pdf stream is missing');
  var dataAt = at + 'stream'.length;
  if (body.charCodeAt(dataAt) === 13) dataAt++;
  if (body.charCodeAt(dataAt) === 10) dataAt++;
  var bytes = [];
  for (var i = 0; i < length; i++) bytes.push(body.charCodeAt(dataAt + i) & 255);
  return bytes;
}

function decodeParms_(dict) {
  var predictor = 1;
  var columns = 0;
  var pred = String(dict || '').match(/\/Predictor\s+(\d+)/);
  if (pred) predictor = Number(pred[1]);
  var cols = String(dict || '').match(/\/Columns\s+(\d+)/);
  if (cols) columns = Number(cols[1]);
  return { predictor: predictor, columns: columns };
}

function readField_(bytes, at, width) {
  var value = 0;
  for (var i = 0; i < width; i++) value = (value << 8) + (bytes[at + i] & 255);
  return value >>> 0;
}

function applyXrefSection_(entries, section, override) {
  var ids = Object.keys(section);
  for (var i = 0; i < ids.length; i++) {
    if (override || !entries[ids[i]]) entries[ids[i]] = section[ids[i]];
  }
}

function readClassicXref_(text, offset) {
  var trailerAt = text.indexOf('trailer', offset);
  if (trailerAt < 0) throw new Error('pdf trailer is missing');
  var trailerEnd = text.indexOf('startxref', trailerAt + 7);
  var trailer = text.slice(trailerAt, trailerEnd < 0 ? text.length : trailerEnd);
  if (/\/Encrypt\b/.test(trailer)) throw new Error('encrypted pdfs are not merged');
  var cursor = offset + 4;
  var entries = {};
  while (cursor < trailerAt) {
    var head = text.slice(cursor).match(/^\s*(\d+)\s+(\d+)\s+/);
    if (!head) break;
    var startNum = Number(head[1]);
    var count = Number(head[2]);
    cursor += head[0].length;
    for (var i = 0; i < count; i++) {
      var line = text.slice(cursor).match(/^(\d{10})\s+(\d{5})\s+([nf])\s*/);
      if (!line) throw new Error('bad pdf xref row');
      if (line[3] === 'n') entries[startNum + i] = { offset: Number(line[1]), gen: Number(line[2]) };
      cursor += line[0].length;
    }
  }
  var rootMatch = trailer.match(/\/Root\s+(\d+)\s+\d+\s+R/);
  if (!rootMatch) throw new Error('pdf catalog is missing');
  var prevMatch = trailer.match(/\/Prev\s+(\d+)/);
  var streamMatch = trailer.match(/\/XRefStm\s+(\d+)/);
  return {
    entries: entries,
    root: Number(rootMatch[1]),
    prev: prevMatch ? Number(prevMatch[1]) : 0,
    xrefStm: streamMatch ? Number(streamMatch[1]) : 0
  };
}

function readStreamXref_(text, offset) {
  var obj = readPdfObject_(text, offset);
  var dict = dictHead_(obj.body);
  if (/\/Encrypt\b/.test(dict)) throw new Error('encrypted pdfs are not merged');
  var widthMatch = dict.match(/\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  if (!widthMatch) throw new Error('pdf xref stream has no widths');
  var widths = [Number(widthMatch[1]), Number(widthMatch[2]), Number(widthMatch[3])];
  var stride = widths[0] + widths[1] + widths[2];
  var size = Number((dict.match(/\/Size\s+(\d+)/) || [])[1]);
  if (!size) throw new Error('pdf xref stream has no size');
  var ranges = [];
  var indexMatch = dict.match(/\/Index\s*\[([^\]]*)\]/);
  if (indexMatch && indexMatch[1].trim()) {
    var parts = indexMatch[1].trim().split(/\s+/);
    for (var p = 0; p < parts.length; p += 2) ranges.push([Number(parts[p]), Number(parts[p + 1])]);
  } else ranges.push([0, size]);
  var stream = streamBytesFromBody_(obj.body);
  if (/\/FlateDecode\b/.test(dict)) stream = inflateZlib_(stream);
  var parms = decodeParms_(dict);
  if (parms.predictor > 1) stream = pngUnpredict_(stream, parms.columns || stride, parms.predictor);
  var entries = {};
  var cursor = 0;
  for (var r = 0; r < ranges.length; r++) {
    for (var n = 0; n < ranges[r][1]; n++) {
      if (cursor + stride > stream.length) throw new Error('pdf xref stream ended early');
      var type = widths[0] ? readField_(stream, cursor, widths[0]) : 1;
      var field2 = widths[1] ? readField_(stream, cursor + widths[0], widths[1]) : 0;
      var field3 = widths[2] ? readField_(stream, cursor + widths[0] + widths[1], widths[2]) : 0;
      cursor += stride;
      var id = ranges[r][0] + n;
      if (!id || type === 0) continue;
      if (type === 1) entries[id] = { offset: field2, gen: field3 };
      else if (type === 2) entries[id] = { objstm: field2, index: field3 };
      else throw new Error('pdf xref type ' + type + ' is not supported');
    }
  }
  var rootMatch = dict.match(/\/Root\s+(\d+)\s+\d+\s+R/);
  if (!rootMatch) throw new Error('pdf catalog is missing');
  var prevMatch = dict.match(/\/Prev\s+(\d+)/);
  return { entries: entries, root: Number(rootMatch[1]), prev: prevMatch ? Number(prevMatch[1]) : 0 };
}

function readXrefAt_(text, offset) {
  if (text.slice(offset, offset + 4) === 'xref') return readClassicXref_(text, offset);
  return readStreamXref_(text, offset);
}

function expandObjStm_(objects, id) {
  var body = objects[id];
  if (!body) throw new Error('pdf object stream ' + id + ' is missing');
  var dict = dictHead_(body);
  var count = Number((dict.match(/\/N\s+(\d+)/) || [])[1]);
  var first = Number((dict.match(/\/First\s+(\d+)/) || [])[1]);
  if (!count || !(first >= 0)) throw new Error('pdf object stream ' + id + ' is invalid');
  var stream = streamBytesFromBody_(body);
  if (/\/FlateDecode\b/.test(dict)) stream = inflateZlib_(stream);
  var header = bytesToLatin1_(stream.slice(0, first)).trim().split(/\s+/);
  if (header.length < count * 2) throw new Error('pdf object stream ' + id + ' header is short');
  for (var i = 0; i < count; i++) {
    var objId = Number(header[i * 2]);
    var at = first + Number(header[i * 2 + 1]);
    var end = i + 1 < count ? first + Number(header[(i + 1) * 2 + 1]) : stream.length;
    if (!(at >= 0) || end < at || end > stream.length) throw new Error('pdf object stream ' + id + ' is out of range');
    objects[objId] = bytesToLatin1_(stream.slice(at, end)).trim();
  }
}

/**
 * A PDF's objects. When its index (xref) is wrong, as viewers do, the file is
 * read from its objects themselves instead of being refused: a refused file
 * goes through Google's conversion, which can spoil or turn its pages.
 */
function parsePdf_(bytes) {
  var text = bytesToLatin1_(bytes);
  try {
    var parsed = parsePdfByIndex_(text);
    collectPdfPages_(parsed.objects, catalogPagesId_(parsed), '', [], {});
    return parsed;
  } catch (error) {
    if (/encrypted/.test(String(error && error.message))) throw error;
    var recovered = null;
    try {
      recovered = parsePdfByScan_(text);
      collectPdfPages_(recovered.objects, catalogPagesId_(recovered), '', [], {});
    } catch (ignore) {
      throw error;
    }
    return recovered;
  }
}

/** Every "N G obj" in file order; a later copy of an object wins. */
function parsePdfByScan_(text) {
  if (/\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(text)) throw new Error('encrypted pdfs are not merged');
  var objects = {};
  var root = 0;
  var start = /(?:^|[^\d])(\d+)\s+\d+\s+obj(?![A-Za-z])/g;
  var found;
  while ((found = start.exec(text))) {
    var id = Number(found[1]);
    var bodyAt = start.lastIndex;
    var streamAt = text.indexOf('stream', bodyAt);
    var endAt = text.indexOf('endobj', bodyAt);
    var body;
    if (streamAt >= 0 && (endAt < 0 || streamAt < endAt)) {
      var dataAt = streamAt + 'stream'.length;
      if (text.charCodeAt(dataAt) === 13) dataAt++;
      if (text.charCodeAt(dataAt) === 10) dataAt++;
      var dict = text.slice(bodyAt, streamAt);
      var said = dict.match(/\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/);
      var dataEnd = said ? dataAt + Number(said[1]) : -1;
      if (dataEnd < 0 || !/^\s*endstream/.test(text.slice(dataEnd, dataEnd + 30))) {
        dataEnd = text.indexOf('endstream', dataAt);
        if (dataEnd < 0) throw new Error('pdf stream did not end');
        if (text.charCodeAt(dataEnd - 1) === 10) dataEnd--;
        if (text.charCodeAt(dataEnd - 1) === 13) dataEnd--;
        if (dataEnd < dataAt) dataEnd = dataAt;
      }
      dict = /\/Length(?![A-Za-z0-9])/.test(dict)
        ? dict.replace(/\/Length\s+\d+(\s+\d+\s+R)?/, '/Length ' + (dataEnd - dataAt))
        : dict.replace('<<', '<< /Length ' + (dataEnd - dataAt));
      body = dict + 'stream\n' + text.slice(dataAt, dataEnd) + '\nendstream';
      start.lastIndex = dataEnd;
    } else {
      if (endAt < 0) throw new Error('pdf object did not end');
      body = text.slice(bodyAt, endAt).trim();
      start.lastIndex = endAt;
    }
    var kind = dictHead_(body);
    if (pdfType_(kind, 'XRef')) continue;
    if (pdfType_(kind, 'ObjStm')) {
      var held = {};
      held[id] = body;
      expandObjStm_(held, id);
      delete held[id];
      Object.keys(held).forEach(function (inner) {
        objects[inner] = held[inner];
        if (pdfType_(dictHead_(held[inner]), 'Catalog')) root = Number(inner);
      });
      continue;
    }
    objects[id] = body;
    if (pdfType_(kind, 'Catalog')) root = id;
  }
  if (!root) throw new Error('pdf catalog is missing');
  return { objects: objects, root: root };
}

function parsePdfByIndex_(text) {
  var marker = text.lastIndexOf('startxref');
  if (marker < 0) throw new Error('pdf has no startxref');
  var offsetMatch = text.slice(marker + 9).match(/\d+/);
  if (!offsetMatch) throw new Error('pdf startxref is empty');
  var entries = {};
  var root = 0;
  var offset = Number(offsetMatch[0]);
  var guard = 0;
  while (offset && guard < 8) {
    var section = readXrefAt_(text, offset);
    if (!root) root = section.root;
    applyXrefSection_(entries, section.entries, false);
    if (section.xrefStm) {
      applyXrefSection_(entries, readXrefAt_(text, section.xrefStm).entries, true);
    }
    offset = section.prev;
    guard++;
  }
  if (!root) throw new Error('pdf catalog is missing');
  var objects = {};
  var ids = Object.keys(entries);
  var n;
  function loadPlainObject_(id) {
    var key = Number(id);
    if (Object.prototype.hasOwnProperty.call(objects, key)) return objects[key];
    var entry = entries[key];
    if (!entry || entry.objstm || (!entry.offset && entry.offset !== 0)) return '';
    var obj = readPdfObject_(text, entry.offset, function (lengthId) {
      var raw = loadPlainObject_(lengthId);
      var match = String(raw || '').match(/^\s*(-?\d+)/);
      if (!match) throw new Error('pdf stream length is not a direct number');
      return Number(match[1]);
    });
    objects[key] = obj.body;
    return obj.body;
  }
  for (n = 0; n < ids.length; n++) {
    if (entries[ids[n]].objstm) continue;
    loadPlainObject_(ids[n]);
  }
  var expanded = {};
  for (n = 0; n < ids.length; n++) {
    if (!entries[ids[n]].objstm) continue;
    var streamId = entries[ids[n]].objstm;
    if (expanded[streamId] || !objects[streamId]) continue;
    if (!pdfType_(dictHead_(objects[streamId]), 'ObjStm')) continue;
    expandObjStm_(objects, streamId);
    expanded[streamId] = true;
  }
  var streamIds = {};
  for (n = 0; n < ids.length; n++) {
    if (entries[ids[n]].objstm) streamIds[entries[ids[n]].objstm] = true;
  }
  var objectIds = Object.keys(objects);
  for (n = 0; n < objectIds.length; n++) {
    if (objectIds[n] === '__expanded') continue;
    var kind = dictHead_(objects[objectIds[n]]);
    if (streamIds[objectIds[n]] || pdfType_(kind, 'XRef') || pdfType_(kind, 'ObjStm')) delete objects[objectIds[n]];
  }
  return { objects: objects, root: root };
}

function collectPdfPages_(objects, pagesId, inheritedBox, found, pageTreeIds) {
  if (pageTreeIds[pagesId]) throw new Error('pdf page tree loops');
  pageTreeIds[pagesId] = true;
  var dict = dictHead_(objects[pagesId]);
  if (!pdfType_(dict, 'Pages')) throw new Error('pdf page tree is missing');
  var from = inheritedBox && typeof inheritedBox === 'object' ? inheritedBox : { media: String(inheritedBox || ''), crop: '', rotate: '' };
  var box = {
    media: pdfBoxText_(objects, dict, 'MediaBox') || from.media,
    crop: pdfBoxText_(objects, dict, 'CropBox') || from.crop,
    rotate: pdfRotateText_(objects, dict) || from.rotate
  };
  var kids = refsInArray_(dict, 'Kids');
  // The list itself can be another object: /Kids 5 0 R.
  if (kids.length === 1 && /^\s*\[/.test(objects[kids[0]] || '')) kids = refsInArray_('/Kids ' + objects[kids[0]].trim(), 'Kids');
  for (var i = 0; i < kids.length; i++) {
    var child = objects[kids[i]];
    if (!child) throw new Error('pdf page ' + kids[i] + ' is missing');
    var childDict = dictHead_(child);
    if (pdfType_(childDict, 'Page')) found.push(pageBoxEntry_(kids[i], objects, childDict, box));
    else if (pdfType_(childDict, 'Pages')) collectPdfPages_(objects, kids[i], box, found, pageTreeIds);
    else throw new Error('pdf page tree has an unexpected node');
  }
}

function rewritePdfRefs_(body, map, pageTreeIds, newPagesId) {
  var cut = body.indexOf('stream');
  var head = cut === -1 ? body : body.slice(0, cut);
  var rest = cut === -1 ? '' : body.slice(cut);
  head = head.replace(/(\d+)\s+(\d+)\s+R/g, function (all, num, gen) {
    var id = Number(num);
    if (pageTreeIds[id]) return newPagesId + ' ' + gen + ' R';
    // The PDF standard reads a reference to an object that is not there as null.
    if (!map[id]) return 'null';
    return map[id] + ' ' + gen + ' R';
  });
  return head + rest;
}

function catalogPagesId_(parsed) {
  var objects = parsed && parsed.objects ? parsed.objects : {};
  function pagesFrom_(body) {
    if (!body) return 0;
    var dict = dictHead_(body);
    if (!pdfType_(dict, 'Catalog')) return 0;
    var pages = refsInArray_(dict, 'Pages');
    return pages.length === 1 ? pages[0] : 0;
  }
  var rootBody = objects[parsed.root];
  var fromRoot = pagesFrom_(rootBody);
  if (fromRoot) return fromRoot;
  if (rootBody && pdfType_(dictHead_(rootBody), 'Pages')) return Number(parsed.root);
  var ids = Object.keys(objects);
  for (var i = 0; i < ids.length; i++) {
    var found = pagesFrom_(objects[ids[i]]);
    if (found) return found;
  }
  throw new Error('pdf catalog is missing');
}

/**
 * A page that has a MediaBox of its own, as an array or a reference, keeps
 * it (a reference is copied with the page). Otherwise the box it inherited,
 * its CropBox or A4 is written on the page of the merged copy.
 */
function ensureMediaBox_(body, box) {
  if (/\/MediaBox(?![A-Za-z])/.test(dictHead_(body))) return body;
  if (!box) throw new Error('pdf page has no media box');
  return body.replace('<<', '<< /MediaBox [' + box + ']');
}

/**
 * The merged file has its own page tree, so a turn written on the source's
 * tree has to move to the page: without it the page lies sideways or upside down.
 */
function ensurePageRotate_(body, rotate) {
  if (!Number(rotate) || /\/Rotate(?![A-Za-z])/.test(dictHead_(body))) return body;
  return body.replace('<<', '<< /Rotate ' + rotate);
}

/** The objects the chosen pages use, so nothing of a page left out is in the merged file. */
function objectsOfPages_(objects, all, chosen) {
  var out = {};
  var skip = {};
  all.forEach(function (page) {
    skip[page.id] = true;
  });
  var queue = chosen.map(function (page) {
    skip[page.id] = false;
    return page.id;
  });
  while (queue.length) {
    var id = queue.pop();
    if (out[id] || skip[id] || !objects[id]) continue;
    out[id] = objects[id];
    var cut = objects[id].indexOf('stream');
    var refs = (cut === -1 ? objects[id] : objects[id].slice(0, cut)).match(/\d+\s+\d+\s+R/g) || [];
    for (var r = 0; r < refs.length; r++) queue.push(parseInt(refs[r], 10));
  }
  return out;
}

/**
 * One PDF built by copying page objects. Input bytes are not modified.
 * @param {Array<Array<number>|Buffer>} pdfList
 * @param {string[]=} names
 * @param {Array<number[]|null>=} keeps per input, the pages to copy; null for all
 * @return {number[]}
 */
function mergePdfBytes(pdfList, names, keeps) {
  var inputs = pdfList || [];
  if (!inputs.length) throw new Error('no pdfs to merge');
  var pages = [];
  var copied = [];
  for (var i = 0; i < inputs.length; i++) {
    var label = names && names[i] ? names[i] : 'merge input ' + (i + 1);
    if (!isPdfHeader_(inputs[i])) throw new Error(label + ' is not a pdf');
    try {
      var parsed = parsePdf_(inputs[i]);
      var treeId = catalogPagesId_(parsed);
      var found = [];
      var pageTreeIds = {};
      collectPdfPages_(parsed.objects, treeId, '', found, pageTreeIds);
      pageTreeIds[parsed.root] = false;
      var keep = {};
      var objectIds = Object.keys(parsed.objects);
      for (var k = 0; k < objectIds.length; k++) {
        var id = Number(objectIds[k]);
        if (id === parsed.root || pageTreeIds[id]) continue;
        keep[id] = parsed.objects[id];
      }
      var kept = pagesKept_(keeps && keeps[i], found.length);
      if (kept) {
        var all = found;
        found = kept.map(function (n) {
          return all[n - 1];
        });
        keep = objectsOfPages_(keep, all, found);
      }
      copied.push({ keep: keep, pages: found, pageTreeIds: pageTreeIds });
      for (var p = 0; p < found.length; p++) pages.push(found[p]);
    } catch (error) {
      var message = error && error.message ? error.message : String(error);
      throw new Error(label + ': ' + message);
    }
  }
  var nextId = 3;
  var parts = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  var objects = [];
  function pushObject(id, body) {
    var chunk = id + ' 0 obj\n' + body + '\nendobj\n';
    objects.push({ id: id, offset: parts.join('').length, chunk: chunk });
    parts.push(chunk);
  }
  var kids = [];
  for (var c = 0; c < copied.length; c++) {
    var group = copied[c];
    var map = {};
    var ids = Object.keys(group.keep);
    for (var n = 0; n < ids.length; n++) {
      map[Number(ids[n])] = nextId;
      nextId++;
    }
    for (var page = 0; page < group.pages.length; page++) {
      var oldId = group.pages[page].id;
      kids.push(map[oldId] + ' 0 R');
      var body = ensureMediaBox_(group.keep[oldId], group.pages[page].mediaBox);
      body = ensurePageRotate_(body, group.pages[page].rotate);
      body = rewritePdfRefs_(body, map, group.pageTreeIds, 2);
      if (!/\/Parent\s+\d+\s+\d+\s+R/.test(dictHead_(body))) {
        body = body.replace('<<', '<< /Parent 2 0 R');
      }
      group.keep[oldId] = body;
    }
    for (n = 0; n < ids.length; n++) {
      var sourceId = Number(ids[n]);
      var rewritten = group.keep[sourceId];
      if (group.pages.every(function (item) { return item.id !== sourceId; })) {
        rewritten = rewritePdfRefs_(rewritten, map, group.pageTreeIds, 2);
      }
      pushObject(map[sourceId], rewritten);
    }
  }
  var pagesBody = '<< /Type /Pages /Count ' + kids.length + ' /Kids [' + kids.join(' ') + '] >>';
  var catalogBody = '<< /Type /Catalog /Pages 2 0 R >>';
  var prefix = parts.join('');
  var pagesChunk = '2 0 obj\n' + pagesBody + '\nendobj\n';
  var catalogChunk = '1 0 obj\n' + catalogBody + '\nendobj\n';
  var pagesOffset = prefix.length;
  var catalogOffset = pagesOffset + pagesChunk.length;
  var bodyText = prefix + pagesChunk + catalogChunk;
  var size = nextId;
  var xref = 'xref\n0 ' + size + '\n';
  xref += '0000000000 65535 f \n';
  var offsets = { 1: catalogOffset, 2: pagesOffset };
  for (var o = 0; o < objects.length; o++) offsets[objects[o].id] = objects[o].offset;
  for (var idNum = 1; idNum < size; idNum++) {
    var at = offsets[idNum];
    if (at == null) throw new Error('pdf object ' + idNum + ' was not written');
    xref += ('0000000000' + at).slice(-10) + ' 00000 n \n';
  }
  var xrefAt = bodyText.length;
  var trailer = 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
  return toByteArray_(bodyText + xref + trailer);
}

function pdfPageCount(bytes) {
  return pdfPageBoxes(bytes).length;
}

/**
 * Each page's box and where it came from (see pageBoxEntry_).
 * @param {Array<number>|Buffer} bytes
 * @return {Array<{id: number, mediaBox: string, boxFrom: string}>}
 */
function pdfPageBoxes(bytes) {
  var parsed = parsePdf_(bytes);
  var found = [];
  collectPdfPages_(parsed.objects, catalogPagesId_(parsed), '', found, {});
  return found;
}

/**
 * Pack notes for files whose pages had no size at all and are shown as A4
 * in the merged PDF. files: {id, name, pages, defaultBoxPages} in merge order.
 * @return {Array<{id: string, name: string, note: string}>}
 */
function pageSizeNotes(files) {
  var start = 1;
  var notes = [];
  var list = files || [];
  for (var i = 0; i < list.length; i++) {
    var pages = list[i].kept ? list[i].kept.length : Number(list[i].pages) || 0;
    var missing = Number(list[i].defaultBoxPages) || 0;
    if (missing > 0 && pages > 0) {
      var range = pages > 1 ? 'pages ' + start + '-' + (start + pages - 1) : 'page ' + start;
      notes.push({
        id: list[i].id || '',
        name: list[i].name || '',
        note:
          'File ' + list[i].name + ' gives no page size; the merged PDF shows it as A4 (' + range +
          '). Check it against the original.'
      });
    }
    start += pages > 0 ? pages : 0;
  }
  return notes;
}

/** Joins two note lists; two notes on one file become one line. */
function joinNotices(first, second) {
  var out = [];
  var byId = {};
  var lists = [first || [], second || []];
  for (var l = 0; l < lists.length; l++) {
    for (var i = 0; i < lists[l].length; i++) {
      var item = lists[l][i];
      var key = item && item.id ? String(item.id) : '';
      if (key && byId[key]) {
        byId[key].note += ' ' + item.note;
        continue;
      }
      var copy = { id: item.id || '', name: item.name || '', note: item.note };
      if (key) byId[key] = copy;
      out.push(copy);
    }
  }
  return out;
}

function jpegSize_(bytes) {
  var data = toByteArray_(bytes);
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) throw new Error('not a jpeg');
  var i = 2;
  while (i + 8 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    var marker = data[i + 1];
    if (marker === 0xd8 || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xd9) break;
    if (marker >= 0xc0 && marker <= 0xc2) {
      return { height: (data[i + 5] << 8) + data[i + 6], width: (data[i + 7] << 8) + data[i + 8] };
    }
    var length = (data[i + 2] << 8) + data[i + 3];
    if (length < 2) throw new Error('bad jpeg marker');
    i += 2 + length;
  }
  throw new Error('jpeg size was not found');
}

/**
 * How far to turn a JPEG so it stands upright, from the EXIF orientation a
 * phone writes: 0, 90, 180 or 270 clockwise. A PDF viewer ignores EXIF.
 * @param {Array<number>|Buffer} bytes
 * @return {number}
 */
function jpegTurn(bytes) {
  var data = toByteArray_(bytes);
  var i = 2;
  while (i + 10 < data.length && data[i] === 0xff) {
    var marker = data[i + 1];
    if (marker === 0xda || marker === 0xd9) return 0;
    var length = (data[i + 2] << 8) + data[i + 3];
    if (length < 2) return 0;
    if (marker === 0xe1 && bytesToLatin1_(data.slice(i + 4, i + 10)) === 'Exif\u0000\u0000') {
      return exifTurn_(data.slice(i + 10, i + 2 + length));
    }
    i += 2 + length;
  }
  return 0;
}

function exifTurn_(tiff) {
  var little = tiff[0] === 0x49;
  function number(at, size) {
    var value = 0;
    for (var b = 0; b < size; b++) value = value * 256 + (tiff[little ? at + size - 1 - b : at + b] || 0);
    return value;
  }
  var ifd = number(4, 4);
  var count = number(ifd, 2);
  for (var e = 0; e < count && ifd + 2 + e * 12 + 12 <= tiff.length; e++) {
    var at = ifd + 2 + e * 12;
    if (number(at, 2) === 0x0112) return { 3: 180, 6: 90, 8: 270 }[number(at + 8, 2)] || 0;
  }
  return 0;
}

/** A one-page PDF whose only image is the JPEG bytes, turned upright. */
function jpegToPdfBytes(bytes) {
  var data = toByteArray_(bytes);
  var size = jpegSize_(data);
  var turn = jpegTurn(data);
  var sideways = turn === 90 || turn === 270;
  // The page is turned with the image, so a sideways photo still fills an upright A4.
  var pageW = sideways ? 841.89 : 595.28;
  var pageH = sideways ? 595.28 : 841.89;
  var scale = Math.min(pageW / size.width, pageH / size.height);
  var drawW = Math.round(size.width * scale * 100) / 100;
  var drawH = Math.round(size.height * scale * 100) / 100;
  var x = Math.round(((pageW - drawW) / 2) * 100) / 100;
  var y = Math.round(((pageH - drawH) / 2) * 100) / 100;
  var content = 'q\n' + drawW + ' 0 0 ' + drawH + ' ' + x + ' ' + y + ' cm\n/Im Do\nQ\n';
  var header = '%PDF-1.4\n';
  var objects = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
  objects.push(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + ']' + (turn ? ' /Rotate ' + turn : '') + ' /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>'
  );
  objects.push(
    '<< /Type /XObject /Subtype /Image /Width ' + size.width + ' /Height ' + size.height +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + data.length + ' >>\nstream\n'
  );
  objects.push('<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream');
  var out = header;
  var offsets = [0];
  for (var i = 0; i < objects.length; i++) {
    offsets.push(out.length);
    if (i === 3) {
      out += (i + 1) + ' 0 obj\n' + objects[i];
      out += bytesToLatin1_(data);
      out += '\nendstream\nendobj\n';
    } else {
      out += (i + 1) + ' 0 obj\n' + objects[i] + '\nendobj\n';
    }
  }
  var xrefAt = out.length;
  var xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (var n = 1; n < offsets.length; n++) {
    xref += ('0000000000' + offsets[n]).slice(-10) + ' 00000 n \n';
  }
  out += xref + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
  return toByteArray_(out);
}

/**
 * Replaces Comparison with the grid as plain text. clear() drops old cell formats,
 * and the text format stops Sheets reading "2026-11" as a date (a count of 7 once showed as "1900-1").
 */
function writeComparisonGrid(sheet, grid) {
  sheet.clear();
  if (!grid || !grid.length) return;
  var range = sheet.getRange(1, 1, grid.length, grid[0].length);
  range.setNumberFormat('@');
  range.setValues(grid.map(function (row) {
    return row.map(function (value) {
      return value == null ? '' : String(value);
    });
  }));
}

function writeMonthlySummary(rows, month) {
  var summary = summarizeMonth(rowsForMonth(rows, month));
  var sheet = comparisonSheet_();
  var existing = sheet.getLastRow() === 0 ? [] : sheet.getDataRange().getValues();
  var grid = withMonthlySummary(existing, summary, month);
  writeComparisonGrid(sheet, grid);
  return summary;
}

/**
 * Merges COPIES of the month's files into YYYY-MM_merged.pdf.
 * Originals are checked before and after. Copies are trashed.
 * NOT_INVOICE and DUPLICATE rows are not copied.
 * @return {{fileId: string, url: string, pages: number, name: string, originals: Array<Object>}}
 */
var MERGE_COPY_PREFIX = '__merge_copy_';

/** A temporary copy the merge made (never an original: originals are not named so). */
function isMergeCopyName(name) {
  return String(name || '').indexOf(MERGE_COPY_PREFIX) === 0;
}

/**
 * A merge that Apps Script stopped never reached its `finally`, so its
 * temporary copies stayed in the month folder. Trashes them; an original
 * (any file in `keepIds`) is never touched. Returns how many it trashed.
 */
function trashLeftoverMergeCopies_(folder, keepIds) {
  var keep = {};
  for (var k = 0; k < (keepIds || []).length; k++) keep[String(keepIds[k])] = true;
  var files;
  try {
    files = folder.searchFiles('title contains "' + MERGE_COPY_PREFIX + '" and trashed = false');
  } catch (ignore) {
    files = folder.getFiles();
  }
  var trashed = 0;
  while (files.hasNext()) {
    var file = files.next();
    if (!isMergeCopyName(file.getName()) || keep[String(file.getId())]) continue;
    try {
      file.setTrashed(true);
      trashed++;
    } catch (ignore) {
      // Another person's copy in the shared folder: they can trash it.
    }
  }
  return trashed;
}

function createMergedInvoicePdf(rows, month, options) {
  var folderId = getConfig().invoices_folder_id;
  if (!folderId) throw new Error('invoices_folder_id is empty');
  var folder = ensureMonthFolder(folderId, month);
  var selected = selectMergeFiles(rowsForMonth(rows, month));
  var keepIds = [];
  for (var s = 0; s < selected.length; s++) keepIds.push(selected[s].id);
  try {
    trashLeftoverMergeCopies_(folder, keepIds);
  } catch (ignore) {
    // Tidying only; never a reason to fail the pack.
  }
  var copies = [];
  var before = [];
  try {
    var pdfs = [];
    var names = [];
    var keeps = [];
    var spans = [];
    var i;
    for (i = 0; i < selected.length; i++) {
      var original = DriveApp.getFileById(selected[i].id);
      if (typeof noteRunStep_ === 'function') noteRunStep_('pack: merged pdf', { file: original.getName() });
      before.push({
        id: original.getId(),
        name: original.getName(),
        size: original.getSize(),
        updated: original.getLastUpdated().getTime()
      });
      var copy = original.makeCopy(MERGE_COPY_PREFIX + original.getName(), folder);
      copies.push(copy);
      names.push(original.getName());
      try {
        var ready = bytesReadyForMerge_(bytesForMergeCopy_(copy), original.getName());
        pdfs.push(ready);
        var boxes = pdfPageBoxes(ready);
        var count = boxes.length;
        var kept = pagesKept_(selected[i].keep, count);
        keeps.push(kept);
        var defaultBoxPages = 0;
        for (var b = 0; b < boxes.length; b++) {
          if (boxes[b].boxFrom === 'default' && (!kept || kept.indexOf(b + 1) >= 0)) defaultBoxPages++;
        }
        var texts = [];
        try {
          texts = extractPdfPageTexts(ready);
        } catch (ignore) {
          texts = [];
        }
        spans.push({
          id: original.getId(),
          name: original.getName(),
          pages: count,
          defaultBoxPages: defaultBoxPages,
          kept: kept,
          keepLocal: texts.length === count ? suggestedPages(texts, keywordPages(texts, getConfig())) : null
        });
      } catch (error) {
        throw new Error(original.getName() + ': ' + (error && error.message ? error.message : error));
      }
    }
    var name = options && options.name ? String(options.name) : mergedPdfName(month);
    if (!pdfs.length) return { fileId: '', url: '', pages: 0, name: name, originals: before, notices: [] };
    var merged = mergePdfBytes(pdfs, names, keeps);
    var created = folder.createFile(Utilities.newBlob(toByteArray_(merged), 'application/pdf', name));
    var previous = folder.getFilesByName(name);
    while (previous.hasNext()) {
      var oldFile = previous.next();
      if (oldFile.getId() !== created.getId()) oldFile.setTrashed(true);
    }
    for (i = 0; i < before.length; i++) {
      var again = DriveApp.getFileById(before[i].id);
      if (again.getSize() !== before[i].size || again.getLastUpdated().getTime() !== before[i].updated) {
        throw new Error('Original changed: ' + again.getName());
      }
    }
    return {
      fileId: created.getId(),
      url: created.getUrl(),
      pages: pdfPageCount(merged),
      name: name,
      originals: before,
      notices: joinNotices(multipageNotes(spans), pageSizeNotes(spans))
    };
  } finally {
    for (var c = 0; c < copies.length; c++) {
      try {
        copies[c].setTrashed(true);
      } catch (ignore) {}
    }
  }
}

/**
 * Turns a PDF our merger cannot read into a plain PDF.
 * Uses a Drive copy with OCR off. The original file is not opened here.
 */
function normalizePdfForMerge_(bytes, name) {
  if (typeof Drive === 'undefined' || !Drive.Files || typeof Drive.Files.insert !== 'function') {
    throw new Error('pdf could not be normalized');
  }
  var created = null;
  try {
    created = Drive.Files.insert(
      { title: '__merge_norm__', mimeType: 'application/vnd.google-apps.document' },
      Utilities.newBlob(toByteArray_(bytes), 'application/pdf', name || 'invoice.pdf'),
      { convert: true, ocr: false }
    );
    return DriveApp.getFileById(created.id).getAs('application/pdf').getBytes();
  } finally {
    if (created && created.id) {
      try {
        DriveApp.getFileById(created.id).setTrashed(true);
      } catch (ignore) {}
    }
  }
}

function bytesReadyForMerge_(bytes, name) {
  try {
    parsePdf_(bytes);
    return toByteArray_(bytes);
  } catch (error) {
    var normalized = normalizePdfForMerge_(bytes, name);
    parsePdf_(normalized);
    return toByteArray_(normalized);
  }
}

function bytesForMergeCopy_(file) {
  var mime = String(file.getMimeType() || '').toLowerCase();
  var raw = file.getBlob().getBytes();
  if (mime === 'application/pdf' || isPdfHeader_(raw)) return raw;
  if (mime === 'image/jpeg' || mime === 'image/jpg' || (raw.length > 2 && (raw[0] & 255) === 0xff && (raw[1] & 255) === 0xd8)) {
    return jpegToPdfBytes(raw);
  }
  return file.getBlob().getAs('application/pdf').getBytes();
}

function comparisonSheet_() {
  var sheet = openCollectorSpreadsheet_().getSheetByName('Comparison');
  if (!sheet) throw new Error('Comparison tab is missing. Run setupCollectorSheet().');
  return sheet;
}

function readAnswerKeyRows() {
  var sheet = openCollectorSpreadsheet_().getSheetByName('AnswerKey');
  if (!sheet) throw new Error('AnswerKey tab is missing. Run setupCollectorSheet().');
  if (sheet.getLastRow() < 2) return [];
  var values = sheet.getDataRange().getValues();
  var headers = values[0];
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = {};
    var blank = true;
    for (var c = 0; c < headers.length; c++) {
      var key = String(headers[c] || '').trim();
      if (!key) continue;
      row[key] = values[r][c];
      if (values[r][c] !== '' && values[r][c] != null) blank = false;
    }
    if (!blank) rows.push(row);
  }
  return rows;
}

/**
 * Writes one Comparison row per field. Replaces the previous accuracy grid.
 * @return {{rows: Array<Object>, pairs: number, unmatched: number}}
 */
function writeAccuracyReport(invoices, answerKey) {
  var report = compareInvoicesToAnswerKey(invoices, answerKey);
  var grid = comparisonGrid(report.rows);
  writeComparisonGrid(comparisonSheet_(), grid);
  return report;
}

if (typeof module !== 'undefined') {
  module.exports = {
    reviewItemLines: reviewItemLines,
    reviewItemView: reviewItemView,
    severalInvoicesText: severalInvoicesText,
    parsePageList: parsePageList,
    suggestedPages: suggestedPages,
    pagesFromNote: pagesFromNote,
    pagesKept_: pagesKept_,
    canonicalDate_: canonicalDate_,
    writeComparisonGrid: writeComparisonGrid,
    ACCURACY_FIELDS: ACCURACY_FIELDS,
    fieldValuesEqual: fieldValuesEqual,
    matchPercentNumber: matchPercentNumber,
    matchPercentsEqual: matchPercentsEqual,
    compareInvoicesToAnswerKey: compareInvoicesToAnswerKey,
    comparisonGrid: comparisonGrid,
    rowFileStem_: rowFileStem_,
    summarizeMonth: summarizeMonth,
    buildRunReportMail: buildRunReportMail,
    rowsForMonth: rowsForMonth,
    sourcesForMonthReset: sourcesForMonthReset,
    isMergeCopyName: isMergeCopyName,
    trashLeftoverMergeCopies_: trashLeftoverMergeCopies_,
    summaryGrid: summaryGrid,
    withMonthlySummary: withMonthlySummary,
    driveIdFromLink: driveIdFromLink,
    selectMergeFiles: selectMergeFiles,
    multipageNote: multipageNote,
    multipageNotes: multipageNotes,
    noticeLines_: noticeLines_,
    mergedPdfName: mergedPdfName,
    mergePdfBytes: mergePdfBytes,
    jpegToPdfBytes: jpegToPdfBytes,
    jpegTurn: jpegTurn,
    pdfPageCount: pdfPageCount,
    pdfPageBoxes: pdfPageBoxes,
    pageSizeNotes: pageSizeNotes,
    joinNotices: joinNotices,
    A4_PAGE_BOX: A4_PAGE_BOX,
    inflateZlib_: inflateZlib_,
    pngUnpredict_: pngUnpredict_
  };
}
