const test = require('node:test');
const assert = require('node:assert/strict');
const gmail = require('../src/gmail.js');
const drive = require('../src/drive.js');

const labeled = ['invoices/processed'];

test('a new invoice in a thread that already has the label is kept', () => {
  const result = gmail.partitionCollectMessages(
    [
      { id: 'oct', subject: 'Your invoice', dateYmd: '2026-10-02', labelNames: labeled },
      { id: 'nov-old', subject: 'Your invoice', dateYmd: '2026-11-02', labelNames: labeled },
      { id: 'nov-new', subject: 'Your invoice', dateYmd: '2026-11-20', labelNames: labeled }
    ],
    { month: '2026-11', processedLabel: 'invoices/processed', storedMessageIds: { oct: true, 'nov-old': true } }
  );
  assert.deepEqual(result.kept.map((row) => row.id), ['nov-new']);
  assert.equal(result.skipped['processed label'], 1);
  assert.equal(result.skipped['outside month'], 1);
});

test('without stored ids the thread label still skips, as the dev fixture runs expect', () => {
  const result = gmail.partitionCollectMessages(
    [{ id: 'nov-new', subject: 'Your invoice', dateYmd: '2026-11-20', labelNames: labeled }],
    { month: '2026-11', processedLabel: 'invoices/processed' }
  );
  assert.deepEqual(result.kept, []);
});

test('a thread is labeled only when every planned message in it is finished', () => {
  const plans = [
    { messageId: 'a', threadId: 't1' },
    { messageId: 'b', threadId: 't1' },
    { messageId: 'b', threadId: 't1' },
    { messageId: 'c', threadId: 't2' }
  ];
  assert.deepEqual(drive.clientThreadsToLabel(plans, plans), ['t1', 't2']);
  assert.deepEqual(drive.clientThreadsToLabel(plans, [plans[0], plans[3]]), ['t2']);
  assert.deepEqual(drive.clientThreadsToLabel(plans, [plans[0], plans[1], plans[3]]), ['t2']);
  assert.deepEqual(drive.clientThreadsToLabel(plans, []), []);
});
