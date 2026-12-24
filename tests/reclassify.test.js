const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config.js');
const extract = require('../src/extract.js');

function settings() {
  const value = config.getConfig([]);
  value.month = '2026-11';
  value.company_id = '990100091';
  return value;
}

const link = (id) => 'https://drive.google.com/file/d/' + id + '/view?usp=drivesdk';
const PLAN = 'תוכנית קומה א\nקבלה\n39 9 כניסה ראשית 8 24 0 58 5 290 150 10\nמנהלת חשבונות 10.1 m2\nחדר ישיבות 28.7 m2\n' + '110 (+ 100) '.repeat(10);
const ORDER = 'סיכום הזמנה:\nהזמנה נקלטה בהצלחה, בהמתנה לאישור סופי\nמס\' הזמנה: 1299150\nסה"כ 1,707 ₪\nחשבונית תישלח במייל נפרד';

function texts(map) {
  return (row) => (Object.prototype.hasOwnProperty.call(map, row.source) ? map[row.source] : null);
}

test('rows sorted under older rules are sorted again from the cached text, and their notes are replaced', () => {
  const rows = [
    { source: 'm1#0', file_link: link('plan'), doc_type: 'receipt', status: 'REVIEW', notes: 'vendor from sender\nreview: total was not found', auto_status: '' },
    { source: 'm2#email_body', file_link: link('order'), status: 'REVIEW', notes: 'review: low confidence', auto_status: '0:REVIEW' }
  ];
  const result = extract.reclassifyRows(rows, settings(), texts({ 'm1#0': PLAN, 'm2#email_body': ORDER }), null, '1');
  assert.deepEqual(result.changes.map((c) => [c.source, c.before, c.status, c.auto_status, c.manual]), [
    ['m1#0', 'REVIEW', 'NOT_INVOICE', '1:NOT_INVOICE', false],
    ['m2#email_body', 'REVIEW', 'NOT_INVOICE', '1:NOT_INVOICE', false]
  ]);
  // Extraction notes stay; the old sort's line is replaced by the new one.
  assert.equal(result.changes[0].notes, 'vendor from sender\nnot an invoice: an invoice word, but no total and no document number');
  assert.equal(rows[0].status, 'REVIEW', 'the input is not changed');
});

test('a status a person changed is kept; only auto_status moves to the new rules', () => {
  const rows = [{ source: 'm1#0', file_link: link('plan'), status: 'OK', notes: 'review: total was not found', auto_status: '0:REVIEW' }];
  const [change] = extract.reclassifyRows(rows, settings(), texts({ 'm1#0': PLAN }), null, '1').changes;
  assert.deepEqual(change, {
    source: 'm1#0', before: 'OK', status: 'OK', notes: 'review: total was not found', auto_status: '1:NOT_INVOICE', manual: true
  });
  // Next version: still a hand-set status, still kept.
  const again = extract.reclassifyRows([Object.assign({}, rows[0], change)], settings(), texts({ 'm1#0': PLAN }), null, '2').changes[0];
  assert.equal(again.status, 'OK');
  assert.equal(again.manual, true);
});

test('rows already on this version, rows outside the pack and rows with no cached text are left alone', () => {
  const rows = [
    { source: 'a#0', file_link: link('a'), status: 'REVIEW', auto_status: '1:REVIEW' },
    { source: 'b#0', file_link: link('b'), status: 'REVIEW', auto_status: '' },
    { source: 'c#0', file_link: link('c'), status: 'REVIEW', auto_status: '' },
    { source: 'd#email_body', file_link: '', status: 'REVIEW', auto_status: '' }
  ];
  const result = extract.reclassifyRows(rows, settings(), texts({ 'a#0': PLAN, 'b#0': PLAN }), (row) => row.source !== 'b#0', '1');
  assert.deepEqual(result.changes, []);
  assert.equal(result.skipped, 2);
});

