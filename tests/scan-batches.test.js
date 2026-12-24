const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gmail = require('../src/gmail.js');
const diagnose = require('../src/diagnose.js');
const drive = require('../src/drive.js');
const sheet = require('../src/sheet.js');
const ocr = require('../src/ocr.js');
const extract = require('../src/extract.js');

global.invoiceSourceId = sheet.invoiceSourceId;
global.linkSourceKey = drive.linkSourceKey;
global.hasProcessedLabel_ = gmail.hasProcessedLabel_;
const main = require('../src/main.js');

const VERSION = extract.EXTRACT_VERSION;
const MINUTE = 60 * 1000;

test('the finished list keeps one month and one version, and survives the 9 KB property limit', () => {
  const saved = { month: '2026-11', version: VERSION, w: ['a', 'b'], n: ['c'] };
  const state = main.collectDoneState(saved, '2026-11', VERSION);
  assert.deepEqual([Object.keys(state.w), Object.keys(state.n)], [['a', 'b'], ['c']]);
  assert.deepEqual(Object.keys(main.collectDoneState(saved, '2026-12', VERSION).w), []);
  assert.deepEqual(Object.keys(main.collectDoneState(saved, '2026-11', 'old').w), []);
  assert.deepEqual(Object.keys(main.collectDoneState(null, '2026-11', VERSION).n), []);

  const big = main.collectDoneState(null, '2026-11', VERSION);
  for (let i = 0; i < 1500; i++) big[i % 3 ? 'w' : 'n']['18c' + String(i).padStart(13, '0')] = true;
  const chunks = main.encodeCollectDone(big);
  assert.ok(chunks.length > 2);
  for (const chunk of chunks) assert.ok(chunk.length <= 8000);
  const back = main.collectDoneState(main.decodeCollectDone(chunks), '2026-11', VERSION);
  assert.equal(Object.keys(back.w).length + Object.keys(back.n).length, 1500);
  assert.equal(main.decodeCollectDone(['{"broken']), null);
});

test('a worked message counts as finished only while its rows exist (Reset month reads it again)', () => {
  const done = main.collectDoneState({ month: '2026-11', version: VERSION, w: ['w1'], n: ['n1'] }, '2026-11', VERSION);
  assert.equal(main.messageDone(done, { w1: true }, 'w1'), true);
  assert.equal(main.messageDone(done, {}, 'w1'), false);
  assert.equal(main.messageDone(done, {}, 'n1'), true);
  assert.equal(main.messageDone(done, {}, 'x'), false);
});

test('pending keeps the order, reads each message once, adds stale messages, and skips finished ones', () => {
  const done = main.collectDoneState({ month: '2026-11', version: VERSION, w: ['m2'], n: ['m3'] }, '2026-11', VERSION);
  const kept = [
    { id: 'm1', threadId: 't1' },
    { id: 'm2', threadId: 't1' },
    { id: 'm3', threadId: 't2' },
    { id: 'm1', threadId: 't1' },
    { id: 'm4', threadId: 't3' }
  ];
  const pending = main.pendingCollectMessages(kept, ['m4', 'old1'], done, { m2: true });
  assert.deepEqual(pending, [
    { id: 'm1', threadId: 't1' },
    { id: 'm4', threadId: 't3' },
    { id: 'old1', threadId: '' }
  ]);
});

test('a thread is labeled only when this run touched it and every message in it is finished with rows', () => {
  const done = main.collectDoneState(
    { month: '2026-11', version: VERSION, w: ['a1', 'a2', 'b1', 'd1', 'e1'], n: ['c1', 'a3'] },
    '2026-11',
    VERSION
  );
  const stored = { a1: true, a2: true, b1: true, d1: true, e1: true };
  const kept = [
    { id: 'a1', threadId: 'A', labelNames: [] },
    { id: 'a2', threadId: 'A', labelNames: [] },
    { id: 'a3', threadId: 'A', labelNames: [] },
    { id: 'b1', threadId: 'B', labelNames: [] },
    { id: 'b2', threadId: 'B', labelNames: [] }, // not finished
    { id: 'c1', threadId: 'C', labelNames: [] }, // nothing to save: no label
    { id: 'd1', threadId: 'D', labelNames: ['invoices/processed'] }, // labeled already
    { id: 'e1', threadId: 'E', labelNames: [] } // not touched by this run
  ];
  const touched = { A: true, B: true, C: true, D: true };
  assert.deepEqual(main.threadsDoneToLabel(kept, done, stored, touched, 'invoices/processed'), ['A']);
});

