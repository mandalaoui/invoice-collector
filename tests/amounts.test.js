const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config.js');
const extract = require('../src/extract.js');

function settings() {
  const value = config.getConfig([]);
  value.month = '2026-11';
  value.company_name = 'סטודיו דמה לבדיקות בע"מ';
  value.company_id = '990100091';
  return value;
}

function fields(name) {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'amounts', name), 'utf8');
  return extract.extractInvoice(text, settings(), {});
}

test('a company id on a VAT line is not read as VAT (was 990100)', () => {
  const en = fields('buyer-vat-number-en.txt');
  assert.equal(en.vat_amount, null);
  assert.equal(en.total, 635.24);
  assert.equal(en.amount_before_vat, 635.24);
  const he = fields('company-id-on-vat-line-he.txt');
  assert.equal(he.vat_amount, null);
  assert.equal(he.total, 590);
});

test('an order code is not read as the total (was 260102)', () => {
  assert.equal(fields('order-code-receipt-he.txt').total, 1180);
});

test('a before-VAT amount that cannot fit the total is left empty (was 18)', () => {
  const doc = fields('before-vat-misread-he.txt');
  assert.equal(doc.amount_before_vat, null);
  assert.equal(doc.vat_amount, 452.52);
  assert.equal(doc.total, 2966.52);
});

test('VAT above the full-rate share of the total is left empty (was 15500)', () => {
  const doc = fields('vat-above-total-he.txt');
  assert.equal(doc.vat_amount, null);
  assert.equal(doc.total, 18290);
});

test('a row whose amounts were left empty stays REVIEW and says why', () => {
  const doc = fields('vat-above-total-he.txt');
  const decision = extract.classifyInvoice(doc, settings(), []);
  assert.equal(decision.status, 'REVIEW');
  assert.ok(decision.reasons.includes('VAT breakdown was not found'));
});

test('amounts with separators and short plain amounts still parse', () => {
  const text = [
    'חשבונית מס 55',
    'ספק דמה בע"מ',
    'סה"כ לפני מע"מ: 1000',
    'מע"מ: 180',
    'סה"כ לתשלום: 1,180.00'
  ].join('\n');
  const doc = extract.extractInvoice(text, settings(), {});
  assert.equal(doc.amount_before_vat, 1000);
  assert.equal(doc.vat_amount, 180);
  assert.equal(doc.total, 1180);
});

test('a credit note keeps its negative amounts', () => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-text', '07-credit-note-he.pdf.txt'), 'utf8');
  const doc = extract.extractInvoice(text, settings(), {});
  assert.ok(doc.total < 0, String(doc.total));
});
