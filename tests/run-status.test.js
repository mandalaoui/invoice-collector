const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// Apps Script shares one scope: main.js calls diagnose.js as globals.
Object.assign(global, require('../src/diagnose.js'));
const main = require('../src/main.js');
const mailboxes = require('../src/mailboxes.js');

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-12-22T10:00:00Z');

function ago(minutes) {
  return new Date(NOW - minutes * MINUTE).toISOString();
}

test('a partial run that has not moved for 15 minutes shows as stalled', () => {
  const fresh = { status: 'partial', month: '2026-11', remaining: 39, at: ago(14) };
  assert.equal(mailboxes.lastRunView(fresh, NOW).status, 'partial');
  const old = { status: 'partial', month: '2026-11', mailbox: 'elad@example.co.il', remaining: 39, at: ago(15) };
  const view = mailboxes.lastRunView(old, NOW);
  assert.equal(view.status, 'stalled');
  assert.equal(view.lastStatus, 'partial');
  assert.equal(view.idleMinutes, 15);
  assert.equal(old.status, 'partial', 'the stored run is not changed');
  assert.deepEqual(mailboxes.runResultLines(view), [
    'STATUS=stalled',
    'MONTH=2026-11',
    'MAILBOX=elad@example.co.il',
    'REMAINING=39',
    'LAST_STATUS=partial',
    'IDLE_MINUTES=15',
    'AT=' + old.at
  ]);
});

test("Elad's run: one batch on 20/12 18:12, then nothing, is stalled on 22/12", () => {
  const run = { status: 'partial', month: '2026-11', remaining: 39, at: '2026-12-20T16:12:00.000Z' };
  const view = mailboxes.lastRunView(run, NOW);
  assert.equal(view.status, 'stalled');
  assert.equal(view.idleMinutes, 41 * 60 + 48);
});

test('a busy run that never started is stalled too; finished runs never are', () => {
  assert.equal(mailboxes.lastRunView({ status: 'busy', month: '2026-11', at: ago(30) }, NOW).status, 'stalled');
  for (const status of ['ok', 'error', 'none']) {
    assert.equal(mailboxes.lastRunView({ status, at: ago(600) }, NOW).status, status);
  }
  assert.equal(mailboxes.lastRunView({ status: 'partial', at: 'not a time' }, NOW).status, 'partial');
  assert.equal(mailboxes.lastRunView(null, NOW), null);
  assert.equal(mailboxes.STALL_AFTER_MS, 15 * MINUTE);
});

test('the status page and the run page show the stalled view', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailboxes.js'), 'utf8');
  assert.match(source, /function myLastRun\(\) \{\s*return runResultLines\(lastRunView\(readLastRun_\(\), Date\.now\(\)\)\);/);
  assert.match(source, /info\.lastRun = lastRunView\(readLastRun_\(\), Date\.now\(\)\);/);
});

test("Drive's OCR quota pauses the batch and continues later, up to about an hour", () => {
  const limited = { messages: 3, remaining: 30, rateLimited: 'User rate limit exceeded for OCR' };
  assert.equal(main.monthlyRunState(limited, null, '2026-11'), 'ocr_wait');
  // Not "stuck" even when nothing moved: the quota, not the mail, stopped it.
  assert.equal(main.monthlyRunState(limited, { month: '2026-11', remaining: 30 }, '2026-11'), 'ocr_wait');
  const waits = (n) => ({ month: '2026-11', remaining: 30, ocrWaits: n });
  assert.equal(main.monthlyRunState(limited, waits(main.OCR_WAIT_LIMIT - 1), '2026-11'), 'ocr_wait');
  assert.equal(main.monthlyRunState(limited, waits(main.OCR_WAIT_LIMIT), '2026-11'), 'ocr_limit');
  assert.equal(main.monthlyRunState(limited, { month: '2026-10', ocrWaits: 9 }, '2026-11'), 'ocr_wait');
  assert.equal(main.ocrWaitsBefore(waits(2), '2026-11'), 2);
  assert.equal(main.ocrWaitsBefore(waits(2), '2026-10'), 0);
  assert.equal(main.ocrWaitsBefore(null, '2026-11'), 0);
  assert.equal(main.monthlyRunState({ messages: 3, remaining: 0, rateLimited: 'x' }, null, '2026-11'), 'complete');
  // Each wait is shorter than the stall time, so a waiting run never looks stalled.
  assert.ok(main.OCR_WAIT_MS < mailboxes.STALL_AFTER_MS);
});