test('a batch start keeps the last progress, counts unfinished batches, and stops after the limit', () => {
  const fresh = main.startBatchProgress(null, '2026-11', VERSION);
  assert.equal(fresh.error, '');
  assert.deepEqual(fresh.progress, { month: '2026-11', remaining: 1e9, version: VERSION, unfinished: 1 });
  const previous = { month: '2026-11', remaining: 39, version: VERSION, ocrWaits: 2 };
  const next = main.startBatchProgress(previous, '2026-11', VERSION);
  assert.deepEqual(next.progress, { month: '2026-11', remaining: 39, version: VERSION, ocrWaits: 2, unfinished: 1 });
  assert.equal(previous.unfinished, undefined, 'the saved progress object is not changed');
  assert.equal(main.startBatchProgress({ month: '2026-10', remaining: 3, unfinished: 2 }, '2026-11', VERSION).progress.unfinished, 1);
  const killed = main.startBatchProgress({ month: '2026-11', remaining: 39, unfinished: main.UNFINISHED_LIMIT }, '2026-11', VERSION);
  assert.match(killed.error, /6-minute limit/);
  // The stuck check still compares with the last finished batch.
  assert.equal(main.monthlyRunState({ messages: 3, remaining: 39 }, next.progress, '2026-11', VERSION), 'stuck');
  assert.equal(main.monthlyRunState({ messages: 3, remaining: 38 }, next.progress, '2026-11', VERSION), 'partial');
  assert.ok(main.SAFETY_CONTINUE_MS > 6 * MINUTE);
});

test('RunLog rows left running by a stopped run are found, fresh ones and finished ones are not', () => {
  const now = Date.parse('2026-12-24T10:00:00Z');
  const at = (minutes) => new Date(now - minutes * MINUTE);
  const row = (started, status) => [started, '', 'live', 0, 0, 0, '', status, '', '', 'a@x'];
  const values = [
    ['started_at'],
    row(at(30), 'running'),
    row(at(30), 'partial'),
    row(at(2), 'running'),
    row(at(20).toISOString(), 'running'),
    row(at(40), 'running')
  ];
  assert.deepEqual(main.killedRunLogRows(values, now, 6), [2, 5]);
});

test('a batch does not wait on the OCR quota; other callers still retry', () => {
  const quota = new Error('User rate limit exceeded');
  assert.equal(ocr.driveRetryAllowed(quota, 0, false), false);
  assert.equal(ocr.driveRetryAllowed(quota, 0, true), true);
  assert.equal(ocr.driveRetryAllowed(quota, 3, true), false);
  assert.equal(ocr.driveRetryAllowed(new Error('other'), 0, true), false);
  assert.ok(sheet.RUN_TIME_BUDGET_MS <= 4 * MINUTE);
});

/**
 * A made-up mailbox of `count` messages: even ones carry a PDF invoice, odd
 * ones carry nothing to save. Two queries find every thread. A fake clock:
 * reading a message costs 1 s, saving a file 20 s, the scan 1 ms a message.
 */
function fakeMailbox(count) {
  const messages = [];
  for (let i = 0; i < count; i++) {
    const id = 'm' + String(i).padStart(4, '0');
    messages.push({
      id,
      threadId: 't' + Math.floor(i / 2),
      dateYmd: '2026-11-' + String((i % 28) + 1).padStart(2, '0'),
      labelNames: [],
      subject: 'doc ' + i,
      from: 'Vendor <billing@vendor.example>',
      attachments: i % 2 === 0 ? [{ index: 0, name: 'inv-' + i + '.pdf', mime: 'application/pdf' }] : [],
      body: 'hello',
      hasBody: true
    });
  }
  return messages;
}

