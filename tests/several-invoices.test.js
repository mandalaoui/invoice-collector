const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config.js');
const extract = require('../src/extract.js');
const report = require('../src/report.js');

global.reviewItemView = report.reviewItemView;
global.severalInvoicesText = report.severalInvoicesText;
global.pagesFromNote = report.pagesFromNote;
global.parsePageList = report.parsePageList;
global.canonicalDate_ = report.canonicalDate_;
global.driveIdFromLink = report.driveIdFromLink;
global.messageIdFromSource = require('../src/sheet.js').messageIdFromSource;
const review = require('../src/review.js');

function settings() {
  const value = config.getConfig([]);
  value.month = '2026-11';
  value.company_id = '990100091';
  return value;
}
const numbers = (text) => extract.invoiceNumbersIn(text, settings());
const link = (id) => 'https://drive.google.com/file/d/' + id + '/view';

// Made-up: a carpenter's file with several invoices, no page breaks in its text.
const invoice = (title, date, before, vat, total) =>
  ['נגריית הדגמה בע"מ', 'ע.מ 514000001', title, 'העתק', 'תאריך: ' + date, 'סה"כ לפני מע"מ ' + before, 'מע"מ 18% ' + vat, 'סה"כ לתשלום ' + total].join('\n');
const TWO = [
  invoice('חשבונית מס 01/000417', '05/10/2026', '1,000.00', '180.00', '1,180.00'),
  invoice('חשבונית מס 01/000431', '03/11/2026', '2,000.00', '360.00', '2,360.00')
].join('\n');

test('different invoice numbers on titles are found in each way a title is written', () => {
  assert.deepEqual(numbers(TWO), ['01/000417', '01/000431']);
  assert.deepEqual(numbers('01/000417 : מספר מס חשבונית\nא\n01/000431 : מספר מס חשבונית'), ['01/000417', '01/000431']);
  assert.deepEqual(numbers("חשבונית מס/קבלה מס' 552\nא\nחשבונית מס/קבלה מס' 553"), ['552', '553']);
  assert.deepEqual(numbers('חשבונית מס\nמספר: 20417\nא\nחשבונית מס\nהעתק\n01/020418'), ['20417', '01/020418']);
  assert.deepEqual(numbers('Tax Invoice\nInvoice number AB-1001\nx\nInvoice number AB-1002'), ['AB-1001', 'AB-1002']);
});

test('one invoice stays one: copies, more pages, ids, dates, a paid-invoice list and a credit note', () => {
  assert.deepEqual(numbers('חשבונית מס 20417 מקור\nא\nחשבונית מס 20417 העתק'), ['20417']);
  assert.deepEqual(numbers('חשבונית מס 01/000417\nא\nחשבונית מס 000417'), ['01/000417']);
  assert.deepEqual(numbers('חשבונית מס 20417\nחשבונית מס 11/2026\nחשבונית מס 990100091'), ['20417']);
  assert.deepEqual(numbers('חשבונית מס 20417\nחשבונית מס 20300 01/10/2026 1,180.00\nחשבונית מס 20301 02/10/2026 590.00'), ['20417']);
  assert.deepEqual(numbers('קבלה מספר 88\nחשבונית מס 20300\nחשבונית מס 20301'), []);
  assert.deepEqual(numbers('חשבונית זיכוי 55\nעבור חשבונית מס 20300'), []);
  assert.deepEqual(numbers('Invoice number AB-1001\nReceipt number 2222-3333'), [], 'a receipt');
});

test('a new file with several invoices is a REVIEW row that says so; one invoice is not touched', () => {
  const [row, more] = extract.invoiceRowsFromText(TWO, settings(), {}, 'm1#0');
  assert.equal(more, undefined, 'no split');
  const decision = extract.classifyInvoice(row, settings(), []);
  assert.equal(decision.status, 'REVIEW');
  assert.equal(decision.reasons[0], 'several invoices in one file: 01/000417, 01/000431');
  extract.applyClassification(row, decision, null);
  assert.match(report.reviewItemView(row).reason, /^יש בקובץ כמה חשבוניות \(01\/000417, 01\/000431\)/);
  const one = extract.invoiceRowsFromText(TWO.split('\nנגריית')[0], settings(), {}, 'm2#0')[0];
  assert.equal(extract.classifyInvoice(one, settings(), []).reasons.some((r) => /several/.test(r)), false);
});

test('a file with page breaks is still split into rows, and no row is marked for it', () => {
  const rows = extract.invoiceRowsFromText(TWO.replace('\nנגריית', '\fנגריית'), settings(), {}, 'm1#0');
  assert.equal(rows.length, 2);
  rows.forEach((row) => assert.equal(row.invoice_numbers.length, 1));
});

test('a stored row is marked at the next pack, and a decision made by a person stays', () => {
  const base = { doc_type: 'tax_invoice', doc_number: '01/000417', vendor_id: '514000001', doc_date: '2026-11-03', amount_before_vat: 1000, vat_amount: 180, total: 1180, confidence: 1, notes: '' };
  const rows = [
    Object.assign({}, base, { source: 'a#0', file_link: link('aaaaaaaaaaaa'), status: 'OK', auto_status: '2:OK' }),
    Object.assign({}, base, { source: 'b#0', doc_number: '9', file_link: link('bbbbbbbbbbbb'), status: 'OK', auto_status: '2:REVIEW' })
  ];
  const { changes } = extract.reclassifyRows(rows, settings(), () => TWO);
  assert.equal(changes[0].status, 'REVIEW');
  assert.match(changes[0].notes, /several invoices in one file/);
  assert.deepEqual([changes[1].status, changes[1].manual], ['OK', true]);
  // Pressed "invoice" after the mark: the next version keeps it.
  const again = extract.reclassifyRows([Object.assign({}, rows[0], changes[0], { status: 'OK' })], settings(), () => TWO, null, '99').changes[0];
  assert.deepEqual([again.status, again.manual], ['OK', true]);
});

test('the card names the invoices beside another reason, and once only', () => {
  const me = 'elad@example.co.il';
  const help = () => ({ fields: {}, choices: [], numbers: ['417', '431'] });
  const [card] = review.reviewPageItems([{ source: 'a#0', mailbox: me, status: 'OK', total: '', file_link: link('aaaaaaaaaaaa') }], me, help);
  assert.match(card.reason, /כמה חשבוניות \(417, 431\).*חסר סה"כ/);
  const [marked] = review.reviewPageItems([{ source: 'a#0', mailbox: me, status: 'REVIEW', notes: 'review: several invoices in one file: 417, 431', file_link: link('aaaaaaaaaaaa') }], me, help);
  assert.equal(marked.reason.split('כמה חשבוניות').length, 2);
});
