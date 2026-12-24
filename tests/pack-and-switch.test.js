const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const report = require('../src/report.js');
const sheet = require('../src/sheet.js');
const drive = require('../src/drive.js');

global.invoiceSourceId = sheet.invoiceSourceId;
global.linkSourceKey = drive.linkSourceKey;
const main = require('../src/main.js');

function fakeFolder(files, options) {
  const opts = options || {};
  return {
    searchFiles: (query) => {
      if (opts.noSearch) throw new Error('search unavailable');
      assert.match(query, /title contains "__merge_copy_"/);
      return iterator(files.filter((f) => !f.trashed && f.name.indexOf('__merge_copy_') >= 0));
    },
    getFiles: () => iterator(files.filter((f) => !f.trashed))
  };
}

function iterator(list) {
  let i = 0;
  return { hasNext: () => i < list.length, next: () => list[i++] };
}

function file(id, name, options) {
  const f = { id, name, trashed: false, getId: () => id, getName: () => name };
  f.setTrashed = (value) => {
    if (options && options.denied) throw new Error('Access denied');
    f.trashed = value;
  };
  return f;
}

test('only leftover merge copies are trashed: never an original, a summary or the merged pdf', () => {
  const files = [
    file('c1', '__merge_copy_invoice-12.pdf'),
    file('c2', '__merge_copy_receipt.jpg'),
    file('o1', 'invoice-12.pdf'),
    file('o2', 'a __merge_copy_ in the middle.pdf'),
    file('m1', '2026-11_merged.pdf'),
    file('s1', '2026-11_summary')
  ];
  assert.equal(report.trashLeftoverMergeCopies_(fakeFolder(files), ['o1']), 2);
  assert.deepEqual(files.filter((f) => f.trashed).map((f) => f.id), ['c1', 'c2']);
});

test('an original named like a merge copy is kept, and a copy the runner may not trash does not stop the pack', () => {
  const files = [file('o1', '__merge_copy_kept.pdf'), file('c1', '__merge_copy_other.pdf', { denied: true }), file('c2', '__merge_copy_x.pdf')];
  assert.equal(report.trashLeftoverMergeCopies_(fakeFolder(files, { noSearch: true }), ['o1']), 1);
  assert.deepEqual(files.filter((f) => f.trashed).map((f) => f.id), ['c2']);
  assert.equal(report.isMergeCopyName('__merge_copy_a.pdf'), true);
  assert.equal(report.isMergeCopyName('a.pdf'), false);
});

test('the pack tidies leftover copies before it makes new ones, and a failure there never fails the pack', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'report.js'), 'utf8');
  const fn = source.slice(source.indexOf('function createMergedInvoicePdf'), source.indexOf('function normalizePdfForMerge_'));
  const tidy = fn.indexOf('trashLeftoverMergeCopies_(folder, keepIds)');
  assert.ok(tidy > 0 && tidy < fn.indexOf('makeCopy('));
  assert.match(fn.slice(0, fn.indexOf('makeCopy(')), /try \{\s*trashLeftoverMergeCopies_\(folder, keepIds\);\s*\} catch \(ignore\)/);
  assert.match(fn, /makeCopy\(MERGE_COPY_PREFIX \+ original\.getName\(\), folder\)/);
});

test('running another month while one is unfinished says what stops and how much was left', () => {
  assert.equal(
    main.switchedMonthNote({ month: '2026-10', remaining: 37, version: '11' }, '2026-11'),
    '2026-10 was still running (37 messages left) and stopped; run 2026-10 again to finish it'
  );
  assert.equal(
    main.switchedMonthNote({ month: '2026-10', remaining: 1e9 }, '2026-11'),
    '2026-10 was still running (not finished) and stopped; run 2026-10 again to finish it'
  );
  assert.equal(main.switchedMonthNote({ month: '2026-11', remaining: 5 }, '2026-11'), '');
  assert.equal(main.switchedMonthNote(null, '2026-11'), '');
  assert.equal(main.switchedMonthNote({}, '2026-11'), '');
});

test('the run page warns before it replaces the month, and the batch writes the note to RunLog', () => {
  const mailboxes = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailboxes.js'), 'utf8');
  const run = mailboxes.slice(mailboxes.indexOf('function runMyMonth'));
  const warn = run.indexOf('switchedMonthNote(readMonthlyProgress_(), text)');
  assert.ok(warn > 0 && warn < run.indexOf('queueMonthProgress_(text)'), 'read before the queue replaces it');
  assert.match(run, /note = 'WARNING: ' \+ switched/);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const locked = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  assert.ok(locked.indexOf('switchedMonthNote(previous, month)') < locked.indexOf('startBatchProgress('));
  assert.match(locked, /entry\.coverage = \(switched \? switched \+ '; ' : ''\) \+ \(collected\.coverage \|\| ''\)/);
});