function withFakeServices(count, run, shape) {
  const names = [
    'Session', 'PropertiesService', 'currentMailbox_', 'readInvoiceRows', 'readClientMessages', 'readClientMessage_',
    'gmailFailureIsPassing', 'cappedQueriesNote', 'noteRunStep_',
    'responsesForMessage_', 'noticeWithoutInvoice', 'notInvoiceNotice', 'buildCollectQueries', 'partitionCollectMessages',
    'formatRunCoverage', 'resolveCollectMonth', 'buildCollectWork', 'messageIdFromSource', 'staleMessageIds',
    'messageVersionStale', 'sourcesForMessage', 'runShouldStop', 'RUN_TIME_BUDGET_MS', 'EXTRACT_VERSION',
    'setDriveRetryWaits_', 'isDriveRateLimit_', 'hasProcessedLabel_', 'labelClientThreads', 'appendInvoiceRows',
    'deleteInvoiceSources_', 'savePlannedCopies', 'DriveApp', 'readDriveFileText', 'invoiceRowsFromText',
    'emailFromHeader', 'applyClassification', 'classifyInvoice', 'ensureMonthFolder', 'rememberInvoicesFolderId',
    'buildInvoiceFileName', 'todayYmd_', 'Logger', 'isBodyPdfSource_', 'isBodyPdfConversionError', 'autoStatusValue'
  ];
  const saved = {};
  for (const name of names) saved[name] = global[name];
  const realNow = Date.now;
  let clock = Date.parse('2026-12-24T10:00:00Z');
  const box = {
    messages: shape ? shape(fakeMailbox(count)) : fakeMailbox(count),
    readFailure: null,
    rows: [],
    props: {},
    heavyReads: [],
    labeled: [],
    killAfterFiles: Infinity,
    files: 0,
    advance: (ms) => (clock += ms),
    now: () => clock
  };
  Object.assign(global, {
    Session: { getScriptTimeZone: () => 'Asia/Jerusalem' },
    PropertiesService: {
      getUserProperties: () => ({
        getProperty: (k) => (k in box.props ? box.props[k] : null),
        setProperty: (k, v) => (box.props[k] = String(v)),
        setProperties: (values) => Object.assign(box.props, values),
        deleteProperty: (k) => delete box.props[k]
      })
    },
    currentMailbox_: () => 'elad@example.co.il',
    readInvoiceRows: () => box.rows.map((r) => Object.assign({}, r)),
    readClientMessages: () => {
      box.advance(box.messages.length);
      const light = box.messages.map((m) => ({ id: m.id, threadId: m.threadId, dateYmd: m.dateYmd, labelNames: m.labelNames }));
      return { messages: light, queryLogs: [], queryCounts: [light.length, light.length] };
    },
    readClientMessage_: (id) => {
      box.advance(1000);
      if (box.readFailure) throw new Error(box.readFailure);
      box.heavyReads.push(id);
      return box.messages.find((m) => m.id === id) || null;
    },
    gmailFailureIsPassing: gmail.gmailFailureIsPassing,
    cappedQueriesNote: gmail.cappedQueriesNote,
    noteRunStep_: diagnose.noteRunStep_,
    responsesForMessage_: () => ({}),
    noticeWithoutInvoice: () => null,
    notInvoiceNotice: () => null,
    buildCollectQueries: (o) => ({ month: o.month, queries: ['q1', 'q2'] }),
    partitionCollectMessages: gmail.partitionCollectMessages,
    formatRunCoverage: gmail.formatRunCoverage,
    resolveCollectMonth: gmail.resolveCollectMonth,
    buildCollectWork: drive.buildCollectWork,
    messageIdFromSource: sheet.messageIdFromSource,
    staleMessageIds: sheet.staleMessageIds,
    messageVersionStale: sheet.messageVersionStale,
    sourcesForMessage: sheet.sourcesForMessage,
    runShouldStop: sheet.runShouldStop,
    RUN_TIME_BUDGET_MS: sheet.RUN_TIME_BUDGET_MS,
    EXTRACT_VERSION: VERSION,
    setDriveRetryWaits_: () => true,
    isDriveRateLimit_: ocr.isDriveRateLimit_,
    hasProcessedLabel_: gmail.hasProcessedLabel_,
    labelClientThreads: (ids) => {
      box.labeled.push(...ids);
      for (const m of box.messages) if (ids.indexOf(m.threadId) >= 0 && m.labelNames.indexOf('invoices/processed') < 0) m.labelNames = m.labelNames.concat('invoices/processed');
    },
    appendInvoiceRows: (rows) => box.rows.push(...rows.map((r) => Object.assign({}, r))),
    deleteInvoiceSources_: (sources) => (box.rows = box.rows.filter((r) => sources.indexOf(sheet.invoiceSourceId(r.source)) < 0)),
    savePlannedCopies: (plans) => {
      if (box.files >= box.killAfterFiles) throw new Error('KILLED by the 6-minute limit');
      box.advance(box.fileMs || 20000);
      box.files++;
      return [{ id: 'f-' + plans[0].messageId + '-' + plans[0].attachmentIndex }];
    },
    DriveApp: { getFileById: (id) => ({ getUrl: () => 'https://drive/' + id }) },
    readDriveFileText: () => ({ text: 'חשבונית מס' }),
    invoiceRowsFromText: () => [{ doc_type: 'tax_invoice' }],
    emailFromHeader: () => 'billing@vendor.example',
    applyClassification: (fields) => (fields.status = 'OK'),
    classifyInvoice: () => ({}),
    ensureMonthFolder: () => ({ getId: () => 'folder' }),
    rememberInvoicesFolderId: () => {},
    buildInvoiceFileName: () => 'x.pdf',
    todayYmd_: () => '2026-12-24',
    Logger: { log() {} },
    isBodyPdfSource_: drive.isBodyPdfSource_,
    isBodyPdfConversionError: drive.isBodyPdfConversionError,
    autoStatusValue: (status) => '1:' + status
  });
  Date.now = () => clock;
  try {
    return run(box);
  } finally {
    Date.now = realNow;
    for (const name of names) {
      if (saved[name] === undefined) delete global[name];
      else global[name] = saved[name];
    }
  }
}

