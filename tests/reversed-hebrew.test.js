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
  // A Windows checkout may turn the line ends into CRLF.
  return fs.readFileSync(path.join(__dirname, 'fixtures', 'reversed', name), 'utf8').replace(/\r/g, '');
}

test('Drive text in visual order comes back word by word, digits included', () => {
  const fixed = extract.logicalHebrewText(sample('drive-reversed-invoice-he.txt')).split('\n');
  const expected = sample('logical-invoice-he.txt').split('\n');
  // The id line was glued by Drive: the label and the number come apart.
  expected[1] = 'עוסק מורשה 990100075';
  assert.deepEqual(fixed, expected);
});

test('the reversed invoice gives the same fields as the logical one', () => {
  const cfg = settings();
  const fromDrive = extract.extractInvoice(
    extract.logicalHebrewText(sample('drive-reversed-invoice-he.txt')),
    cfg,
    {}
  );
  const logical = extract.extractInvoice(sample('logical-invoice-he.txt'), cfg, {});
  assert.equal(fromDrive.vendor_name, logical.vendor_name);
  assert.equal(fromDrive.vendor_id, '990100075');
  assert.equal(fromDrive.doc_type, 'tax_invoice');
  assert.equal(fromDrive.doc_number, logical.doc_number);
  assert.equal(fromDrive.doc_date, logical.doc_date);
  assert.equal(fromDrive.amount_before_vat, 1000);
  assert.equal(fromDrive.vat_amount, 180);
  assert.equal(fromDrive.total, 1180);
});

test('the words Bar reported read right again', () => {
  const text = ['תיירגנ המד', 'תינובשח סמ רפסמ 5112026', 'םכרפסמ: 0144', 'כ"הס םולשתל: 00.081,1'].join('\n');
  assert.deepEqual(extract.logicalHebrewText(text).split('\n'), [
    'נגריית דמה',
    'חשבונית מס מספר 6202115',
    'מספרכם: 4410',
    'סה"כ לתשלום: 1,180.00'
  ]);
});

test('Hebrew shifted into IPA letters is moved back and turned around', () => {
  const shifted = [
    'ʤʰʥʮʩʣ ʩʥʹʩʸ ʺʥʹʸ ʤʩʩʰʡʬʥ ʩʥʹʩʸʬ ʺʩʮʥʷʮ',
    'ʤʩʩʰʡʤ ʬʲ ʧʥʷʩʴʥ ʩʥʹʩʸ ʳʢʠ',
    'ʭʩʸʡʣʤ ʭʫʩʬʠ ʭʩʧʬʥʹ'
  ].join('\n');
  assert.deepEqual(extract.logicalHebrewText(shifted).split('\n'), [
    'דימונה רישוי רשות ולבנייה לרישוי מקומית',
    'הבנייה על ופיקוח רישוי אגף',
    'הדברים אליכם שולחים'
  ]);
});

test('normal Hebrew text is left exactly as it is, and fixing twice changes nothing', () => {
  const dir = path.join(__dirname, 'fixtures', 'ocr-text');
  for (const name of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8').replace(/[\u200e\u200f\u202a-\u202e]/g, '');
    assert.equal(extract.logicalHebrewText(text), text, name);
  }
  const once = extract.logicalHebrewText(sample('drive-reversed-invoice-he.txt'));
  assert.equal(extract.logicalHebrewText(once), once);
});

test('one stray clue does not flip a normal line', () => {
  // OCR lost the quote in בע"מ: one word looks reversed, the line is not.
  const text = 'ספק דמה בעמ\nחשבונית מס 55\nסה"כ לתשלום: 118.00';
  assert.equal(extract.logicalHebrewText(text), text);
});

test('English words and addresses in a reversed document are not touched', () => {
  const text = ['תיירגנ המד מ"עב', 'םכרפסמ: 0144', 'םולשתל ךיראת', 'billing@carpentry.example Invoice'].join('\n');
  const lines = extract.logicalHebrewText(text).split('\n');
  assert.equal(lines[3], 'billing@carpentry.example Invoice');
  assert.equal(lines[0], 'נגריית דמה בע"מ');
});

test('a PDF whose lines are mirrored, numbers kept, reads back in order with its amounts', () => {
  // The PDF's own text: words in reverse order, letters reversed, but
  // 4,200.00 and 05/11/2026 as written. Drive's conversion reverses the digits
  // too; this text must not get its digits turned around.
  const text = extract.logicalHebrewText(sample('pdf-mirrored-invoice-he.txt'));
  assert.ok(text.includes('תאריך: 05/11/2026 לכבוד: סטודיו דמה בע"מ'));
  assert.ok(text.includes('חשבונית מס 70001 מקור'));
  assert.ok(text.includes('4,956.00 ₪ מע"מ 18% 756.00 ₪'));
  assert.equal(text.includes('00.002,4'), false);
  const fields = extract.extractInvoice(text, settings(), {});
  assert.equal(fields.amount_before_vat, 4200);
  assert.equal(fields.vat_amount, 756);
  assert.equal(fields.total, 4956);
  assert.equal(fields.vendor_id, '990100075');
});

test('three amounts that add up at the rate fill in for labels in other columns, never over a good total', () => {
  const columns = [
    'חשבונית מס 70002',
    '1,500.00 ₪ סה"כ חייב מע"מ',
    '1,770.00 ₪ מע"מ 18% 270.00 ₪',
    'סה"כ לתשלום'
  ].join('\n');
  const fields = extract.extractInvoice(columns, settings(), {});
  assert.deepEqual([fields.amount_before_vat, fields.vat_amount, fields.total], [1500, 270, 1770]);
  // A total found by its label stays, even when line items happen to add up.
  const items = [
    'חשבונית מס 70003',
    'פריט א 100.00 מע"מ 18.00 סה"כ 118.00',
    'סה"כ לתשלום 2,950.00'
  ].join('\n');
  assert.equal(extract.extractInvoice(items, settings(), {}).total, 2950);
});

test('the amounts that add up are used only on an invoice, and only to the agora', () => {
  // A work account (no invoice title) keeps having no total, so it stays NOT_INVOICE.
  const account = ['שם קבלן: סטודיו דמה', '98,700.00 ₪ סכום', '116,466.00 ₪ 17,766.00 ₪', 'סה"כ'].join('\n');
  assert.equal(extract.extractInvoice(account, settings(), {}).total, null);
  // Small numbers that add up only roughly (39.45 + 6.43 is not 46.59) do not count.
  const rough = ['חשבונית מס 70004', 'מחיר 39.45', 'מע"מ? 6.43 שורה', 'אחר 46.59'].join('\n');
  const fields = extract.extractInvoice(rough, settings(), {});
  assert.notDeepEqual([fields.amount_before_vat, fields.vat_amount, fields.total], [39.45, 6.43, 46.59]);
});
