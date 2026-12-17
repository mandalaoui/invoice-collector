const test = require('node:test');
const assert = require('node:assert/strict');
const extract = require('../src/extract.js');
const config = require('../src/config.js');

function settings() {
  const value = config.getConfig([]);
  value.company_name = 'סטודיו דמה לבדיקות בע"מ';
  value.company_id = '990100091';
  value.month = '2026-11';
  return value;
}

// Fictional English subscription invoice, shaped like a US SaaS email invoice.
const SUBSCRIPTION_TEXT = [
  'Northwind Cloud Services LLC Invoice',
  'Invoice reference: B4F2296031',
  'Thanks for being part of Northwind Plus.',
  'Bill to',
  'billing@example.com',
  'Sample Street 1',
  'Details Summary',
  'Subscription ........ Plus (monthly) Renews on ........ Dec 02, 2026 Payment method ........ Card ending in 0000 Billing period ........ Nov 02, 2026 – Dec 02, 2026',
  'Subtotal in ILS ........ ILS73.17 Total in ILS ........ ILS73.17'
].join('\n');

test('an English subscription invoice keeps its reference, English date, and vendor without "Invoice"', () => {
  const fields = extract.extractInvoice(SUBSCRIPTION_TEXT, settings(), { senderName: 'Northwind Billing' });
  assert.equal(fields.doc_number, 'B4F2296031');
  assert.equal(fields.doc_date, '02/11/2026');
  assert.equal(fields.vendor_name, 'Northwind Cloud Services LLC');
  assert.equal(fields.total, 73.17);
  assert.equal(fields.currency, 'ILS');
});

test('English month dates read in both orders and are not taken as amounts', () => {
  const value = settings();
  assert.equal(extract.extractInvoice('Acme Ltd\nInvoice date: November 3, 2026\nTotal 10.00', value).doc_date, '03/11/2026');
  assert.equal(extract.extractInvoice('Acme Ltd\nDate 4 Nov 2026\nTotal 10.00', value).doc_date, '04/11/2026');
  assert.equal(extract.extractInvoice('Acme Ltd\nDate Sept. 9, 2026\nTotal 10.00', value).doc_date, '09/09/2026');
  // The day and year of an English date are not money.
  assert.equal(extract.extractInvoice('Acme Ltd\nTotal Nov 02, 2026 55.00', value).total, 55);
});

test('a numbered quote token still stops at the first word boundary', () => {
  const value = settings();
  assert.equal(extract.extractInvoice('Acme Ltd\nQuote Q-17\nTotal 10.00', value).doc_number, 'Q-17');
  assert.equal(extract.extractInvoice('Acme Ltd\nInvoice # INV-44190\nTotal 10.00', value).doc_number, 'INV-44190');
});

test('a trailing document word is dropped from the vendor, but a name that is only that word is not emptied', () => {
  const value = settings();
  const hebrew = extract.extractInvoice('סטודיו מרחב לדוגמה בע"מ חשבונית מס\nלכבוד לקוח\nסה"כ לתשלום 100.00', value);
  assert.equal(hebrew.vendor_name, 'סטודיו מרחב לדוגמה בע"מ');
  const receipt = extract.extractInvoice('Corner Bakery Ltd Receipt\nTotal 12.00', value);
  assert.equal(receipt.vendor_name, 'Corner Bakery Ltd');
});

test('a later document in the same file with no vendor line takes the vendor from the file, not the sender', () => {
  const pages = [
    ['מסמך דוגמה בלבד • נתונים פיקטיביים', 'ספק: סטודיו מרחב לדוגמה', 'לקוח: חברת אופק לדוגמה', 'עמוד 1 מתוך 2'].join('\n'),
    [
      'חשבונית INV-1001',
      'סכום לפני מע"מ: ₪1,500.00',
      'מע"מ: ₪270.00',
      'סה"כ לתשלום ₪1,770.00'
    ].join('\n'),
    ['קבלה לדוגמה', 'מספר קבלה REC-2001', 'תאריך 12/11/2026', 'התקבל מחברת אופק לדוגמה', 'סה"כ התקבל ₪1,770.00'].join('\n')
  ];
  const rows = extract.invoiceRowsFromText(pages.join('\f'), settings(), { senderName: 'Test Sender' }, 'm1#0');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].vendor_name, 'סטודיו מרחב לדוגמה');
  assert.equal(rows[1].doc_type, 'receipt');
  assert.equal(rows[1].doc_number, 'REC-2001');
  assert.equal(rows[1].vendor_name, 'סטודיו מרחב לדוגמה');
});

test('a single document with no vendor line still falls back to the sender name', () => {
  const rows = extract.invoiceRowsFromText('קבלה\nסה"כ 50.00', settings(), { senderName: 'Test Sender' }, 'm2#0');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].vendor_name, 'Test Sender');
});

test('a plain English "Invoice" title is a tax invoice', () => {
  const value = settings();
  assert.equal(extract.extractInvoice(SUBSCRIPTION_TEXT, value).doc_type, 'tax_invoice');
  assert.equal(extract.extractInvoice('Invoice #10482\nAcme Ltd\nTotal 10.00', value).doc_type, 'tax_invoice');
  assert.equal(extract.extractInvoice('Acme Ltd\nInvoice\nTotal 10.00', value).doc_type, 'tax_invoice');
});

test('"invoice" inside a sentence does not make a document a tax invoice', () => {
  const value = settings();
  const quote = extract.extractInvoice('Acme Ltd\nYour quote Q-17\nWe will send the invoice\nTotal 10.00', value);
  assert.equal(quote.doc_type, 'not_invoice');
  const notice = extract.extractInvoice('Acme Ltd\nThanks for your order\nYou can view the invoice in your account', value);
  assert.equal(notice.doc_type, null);
  const receipt = extract.extractInvoice('Corner Bakery Ltd Receipt\nPaid against invoice 551\nTotal 12.00', value);
  assert.equal(receipt.doc_type, 'receipt');
});

test('on a line with several dates, the date right after the date label wins', () => {
  const value = settings();
  const line =
    'Subscription .... Renews on .... Dec 02, 2026 Billing period .... Nov 02, 2026 – Dec 02, 2026 Invoice reference .... B4F2296031 Invoice date .... Nov 02, 2026 Status .... Paid';
  const fields = extract.extractInvoice('Northwind Cloud Services LLC Invoice\n' + line + '\nTotal in ILS .... ILS73.17', value);
  assert.equal(fields.doc_date, '02/11/2026');
  assert.equal(fields.doc_number, 'B4F2296031');
  // A label with its date on the next line still works.
  assert.equal(extract.extractInvoice('Acme Ltd\nתאריך\n05/11/2026\nTotal 10.00', value).doc_date, '05/11/2026');
});