const CONFIG = { month: '2026-11', today: '2026-12-24', processed_label: 'invoices/processed', invoices_folder_id: 'root' };

function batch(box) {
  return main.collectClientMonth(Object.assign({}, CONFIG), { messageLimit: 20, startedAt: box.now() });
}

test('hundreds of messages: each batch stays in its time budget, reads only what is left, and the month finishes', () => {
  withFakeServices(400, (box) => {
    const seen = new Set();
    let previous = null;
    let batches = 0;
    let result;
    do {
      const started = box.now();
      const before = box.heavyReads.length;
      result = batch(box);
      batches++;
      const read = box.heavyReads.slice(before);
      for (const id of read) {
        assert.equal(seen.has(id), false, id + ' was read by an earlier batch after it was finished');
        seen.add(id);
      }
      assert.equal(read.length, result.messages);
      // Budget 4 minutes, plus at most one file that started before it ran out.
      assert.ok(box.now() - started <= sheet.RUN_TIME_BUDGET_MS + 21000, 'batch took ' + (box.now() - started) / 1000 + ' s');
      const state = main.monthlyRunState(result, previous, '2026-11', VERSION);
      assert.notEqual(state, 'stuck');
      if (state === 'partial') previous = { month: '2026-11', remaining: result.remaining, version: VERSION };
    } while (result.remaining > 0 && batches < 100);
    assert.equal(result.remaining, 0);
    assert.equal(seen.size, 400, 'every message read once');
    assert.equal(box.rows.length, 200, 'one row per invoice, no duplicates');
    assert.equal(new Set(box.rows.map((r) => r.source)).size, 200);
    assert.equal(box.labeled.length, 200, 'every thread with an invoice labeled once');
    // Running the month again reads nothing and finds nothing left.
    const again = batch(box);
    assert.deepEqual([again.messages, again.remaining, again.files], [0, 0, 0]);
    assert.match(again.coverage, /timing wait \d+s, scan \d+s, work \d+s, label \d+s; read 0 of 0 pending$/);
  });
});

