const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const draft = require('../src/draft.js');

const summary = {
  documents: 5,
  included: [
    { vendor_name: 'נגריית דמה בע"מ', doc_number: '2026115', doc_date: '2026-11-05', total: 11800, currency: 'ILS' },
    { vendor_name: 'Northwind Models, Inc.', doc_number: 'DUMMY-0004', doc_date: new Date(2026, 10, 3), total: 49, currency: 'USD' },
    { vendor_name: 'מאפיית <דמה>', doc_number: '', doc_date: '', total: 1012, currency: 'ILS' }
  ],
  byCurrency: { ILS: { total: 12812, vat: 1926 }, USD: { total: 49, vat: 0 } },
  byStatus: { OK: 2, REVIEW: 1, NOT_INVOICE: 1, DUPLICATE: 1 }
};

function built(extra) {
  return draft.buildAccountantDraft(
    Object.assign(
      {
        to: 'accountant@example.com',
        month: '2026-11',
        summary: summary,
        companyName: 'סטודיו דמה בע"מ',
        pdfUrl: 'https://drive.google.com/file/d/pdf123/view',
        pdfAttached: true
      },
      extra
    )
  );
}

test('the draft is never sent: draft.js only creates and updates drafts', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'draft.js'), 'utf8');
  assert.equal(source.indexOf('sendEmail'), -1);
  assert.equal(source.indexOf('MailApp'), -1);
  assert.equal(/\.send\(/.test(source), false);
  assert.throws(() => draft.buildAccountantDraft({ to: '', month: '2026-11' }), /accountant_email/);
  assert.throws(() => draft.buildAccountantDraft({ to: 'a@example.com', month: 'November' }), /YYYY-MM/);
});

test('a Hebrew body: opening line, a table by date, totals per currency', () => {
  const mail = built();
  assert.equal(mail.subject, 'חשבוניות 11/2026 – סטודיו דמה בע"מ');
  const lines = mail.body.split('\n');
  assert.equal(lines[0], 'שלום,');
  assert.equal(lines[2], 'מצורפים המסמכים של סטודיו דמה בע"מ לחודש 11/2026: 3 מסמכים.');
  const table = lines.slice(lines.indexOf('ספק | מספר מסמך | תאריך | סכום') + 1, lines.indexOf('ספק | מספר מסמך | תאריך | סכום') + 4);
  assert.deepEqual(table, [
    'Northwind Models, Inc. | DUMMY-0004 | 03/11/2026 | 49.00 $',
    'נגריית דמה בע"מ | 2026115 | 05/11/2026 | 11,800.00 ₪',
    'מאפיית <דמה> | — | — | 1,012.00 ₪'
  ]);
  assert.ok(lines.includes('סה"כ 12,812.00 ₪, מתוכו מע"מ 1,926.00 ₪'));
  assert.ok(lines.includes('סה"כ 49.00 $'));
  assert.deepEqual(lines.slice(-2), ['תודה,', 'סטודיו דמה בע"מ']);
});

test('no technical lines in the draft, and the PDF link only when it is not attached', () => {
  const mail = built({ coverage: { scanned: 40, documents: 12 }, notices: ['File x has 5 pages; pages to keep: check manually'] });
  for (const word of ['Folder:', 'Sheet:', 'PDF:', 'Coverage:', 'pages to keep', 'status_', 'total_ILS', 'REVIEW']) {
    assert.equal(mail.body.indexOf(word), -1, word);
    assert.equal(mail.htmlBody.indexOf(word), -1, word);
  }
  assert.equal(mail.body.indexOf('pdf123'), -1);
  const large = built({ pdfAttached: false });
  assert.ok(large.body.includes('הקובץ המאוחד גדול מדי לצירוף למייל. הוא בקישור הזה: https://drive.google.com/file/d/pdf123/view'));
  assert.ok(large.htmlBody.includes('href="https://drive.google.com/file/d/pdf123/view"'));
});

