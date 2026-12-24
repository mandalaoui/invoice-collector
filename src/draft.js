/**
 * Gmail draft for the accountant.
 * This file creates and updates drafts. It does not send mail.
 */

/** The merged PDF is attached up to this size; Gmail allows 25 MB in all. */
var DRAFT_ATTACH_LIMIT_BYTES = 24 * 1024 * 1024;
var CURRENCY_SIGNS_ = { ILS: '₪', USD: '$', EUR: '€', GBP: '£' };

/** Kept for RunLog and dev checks. The draft itself has no technical lines. */
function coverageDraftLine(scanned, documents) {
  var messages = Number(scanned);
  var docs = Number(documents);
  if (!isFinite(messages) || messages < 0) messages = 0;
  if (!isFinite(docs) || docs < 0) docs = 0;
  return 'Coverage: ' + messages + ' messages scanned, ' + docs + ' documents.';
}

function draftMonthLabel_(month) {
  var parts = String(month || '').split('-');
  return parts[1] + '/' + parts[0];
}

function draftSubject_(month, companyName) {
  var company = String(companyName || '').trim();
  return 'חשבוניות ' + draftMonthLabel_(month) + (company ? ' – ' + company : '');
}

/** Subjects of older versions, so their draft is updated and not left beside a new one. */
function legacyDraftSubjects_(month) {
  return ['Invoices ' + month];
}

/** 2026-11-03, 03/11/2026 or a Date -> 03/11/2026. Anything else as it is. */
function draftDate_(value) {
  if (value == null || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    var dd = ('0' + value.getDate()).slice(-2);
    var mm = ('0' + (value.getMonth() + 1)).slice(-2);
    return dd + '/' + mm + '/' + value.getFullYear();
  }
  var text = String(value).trim();
  var iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return iso[3] + '/' + iso[2] + '/' + iso[1];
  return text;
}

function draftDateKey_(value) {
  var shown = draftDate_(value);
  var dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(shown);
  return dmy ? dmy[3] + dmy[2] + dmy[1] : '99999999';
}

/** 12812 -> 12,812.00 */
function draftMoney_(value) {
  if (value == null || value === '') return '';
  var amount = Number(value);
  if (!isFinite(amount)) return '';
  var fixed = Math.abs(amount).toFixed(2).split('.');
  var whole = fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (amount < 0 ? '-' : '') + whole + '.' + fixed[1];
}

function draftAmount_(value, currency) {
  var money = draftMoney_(value);
  if (!money) return '';
  var code = String(currency || 'ILS').trim().toUpperCase() || 'ILS';
  return money + ' ' + (CURRENCY_SIGNS_[code] || code);
}

function draftCell_(value) {
  var text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text || '—';
}