test('a run stopped mid-batch loses nothing: the next batch keeps what was finished and saves no file twice', () => {
  withFakeServices(60, (box) => {
    box.killAfterFiles = 5;
    assert.throws(() => batch(box), /KILLED/);
    assert.equal(box.rows.length, 5);
    box.killAfterFiles = Infinity;
    let result;
    let guard = 0;
    do result = batch(box);
    while (result.remaining > 0 && ++guard < 20);
    assert.equal(box.rows.length, 30);
    assert.equal(new Set(box.rows.map((r) => r.source)).size, 30);
    assert.equal(box.files, 30, 'no file saved twice');
  });
});

test('a new EXTRACT_VERSION and a Reset month both make the batch read the messages again', () => {
  withFakeServices(10, (box) => {
    let result;
    do result = batch(box);
    while (result.remaining > 0);
    assert.equal(box.rows.length, 5);
    // Reset month: the rows are gone, so worked messages are read again; nothing-to-save ones are not.
    box.rows = [];
    const reads = box.heavyReads.length;
    do result = batch(box);
    while (result.remaining > 0);
    assert.equal(box.rows.length, 5);
    assert.equal(box.heavyReads.length - reads, 5);
    // A new version: every message is read again and its rows replaced.
    global.EXTRACT_VERSION = 'next';
    const before = box.heavyReads.length;
    do result = batch(box);
    while (result.remaining > 0);
    assert.equal(box.heavyReads.length - before, 10);
    assert.equal(box.rows.length, 5);
    assert.ok(box.rows.every((r) => r.extract_version === 'next'));
  });
});

