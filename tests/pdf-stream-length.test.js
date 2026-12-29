const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../src/report.js');

/** A made-up PDF with a classic xref. `objects` maps id to body. */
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

const DRAW = 'BT /F1 12 Tf 72 720 Td (Made up) Tj ET';

function onePage(contents, more) {
  return buildPdf(Object.assign({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
    4: contents
  }, more || {}));
}

test('a stream length kept in object 15 is read from that object, not as the number 1', () => {
  // `/Length 15 0 R` once matched as a direct length of 1, the merge failed,
  // and the file went through the lossy Google Docs conversion instead.
  const pdf = onePage('<< /Length 15 0 R >>\nstream\n' + DRAW + '\nendstream', { 15: String(DRAW.length) });
  const merged = report.mergePdfBytes([pdf], ['signed.pdf']);
  assert.equal(report.pdfPageCount(merged), 1);
  assert.ok(Buffer.from(merged).toString('latin1').includes(DRAW));
});

test('a stream with no endstream before endobj still merges, and the copy gets endstream back', () => {
  const pdf = onePage('<< /Length ' + DRAW.length + ' >>\nstream\n' + DRAW);
  const before = pdf.slice();
  const merged = report.mergePdfBytes([pdf], ['bill.pdf']);
  assert.deepEqual(pdf, before, 'the input bytes are not changed');
  assert.equal(report.pdfPageCount(merged), 1);
  const text = Buffer.from(merged).toString('latin1');
  assert.ok(text.includes(DRAW + '\nendstream'));
});

test('a stream whose length is plainly wrong is read up to its endstream', () => {
  const pdf = onePage('<< /Length 3 >>\nstream\n' + DRAW + '\nendstream');
  const merged = Buffer.from(report.mergePdfBytes([pdf], ['bad.pdf'])).toString('latin1');
  assert.equal(report.pdfPageCount(Buffer.from(merged, 'latin1')), 1);
  const [, said, data] = /\/Length (\d+)[^>]*>>\s*stream\n([\s\S]*?)\nendstream/.exec(merged);
  assert.equal(Number(said), data.length);
});
