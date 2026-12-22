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

function sample(name) {
  return fs.readFileSync(path.join(__dirname, 'fixtures', 'not-invoice', name), 'utf8');
}

function judge(text, source) {
  const cfg = settings();
  const fields = extract.extractInvoice(text, cfg, {});
  return extract.notInvoiceNotice(text, fields, cfg, source || 'attachment');
}

test('a long spec chapter with amounts but no invoice title is not an invoice', () => {
  const chapter = Array(60).fill(sample('spec-chapter.txt')).join('\n');
  assert.ok(chapter.length > 15000);
  const notice = judge(chapter);
  assert.equal(notice.status, 'NOT_INVOICE');
  assert.match(notice.notes, /long document without an invoice title/);
});

test('a plan sheet with no invoice title and no total is not an invoice', () => {
  const notice = judge(sample('plan-sheet.txt'));
  assert.equal(notice.status, 'NOT_INVOICE');
  assert.match(notice.notes, /no invoice title and no total/);
});

test('a mail that asks for an invoice is not an invoice, even with an amount in it', () => {
  const notice = judge(sample('mail-asking-invoice.txt'), 'email_body');
  assert.equal(notice.status, 'NOT_INVOICE');
  assert.match(notice.notes, /mail text/);
});

test('an invoice in visual order (reversed Hebrew) is still kept', () => {
  assert.equal(judge(sample('reversed-invoice.txt')), null);
});

test('a file that was barely read stays for review instead of being thrown out', () => {
  assert.equal(judge(''), null);
  assert.equal(judge('100.00\nש"ח'), null);
});

test('every invoice fixture is kept, and the body invoice passes as a mail body', () => {
  const dir = path.join(__dirname, 'fixtures', 'ocr-text');
  const kept = [
    '01-tax-invoice-receipt-he.pdf.txt',
    '02-saas-invoice-en.pdf.txt',
    '03-tax-invoice-allocation-he.pdf.txt',
    '04-scanned-receipt-he.pdf.txt',
    '05-photo-receipt.jpg.txt',
    '07-credit-note-he.pdf.txt'
  ];
  for (const name of kept) {
    assert.equal(judge(fs.readFileSync(path.join(dir, name), 'utf8')), null, name);
  }
  const body = fs.readFileSync(path.join(dir, '06-email-body-invoice.html.txt'), 'utf8');
  assert.equal(judge(body, 'email_body'), null);
});

test('a NOT_INVOICE notice wins over the rule check and says why in notes', () => {
  const fields = { doc_type: null, total: null, notes: '' };
  const notice = judge(sample('plan-sheet.txt'));
  extract.applyClassification(fields, extract.classifyInvoice(fields, settings(), []), notice);
  assert.equal(fields.status, 'NOT_INVOICE');
  assert.match(fields.notes, /^not an invoice: /);
});