test('the run page only schedules the batch; every write of the batch start comes before any work', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailboxes.js'), 'utf8');
  const run = page.slice(page.indexOf('function runMyMonth'), page.indexOf('function setMyExtraMailboxes'));
  assert.equal(/runMonthlyJob\(/.test(run), false);
  assert.match(run, /queueMonthProgress_\(text\);\s*scheduleContinueRun_\(CONTINUE_DELAY_MS\);/);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const locked = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  const safety = locked.indexOf('scheduleContinueRun_(SAFETY_CONTINUE_MS)');
  assert.ok(safety > 0 && safety < locked.indexOf('collectClientMonth('));
  assert.ok(locked.indexOf('writeMonthlyProgress_(start.progress)') < safety);
  // A batch that collected the last messages does not make the pack in the same run.
  const ready = locked.indexOf('if (collected.messages > 0)');
  assert.ok(ready > 0 && ready < locked.indexOf('publishMonth_('));
  // The chain ends only after the pack is made, and before the report mail.
  const publish = locked.indexOf('publishMonth_(');
  const clear = locked.indexOf('writeMonthlyProgress_(null);', publish);
  assert.ok(clear > publish && clear < locked.indexOf('sendRunReport_('));
  const collect = source.slice(source.indexOf('function collectClientMonth'), source.indexOf('function splitStoredPlans'));
  assert.match(collect, /setDriveRetryWaits_\(false\)/);
  // Bodies, files and links are read per message inside the loop, never for the whole month.
  assert.equal(/fetchMessagesById\(staleMessageIds/.test(collect), false);
  assert.match(collect, /readClientMessage_\(pending\[i\]\.id, zone\)/);
  assert.equal(/fetchMessagesById\(/.test(collect), false);
});

function finish(box, guard) {
  let result;
  let previous = null;
  let n = 0;
  do {
    result = batch(box);
    const state = main.monthlyRunState(result, previous, '2026-11', global.EXTRACT_VERSION);
    assert.notEqual(state, 'stuck', 'batch ' + (n + 1) + ' looked stuck: ' + JSON.stringify(result));
    previous = { month: '2026-11', remaining: result.remaining, version: global.EXTRACT_VERSION };
  } while (result.remaining > 0 && ++n < (guard || 50));
  return result;
}

function manyFiles(files) {
  return (messages) => {
    messages[0].attachments = [];
    for (let a = 0; a < files; a++) messages[0].attachments.push({ index: a, name: 'scan-' + a + '.pdf', mime: 'application/pdf' });
    return messages;
  };
}

test('after a new version, a message cut off between its files keeps every file, also in a labeled thread', () => {
  withFakeServices(4, (box) => {
    finish(box);
    assert.equal(box.rows.length, 4); // 3 files of m0000 + m0002
    assert.ok(box.messages[0].labelNames.indexOf('invoices/processed') >= 0, 'its thread is labeled');
    global.EXTRACT_VERSION = 'next';
    box.fileMs = 4 * MINUTE; // the budget runs out after the first file
    const cut = batch(box);
    assert.equal(cut.files, 1);
    assert.ok(cut.remaining > 0);
    box.fileMs = 20000;
    finish(box);
    const sources = box.rows.map((r) => r.source).sort();
    assert.deepEqual(sources, ['m0000#0', 'm0000#1', 'm0000#2', 'm0002#0']);
    assert.ok(box.rows.every((r) => r.extract_version === 'next'));
  }, manyFiles(3));
});

test('one message with many scans takes several batches and never looks stuck', () => {
  withFakeServices(2, (box) => {
    box.fileMs = 50000; // about 5 files a batch
    const result = finish(box);
    assert.equal(result.remaining, 0);
    assert.equal(box.rows.length, 30);
    assert.equal(box.files, 30);
  }, manyFiles(30));
});

test('a Gmail quota failure never marks a message as nothing to save', () => {
  withFakeServices(6, (box) => {
    box.readFailure = 'Service invoked too many times for one day: gmail.';
    assert.throws(() => batch(box), /Gmail could not read message m0000/);
    box.readFailure = null;
    finish(box);
    assert.equal(box.rows.length, 3, 'every invoice still collected');
  });
});

test('a message the search found that Gmail cannot read fails the run clearly instead of being dropped', () => {
  withFakeServices(4, (box) => {
    const gone = box.messages[0].id;
    const real = global.readClientMessage_;
    global.readClientMessage_ = (id) => (id === gone ? null : real(id));
    assert.throws(() => batch(box), /Gmail could not read message m0000/);
  });
});

/** Odd messages carry an invoice in the email body instead of nothing. */
function bodyInvoices(messages) {
  for (let i = 1; i < messages.length; i += 2) messages[i].body = '<p>חשבונית מס ' + i + ' סה"כ 117</p>';
  return messages;
}

/**
 * Saves files through the real htmlBodyToPdfBlob with fake conversions:
 * the body of every message in `broken` fails every way; `limit` is a
 * service error thrown by the first way.
 */
function withBodyConversion(box, broken, limit) {
  const services = { HtmlService: global.HtmlService, Utilities: global.Utilities, MimeType: global.MimeType };
  const pdf = { getBytes: () => Array.from(Buffer.from('%PDF-1.4\n')) };
  global.MimeType = { PDF: 'application/pdf' };
  global.HtmlService = {
    createHtmlOutput(html) {
      if (limit) throw new Error(limit);
      const clean = html.indexOf('<!DOCTYPE html><html dir="rtl"') === 0;
      if (clean ? box.cleanFails : html.indexOf('BROKEN') >= 0) {
        throw new Error('Malformed HTML content: ' + html.slice(0, 40));
      }
      return { getAs: () => pdf };
    }
  };
  global.Utilities = {
    newBlob: (data, mime) => ({
      getBytes: () => data,
      getAs: () => {
        if (box.cleanFails) throw new Error('Conversion failed');
        return pdf;
      }
    })
  };
  for (const m of box.messages) if (broken.indexOf(m.id) >= 0) m.body = '<td>חשבונית מס BROKEN</div';
  const save = global.savePlannedCopies;
  global.savePlannedCopies = (plans) => {
    if (drive.isBodyPdfSource_(plans[0].source)) {
      const message = box.messages.find((m) => m.id === plans[0].messageId);
      box.cleanFails = broken.indexOf(message.id) >= 0;
      drive.htmlBodyToPdfBlob(message.body, 'x.pdf');
    }
    return save(plans);
  };
  return () => Object.assign(global, services);
}

test('a valid email body and a broken one both still save as a PDF', () => {
  withFakeServices(4, (box) => {
    const restore = withBodyConversion(box, []);
    try {
      box.messages[3].body = '<p>חשבונית מס BROKEN</span></html';
      box.cleanFails = false;
      const result = finish(box);
      assert.equal(result.remaining, 0);
      assert.deepEqual(box.rows.map((r) => [r.source, r.status]).sort(), [
        ['m0000#0', 'OK'],
        ['m0001#email_body', 'OK'],
        ['m0002#0', 'OK'],
        ['m0003#email_body', 'OK']
      ]);
    } finally {
      restore();
    }
  }, bodyInvoices);
});

test('a body no conversion can save: one REVIEW row, the message is done, and every other message is collected', () => {
  withFakeServices(8, (box) => {
    const restore = withBodyConversion(box, ['m0003']);
    try {
      const result = finish(box);
      assert.equal(result.remaining, 0);
      assert.equal(box.rows.length, 8, '4 attachments, 3 bodies, 1 REVIEW row');
      const review = box.rows.filter((r) => r.status === 'REVIEW');
      assert.equal(review.length, 1);
      assert.equal(review[0].source, 'm0003#email_body');
      assert.equal(review[0].extract_version, global.EXTRACT_VERSION);
      assert.equal(review[0].mailbox, 'elad@example.co.il');
      assert.match(review[0].notes, /^review: email body was not saved as a PDF.*\(message m0003\): Email body did not convert to a PDF \(way 1: Malformed HTML/);
      assert.equal(review[0].file_link, undefined, 'no file was made for it');
      // Its thread is labeled like any finished message, and a second run reads nothing again.
      assert.ok(box.labeled.indexOf('t1') >= 0);
      const reads = box.heavyReads.length;
      const again = batch(box);
      assert.deepEqual([again.messages, again.remaining, again.files, again.rows], [0, 0, 0, 0]);
      assert.equal(box.heavyReads.length, reads);
      assert.equal(box.rows.length, 8, 'no duplicate REVIEW row');
    } finally {
      restore();
    }
  }, bodyInvoices);
});

test('a quota or permission error while saving a body still stops the run as before', () => {
  for (const limit of ['Service invoked too many times for one day: docs.', 'You do not have permission to call createHtmlOutput']) {
    withFakeServices(4, (box) => {
      const restore = withBodyConversion(box, [], limit);
      try {
        assert.throws(() => batch(box), (e) => e.message === limit);
        assert.equal(box.rows.some((r) => r.status === 'REVIEW'), false);
      } finally {
        restore();
      }
    }, bodyInvoices);
  }
});

test('the OCR quota on a body file still ends the batch to continue later, with no REVIEW row', () => {
  withFakeServices(4, (box) => {
    const save = global.savePlannedCopies;
    let once = true;
    global.savePlannedCopies = (plans) => {
      if (once && drive.isBodyPdfSource_(plans[0].source)) {
        once = false;
        throw new Error('User rate limit exceeded');
      }
      return save(plans);
    };
    const cut = batch(box);
    assert.match(cut.rateLimited, /User rate limit exceeded/);
    assert.ok(cut.remaining > 0);
    finish(box);
    assert.equal(box.rows.length, 4);
    assert.equal(box.rows.some((r) => r.status === 'REVIEW'), false);
  }, bodyInvoices);
});

test('the run catches only a body conversion failure, and only for an email body', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const collect = source.slice(source.indexOf('function collectClientMonth'), source.indexOf('function splitStoredPlans'));
  assert.match(collect, /if \(isBodyPdfSource_\(item\.source\) && isBodyPdfConversionError\(error\)\)/);
  assert.match(collect, /if \(!isDriveRateLimit_\(error\)\) throw error;/);
});