test('a file split into several documents gets no notice, and a later copy of a file above is a duplicate', () => {
  const rows = [
    { source: 'm1#0#p1', file_link: link('split'), doc_type: 'tax_invoice', doc_number: '11', vendor_id: '514000001', total: 100, status: 'OK', auto_status: '' },
    { source: 'm1#0#p2', file_link: link('split'), doc_type: 'tax_invoice', doc_number: '12', vendor_id: '514000001', total: 50, status: 'OK', auto_status: '' },
    { source: 'm9#0', file_link: link('copy'), doc_type: 'tax_invoice', doc_number: '11', vendor_id: '514000001', total: 100, status: 'OK', auto_status: '' }
  ];
  const result = extract.reclassifyRows(rows, settings(), () => ORDER, null, '1');
  const statuses = result.rows.map((r) => r.status);
  assert.notEqual(statuses[0], 'NOT_INVOICE');
  assert.notEqual(statuses[1], 'NOT_INVOICE');
  assert.equal(statuses[2], 'NOT_INVOICE', 'one file, an order text: the notice wins');
  const dup = extract.reclassifyRows(rows.slice(0, 2).concat([Object.assign({}, rows[2], { file_link: link('split2'), source: 'm9#0#p1' }), { source: 'x#0', file_link: link('x2'), status: 'OK' }]), settings(), (row) => (row.source === 'x#0' ? null : 'חשבונית מס 11'), null, '1');
  assert.equal(dup.rows[2].status, 'DUPLICATE');
});

test('new rows get auto_status, and the pack sorts again before it is made', () => {
  assert.equal(extract.autoStatusValue('review', '3'), '3:REVIEW');
  assert.equal(extract.rowSourceKind_('m#email_body'), 'email_body');
  assert.equal(extract.rowSourceKind_('m#2#link'), 'link');
  assert.equal(extract.rowSourceKind_('m#0#p1-2'), 'attachment');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const store = main.slice(main.indexOf('function storeClientPlan_'), main.indexOf('var COLLECT_DONE_PROPERTY'));
  assert.ok(store.indexOf('fields.auto_status = autoStatusValue(fields.status)') > store.indexOf('applyClassification('));
  const publish = main.slice(main.indexOf('function publishMonth_'), main.indexOf('function reclassifyPack_'));
  assert.ok(publish.indexOf('reclassifyPack_(') < publish.indexOf('readInvoiceRows()'));
  const pack = main.slice(main.indexOf('function reclassifyPack_'));
  // From the cache only: no Gmail and no new OCR.
  assert.equal(/GmailApp|readDriveFileText|readDriveFileUncached_/.test(pack.slice(0, pack.indexOf('\n}\n') + 3)), false);
});

test('the new sort is written back by source: status, notes and auto_status only', () => {
  const sheet = require('../src/sheet.js');
  const H = config.INVOICE_HEADERS;
  const row = (source, status) => H.map((h) => (h === 'source' ? source : h === 'status' ? status : h === 'vendor_name' ? 'v' + source : ''));
  const grid = [H.slice(), row('a#0', 'REVIEW'), row('b#0', 'OK')];
  const writes = [];
  const fake = {
    getLastRow: () => grid.length,
    getRange: (r, c, rows, cols) => ({
      getValues: () => grid.slice(r - 1, r - 1 + rows).map((line) => line.slice(c - 1, c - 1 + cols)),
      setValues: (values) => {
        writes.push(H[c - 1]);
        values.forEach((v, i) => v.forEach((cell, j) => (grid[r - 1 + i][c - 1 + j] = cell)));
      }
    })
  };
  const saved = { open: global.openCollectorSpreadsheet_, headers: global.INVOICE_HEADERS };
  global.INVOICE_HEADERS = H;
  global.openCollectorSpreadsheet_ = () => ({ getSheetByName: () => fake });
  try {
    const n = sheet.writeInvoiceClassification([{ source: 'a#0', status: 'NOT_INVOICE', notes: 'not an invoice: x', auto_status: '1:NOT_INVOICE' }]);
    assert.equal(n, 1);
  } finally {
    global.openCollectorSpreadsheet_ = saved.open;
    global.INVOICE_HEADERS = saved.headers;
  }
  const at = (name) => H.indexOf(name);
  assert.equal(grid[1][at('status')], 'NOT_INVOICE');
  assert.equal(grid[1][at('notes')], 'not an invoice: x');
  assert.equal(grid[1][at('auto_status')], '1:NOT_INVOICE');
  assert.equal(grid[1][at('vendor_name')], 'va#0');
  assert.equal(grid[2][at('status')], 'OK');
  assert.deepEqual(writes.sort(), ['auto_status', 'notes', 'status']);
});

test('a row the sheet marks DUPLICATE on writing has DUPLICATE in auto_status too, so it is not taken as set by hand', () => {
  const sheet = require('../src/sheet.js');
  const existing = [{ source: 'a#0', vendor_id: '514000001', doc_number: '7', status: 'OK', auto_status: '1:OK' }];
  const [written] = sheet.planInvoiceRows(existing, [{ source: 'b#0', vendor_id: '514000001', doc_number: '7', status: 'OK', auto_status: '1:OK' }]);
  assert.equal(written.status, 'DUPLICATE');
  assert.equal(written.auto_status, '1:DUPLICATE');
});
