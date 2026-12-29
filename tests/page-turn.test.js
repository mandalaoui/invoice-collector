const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const report = require('../src/report.js');

function buildPdf(objects) {
  let text = '%PDF-1.4\n';
  const offsets = {};
  const ids = Object.keys(objects).map(Number);
  for (const id of ids) {
    offsets[id] = text.length;
    text += id + ' 0 obj\n' + objects[id] + '\nendobj\n';
  }
  const size = Math.max(...ids) + 1;
  const at = text.length;
  text += 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (let id = 1; id < size; id++) {
    text += offsets[id] ? String(offsets[id]).padStart(10, '0') + ' 00000 n \n' : '0000000000 00000 f \n';
  }
  text += 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + at + '\n%%EOF\n';
  return Array.from(Buffer.from(text, 'latin1'));
}

function onePage(page, tree, turnObject) {
  const objects = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1' + tree + ' >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R' + page + ' >>',
    5: '<< /Length 0 >>\nstream\n\nendstream'
  };
  if (turnObject) objects[4] = turnObject;
  return buildPdf(objects);
}

const turns = (bytes) => report.pdfPageBoxes(bytes).map((p) => p.rotate);

test('a page keeps its turn in the merged PDF: its own, inherited, or by reference', () => {
  const inputs = [
    onePage(' /Rotate 90', ''),
    onePage('', ' /Rotate 180'),
    onePage('', ' /Rotate 4 0 R', '270'),
    onePage(' /Rotate 0', ' /Rotate 180'),
    onePage('', '')
  ];
  const merged = report.mergePdfBytes(inputs, ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(turns(merged), ['90', '180', '270', '0', '']);
  const text = Buffer.from(merged).toString('latin1');
  assert.equal((text.match(/\/Rotate/g) || []).length, 4, 'no page gets two Rotate keys');
});

/** The fixture photo with an EXIF block that says `orientation`. */
function photo(orientation, little) {
  const jpeg = fs.readFileSync(path.join(__dirname, 'fixtures', '05-photo-receipt.jpg'));
  const tiff = Buffer.alloc(26);
  const w16 = (v, at) => (little ? tiff.writeUInt16LE(v, at) : tiff.writeUInt16BE(v, at));
  const w32 = (v, at) => (little ? tiff.writeUInt32LE(v, at) : tiff.writeUInt32BE(v, at));
  tiff.write(little ? 'II' : 'MM', 0, 'latin1');
  w16(42, 2); w32(8, 4); w16(1, 8); w16(0x0112, 10); w16(3, 12); w32(1, 14); w16(orientation, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, body.length + 2]);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

test('a phone photo is turned upright by its EXIF orientation', () => {
  for (const little of [true, false]) {
    assert.deepEqual([1, 3, 6, 8].map((o) => report.jpegTurn(photo(o, little))), [0, 180, 90, 270]);
  }
  const plain = fs.readFileSync(path.join(__dirname, 'fixtures', '05-photo-receipt.jpg'));
  assert.equal(report.jpegTurn(plain), 0);
  const [side] = report.pdfPageBoxes(report.jpegToPdfBytes(photo(6, true)));
  assert.equal(side.rotate, '90');
  assert.equal(side.mediaBox, '0 0 841.89 595.28');
  const [flat] = report.pdfPageBoxes(report.jpegToPdfBytes(plain));
  assert.equal(flat.mediaBox, '0 0 595.28 841.89');
  assert.equal(flat.rotate, '');
});
