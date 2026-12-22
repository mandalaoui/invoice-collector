const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config.js');
const extract = require('../src/extract.js');
const sheet = require('../src/sheet.js');
const report = require('../src/report.js');
const mailboxes = require('../src/mailboxes.js');

const OFFICE = 'office@example.co.il';
const ELAD = 'elad@example.co.il';
const BAR = 'bar@example.co.il';

function settings() {
  const value = config.getConfig([]);
  value.month = '2026-11';
  value.company_id = '990100091';
  return value;
}

function link(id) {
  return 'https://drive.google.com/file/d/' + id + '/view?usp=drivesdk';
}

/** What storeClientPlan_ does for one row: classify against every stored row, then store it. */
function store(rows, fields) {
  const decision = extract.classifyInvoice(fields, settings(), rows);
  extract.applyClassification(fields, decision, null);
  rows.push(fields);
  return fields;
}

function invoice(mailbox, overrides) {
  return Object.assign(
    {
      vendor_name: 'נגריית דמה בע"מ',
      vendor_id: '990100075',
      doc_type: 'tax_invoice',
      doc_number: '2026115',
      doc_date: '2026-11-03',
      amount_before_vat: 1000,
      vat_amount: 180,
      total: 1180,
      currency: 'ILS',
      confidence: 0.9,
      notes: '',
      mailbox: mailbox
    },
    overrides
  );
}

test('one invoice that reached three mailboxes goes to the accountant once', () => {
  const rows = [];
  // The same attachment: Drive keeps one file, so all three rows point to it.
  store(rows, invoice(OFFICE, { source: 'm-office#0', file_link: link('shared1') }));
  store(rows, invoice(ELAD, { source: 'm-elad#0', file_link: link('shared1') }));
  store(rows, invoice(BAR, { source: 'm-bar#0', file_link: link('shared1') }));
  assert.deepEqual(
    rows.map((r) => r.status),
    ['OK', 'DUPLICATE', 'DUPLICATE']
  );
  assert.equal(rows[1].notes, 'duplicate: same file, first in ' + OFFICE);
  assert.equal(rows[2].notes, 'duplicate: same file, first in ' + OFFICE);
  let sent = 0;
  for (const me of [OFFICE, ELAD, BAR]) {
    sent += report.summarizeMonth(mailboxes.rowsForPack(rows, [me])).included.length;
  }
  assert.equal(sent, 1);
});

test('a copy saved under another name is still found by vendor id and number', () => {
  const rows = [];
  store(rows, invoice(ELAD, { source: 'm1#0', file_link: link('a') }));
  const again = store(rows, invoice(BAR, { source: 'm2#0', file_link: link('b'), vendor_name: 'Elad' }));
  assert.equal(again.status, 'DUPLICATE');
  assert.match(again.notes, /same vendor id and document number, first in elad@/);
});

test('without a vendor id, the same number, type and total is one document even when the names differ', () => {
  const rows = [];
  const first = { vendor_id: '', vendor_name: 'Northwind Models, Inc.', doc_type: 'tax_invoice', doc_number: 'DUMMY-0004', total: 635.24, confidence: 0.9 };
  store(rows, Object.assign({ source: 'a#0', file_link: link('x'), mailbox: ELAD }, first));
  // Bar got it forwarded: the vendor name fell back to the sender's name.
  const forwarded = store(rows, Object.assign({}, first, { source: 'b#0', file_link: link('y'), mailbox: BAR, vendor_name: 'Elad Shina' }));
  assert.equal(forwarded.status, 'DUPLICATE');
  // The receipt for the same payment has its own number and stays.
  const receipt = store(rows, Object.assign({}, first, { source: 'b#1', file_link: link('z'), mailbox: BAR, doc_type: 'receipt', doc_number: '1111-2222' }));
  assert.notEqual(receipt.status, 'DUPLICATE');
});

test('documents split from one file are not duplicates of each other, but the same pages in another mailbox are', () => {
  const rows = [];
  store(rows, invoice(ELAD, { source: 'm1#0#p1-2', file_link: link('pack'), doc_number: '11' }));
  const second = store(rows, invoice(ELAD, { source: 'm1#0#p3', file_link: link('pack'), doc_number: '12' }));
  assert.notEqual(second.status, 'DUPLICATE');
  const copy = store(rows, invoice(BAR, { source: 'm9#0#p1-2', file_link: link('pack'), doc_number: '' }));
  assert.equal(copy.status, 'DUPLICATE');
  assert.match(copy.notes, /same file/);
});

test('when the first mailbox runs again, its new row stays the original', () => {
  const rows = [];
  store(rows, invoice(ELAD, { source: 'm-elad#0', file_link: link('s') }));
  store(rows, invoice(BAR, { source: 'm-bar#0', file_link: link('s') }));
  // Elad's run rewrites his row (a new extract version): his old row is gone,
  // Bar's DUPLICATE row is left, and it must not make Elad's row a duplicate too.
  rows.splice(0, 1);
  const rewritten = store(rows, invoice(ELAD, { source: 'm-elad#0', file_link: link('s') }));
  assert.notEqual(rewritten.status, 'DUPLICATE');
  const written = sheet.planInvoiceRows(rows.slice(0, 1), [invoice(ELAD, { source: 'm-elad#0', status: 'OK' })]);
  assert.equal(written[0].status, 'OK');
});

test('a NOT_INVOICE row is never the original of a real invoice', () => {
  const rows = [invoice(ELAD, { source: 'm1#0', file_link: link('n'), status: 'NOT_INVOICE' })];
  const real = store(rows, invoice(BAR, { source: 'm2#0', file_link: link('n') }));
  assert.notEqual(real.status, 'DUPLICATE');
});
