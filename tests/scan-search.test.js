const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gmail = require('../src/gmail.js');
const ocr = require('../src/ocr.js');
const sheet = require('../src/sheet.js');
const drive = require('../src/drive.js');

global.invoiceSourceId = sheet.invoiceSourceId;
global.linkSourceKey = drive.linkSourceKey;
const main = require('../src/main.js');

function withGlobals(values, run) {
  const saved = {};
  for (const name of Object.keys(values)) {
    saved[name] = global[name];
    global[name] = values[name];
  }
  try {
    return run();
  } finally {
    for (const name of Object.keys(values)) {
      if (saved[name] === undefined) delete global[name];
      else global[name] = saved[name];
    }
  }
}

function fakeThread(id) {
  return { getId: () => id };
}

function fakeMessage(id) {
  return { getId: () => id, getDate: () => new Date('2026-11-10T10:00:00Z') };
}

/** A mailbox: query -> thread ids; each thread has `perThread` messages. */
function fakeGmail(byQuery, perThread, calls) {
  return {
    search: (query, start, max) => {
      calls.search.push([query, start, max]);
      return (byQuery[query] || []).slice(start, start + max).map(fakeThread);
    },
    getMessagesForThreads: (threads) => {
      calls.messages.push(threads.length);
      return threads.map((t) => Array.from({ length: perThread }, (_, i) => fakeMessage(t.getId() + '-m' + i)));
    }
  };
}

const ids = (n, prefix) => Array.from({ length: n }, (_, i) => prefix + i);

test('the scan reads every thread to the end, each thread once, and its messages in chunks', () => {
  const calls = { search: [], messages: [] };
  const labelQuery = gmail.processedLabelQuery('invoices/processed', '2026-11');
  const byQuery = { q1: ids(730, 't'), q2: ids(300, 't').concat(ids(20, 'u')), [labelQuery]: ['t5', 'u1'] };
  const result = withGlobals(
    { GmailApp: fakeGmail(byQuery, 2, calls), Utilities: { formatDate: () => '2026-11-10' }, Logger: { log() {} } },
    () => gmail.readClientMessages(['q1', 'q2'], 'Asia/Jerusalem', { processedLabel: 'invoices/processed', month: '2026-11' })
  );
  assert.equal(result.messages.length, (730 + 20) * 2, 'every thread read once, past the old 500 cap');
  assert.deepEqual(result.queryCounts, [1460, 640]);
  assert.deepEqual(result.capped, []);
  assert.deepEqual(calls.messages, [100, 100, 100, 100, 100, 100, 100, 50], 'messages read 100 threads per call');
  const labeled = result.messages.filter((m) => m.labelNames.length);
  assert.deepEqual([...new Set(labeled.map((m) => m.threadId))].sort(), ['t5', 'u1']);
  assert.equal(labeled[0].labelNames[0], 'invoices/processed');
  assert.ok(result.queryLogs[0].endsWith('count=730'));
});

test('a query that reaches the thread limit is named, and the scan still ends', () => {
  const calls = { search: [], messages: [] };
  const many = ids(gmail.CLIENT_SEARCH_MAX_THREADS + 150, 't');
  const result = withGlobals(
    { GmailApp: fakeGmail({ q1: ['a'], q2: many }, 1, calls), Utilities: { formatDate: () => '2026-11-10' }, Logger: { log() {} } },
    () => gmail.readClientMessages(['q1', 'q2'], 'Asia/Jerusalem', {})
  );
  assert.deepEqual(result.capped, [2]);
  assert.equal(result.messages.length, 1 + gmail.CLIENT_SEARCH_MAX_THREADS);
  assert.match(result.queryLogs[1], /capped$/);
  assert.equal(
    gmail.cappedQueriesNote(result.capped),
    'query 2 stopped at ' + gmail.CLIENT_SEARCH_MAX_THREADS + ' threads, some mail may be missed'
  );
  assert.equal(gmail.cappedQueriesNote([]), '');
});

test('the processed label search covers the month window', () => {
  assert.equal(gmail.processedLabelQuery('invoices/processed', '2026-11'), 'label:invoices-processed after:2026/10/31 before:2026/12/01');
  assert.equal(gmail.processedLabelQuery('חשבוניות/טופל', '2026-11'), 'label:"חשבוניות-טופל" after:2026/10/31 before:2026/12/01');
});

