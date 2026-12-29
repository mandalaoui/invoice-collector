const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config.js');
const extract = require('../src/extract.js');
const sheet = require('../src/sheet.js');
const report = require('../src/report.js');

function settings() {
  const value = config.getConfig([]);
  value.month = '2026-11';
  value.company_id = '990100091';
  return value;
}
const read = (text) => extract.extractInvoice(text, settings(), {});
const link = 'https://drive.google.com/file/d/madeupfileidmadeupfileid/view';

test('a date with dashes or a short year reaches the sheet', () => {
  for (const text of ['03-11-2026', '03-11-26', '3.11.26', '03/11/26', '2026-11-03']) {
    const date = sheet.sheetDateValue(text);
    assert.equal([date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-'), '2026-11-3', text);
  }
  assert.equal(sheet.sheetDateValue('31/13/26'), '');
  assert.equal(sheet.sheetDateValue('03/11/202'), '');
  assert.equal(report.rowsForMonth([{ doc_date: '03-10-26' }, { doc_date: '03-11-26' }], '2026-11').length, 1);
});

test('the number on the title is the document number', () => {
  assert.equal(read('חשבונית מס 20417 מקור\nמספר ע.מ. 990100075').doc_number, '20417');
  assert.equal(read("חשבונית מס/קבלה מס' 552\nסה\"כ 10.00").doc_number, '552');
  assert.equal(read('העתק 26/000417: מספר מס חשבונית').doc_number, '26/000417');
  assert.notEqual(read('חשבונית מס 11/2026\nשורה').doc_number, '11/2026');
});

test('a total with no known label is read from a לתשלום line, only on an invoice and only when it is clear', () => {
  const line = 'לתשלום כללי: .אלפים מאות שקלים 12,345.60';
  assert.equal(read('חשבונית מס 20417\n' + line).total, 12345.6);
  assert.equal(read('שלום רב\n' + line).total, null);
  assert.equal(read('חשבונית מס 20417\n' + line + '\nלתשלום עד סוף החודש 99.00').total, null);
  assert.equal(read("חברה בע''מ\nחשבונית מס 20417\nסה''כ לתשלום 118.00").total, 118);
});

test('empty cells are filled from the saved text; values, decisions and other months are left alone', () => {
  const text = 'חשבונית מס 20417 מקור\nתאריך: 03-11-26\nסה"כ לפני מע"מ 100.00\nמע"מ 18% 18.00\nסה"כ לתשלום 118.00';
  const row = (extra) => ({ source: 'a#0', file_link: link, status: 'OK', auto_status: '1:REVIEW', ...extra });
  const fill = (extra, body) => extract.fillEmptyFields([row(extra)], settings(), () => body || text, () => true);
  const [all] = fill({});
  assert.equal(all.fields.total, 118);
  assert.equal(all.fields.vat_amount, 18);
  assert.equal(all.fields.doc_number, '20417');
  assert.equal(all.fields.doc_date, '03-11-26');
  assert.equal('status' in all.fields, false);
  const [typed] = fill({ total: 500, doc_number: 'X1' });
  assert.equal('total' in typed.fields || 'vat_amount' in typed.fields || 'doc_number' in typed.fields, false);
  assert.equal('doc_date' in fill({}, text.replace('03-11-26', '03-10-26'))[0].fields, false);
  assert.deepEqual(fill({ status: 'NOT_INVOICE' }), []);
  assert.deepEqual(fill({ source: 'a#0#p7-9' }), []);
});

test('filled cells are written once, and a cell with a value is not touched', () => {
  const head = config.INVOICE_HEADERS;
  const line = head.map(() => '');
  line[head.indexOf('source')] = 'a#0';
  line[head.indexOf('total')] = 500;
  line[head.indexOf('status')] = 'OK';
  const values = [head.slice(), line];
  const cell = (r, c) => ({ getValues: () => [head.slice()], setNumberFormat() { return this; }, setValue(v) { values[r - 1][c - 1] = v; } });
  const saved = {};
  const fakes = {
    INVOICE_HEADERS: head,
    openCollectorSpreadsheet_: () => ({ getSheetByName: () => ({ getLastRow: () => 2, getLastColumn: () => head.length, getMaxColumns: () => head.length, getDataRange: () => ({ getValues: () => values.map((v) => v.slice()) }), getRange: cell }) })
  };
  for (const key of Object.keys(fakes)) { saved[key] = global[key]; global[key] = fakes[key]; }
  try {
    const fills = [{ source: 'a#0', fields: { total: 118, doc_date: '03-11-26', doc_number: '20417' } }];
    assert.equal(sheet.writeFilledFields(fills), 2);
    assert.equal(sheet.writeFilledFields(fills), 0);
  } finally {
    for (const key of Object.keys(fakes)) global[key] = saved[key];
  }
  assert.equal(line[head.indexOf('total')], 500);
  assert.equal(line[head.indexOf('doc_number')], '20417');
  assert.equal(line[head.indexOf('status')], 'OK');
});

test('a long document that only mentions an invoice is not one; a long bill with a total and a date is', () => {
  const long = 'חשבונית מס תוגש לפי החוזה\nמספר 1234\n' + 'סעיף כללי בחוזה '.repeat(1200);
  assert.match(extract.notInvoiceNotice(long, { doc_number: '1234' }, settings(), 'attachment').notes, /long document/);
  assert.equal(extract.notInvoiceNotice(long, { doc_number: '1234', total: 5, doc_date: '03/11/2026' }, settings(), 'attachment'), null);
});

test('a PDF with a broken index or page list is read from its objects; an encrypted one is refused', () => {
  const pdf = (o) => {
    const ob = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /Rotate 180 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>', 4: '<< /Length 3 >>\nstream\nq Q\nendstream', ...o.ob };
    let t = '%PDF-1.4\n';
    const off = {};
    for (const id of Object.keys(ob)) { off[id] = t.length; t += id + ' 0 obj\n' + ob[id] + '\nendobj\n'; }
    const n = Math.max(...Object.keys(ob).map(Number)) + 1;
    const at = t.length + (o.shift || 0);
    t += 'xref\n0 ' + n + '\n0000000000 65535 f \n';
    for (let i = 1; i < n; i++) t += String((off[i] || 0) + (o.bad || 0)).padStart(10, '0') + ' 00000 n \n';
    return Buffer.from(t + 'trailer\n<< /Size ' + n + ' /Root 1 0 R ' + (o.trailer || '') + ' >>\nstartxref\n' + at + '\n%%EOF\n', 'latin1');
  };
  const broken = [{ shift: -3 }, { bad: 7 }, { ob: { 9: 'null' } }, { ob: { 2: '<< /Type /Pages /Kids 5 0 R /Count 1 /Rotate 180 >>', 5: '[3 0 R]' } }, { ob: { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Annots 77 0 R >>' } }];
  const merged = report.mergePdfBytes(broken.map(pdf), broken.map(String));
  assert.deepEqual(report.pdfPageBoxes(merged).map((p) => p.rotate), broken.map(() => '180'));
  assert.throws(() => report.pdfPageBoxes(pdf({ trailer: '/Encrypt 8 0 R' })), /encrypted/);
});

test('Hebrew month names are dates, and are not read as amounts', () => {
  assert.equal(read('חשבונית מס 20417\nתאריך החשבונית: 30 בנובמבר 2026').doc_date, '30/11/2026');
  assert.equal(read("חשבונית מס 20417\n30 בנוב' 2026").doc_date, '30/11/2026');
  assert.equal(read('חשבונית מס 20417\nסה"כ לתשלום 30 בנובמבר 2026 118.00').total, 118);
});

test('with 0% VAT and amounts apart from their labels, the largest ₪ amount is the total', () => {
  const text = 'חשבונית\nמספר חשבונית: 1234567\n₪ 250.40\nסכום ביניים ב-ILS\nמע"מ (0%)\nסכום כולל ב-ILS\n₪ 100.10';
  assert.equal(read(text).total, 250.4);
  assert.equal(read(text.replace('0%', '18%')).total, null);
});

test('the amounts to pick from are the ones with agorot, largest first', () => {
  assert.deepEqual(extract.amountChoices('סה"כ 1,180.00\n1000.00 ו-180.00\nשוב 1,180.00\n03.11.26 18.00% 516963246'), [1180, 1000, 180]);
});
