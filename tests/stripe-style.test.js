const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config.js');
const drive = require('../src/drive.js');
const extract = require('../src/extract.js');

const pdf = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34];

function settings() {
  const value = config.getConfig([]);
  value.company_name = 'סטודיו דמה לבדיקות בע"מ';
  value.company_id = '990100091';
  value.month = '2026-11';
  return value;
}

// Fictional invoice and receipt laid out like a US card-billing service.
const INVOICE_TEXT = [
  'Invoice',
  'Invoice number B12XKQ90-0004 Date of issue November 23, 2026 Date due November 23, 2026',
  'Northwind Labs, PBC',
  '1 Sample Street',
  'Springfield, Oregon 97000 United States',
  'help@northwind.example',
  '',
  'Bill to',
  'Sample Buyer Organization',
  '$20.00 USD due November 23, 2026',
  'Description Qty Unit price Amount',
  'Plus plan',
  '1 $20.00 $20.00',
  'Subtotal $20.00 Total $20.00 Amount due $20.00 USD',
  'B12XKQ90-0004 · $20.00 USD due November 23, 2026 Page 1 of 1'
].join('\n');

const RECEIPT_TEXT = [
  'Receipt',
  'Invoice number B12XKQ90-0004 Receipt number 1111-2222-3333 Date paid November 23, 2026',
  'Northwind Labs, PBC',
  '1 Sample Street',
  'Bill to',
  'Sample Buyer Organization',
  '$20.00 paid on November 23, 2026',
  'Subtotal $20.00 Total $20.00 Amount paid $20.00'
].join('\n');

test('a title line "Invoice" is not the vendor, and a PBC company is', () => {
  const fields = extract.extractInvoice(INVOICE_TEXT, settings(), { senderName: 'Northwind Labs, PBC' });
  assert.equal(fields.vendor_name, 'Northwind Labs, PBC');
  assert.equal(fields.doc_type, 'tax_invoice');
  assert.equal(fields.doc_date, '23/11/2026');
  assert.equal(fields.total, 20);
  assert.equal(fields.currency, 'USD');
});

test('a number with a dashed suffix is kept whole', () => {
  assert.equal(extract.extractInvoice(INVOICE_TEXT, settings()).doc_number, 'B12XKQ90-0004');
  assert.equal(extract.extractInvoice('Acme Ltd\nInvoice # INV-2026-001\nTotal 10.00', settings()).doc_number, 'INV-2026-001');
});

test('a receipt takes its own receipt number, not the invoice number it pays', () => {
  const fields = extract.extractInvoice(RECEIPT_TEXT, settings());
  assert.equal(fields.doc_type, 'receipt');
  assert.equal(fields.doc_number, '1111-2222-3333');
  assert.equal(fields.vendor_name, 'Northwind Labs, PBC');
});

test('without a vendor id, the same vendor, type, number and total is a duplicate', () => {
  const value = settings();
  const first = Object.assign(extract.extractInvoice(INVOICE_TEXT, value), { confidence: 0.9 });
  const again = Object.assign(extract.extractInvoice(INVOICE_TEXT, value), { confidence: 0.9 });
  assert.equal(extract.classifyInvoice(again, value, [first]).status, 'DUPLICATE');
  // The receipt for the same payment is its own document.
  const receipt = Object.assign(extract.extractInvoice(RECEIPT_TEXT, value), { confidence: 0.9 });
  assert.notEqual(extract.classifyInvoice(receipt, value, [first]).status, 'DUPLICATE');
  // Another month's invoice with a different total is not a duplicate.
  const other = Object.assign({}, first, { total: 25 });
  assert.notEqual(extract.classifyInvoice(other, value, [first]).status, 'DUPLICATE');
});

test('a quoted sender name loses both quotes', () => {
  assert.equal(drive.displayNameFromHeader('"Northwind Labs, PBC" <billing@northwind.example>'), 'Northwind Labs, PBC');
  assert.equal(drive.displayNameFromHeader('Plain Name <a@b.example>'), 'Plain Name');
});

test('images and a bare /download page are not invoice links', () => {
  const links = drive.findInvoiceLinks(
    [
      'https://cdn.example/emails/invoices_invoice_illustration.png',
      'https://app.example/download',
      'https://pay.example/invoice/abc/pdf',
      'https://cdn.example/nov.pdf'
    ].join('\n')
  );
  assert.deepEqual(links, ['https://pay.example/invoice/abc/pdf', 'https://cdn.example/nov.pdf']);
});

test('a message with invoice attachments does not also follow its links', () => {
  const message = {
    id: 'm-att',
    threadId: 't-att',
    from: '"Northwind Labs, PBC" <billing@northwind.example>',
    dateYmd: '2026-11-23',
    subject: 'Your receipt',
    body: 'Download invoice https://pay.example/invoice/abc/pdf and receipt https://pay.example/receipts/abc.pdf',
    attachments: [
      { name: 'Invoice-B12XKQ90-0004.pdf', mime: 'application/pdf', index: 0 },
      { name: 'Receipt-1111-2222-3333.pdf', mime: 'application/pdf', index: 1 }
    ]
  };
  const responses = {
    'm-att': {
      'https://pay.example/invoice/abc/pdf': { status: 200, contentType: 'application/pdf', bytes: pdf },
      'https://pay.example/receipts/abc.pdf': { status: 200, contentType: 'application/pdf', bytes: pdf }
    }
  };
  const plans = drive.buildCollectWork([message], responses, extract.noticeWithoutInvoice).plans;
  assert.equal(plans.filter((plan) => plan.source === 'attachment').length, 2);
  assert.equal(plans.filter((plan) => plan.source === 'link').length, 0);
  assert.equal(plans.filter((plan) => plan.rowOnly).length, 0);
});
