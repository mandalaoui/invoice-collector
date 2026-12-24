const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const diagnose = require('../src/diagnose.js');
const config = require('../src/config.js');
const mailboxes = require('../src/mailboxes.js');

// Apps Script shares one scope: main.js calls diagnose.js as globals.
Object.assign(global, diagnose, { RUN_LOG_HEADERS: config.RUN_LOG_HEADERS });
const main = require('../src/main.js');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

function fakeProperties() {
  const store = {};
  return {
    store,
    service: {
      getScriptProperties: () => ({
        setProperty: (k, v) => (store[k] = v),
        getProperty: (k) => (k in store ? store[k] : null),
        deleteProperty: (k) => delete store[k]
      })
    }
  };
}

test('where a run is, as one line', () => {
  assert.equal(diagnose.formatRunStep(null), 'step=start');
  assert.equal(
    diagnose.formatRunStep({ step: 'save file', file: 'invoice-12.pdf', message: '18c2a', date: '2026-11-14', at: 212400, startedMs: 0 }),
    'step=save file file=invoice-12.pdf message=18c2a (2026-11-14) 212s into the batch'
  );
  assert.equal(diagnose.formatRunStep({ step: 'scan', at: 5000, startedMs: 1000 }), 'step=scan 4s into the batch');
});

test('the stack keeps the place in the code', () => {
  function storeSomething() {
    throw new Error('Service error: Drive');
  }
  let error;
  try {
    storeSomething();
  } catch (e) {
    error = e;
  }
  const stack = diagnose.stackLines(error, 2);
  assert.match(stack, /^at storeSomething /);
  assert.equal(stack.split(' < ').length, 2);
  assert.equal(diagnose.stackLines({ message: 'no stack' }), '');
});

test('every failure the code knows gets its own fix', () => {
  const cases = [
    ['Gmail could not read message 18c2: Service invoked too many times for one day: gmail.', 'gmail-quota'],
    ['Drive OCR quota still reached after 6 waits of 10 minutes; 12 messages are left for 2026-11. Run the month again later.', 'drive-quota'],
    ['Apps Script stopped 3 batches in a row at its 6-minute limit; 40 messages are left.', 'time-limit'],
    ['Exceeded maximum execution time', 'time-limit'],
    ['no progress: 5 messages are still left for 2026-11', 'no-progress'],
    ['accountant_email is empty', 'settings'],
    ['invoices_folder_id is empty', 'settings'],
    ['Original changed: invoice-12.pdf', 'original-changed'],
    ['invoice-12.pdf: pdf could not be normalized', 'pdf-file'],
    ['Exception: Service error: Drive', 'google-passing'],
    ['We\'re sorry, a server error occurred. Please wait a bit and try again.', 'google-passing'],
    ['אין לך גישה לגיליון Invoice Collector', 'access'],
    ['Exception: Access denied: DriveApp.', 'access'],
    ['Authorization is required to perform that action.', 'auth'],
    ['month must be YYYY-MM', 'month'],
    ['TypeError: Cannot read properties of undefined', 'unknown']
  ];
  for (const [message, id] of cases) assert.equal(diagnose.errorFixHint(message).id, id, message);
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'TROUBLESHOOT.he.md'), 'utf8');
  for (const hint of diagnose.FIX_HINTS.concat([{ id: 'unknown' }, { id: 'stalled' }])) {
    assert.ok(doc.indexOf('`' + hint.id + '`') >= 0, 'TROUBLESHOOT.he.md explains ' + hint.id);
  }
});

test('a failure in RunLog says what, where, what to do, and where in the code', () => {
  const error = new Error('Exception: Service error: Drive');
  const d = diagnose.describeRunError(error, { step: 'save file', file: 'a.pdf', message: 'm1', date: '2026-11-03', at: 9000, startedMs: 0 });
  assert.match(d.cell, /^Exception: Service error: Drive \| where: step=save file file=a\.pdf message=m1 \(2026-11-03\) 9s into the batch \| fix: .*\(TROUBLESHOOT: google-passing\) \| stack: at /);
  assert.ok(d.cell.length <= 1500);
  assert.equal(diagnose.describeRunError('plain', null).where, 'step=start');
  const mail = main.buildOwnerErrorMail(error, '2026-11', d);
  assert.match(mail.body, /Where: step=save file/);
  assert.match(mail.body, /What to do: a passing Google error/);
  assert.match(mail.body, /For Omer: at /);
  assert.equal(mail.body.indexOf('http'), -1);
});

test('a stopped batch leaves its step, and the next batch writes it to the killed row', () => {
  const props = fakeProperties();
  const saved = { PropertiesService: global.PropertiesService, runLogSheet_: global.runLogSheet_ };
  const written = {};
  const old = new Date(Date.now() - 20 * 60 * 1000);
  const rows = [
    [old, '', 'client', 0, 0, 0, '', 'running', '', '', 'elad@x'],
    [old, '', 'client', 0, 0, 0, '', 'running', '', '', 'bar@x'],
    [new Date(), '', 'client', 0, 0, 0, '', 'running', '', '', 'elad@x']
  ];
  try {
    global.PropertiesService = props.service;
    // elad's batch on sheet row 2 stops while saving a file.
    diagnose.beginRunSteps_(2, 'Elad@x', Date.now() - 200000);
    diagnose.noteRunStep_('save file', { message: 'm7', date: '2026-11-20', file: 'big-scan.pdf' });
    assert.equal(diagnose.readRunStep_('elad@x').file, 'big-scan.pdf');
    global.runLogSheet_ = () => ({
      getLastRow: () => 4,
      getRange: (row, col, numRows, numCols) => ({
        getValues: () => rows.slice(row - 2, row - 2 + numRows),
        setValue: (v) => (written[row + ':' + col] = v)
      })
    });
    assert.equal(main.markKilledRunLogRows_(4, 'elad@x'), 1);
  } finally {
    diagnose.endRunSteps_();
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete global[k];
      else global[k] = saved[k];
    }
  }
  assert.match(written['2:7'], /stopped while: step=save file file=big-scan\.pdf message=m7 \(2026-11-20\) \d+s into the batch/);
  assert.match(written['2:7'], /TROUBLESHOOT: time-limit/);
  assert.equal(written['3:7'], 'stopped by the Apps Script 6-minute limit; the next batch continued', "bar's row has no breadcrumb of its own");
  assert.equal(written['2:8'], 'killed');
  assert.equal(Object.keys(props.store).length, 0, 'an ended run removes its breadcrumb');
});

