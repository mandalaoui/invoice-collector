const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config.js');
const extract = require('../src/extract.js');
const report = require('../src/report.js');
const sheet = require('../src/sheet.js');

global.reviewItemView = report.reviewItemView;
global.severalInvoicesText = report.severalInvoicesText;
global.pagesFromNote = report.pagesFromNote;
global.parsePageList = report.parsePageList;
global.canonicalDate_ = report.canonicalDate_;
global.driveIdFromLink = report.driveIdFromLink;
global.messageIdFromSource = sheet.messageIdFromSource;
const review = require('../src/review.js');
const main = require('../src/main.js');

const ME = 'elad@example.co.il';
const link = (id) => 'https://drive.google.com/file/d/' + id + '/view';
const settings = () => Object.assign(config.getConfig([]), { month: '2026-11' });

test('a row is in the month its mail arrived; the document date decides only when that is not known', () => {
  const kept = (row, month) => report.rowsForMonth([row], month).length === 1;
  const bill = { doc_date: '31/10/2026', mail_date: '2026-11-02' };
  assert.equal(kept(bill, '2026-11'), true, 'a bill for October that came in November');
  assert.equal(kept(bill, '2026-10'), false, 'in one pack only');
  assert.equal(kept({ doc_date: '2026-11-30', mail_date: new Date(2026, 11, 2) }, '2026-11'), false);
  assert.equal(kept({ doc_date: '2026-10-31', mail_date: '' }, '2026-11'), false, 'as before');
  assert.equal(kept({ doc_date: '', mail_date: '' }, '2026-11'), true, 'as before');
});

test('last month\'s date is fine, an older or a later one waits for a person', () => {
  const ok = { doc_type: 'tax_invoice', doc_number: '7', amount_before_vat: 100, vat_amount: 18, total: 118, confidence: 1 };
  const status = (doc_date) => extract.classifyInvoice({ ...ok, doc_date }, settings(), []);
  assert.equal(status('31/10/2026').status, 'OK');
  assert.equal(status(new Date(2026, 10, 3)).status, 'OK');
  assert.equal(status('').status, 'OK');
  ['11/05/2026', '2026-12-01', new Date(2026, 8, 28)].forEach((date) => {
    assert.deepEqual(status(date), { status: 'REVIEW', reasons: ['document date is not in this month or the one before'] });
  });
  const jan = extract.classifyInvoice({ ...ok, doc_date: '2026-12-31' }, Object.assign(settings(), { month: '2027-01' }), []);
  assert.equal(jan.status, 'OK', 'over a new year');
  assert.match(report.reviewItemView({ notes: 'review: document date is not in this month or the one before' }).reason, /לא מהחודש הזה/);
});

test('an empty date is filled with last month\'s only when the mail is known to be of the month', () => {
  const text = 'חשבונית מס 20417\nתאריך: 31/10/2026\nסה"כ לתשלום 118.00';
  const fill = (mail_date) => extract.fillEmptyFields([{ source: 'a#0', status: 'OK', file_link: link('aaaaaaaaaaaa'), mail_date }], settings(), () => text, () => true)[0].fields.doc_date;
  assert.equal(fill('2026-11-02'), '31/10/2026');
  assert.equal(fill(''), undefined);
});

test('on the card, a date of another month is saved when the mail is of this month', () => {
  const change = (row) => review.reviewFieldChanges(row, { doc_date: '2026-10-31' }, '2026-11');
  assert.deepEqual(change({ total: 5, mail_date: '2026-11-02' }), { doc_date: '2026-10-31' });
  assert.throws(() => change({ total: 5 }), /מועד המייל עוד לא נשמר/);
  assert.equal(review.parseSuggestions('a#0 | | 2026-10-31', '2026-11')[0].fields.doc_date, '2026-10-31');
  assert.equal(review.parseSuggestions('a#0 | | 2026-12-31', '2027-01')[0].fields.doc_date, '2026-12-31');
  assert.deepEqual(review.parseSuggestions('a#0 | | 2026-09-30', '2026-11')[0].dropped, ['תאריך 2026-09-30']);
});

test('mail dates are looked up once per mail, for the runner\'s own rows only', () => {
  const rows = [
    { source: 'm1#0', mailbox: ME }, { source: 'm1#1', mailbox: ME }, { source: 'm2#0', mailbox: ME, mail_date: '2026-11-02' },
    { source: 'm3#0', mailbox: 'bar@example.co.il' }, { source: 'm4#email_body', mailbox: ME }, { source: 'm5#0', mailbox: '' }
  ];
  assert.deepEqual(main.rowsWithoutMailDate(rows, ME), [{ id: 'm4', sources: ['m4#email_body'] }, { id: 'm1', sources: ['m1#1', 'm1#0'] }]);
  assert.deepEqual(main.rowsWithoutMailDate(rows, ''), []);
});

/* ---------- pages ---------- */

