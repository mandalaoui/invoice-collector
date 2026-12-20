const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sheet = require('../src/sheet.js');
const drive = require('../src/drive.js');

global.invoiceSourceId = sheet.invoiceSourceId;
global.linkSourceKey = drive.linkSourceKey;
const main = require('../src/main.js');

function plan(messageId, index) {
  return { messageId: messageId, threadId: 't-' + messageId, source: 'attachment', attachmentIndex: index };
}

test('plans already on the sheet are done and do not count toward the batch', () => {
  const plans = [plan('m1', 0), plan('m1', 1), plan('m2', 0), plan('m3', 0)];
  const existing = [
    { source: 'm1#0', extract_version: '7' },
    { source: 'm1#1#p1-2', extract_version: '7' },
    { source: 'm2#0', extract_version: '6' }
  ];
  const split = main.splitStoredPlans(plans, existing, (id) => id === 'm2');
  assert.deepEqual(split.done.map((p) => p.messageId + '#' + p.attachmentIndex), ['m1#0', 'm1#1']);
  assert.deepEqual(split.todo.map((p) => p.messageId + '#' + p.attachmentIndex), ['m2#0', 'm3#0']);

  const capped = drive.limitCollectPlans(split.todo, { messageLimit: 1 });
  assert.deepEqual(capped.map((p) => p.messageId), ['m2']);
});

test('a message is left until every one of its planned files is finished', () => {
  const plans = [plan('m1', 0), plan('m1', 1), plan('m2', 0)];
  assert.equal(main.remainingMessageCount(plans, plans), 0);
  assert.equal(main.remainingMessageCount(plans, [plans[0]]), 2);
  assert.equal(main.remainingMessageCount(plans, [plans[0], plans[1]]), 1);
  assert.equal(main.remainingMessageCount([], []), 0);
});

test('the month is published only when nothing is left, and a run that does not move forward stops', () => {
  assert.equal(main.monthlyRunState({ messages: 20, remaining: 0 }, null, '2026-11'), 'complete');
  assert.equal(main.monthlyRunState({ messages: 20, remaining: 30 }, null, '2026-11'), 'partial');
  assert.equal(
    main.monthlyRunState({ messages: 20, remaining: 10 }, { month: '2026-11', remaining: 30 }, '2026-11'),
    'partial'
  );
  assert.equal(
    main.monthlyRunState({ messages: 20, remaining: 30 }, { month: '2026-11', remaining: 30 }, '2026-11'),
    'stuck'
  );
  assert.equal(
    main.monthlyRunState({ messages: 20, remaining: 30 }, { month: '2026-10', remaining: 5 }, '2026-11'),
    'partial'
  );
  assert.equal(main.monthlyRunState({ messages: 0, remaining: 3 }, null, '2026-11'), 'stuck');
});

test('a partial run schedules the next batch before any summary, PDF, or draft', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const body = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  const partial = body.indexOf("state === 'partial'");
  const publish = body.indexOf('publishMonth_(');
  assert.ok(partial > 0 && publish > partial);
  assert.ok(body.slice(partial, publish).indexOf('scheduleContinueRun_()') > 0);
  assert.ok(body.slice(partial, publish).indexOf('return ') > 0);
  assert.ok(source.indexOf('LockService.getScriptLock()') > 0);
  assert.match(source, /if \(processed > 0 && runShouldStop\(/);
});