test('RunLog shows where a batch spent its time', () => {
  assert.equal(
    main.formatBatchTiming({ waitMs: 2400, scanMs: 11600, workMs: 214000, labelMs: 900, read: 14, pending: 40 }),
    'timing wait 2s, scan 12s, work 214s, label 1s; read 14 of 40 pending'
  );
  assert.equal(main.formatBatchTiming({}), 'timing wait 0s, scan 0s, work 0s, label 0s; read 0 of 0 pending');
});

test('while a batch runs, the status says so, and says when the batch before it was stopped', () => {
  const previous = { month: '2026-11', remaining: 39, version: '11' };
  assert.deepEqual(main.runningLastRun('2026-11', 'elad@x', previous, 0), {
    status: 'partial',
    month: '2026-11',
    mailbox: 'elad@x',
    remaining: 39,
    note: 'a batch is running'
  });
  const killed = main.runningLastRun('2026-11', 'elad@x', { month: '2026-11', remaining: 1e9 }, 1);
  assert.equal(killed.remaining, undefined);
  assert.match(killed.note, /stopped by the Apps Script 6-minute limit/);
  assert.equal(main.runningLastRun('2026-11', 'elad@x', { month: '2026-10', remaining: 3 }, 0).remaining, undefined);
});

test('the OCR cache reads its id column once per run and one row per file, never the whole sheet', () => {
  assert.deepEqual(ocr.ocrCacheIndex([['a'], [''], ['b'], ['a']]), { a: 2, b: 4 });
  const rows = [
    ['fileId', 'mimeType', 'text', 'date'],
    ['f1', 'application/pdf', 'text one', 'd'],
    ['f2', 'image/png', 'text two', 'd']
  ];
  const reads = [];
  const fake = {
    getLastRow: () => rows.length,
    getRange: (row, col, numRows, numCols) => {
      reads.push([row, col, numRows, numCols]);
      return {
        getValues: () => rows.slice(row - 1, row - 1 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
        setValues: (values) => (rows[row - 1] = values[0])
      };
    },
    appendRow: (row) => rows.push(row),
    getDataRange: () => assert.fail('the whole cache sheet must not be read')
  };
  withGlobals(
    { SpreadsheetApp: {}, openCollectorSpreadsheet_: () => ({ getSheetByName: () => fake }), OCR_CACHE_ROWS_FOR_TEST: undefined },
    () => {
      assert.equal(ocr.readOcrCache_('f2').text, 'text two');
      assert.equal(ocr.readOcrCache_('f9'), null);
      ocr.writeOcrCache_('f9', 'application/pdf', 'new text');
      assert.equal(ocr.readOcrCache_('f9').text, 'new text');
      ocr.writeOcrCache_('f1', 'application/pdf', 'again');
      assert.equal(rows[1][2], 'again');
      assert.equal(rows.length, 4, 'an existing file is updated, not added twice');
    }
  );
  const idReads = reads.filter((r) => r[1] === 1 && r[3] === 1);
  assert.equal(idReads.length, 1, 'the id column is read once');
});

test('the collect run passes the processed label to the scan and writes timing and capped queries to coverage', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const collect = source.slice(source.indexOf('function collectClientMonth'), source.indexOf('function splitStoredPlans'));
  assert.match(collect, /readClientMessages\(plan\.queries, zone, \{ processedLabel: source\.processed_label, month: plan\.month \}\)/);
  assert.match(collect, /cappedQueriesNote\(searched\.capped\)/);
  assert.match(collect, /formatBatchTiming\(/);
  const locked = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  assert.match(locked, /writeLastRun_\(runningLastRun\(month, me, previous, killedMine\)\)/);
  assert.match(locked, /entry\.coverage \+= '; pack ' \+ secondsSince_\(packStarted\)/);
  const menu = fs.readFileSync(path.join(__dirname, '..', 'src', 'menu.js'), 'utf8');
  assert.equal(/searchClientThreads_\([^)]*\)(?!\.threads)/.test(menu.replace(/function searchClientThreads_/g, '')), false);
});
