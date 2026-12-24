const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../src/report.js');
const diagnose = require('../src/diagnose.js');

/**
 * A made-up one-page PDF with a classic xref. `objects` maps id to body;
 * object 1 is the catalog and 2 the page tree unless given.
 */
function buildPdf(objects) {
  const parts = ['%PDF-1.4\n'];
  const offsets = {};
  const ids = Object.keys(objects).map(Number).sort((a, b) => a - b);
  for (const id of ids) {
    offsets[id] = Buffer.byteLength(parts.join(''), 'latin1');
    parts.push(id + ' 0 obj\n' + objects[id] + '\nendobj\n');
  }
  const size = ids[ids.length - 1] + 1;
  const xrefAt = Buffer.byteLength(parts.join(''), 'latin1');
  let xref = 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (let id = 1; id < size; id++) {
    xref += offsets[id] != null ? String(offsets[id]).padStart(10, '0') + ' 00000 n \n' : '0000000000 00000 f \n';
  }
  parts.push(xref + 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n');
  return Array.from(Buffer.from(parts.join(''), 'latin1'));
}

const CONTENT = '<< /Length 0 >>\nstream\n\nendstream';

function onePage(pageExtra, treeExtra, more) {
  return buildPdf(Object.assign({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1' + (treeExtra || '') + ' >>',
    3: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R' + (pageExtra || '') + ' >>',
    5: CONTENT
  }, more || {}));
}

const direct = onePage(' /MediaBox [0 0 612 792]');
const pageRef = onePage(' /MediaBox 4 0 R', '', { 4: '[0 0 300 400]' });
const parentRef = onePage('', ' /MediaBox 4 0 R', { 4: '[ 0 0 500 600 ]' });
const cropOnly = onePage(' /CropBox [10 10 210 310]');
const parentCrop = onePage('', ' /CropBox 4 0 R', { 4: '[0 0 100 200]' });
const noBox = onePage('');

function boxesOf(bytes) {
  return report.pdfPageBoxes(bytes).map((p) => [p.mediaBox, p.boxFrom]);
}

test('a page box is read as an array or a reference, on the page or its parent, then CropBox, then A4', () => {
  assert.deepEqual(boxesOf(direct), [['0 0 612 792', 'page']]);
  assert.deepEqual(boxesOf(pageRef), [['0 0 300 400', 'page-ref']]);
  assert.deepEqual(boxesOf(parentRef), [['0 0 500 600', 'parent']]);
  assert.deepEqual(boxesOf(cropOnly), [['10 10 210 310', 'crop']]);
  assert.deepEqual(boxesOf(parentCrop), [['0 0 100 200', 'crop']]);
  assert.deepEqual(boxesOf(noBox), [[report.A4_PAGE_BOX, 'default']]);
  // A box that is not four numbers counts as none.
  assert.deepEqual(boxesOf(onePage('', ' /MediaBox 4 0 R', { 4: '[0 0 500]' })), [[report.A4_PAGE_BOX, 'default']]);
  assert.equal(report.pdfPageCount(noBox), 1);
});

test('every kind merges, each page keeps its size, and no page gets two MediaBox keys', () => {
  const inputs = [direct, pageRef, parentRef, cropOnly, parentCrop, noBox];
  const before = inputs.map((b) => b.slice());
  const merged = report.mergePdfBytes(inputs, inputs.map((_, i) => 'f' + i + '.pdf'));
  assert.deepEqual(inputs, before, 'the input bytes are not changed');
  assert.deepEqual(boxesOf(merged).map((b) => b[0]), [
    '0 0 612 792',
    '0 0 300 400',
    '0 0 500 600',
    '10 10 210 310',
    '0 0 100 200',
    report.A4_PAGE_BOX
  ]);
  const text = Buffer.from(merged).toString('latin1');
  const pages = text.match(/<<[^>]*\/Type \/Page(?![s])[^>]*>>/g) || [];
  assert.equal(pages.length, 6);
  for (const page of pages) assert.equal((page.match(/\/MediaBox/g) || []).length, 1, page);
  // The page that had its box by reference keeps the reference, renumbered to a copied array.
  assert.ok(pages.some((p) => /\/MediaBox \d+ 0 R/.test(p)));
});

test('a file shown as A4 gets a pack note with its pages, joined with its other note', () => {
  const files = [
    { id: 'a', name: 'a.pdf', pages: 2, defaultBoxPages: 0 },
    { id: 'b', name: 'b.pdf', pages: 3, defaultBoxPages: 3 },
    { id: 'c', name: 'c.pdf', pages: 1, defaultBoxPages: 1 }
  ];
  const notes = report.pageSizeNotes(files);
  assert.deepEqual(notes.map((n) => n.id), ['b', 'c']);
  assert.match(notes[0].note, /^File b\.pdf gives no page size; the merged PDF shows it as A4 \(pages 3-5\)\. Check it against the original\.$/);
  assert.match(notes[1].note, /\(page 6\)/);
  const joined = report.joinNotices([{ id: 'b', name: 'b.pdf', note: 'File b.pdf has 3 pages.' }], notes);
  assert.equal(joined.length, 2);
  assert.match(joined[0].note, /^File b\.pdf has 3 pages\. File b\.pdf gives no page size/);
  assert.deepEqual(report.joinNotices([], []), []);
});

test('the media box error points to the pdf-file troubleshooting section', () => {
  assert.equal(diagnose.errorFixHint('2026-11-08_x_HashDoc_6_8791.pdf: pdf page has no media box').id, 'pdf-file');
  assert.equal(diagnose.errorFixHint('x.pdf: pdf page tree is missing').id, 'pdf-file');
});