function escapeDraftHtml_(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** The documents in the pack, by date, as table rows. */
function draftTableRows_(included) {
  var rows = (included || []).slice();
  rows.sort(function (a, b) {
    var byDate = draftDateKey_(a && a.doc_date).localeCompare(draftDateKey_(b && b.doc_date));
    if (byDate) return byDate;
    return String((a && a.vendor_name) || '').localeCompare(String((b && b.vendor_name) || ''));
  });
  return rows.map(function (row) {
    var doc = row || {};
    return [
      draftCell_(doc.vendor_name),
      draftCell_(doc.doc_number),
      draftCell_(draftDate_(doc.doc_date)),
      draftCell_(draftAmount_(doc.total, doc.currency))
    ];
  });
}

/**
 * The REVIEW files, for the person who sends the draft: vendor, date and the
 * file's link. They are not in the pack or the table.
 */
function draftReviewLines_(review) {
  return (review || []).map(function (row) {
    var doc = row || {};
    var parts = [draftCell_(doc.vendor_name)];
    var date = draftDate_(doc.doc_date);
    if (date) parts.push(date);
    return { text: parts.join(', '), link: String(doc.file_link || '').trim() };
  });
}

var DRAFT_REVIEW_HEAD_ = 'לבדיקה שלך לפני השליחה: המסמכים האלה סומנו לבדיקה ולא נכללו בחבילה. ' +
  'מחליטים על כל אחד, ומוחקים את הפסקה הזו לפני השליחה.';

/** Before the link to the review page (9.18): deciding there updates this draft. */
var DRAFT_REVIEW_PAGE_ = 'הכי נוח להחליט בדף הבדיקה, והטיוטה הזו תתעדכן לבד: ';

function draftTotalLines_(summary) {
  var byCurrency = (summary && summary.byCurrency) || {};
  var codes = Object.keys(byCurrency).sort(function (a, b) {
    if (a === 'ILS') return -1;
    if (b === 'ILS') return 1;
    return a.localeCompare(b);
  });
  var lines = [];
  for (var i = 0; i < codes.length; i++) {
    var bucket = byCurrency[codes[i]] || {};
    // A currency whose documents have no total read (סה"כ $0.00) says nothing.
    if (!(Number(bucket.total) || 0)) continue;
    var line = 'סה"כ ' + (draftAmount_(bucket.total, codes[i]) || draftAmount_(0, codes[i]));
    var vat = Number(bucket.vat);
    if (isFinite(vat) && vat !== 0) line += ', מתוכו מע"מ ' + draftAmount_(vat, codes[i]);
    lines.push(line);
  }
  return lines;
}

/**
 * The draft to the accountant: an opening line, a table of the documents in
 * the pack (vendor, number, date, total) and the totals, in Hebrew, as text
 * and as HTML. The merged PDF is attached by the caller; when it is too large
 * the body says so and gives its link. No technical lines: page notes go to
 * the sheet and coverage to RunLog.
 * @param {{to: string, month: string, summary?: Object, companyName?: string, pdfUrl?: string, pdfAttached?: boolean}} input
 * @return {{to: string, subject: string, legacySubjects: string[], body: string, htmlBody: string}}
 */
function buildAccountantDraft(input) {
  var source = input || {};
  var to = String(source.to || '').trim();
  var month = String(source.month || '').trim();
  if (!to) throw new Error('accountant_email is empty');
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('month must be YYYY-MM');
  var company = String(source.companyName || '').trim();
  var summary = source.summary || {};
  var table = draftTableRows_(summary.included);
  var count = table.length;
  var opening =
    'מצורפים המסמכים' + (company ? ' של ' + company : '') + ' לחודש ' + draftMonthLabel_(month) + ': ' +
    (count === 1 ? 'מסמך אחד.' : count + ' מסמכים.');
  var pdfUrl = String(source.pdfUrl || '').trim();
  var tooLarge = !source.pdfAttached && pdfUrl ? 'הקובץ המאוחד גדול מדי לצירוף למייל. הוא בקישור הזה: ' + pdfUrl : '';
  var head = ['ספק', 'מספר מסמך', 'תאריך', 'סכום'];
  var totals = draftTotalLines_(summary);
  var closing = ['תודה,'];
  if (company) closing.push(company);
  var review = draftReviewLines_(summary.review);
  var reviewUrl = String(source.reviewUrl || '').trim();

  var text = [];
  if (review.length) {
    text.push('*** ' + DRAFT_REVIEW_HEAD_);
    if (reviewUrl) text.push(DRAFT_REVIEW_PAGE_ + reviewUrl);
    for (var r = 0; r < review.length; r++) text.push('- ' + review[r].text + (review[r].link ? ': ' + review[r].link : ''));
    text.push('***', '');
  }
  text.push('שלום,', '', opening);
  if (tooLarge) text.push(tooLarge);
  text.push('');
  if (count) {
    text.push(head.join(' | '));
    for (var i = 0; i < table.length; i++) text.push(table[i].join(' | '));
    text.push('');
  }
  for (i = 0; i < totals.length; i++) text.push(totals[i]);
  if (totals.length) text.push('');
  text = text.concat(closing);

  var cell = 'border:1px solid #ccc;padding:4px 8px;text-align:right;';
  var html = ['<div dir="rtl" style="font-family:Arial,sans-serif;text-align:right;">'];
  if (review.length) {
    html.push('<div style="border:2px solid #e0a800;background:#fff8e1;padding:8px 12px;margin-bottom:12px;">');
    html.push('<p><b>' + escapeDraftHtml_(DRAFT_REVIEW_HEAD_) + '</b></p>');
    if (reviewUrl) {
      html.push('<p>' + escapeDraftHtml_(DRAFT_REVIEW_PAGE_) + '<a href="' + escapeDraftHtml_(reviewUrl) + '">דף הבדיקה</a></p>');
    }
    html.push('<ul>');
    for (var h = 0; h < review.length; h++) {
      html.push(
        '<li>' + escapeDraftHtml_(review[h].text) +
          (review[h].link ? ' – <a href="' + escapeDraftHtml_(review[h].link) + '">פתיחה</a>' : '') + '</li>'
      );
    }
    html.push('</ul></div>');
  }
  html.push('<p>שלום,</p>');
  html.push('<p>' + escapeDraftHtml_(opening) + '</p>');
  if (tooLarge) {
    html.push(
      '<p>הקובץ המאוחד גדול מדי לצירוף למייל. הוא <a href="' + escapeDraftHtml_(pdfUrl) + '">בקישור הזה</a>.</p>'
    );
  }
  if (count) {
    html.push('<table dir="rtl" style="border-collapse:collapse;">');
    html.push(
      '<tr>' +
        head
          .map(function (h) {
            return '<th style="' + cell + 'background:#f3f3f3;">' + escapeDraftHtml_(h) + '</th>';
          })
          .join('') +
        '</tr>'
    );
    for (i = 0; i < table.length; i++) {
      html.push(
        '<tr>' +
          table[i]
            .map(function (value) {
              return '<td style="' + cell + '">' + escapeDraftHtml_(value) + '</td>';
            })
            .join('') +
          '</tr>'
      );
    }
    html.push('</table>');
  }
  for (i = 0; i < totals.length; i++) html.push('<p><b>' + escapeDraftHtml_(totals[i]) + '</b></p>');
  html.push('<p>' + closing.map(escapeDraftHtml_).join('<br>') + '</p>');
  html.push('</div>');

  return {
    to: to,
    subject: draftSubject_(month, company),
    legacySubjects: legacyDraftSubjects_(month),
    body: text.join('\n'),
    htmlBody: html.join('\n')
  };
}

function draftMatches(to, subject, candidateTo, candidateSubject) {
  var wanted = String(to || '').trim().toLowerCase();
  var actual = String(candidateTo || '').toLowerCase();
  if (!wanted || actual.indexOf(wanted) < 0) return false;
  return String(candidateSubject || '') === String(subject || '');
}

/**
 * The draft for this month and recipient is updated, also when it still has
 * the subject of an older version.
 * @param {{to: string, subject: string, legacySubjects?: string[]}} draft
 * @param {Array<{to: string, subject: string}>} existing
 * @return {{action: string, index: number}}
 */
function chooseDraftAction(draft, existing) {
  var list = existing || [];
  var subjects = [draft.subject].concat(draft.legacySubjects || []);
  for (var s = 0; s < subjects.length; s++) {
    for (var i = 0; i < list.length; i++) {
      if (draftMatches(draft.to, subjects[s], list[i].to, list[i].subject)) {
        return { action: 'update', index: i };
      }
    }
  }
  return { action: 'create', index: -1 };
}

function accountantDraftHeaders_() {
  var drafts = GmailApp.getDrafts();
  var rows = [];
  for (var i = 0; i < drafts.length; i++) {
    var message = drafts[i].getMessage();
    rows.push({
      to: message.getTo(),
      subject: message.getSubject(),
      id: drafts[i].getId(),
      draft: drafts[i]
    });
  }
  return rows;
}

/**
 * Creates a draft, or updates the draft with the same recipient and subject.
 * Never sends.
 * @param {Object} draft buildAccountantDraft() result
 * @param {Array<Blob>=} attachments
 * @return {{action: string, id: string, to: string, subject: string, attached: number}}
 */
function saveAccountantDraft(draft, attachments) {
  if (!draft || !draft.to) throw new Error('accountant_email is empty');
  var files = attachments || [];
  var options = { htmlBody: draft.htmlBody || '', attachments: files };
  var existing = accountantDraftHeaders_();
  var choice = chooseDraftAction(draft, existing);
  if (choice.action === 'update') {
    var updated = existing[choice.index].draft.update(draft.to, draft.subject, draft.body, options);
    return { action: 'update', id: updated.getId(), to: draft.to, subject: draft.subject, attached: files.length };
  }
  var created = GmailApp.createDraft(draft.to, draft.subject, draft.body, options);
  return { action: 'create', id: created.getId(), to: draft.to, subject: draft.subject, attached: files.length };
}

/**
 * The month's draft. links.pdfFileId is the merged PDF: attached when it is
 * at most DRAFT_ATTACH_LIMIT_BYTES, otherwise the body gives its link.
 * extra (coverage, notices) is not put in the draft any more.
 */
function draftMonthlyPack(summary, month, links, extra) {
  var config = getConfig();
  var attachments = [];
  var fileId = links && links.pdfFileId;
  if (fileId) {
    var file = DriveApp.getFileById(fileId);
    if (file.getSize() <= DRAFT_ATTACH_LIMIT_BYTES) attachments.push(file.getBlob());
  }
  var draft = buildAccountantDraft({
    to: config.accountant_email,
    month: month,
    summary: summary,
    companyName: config.company_name,
    pdfUrl: links && links.pdfUrl,
    pdfAttached: attachments.length > 0,
    reviewUrl: links && links.reviewUrl
  });
  return saveAccountantDraft(draft, attachments);
}

if (typeof module !== 'undefined') {
  module.exports = {
    DRAFT_ATTACH_LIMIT_BYTES: DRAFT_ATTACH_LIMIT_BYTES,
    buildAccountantDraft: buildAccountantDraft,
    coverageDraftLine: coverageDraftLine,
    draftMatches: draftMatches,
    chooseDraftAction: chooseDraftAction
  };
}