function pdf(texts) {
  const objects = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 3: '<< /Font << /F1 4 0 R >> >>', 4: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' };
  const kids = [];
  texts.forEach((text, i) => {
    const id = 10 + i * 2;
    kids.push(id + ' 0 R');
    const body = 'BT /F1 12 Tf 50 700 Td (' + text + ') Tj ET';
    // The first page links to the last one, as an index page does.
    const other = i === 0 ? ' /Annots [<< /Type /Annot /Subtype /Link /Dest [' + (10 + (texts.length - 1) * 2) + ' 0 R /Fit] >>]' : '';
    objects[id] = '<< /Type /Page /Parent 2 0 R /Resources 3 0 R /Contents ' + (id + 1) + ' 0 R' + other + ' >>';
    objects[id + 1] = '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream';
  });
  objects[2] = '<< /Type /Pages /MediaBox [0 0 612 792] /Rotate 90 /Count ' + texts.length + ' /Kids [' + kids.join(' ') + '] >>';
  let out = '%PDF-1.4\n';
  const at = {};
  const ids = Object.keys(objects).map(Number);
  ids.forEach((id) => { at[id] = out.length; out += id + ' 0 obj\n' + objects[id] + '\nendobj\n'; });
  const size = Math.max(...ids) + 1;
  const xref = out.length;
  out += 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (let id = 1; id < size; id++) out += at[id] ? String(at[id]).padStart(10, '0') + ' 00000 n \n' : '0000000000 00000 f \n';
  return Array.from(Buffer.from(out + 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n', 'latin1'));
}

test('only the chosen pages are in the merged PDF, nothing of the others, and the inputs are not changed', () => {
  const two = pdf(['KEEPME', 'EXTRA']);
  const before = two.slice();
  const merged = report.mergePdfBytes([two, pdf(['OTHER1', 'OTHER2'])], ['a', 'b'], [[1], null]);
  const text = Buffer.from(merged).toString('latin1');
  assert.equal(report.pdfPageCount(merged), 3);
  assert.deepEqual(report.pdfPageBoxes(merged).map((p) => p.rotate), report.pdfPageBoxes(pdf(['a', 'b', 'c'])).map((p) => p.rotate));
  assert.ok(text.includes('KEEPME') && text.includes('OTHER2'));
  assert.ok(!text.includes('EXTRA'), 'the page left out is really out');
  assert.deepEqual(two, before);
  const last = Buffer.from(report.mergePdfBytes([two], ['a'], [[2]])).toString('latin1');
  assert.ok(last.includes('EXTRA') && !last.includes('KEEPME'));
  assert.equal(report.pdfPageCount(report.mergePdfBytes([two], ['a'], [[9]])), 2, 'a wrong list never empties a file');
});

test('a page list is read and written strictly', () => {
  assert.deepEqual(report.parsePageList('3, 1,1'), [1, 3]);
  assert.deepEqual(report.parsePageList(2), [2], 'Sheets may give a number');
  ['', 'all', '1-2', 'x', null].forEach((v) => assert.equal(report.parsePageList(v), null));
  assert.equal(review.pdfPagesValue([2, 1], 3), '1,2');
  assert.equal(review.pdfPagesValue([1, 2], 2), 'all');
  assert.throws(() => review.pdfPagesValue([], 2), /לפחות עמוד אחד/);
  assert.throws(() => review.pdfPagesValue([3], 2), /אין בקובץ עמוד 3/);
  assert.throws(() => review.pdfPagesValue([1], 0), /לא ידוע/);
  assert.equal(sheet.invoiceNumberFormat('pdf_pages'), '@');
});

test('the note gives the page count back, and the next files are numbered after the pages kept', () => {
  const notes = report.multipageNotes([
    { id: 'a', name: 'g.pdf', pages: 2, kept: [1], keepLocal: [1, 2] },
    { id: 'b', name: 'h.pdf', pages: 3, keepLocal: [2] }
  ]).map((n) => n.note);
  assert.equal(notes[0], 'File g.pdf has 2 pages; pages to keep: file pages 1 (chosen by a person); merged PDF pages 1-1');
  assert.equal(notes[1], 'File h.pdf has 3 pages; pages to keep: 3; merged PDF pages 2-4');
  assert.deepEqual(report.pagesFromNote('vendor from sender\n' + notes[1]), { pages: 3, suggested: [2] });
  assert.deepEqual(report.pagesFromNote(notes[0]), { pages: 2, suggested: [] });
  assert.equal(report.pagesFromNote('review: low confidence'), null);
  assert.deepEqual(report.suggestedPages(['x'.repeat(50), 'x '.repeat(50), 'y'], [1, 2, 3]), [1, 3], 'a repeated page is not suggested');
});

test('the list has the runner\'s own files of more than one page in the pack, once each', () => {
  const notes = 'File a.pdf has 2 pages; pages to keep: 5; merged PDF pages 5-6';
  const row = { source: 'a#0', mailbox: ME, status: 'OK', vendor_name: 'דמה', doc_date: '2026-10-31', total: 5, notes, pdf_pages: '1', file_link: link('aaaaaaaaaaaa') };
  const items = review.packPageItems([
    row, { ...row, source: 'a#0#p2' }, { ...row, source: 'b#0', mailbox: 'bar@example.co.il', file_link: link('bbbbbbbbbbbb') },
    { ...row, source: 'c#0', status: 'NOT_INVOICE', file_link: link('cccccccccccc') }, { ...row, source: 'd#0', notes: '', file_link: link('dddddddddddd') }
  ], ME);
  assert.deepEqual(items.map((i) => [i.source, i.pages, i.suggested, i.keep, i.date]), [['a#0', 2, [1], [1], '31/10/2026']]);
  assert.deepEqual(report.selectMergeFiles([row])[0].keep, [1]);
});

test('what a card says goes to its own line, not to the page picker\'s', () => {
  const html = review.reviewPageHtml({ email: ME, month: '2026-11', items: [], files: [] });
  assert.equal(html.includes('c.querySelector(".state")'), false);
  const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  assert.doesNotThrow(() => new Function(script));
});