test('the HTML body is right to left and escapes what came from documents', () => {
  const html = built().htmlBody;
  assert.ok(html.startsWith('<div dir="rtl"'));
  assert.ok(html.includes('<table dir="rtl"'));
  assert.ok(html.includes('מאפיית &lt;דמה&gt;'));
  assert.equal(html.includes('<דמה>'), false);
});

test('one document reads as one, and an empty pack has no table', () => {
  const one = built({ summary: { included: [summary.included[0]], byCurrency: { ILS: { total: 11800, vat: 1800 } } } });
  assert.ok(one.body.includes(': מסמך אחד.'));
  const none = built({ summary: { included: [], byCurrency: {} } });
  assert.equal(none.body.indexOf('ספק |'), -1);
  assert.equal(none.htmlBody.indexOf('<table'), -1);
});

test('a second run updates the draft, also one saved with the old English subject', () => {
  const mail = built();
  const existing = [
    { to: 'Other <other@example.com>', subject: mail.subject },
    { to: 'Accountant <accountant@example.com>', subject: 'Invoices 2026-11' }
  ];
  assert.deepEqual(draft.chooseDraftAction(mail, existing), { action: 'update', index: 1 });
  existing.push({ to: 'accountant@example.com', subject: mail.subject });
  assert.deepEqual(draft.chooseDraftAction(mail, existing), { action: 'update', index: 2 });
  assert.equal(draft.chooseDraftAction(mail, []).action, 'create');
  const otherMonth = built({ month: '2026-10' });
  assert.equal(draft.chooseDraftAction(otherMonth, existing).action, 'create');
});

test('the attachment limit stays under Gmail\'s 25 MB', () => {
  assert.ok(draft.DRAFT_ATTACH_LIMIT_BYTES < 25 * 1024 * 1024);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'draft.js'), 'utf8');
  assert.match(source, /getSize\(\) <= DRAFT_ATTACH_LIMIT_BYTES/);
  for (const file of ['main.js', 'menu.js']) {
    const caller = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
    assert.match(caller, /pdfFileId: pdf\.fileId/, file);
  }
});

test('a currency with no total read has no total line', () => {
  const mail = built({ summary: { included: [summary.included[0]], byCurrency: { ILS: { total: 25, vat: 0 }, USD: { total: 0, vat: 0 } } } });
  assert.ok(mail.body.includes('סה"כ 25.00 ₪'));
  assert.equal(mail.body.includes('$'), false);
});

test('REVIEW files are not in the table: a marked block at the top lists them, with links, to decide and delete', () => {
  const review = [
    { vendor_name: 'מאפיית <דמה>', doc_date: '2026-11-07', total: 50, status: 'REVIEW', file_link: 'https://drive.google.com/file/d/r1/view' },
    { vendor_name: '', doc_date: '', status: 'REVIEW', file_link: '' }
  ];
  const withReview = built({ summary: Object.assign({}, summary, { review }) });
  const lines = withReview.body.split('\n');
  assert.match(lines[0], /^\*\*\* לבדיקה שלך לפני השליחה: .*לא נכללו בחבילה\. .*מוחקים את הפסקה הזו לפני השליחה\.$/);
  assert.equal(lines[1], '- מאפיית <דמה>, 07/11/2026: https://drive.google.com/file/d/r1/view');
  assert.equal(lines[2], '- —');
  assert.equal(lines[3], '***');
  assert.equal(lines[5], 'שלום,');
  // The table and the count are the pack only.
  assert.equal(withReview.body.includes('3 מסמכים.'), true);
  assert.equal(withReview.body.split('מאפיית <דמה>').length - 1, 2, 'once in the table (included), once in the block');
  const html = withReview.htmlBody;
  assert.ok(html.indexOf('background:#fff8e1') < html.indexOf('<p>שלום,</p>'));
  assert.ok(html.includes('מאפיית &lt;דמה&gt;, 07/11/2026 – <a href="https://drive.google.com/file/d/r1/view">פתיחה</a>'));
  // No REVIEW rows: no block.
  assert.equal(built().body.startsWith('שלום,'), true);
  assert.equal(built().htmlBody.includes('fff8e1'), false);
});