test('the steps are noted before the work they name, and cleared when the run ends', () => {
  const source = read('main.js');
  const locked = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  const begin = locked.indexOf('beginRunSteps_(logRow, me, startedMs)');
  assert.ok(begin > locked.indexOf('markKilledRunLogRows_(logRow, me)') && begin < locked.indexOf('startBatchProgress('));
  assert.match(locked, /\} finally \{\s*\/\/[^\n]*\n\s*endRunSteps_\(\);\s*\}\s*\}\s*$/);
  assert.match(locked, /var described = describeRunError\(error, currentRunStep_\(\)\);\s*failRunLog_\(logRow, [^)]*\), error, described\);/);
  assert.match(locked, /step: described\.where,\s*fix: described\.fix/);
  const collect = source.slice(source.indexOf('function collectClientMonth'), source.indexOf('function splitStoredPlans'));
  assert.ok(collect.indexOf("noteRunStep_('read message'") < collect.indexOf('readClientMessage_(pending[i].id, zone)'));
  assert.ok(collect.indexOf("noteRunStep_('save file'") < collect.indexOf('storeClientPlan_(item'));
  const publish = source.slice(source.indexOf('function publishMonth_'), source.indexOf('function buildOwnerErrorMail'));
  assert.ok(publish.indexOf("noteRunStep_('pack: merged pdf')") < publish.indexOf('createMergedInvoicePdf('));
  assert.ok(publish.indexOf("noteRunStep_('pack: draft')") < publish.indexOf('draftMonthlyPack('));
});

test('diagnosis: one verdict, and FAIL only when something must be done', () => {
  const v = diagnose.diagnoseVerdict;
  const failed = v({ lastRun: { status: 'error', error: 'no progress: 3 left', step: 'step=save file', fix: 'do x (TROUBLESHOOT: no-progress)' }, rows: [] });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.lines, ['the last run failed: no progress: 3 left', 'where: step=save file', 'fix: do x (TROUBLESHOOT: no-progress)']);
  const stalled = v({ lastRun: { status: 'stalled', idleMinutes: 40, month: '2026-11' }, progress: { month: '2026-11' }, continueTriggers: 0, rows: [] });
  assert.equal(stalled.ok, false);
  assert.match(stalled.lines[1], /\?run=2026-11 once/);
  const running = v({ lastRun: { status: 'partial', remaining: 40, month: '2026-11' }, progress: { month: '2026-11' }, continueTriggers: 1, rows: [{ status: 'partial' }, { status: 'killed' }] });
  assert.equal(running.ok, true);
  assert.deepEqual(running.lines, ['running: 40 messages left', '1 of the last 2 batches were stopped by the 6-minute limit (RunLog says what each was doing)']);
  const noTrigger = v({ lastRun: { status: 'partial', month: '2026-11' }, progress: { month: '2026-11' }, continueTriggers: 0, rows: [] });
  assert.match(noTrigger.lines[0], /no continuation trigger/);
  assert.equal(v({ lastRun: { status: 'ok', month: '2026-11', documents: 31 }, rows: [] }).lines[0], 'the last month finished: 2026-11, 31 documents');
  assert.deepEqual(v({ lastRun: null, rows: [] }), { ok: true, lines: ['no run yet for this account'] });
});

test('the run page and ?view=diagnose show where and what to do', () => {
  assert.deepEqual(mailboxes.webRequest({ view: 'diagnose' }), { kind: 'diagnose', month: '' });
  const lines = mailboxes.runResultLines({ status: 'error', error: 'boom', step: 'step=scan 3s into the batch', fix: 'do y (TROUBLESHOOT: unknown)' });
  assert.deepEqual(lines, ['STATUS=error', 'ERROR=boom', 'STEP=step=scan 3s into the batch', 'FIX=do y (TROUBLESHOOT: unknown)']);
  const page = read('mailboxes.js');
  assert.match(page, /if \(request\.kind === 'diagnose'\) \{\s*try \{\s*var diagnosis = diagnoseMyRun\(\);/);
  assert.equal(config.RUN_LOG_HEADERS[6], 'errors');
});

test('diagnoseMyRun only reads', () => {
  const source = read('diagnose.js');
  const fn = source.slice(source.indexOf('function diagnoseMyRun'), source.indexOf('if (typeof module'));
  assert.equal(/setValue|setProperty|deleteProperty|deleteTrigger|newTrigger|sendEmail|setTrashed|appendRow|writeLastRun_|writeMonthlyProgress_/.test(fn), false);
});
