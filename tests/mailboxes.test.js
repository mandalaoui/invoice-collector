const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config.js');
const mailboxes = require('../src/mailboxes.js');
const sheet = require('../src/sheet.js');
const drive = require('../src/drive.js');

global.invoiceSourceId = sheet.invoiceSourceId;
global.linkSourceKey = drive.linkSourceKey;
const main = require('../src/main.js');

const office = {
  mailboxes: [' Dana@Office.example ', 'avi@office.example', 'dana@office.example', 'not-an-address'],
  owner_email: 'owner@office.example'
};

test('the mailbox list is trimmed, lower case, and once each', () => {
  assert.deepEqual(mailboxes.mailboxList(office), ['dana@office.example', 'avi@office.example']);
  assert.equal(mailboxes.isMultiMailbox(office), true);
  assert.equal(mailboxes.isMultiMailbox({ mailboxes: [] }), false);
  const field = config.SETTINGS_FIELDS.find((f) => f.key === 'mailboxes');
  assert.equal(field.type, 'lines');
  assert.equal(field.value, '');
  assert.deepEqual(config.getConfig([['mailboxes', 'a@x.example\nb@x.example']]).mailboxes, ['a@x.example', 'b@x.example']);
  const commas = config.getConfig([['mailboxes', 'A@x.example, b@x.example;c@x.example\nd@x.example']]);
  assert.deepEqual(mailboxes.mailboxList(commas), ['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example']);
});

test('with no mailboxes the runner collects and publishes, as before', () => {
  assert.deepEqual(mailboxes.mailboxRole('anyone@x.example', { mailboxes: [] }), {
    multi: false,
    collects: true,
    publishes: true
  });
});

test('a listed mailbox collects, the owner publishes, and the owner may also collect', () => {
  assert.deepEqual(mailboxes.mailboxRole('AVI@office.example', office), { multi: true, collects: true, publishes: false });
  assert.deepEqual(mailboxes.mailboxRole('owner@office.example', office), { multi: true, collects: false, publishes: true });
  const both = { mailboxes: ['owner@office.example', 'avi@office.example'], owner_email: 'Owner@Office.example' };
  assert.deepEqual(mailboxes.mailboxRole('owner@office.example', both), { multi: true, collects: true, publishes: true });
  assert.deepEqual(mailboxes.mailboxRole('guest@else.example', office), { multi: true, collects: false, publishes: false });
});

test('the pack waits until every listed mailbox collected the month', () => {
  const list = mailboxes.mailboxList(office);
  let state = {};
  assert.deepEqual(mailboxes.missingMailboxes(list, state, '2026-12'), list);
  state = mailboxes.markCollected(state, '2026-12', 'Dana@Office.example', '2027-01-02T06:00:00Z', 40);
  assert.deepEqual(mailboxes.missingMailboxes(list, state, '2026-12'), ['avi@office.example']);
  state = mailboxes.markCollected(state, '2026-12', 'avi@office.example', '2027-01-02T06:05:00Z', 12);
  assert.deepEqual(mailboxes.missingMailboxes(list, state, '2026-12'), []);
  assert.equal(mailboxes.scannedForMonth(state, '2026-12'), 52);
  assert.deepEqual(mailboxes.missingMailboxes(list, state, '2027-01'), list);
});

test('only the newest months are kept in the collected state', () => {
  let state = {};
  for (let m = 1; m <= 9; m++) {
    state = mailboxes.markCollected(state, '2026-0' + m, 'a@x.example', 'now', 1);
  }
  assert.deepEqual(Object.keys(state).sort(), ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']);
});

test('the owner waits an hour at a time and gives up after the limit', () => {
  assert.deepEqual(mailboxes.publishWaitStep(0, 24), { action: 'wait', attempts: 1 });
  assert.deepEqual(mailboxes.publishWaitStep(23, 24), { action: 'wait', attempts: 24 });
  assert.deepEqual(mailboxes.publishWaitStep(24, 24), { action: 'give_up', attempts: 24 });
  assert.equal(mailboxes.PUBLISH_MAX_WAITS, 24);
});

test('the status says who is connected and who collected the month', () => {
  const lines = mailboxes.mailboxStatusLines(
    ['dana@office.example', 'avi@office.example'],
    { 'dana@office.example': '2026-12-20T10:00:00Z' },
    { '2026-12': { 'dana@office.example': { at: '2027-01-02T06:00:00Z', scanned: 3 } } },
    '2026-12'
  );
  assert.deepEqual(lines, [
    'dana@office.example: connected 2026-12-20, 2026-12 collected 2027-01-02 06:00',
    'avi@office.example: NOT connected, 2026-12 not collected yet'
  ]);
});

test('the connect page escapes the address and only offers buttons to a listed mailbox', () => {
  const listed = mailboxes.connectPageHtml({ email: 'dana@office.example', listed: true, connected: false });
  assert.match(listed, /dir="rtl"/);
  assert.match(listed, /connectMyMailbox/);
  assert.match(listed, /disconnectMyMailbox/);
  const unlisted = mailboxes.connectPageHtml({ email: '<b>x@y</b>', listed: false, connected: false });
  assert.equal(unlisted.includes('connectMyMailbox'), false);
  assert.equal(unlisted.includes('<b>x@y</b>'), false);
  assert.ok(unlisted.includes('&lt;b&gt;x@y&lt;/b&gt;'));
  const blocked = mailboxes.connectPageHtml({ email: 'dana@office.example', listed: false, noAccess: true });
  assert.ok(blocked.includes('אין גישה לגיליון'));
  assert.equal(blocked.includes('connectMyMailbox'), false);
});

test('a mailbox reprocesses only its own rows; rows without a mailbox count for everyone', () => {
  const rows = [
    { source: 'a#0', mailbox: 'dana@office.example' },
    { source: 'b#0', mailbox: 'avi@office.example' },
    { source: 'c#0', mailbox: '' }
  ];
  assert.deepEqual(main.rowsOfMailbox(rows, 'Dana@office.example').map((r) => r.source), ['a#0', 'c#0']);
  assert.equal(main.rowsOfMailbox(rows, '').length, 3);
  assert.equal(config.INVOICE_HEADERS[config.INVOICE_HEADERS.length - 1], 'mailbox');
  assert.equal(config.RUN_LOG_HEADERS[config.RUN_LOG_HEADERS.length - 1], 'mailbox');
});

test('a collector never mails or drafts; only the owner publishes and mails errors', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const run = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishStep_'));
  assert.match(run, /if \(!role\.publishes\) \{[\s\S]*?status = 'collected'[\s\S]*?return /);
  assert.match(run, /if \(role\.publishes\) sendOwnerError_\(/);
  assert.ok(run.indexOf('markMailboxCollected_(month, me') > 0);
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailboxes.js'), 'utf8');
  assert.equal(/sendEmail|createDraft/.test(page), false);
  const progress = source.slice(source.indexOf('function readMonthlyProgress_'), source.indexOf('function removeContinueTriggers_'));
  assert.equal(progress.includes('getScriptProperties'), false);
});
