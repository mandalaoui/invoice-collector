const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../src/report.js');
const extract = require('../src/extract.js');

const link = (id) => 'https://drive.google.com/file/d/' + id + 'abcdefghij/view';

test('REVIEW and NEEDS_MANUAL rows are left out of the merged PDF and the totals, and listed apart', () => {
  const rows = [
    { status: 'OK', total: 100, vat_amount: 18, currency: 'ILS', file_link: link('ok1') },
    { status: 'REVIEW', total: 50, currency: 'ILS', file_link: link('rev1') },
    { status: 'NEEDS_MANUAL', total: 7, currency: 'ILS', file_link: link('man1') },
    { status: 'NOT_INVOICE', file_link: link('not1') },
    { status: 'DUPLICATE', file_link: link('dup1') }
  ];
  const summary = report.summarizeMonth(rows);
  assert.deepEqual(summary.included.map((r) => r.status), ['OK']);
  assert.deepEqual(summary.review.map((r) => r.status), ['REVIEW', 'NEEDS_MANUAL']);
  assert.equal(summary.excluded.length, 4);
  assert.deepEqual(summary.byCurrency.ILS, { total: 100, vat: 18, count: 1 });
  assert.equal(summary.byStatus.REVIEW, 1);
  assert.deepEqual(report.selectMergeFiles(rows).map((f) => f.id), ['ok1abcdefghij']);
});

const SETTINGS = {
  keywords_doc_type: ['tax_invoice_receipt | חשבונית מס קבלה', 'tax_invoice | חשבונית מס', 'receipt | קבלה', 'tax_invoice | חשבונית']
};

test('a floor plan that says "קבלה" (the reception room) with no total and no number is not an invoice', () => {
  const plan = 'תוכנית קומה א\nקבלה\n39 9 כניסה ראשית 8 24 0 58 5 290 150 10\nמנהלת חשבונות 10.1 m2\nחדר ישיבות 28.7 m2\n' + '110 (+ 100) '.repeat(10);
  const notice = extract.notInvoiceNotice(plan, { doc_type: 'receipt' }, SETTINGS, 'attachment');
  assert.deepEqual(notice, { status: 'NOT_INVOICE', notes: 'not an invoice: an invoice word, but no total and no document number' });
  // A receipt with a number, or with a total, stays.
  assert.equal(extract.notInvoiceNotice('קבלה\nמספר 933608470\nתודה על הקנייה, שולם בכרטיס', { doc_number: '933608470' }, SETTINGS, 'attachment'), null);
  assert.equal(extract.notInvoiceNotice('קבלה\nתשלום עבור שירות חודשי, שולם בכרטיס', { total: 120 }, SETTINGS, 'attachment'), null);
});

test('a photo with almost no text is not thrown out: it stays REVIEW, so it is out of the pack and listed', () => {
  assert.equal(extract.notInvoiceNotice('ELECTRA', {}, SETTINGS, 'attachment'), null);
});

test('an order confirmation is not an invoice unless it has a numbered invoice or receipt', () => {
  const order =
    'סיכום הזמנה:\nשלום ישראל ישראלי\nסטטוס ההזמנה הנוכחי: הזמנה נקלטה בהצלחה, בהמתנה לאישור סופי\nמס\' הזמנה: 1299150\nרמקול 3 סה"כ 1,707 ₪\nחשבונית תישלח אליך במייל נפרד';
  assert.deepEqual(extract.noticeWithoutInvoice(order), {
    status: 'NOT_INVOICE',
    notes: 'not an invoice: order confirmation without a numbered invoice or receipt'
  });
  assert.equal(extract.noticeWithoutInvoice(order + '\nחשבונית מס קבלה 40512'), null);
  assert.equal(extract.noticeWithoutInvoice('Order summary\nReceipt #2579-8933\nTotal 49.00'), null);
  assert.deepEqual(extract.noticeWithoutInvoice('Order confirmation\nThanks! Your invoice will follow.').status, 'NOT_INVOICE');
  // Mail that is not an order keeps the old rules.
  assert.equal(extract.noticeWithoutInvoice('חשבונית מס 932476384\nסה"כ לתשלום 100'), null);
});

test('?view=review lists the REVIEW files one per line, for the skill to go through', () => {
  const mailboxes = require('../src/mailboxes.js');
  assert.deepEqual(mailboxes.webRequest({ view: 'review' }), { kind: 'review', month: '' });
  assert.deepEqual(mailboxes.webRequest({ view: 'review', month: '2026-11' }), { kind: 'review', month: '2026-11' });
  assert.deepEqual(mailboxes.webRequest({ view: 'review', month: 'nov' }), { kind: 'review', month: '' });
  const lines = report.reviewItemLines([
    { vendor_name: 'מאפיית | דמה', doc_date: '2026-11-07', total: 50, currency: 'ILS', notes: 'review: total was not found\nmore', file_link: link('r1') },
    {}
  ]);
  assert.deepEqual(lines, [
    'REVIEW_COUNT=2',
    'ITEM=1 | מאפיית / דמה | 2026-11-07 | 50.00 ₪ | לא נמצא סה"כ | ' + link('r1'),
    'ITEM=2 | — | — | — | — | —'
  ]);
  assert.deepEqual(report.reviewItemLines([]), ['REVIEW_COUNT=0']);
});
