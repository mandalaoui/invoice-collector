const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config.js');
const extract = require('../src/extract.js');

function settings() {
  const value = config.getConfig([]);
  value.month = '2026-11';
  value.company_name = 'חברת בדיקה בע"מ';
  value.company_id = '990100091';
  return value;
}

test('a REVIEW row carries every reason in notes', () => {
  const fields = {
    doc_type: 'tax_invoice',
    doc_number: '17',
    total: 1180,
    amount_before_vat: 1000,
    vat_amount: 100,
    confidence: 0.4,
    notes: 'pages 1-2'
  };
  const decision = extract.classifyInvoice(fields, settings(), []);
  extract.applyClassification(fields, decision, null);
  assert.equal(fields.status, 'REVIEW');
  const lines = fields.notes.split('\n');
  assert.equal(lines[0], 'pages 1-2');
  assert.match(lines[1], /^review: /);
  assert.ok(lines[1].includes('total does not equal amount before VAT plus VAT'));
  assert.ok(lines[1].includes('low confidence'));
});

test('an OK row gets no note, and a duplicate says why', () => {
  const ok = { notes: '' };
  extract.applyClassification(ok, { status: 'OK', reasons: [] }, null);
  assert.equal(ok.status, 'OK');
  assert.equal(ok.notes, '');
  const dup = {};
  extract.applyClassification(dup, { status: 'DUPLICATE', reasons: ['same vendor id and document number'] }, null);
  assert.equal(dup.notes, 'duplicate: same vendor id and document number');
});

test('a notice wins over the rule check and keeps only its own note', () => {
  const fields = { notes: '' };
  extract.applyClassification(fields, { status: 'REVIEW', reasons: ['total was not found'] }, {
    status: 'NOT_INVOICE',
    notes: 'check for invoice'
  });
  assert.equal(fields.status, 'NOT_INVOICE');
  assert.equal(fields.notes, 'check for invoice');
});

test('the client save path writes the reasons, not only the status', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const store = source.slice(source.indexOf('function storeClientPlan_'), source.indexOf('function collectClientMonth'));
  assert.ok(store.includes('applyClassification(fields, classifyInvoice(fields, settings, existing), notice)'));
  assert.equal(store.includes('classifyInvoice(fields, settings, existing).status'), false);
});
