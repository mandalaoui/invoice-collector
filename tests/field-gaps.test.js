const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** Every script in one scope, as Apps Script runs them, with a made-up month. */
function run(rows, texts) {
  const src = path.join(__dirname, '..', 'src');
  const log = [];
  const box = vm.createContext({
    Logger: { log: (f, ...a) => log.push(String(f).replace(/%s/g, () => String(a.shift()))) }
  });
  const files = fs.readdirSync(src).filter((f) => f.endsWith('.js')).map((f) => path.join(src, f));
  files.push(path.join(src, 'dev', 'testFieldGaps.js'));
  for (const file of files) vm.runInContext(fs.readFileSync(file, 'utf8'), box, { filename: file });
  const jpg = Array.from(fs.readFileSync(path.join(__dirname, 'fixtures', '05-photo-receipt.jpg')));
  const settings = box.getConfig([]);
  settings.month = '2026-11';
  box.getConfig = () => settings;
  box.currentMailbox_ = () => 'me@secret.example';
  box.todayYmd_ = () => '2026-12-29';
  box.readInvoiceRows = () => rows;
  box.readOcrCache_ = (id) => (texts[id] ? { text: texts[id] } : null);
  box.DriveApp = { getFileById: () => ({ getBlob: () => ({ getBytes: () => jpg }) }) };
  box.testFieldGaps();
  return log;
}

const link = (id) => 'https://drive.google.com/file/d/' + id + '/view';
const base = { doc_type: 'tax_invoice', doc_number: '77', doc_date: '03/11/2026', vat_amount: 18, total: 118, vendor_name: 'ספק סודי', auto_status: '1:REVIEW' };

test('each empty field gets its reason, totals of 0 are counted, and nothing private reaches the log', () => {
  const id = (n) => 'filefilefilefilefile' + n;
  const text = 'ספק סודי בע"מ\nחשבונית מס\nדנה לוי dana.levi@secret.example 052-7654321\nמחיר סופי 4,321.75\nשורה נוספת עם מלל כלשהו';
  const log = run([
    { ...base, source: '2026-11 a#0', status: 'OK', total: '', file_link: link(id(1)) },
    { ...base, source: 'b#0', status: 'REVIEW', doc_number: '', file_link: link(id(2)) },
    { ...base, source: 'c#0', status: 'NEEDS_MANUAL', total: '', file_link: '' },
    { ...base, source: 'd#0', status: 'OK', file_link: link(id(4)) },
    { ...base, source: 'e#0', status: 'NOT_INVOICE', total: '', file_link: link(id(5)) }
  ], { [id(1)]: text, [id(4)]: text });
  const all = log.join('\n');
  assert.match(all, /row 2 box1 \| OK by hand .*total: value, no label/);
  assert.match(all, /row 3 .*doc_number: no text/);
  assert.match(all, /row 4 .*total: no file/);
  assert.doesNotMatch(all, /row [56] /);
  assert.match(all, /in the pack: 2 rows, 1 of them with no total/);
  assert.match(all, /total > מחיר אאא 9,999\.99/);
  assert.match(all, /PASS 3 CHECKS/);
  assert.doesNotMatch(all, /סודי|דנה|לוי|dana|levi|secret|7654|4,321/);
});