test('the OCR quota error ends the batch instead of failing the run', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const collect = source.slice(source.indexOf('function collectClientMonth'), source.indexOf('function splitStoredPlans'));
  assert.match(collect, /catch \(error\) \{[\s\S]*?if \(!isDriveRateLimit_\(error\)\) throw error;[\s\S]*?break;/);
  assert.match(collect, /rateLimited: rateLimited/);
  const run = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  assert.match(run, /state === 'partial' \|\| state === 'ocr_wait'/);
  assert.match(run, /scheduleContinueRun_\(ocrWait \? OCR_WAIT_MS : CONTINUE_DELAY_MS\)/);
  assert.match(run, /state === 'ocr_limit'[\s\S]*?throw new Error/);
});

test('a partial RunLog row records the rows and files of its batch', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const run = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  const partial = run.slice(run.indexOf("state === 'partial'"), run.indexOf("entry.status = 'partial'") + 200);
  assert.match(partial, /entry\.rows = collected\.rows/);
  assert.match(partial, /entry\.files = collected\.files/);
  const collect = source.slice(source.indexOf('function collectClientMonth'), source.indexOf('function splitStoredPlans'));
  assert.match(collect, /files\+\+;/);
  assert.match(collect, /files: files,/);
});

test('a run that fails before its RunLog row is an error in RunLog and in the status', () => {
  const saved = {};
  const names = ['currentMailbox_', 'getConfig', 'beginRunLog_', 'updateRunLog_', 'writeLastRun_', 'PropertiesService', 'GmailApp'];
  for (const name of names) saved[name] = global[name];
  const logged = [];
  const sent = [];
  let last = null;
  try {
    global.currentMailbox_ = () => 'elad@example.co.il';
    global.getConfig = () => {
      throw new Error('Settings sheet not found');
    };
    global.beginRunLog_ = (entry) => {
      logged.push(Object.assign({}, entry));
      return 5;
    };
    global.updateRunLog_ = () => assert.fail('there is no row to update');
    global.writeLastRun_ = (run) => (last = run);
    global.PropertiesService = { getUserProperties: () => ({ deleteProperty() {}, setProperty() {}, getProperty: () => null }) };
    global.GmailApp = { sendEmail: (...args) => sent.push(args) };
    assert.throws(() => main.runMonthlyJobLocked_('2026-11'), /Settings sheet not found/);
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete global[name];
      else global[name] = saved[name];
    }
  }
  assert.equal(logged.length, 1);
  assert.equal(logged[0].status, 'error');
  assert.match(logged[0].errors, /Settings sheet not found/);
  assert.equal(logged[0].mailbox, 'elad@example.co.il');
  assert.deepEqual([last.status, last.month, last.mailbox], ['error', '2026-11', 'elad@example.co.il']);
  assert.equal(sent.length, 1, 'the failure note goes to the runner, as for any failure');
  assert.equal(sent[0][0], 'elad@example.co.il');
});

test('the run page keeps an access failure as the last run', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailboxes.js'), 'utf8');
  const run = source.slice(source.indexOf('function runMyMonth'), source.indexOf('function setMyExtraMailboxes'));
  assert.match(run, /try \{\s*var config = checkSharedAccess_\(\);[\s\S]*?catch \(error\) \{[\s\S]*?writeLastRun_\(\{ status: 'error'/);
});
