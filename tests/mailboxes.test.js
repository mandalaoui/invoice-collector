const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/config.js');
const sheet = require('../src/sheet.js');
const drive = require('../src/drive.js');
const report = require('../src/report.js');

global.mergedPdfName = report.mergedPdfName;
global.invoiceSourceId = sheet.invoiceSourceId;
global.linkSourceKey = drive.linkSourceKey;
const mailboxes = require('../src/mailboxes.js');
// Apps Script shares one scope: main.js calls diagnose.js as globals.
Object.assign(global, require('../src/diagnose.js'));
const main = require('../src/main.js');

const office = config.getConfig([
  ['extra_mailboxes', 'Office@x.example: elad@x.example, bar@x.example; office@x.example\nbroken line without colon\nbar@x.example:']
]);

test('extra_mailboxes is one line per person, with commas, and never repeats the person', () => {
  const field = config.SETTINGS_FIELDS.find((f) => f.key === 'extra_mailboxes');
  assert.equal(field.type, 'lines');
  assert.equal(field.value, '');
  assert.equal(config.SETTINGS_FIELDS.some((f) => f.key === 'mailboxes'), false);
  assert.deepEqual(mailboxes.parseExtraMailboxes(office.extra_mailboxes), {
    'office@x.example': ['elad@x.example', 'bar@x.example'],
    'bar@x.example': []
  });
});

test('whoever runs gets their own mailbox first, then only their own extras', () => {
  assert.deepEqual(mailboxes.packMailboxes('OFFICE@x.example', office), [
    'office@x.example',
    'elad@x.example',
    'bar@x.example'
  ]);
  assert.deepEqual(mailboxes.packMailboxes('elad@x.example', office), ['elad@x.example']);
  assert.deepEqual(mailboxes.packMailboxes('dana@x.example', config.getConfig([])), ['dana@x.example']);
});

test('a pack holds only its mailboxes; rows saved before mailboxes count for whoever runs', () => {
  const rows = [
    { source: 'a#0', mailbox: 'elad@x.example' },
    { source: 'b#0', mailbox: 'bar@x.example' },
    { source: 'c#0', mailbox: '' }
  ];
  assert.deepEqual(mailboxes.rowsForPack(rows, ['elad@x.example']).map((r) => r.source), ['a#0', 'c#0']);
  assert.deepEqual(main.rowsOfMailbox(rows, 'Elad@x.example').map((r) => r.source), ['a#0', 'c#0']);
  assert.deepEqual(config.INVOICE_HEADERS.slice(-4), ['mailbox', 'auto_status', 'mail_date', 'pdf_pages']);
  assert.equal(config.RUN_LOG_HEADERS[config.RUN_LOG_HEADERS.length - 1], 'mailbox');
});

test('two people never write the same merged PDF', () => {
  assert.equal(mailboxes.mergedPdfNameFor('2026-11', 'Elad@x.example'), '2026-11_elad_merged.pdf');
  assert.equal(mailboxes.mergedPdfNameFor('2026-11', ''), '2026-11_merged.pdf');
});

test('an extra mailbox its owner has not collected is reported as missing', () => {
  let state = mailboxes.markCollected({}, '2026-11', 'Elad@x.example', '2026-12-02T06:00:00Z', 4);
  assert.deepEqual(mailboxes.missingMailboxes(['elad@x.example', 'bar@x.example'], state, '2026-11'), ['bar@x.example']);
  for (let m = 1; m <= 9; m++) state = mailboxes.markCollected(state, '2027-0' + m, 'a@x.example', 'now', 1);
  assert.equal(Object.keys(state).length, 6);
});

test('the result block is KEY=value lines the skill can read', () => {
  assert.deepEqual(
    mailboxes.runResultLines({
      status: 'ok',
      month: '2026-11',
      mailbox: 'elad@x.example',
      documents: 5,
      review: 0,
      draftUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=abc',
      missing: ['bar@x.example'],
      error: '',
      at: '2026-12-20T12:00:00Z'
    }),
    [
      'STATUS=ok',
      'MONTH=2026-11',
      'MAILBOX=elad@x.example',
      'DOCUMENTS=5',
      'REVIEW=0',
      'DRAFT_URL=https://mail.google.com/mail/u/0/#drafts?compose=abc',
      'MISSING=bar@x.example',
      'AT=2026-12-20T12:00:00Z'
    ]
  );
  assert.deepEqual(mailboxes.runResultLines(null), ['STATUS=none']);
  assert.deepEqual(mailboxes.runResultLines({ status: 'error', error: 'line one\nline two' }), [
    'STATUS=error',
    'ERROR=line one line two'
  ]);
});

test('the run page escapes the address, fills the month, and has the buttons the skill clicks', () => {
  const page = mailboxes.runPageHtml({
    email: '<b>x@y</b>',
    month: '2026-11',
    connected: false,
    extras: ['bar@x.example'],
    lastRun: { status: 'ok', month: '2026-10' }
  });
  assert.match(page, /dir="rtl"/);
  assert.equal(page.includes('<b>x@y</b>'), false);
  assert.ok(page.includes('&lt;b&gt;x@y&lt;/b&gt;'));
  assert.match(page, /id="month"[^>]*value="2026-11"/);
  ['id="run"', 'id="refresh"', 'id="result"', 'runMyMonth', 'myLastRun', 'connectMyMailbox'].forEach((part) =>
    assert.ok(page.includes(part), part)
  );
  assert.ok(page.includes('STATUS=ok\nMONTH=2026-10'));
  const blocked = mailboxes.runPageHtml({ email: 'dana@x.example', noAccess: true });
  assert.ok(blocked.includes('אין גישה לגיליון'));
  assert.equal(blocked.includes('runMyMonth'), false);
});

test('the skill runs and checks with plain-text links; the page is for people', () => {
  assert.deepEqual(mailboxes.webRequest({ run: '2026-11' }), { kind: 'run', month: '2026-11' });
  assert.deepEqual(mailboxes.webRequest({ run: 'november' }), { kind: 'bad', month: 'november' });
  assert.deepEqual(mailboxes.webRequest({ view: 'status' }), { kind: 'status', month: '' });
  assert.deepEqual(mailboxes.webRequest({ month: '2026-10' }), { kind: 'page', month: '2026-10' });
  assert.deepEqual(mailboxes.webRequest({ month: 'x' }), { kind: 'page', month: '' });
  assert.deepEqual(mailboxes.webRequest(undefined), { kind: 'page', month: '' });
});

test('each person sets only their own extra mailboxes line', () => {
  assert.deepEqual(mailboxes.webRequest({ set_extra: 'a@x.example' }), { kind: 'set_extra', month: '', value: 'a@x.example' });
  assert.deepEqual(mailboxes.webRequest({ set_extra: '' }).kind, 'set_extra');
  const me = 'Elad@x.example';
  assert.deepEqual(mailboxes.parseExtraRequest(' bar@x.example, OFFICE@x.example;bar@x.example elad@x.example ', me), {
    ok: true,
    list: ['bar@x.example', 'office@x.example'],
    error: ''
  });
  assert.deepEqual(mailboxes.parseExtraRequest('None', me), { ok: true, list: [], error: '' });
  assert.equal(mailboxes.parseExtraRequest('', me).ok, false);
  assert.match(mailboxes.parseExtraRequest('dana@gmail.com', me).error, /only @x\.example/);
  assert.match(mailboxes.parseExtraRequest('bar', me).error, /not an email/);
  const cell = 'office@x.example: elad@x.example\nelad@x.example: old@x.example\n\nnote without colon';
  assert.equal(
    mailboxes.withExtraMailboxes(cell, me, ['bar@x.example', 'office@x.example']),
    'office@x.example: elad@x.example\nnote without colon\nelad@x.example: bar@x.example, office@x.example'
  );
  assert.equal(mailboxes.withExtraMailboxes(cell, me, []), 'office@x.example: elad@x.example\nnote without colon');
  assert.equal(mailboxes.withExtraMailboxes('', me, ['bar@x.example']), 'elad@x.example: bar@x.example');
  const after = config.getConfig([['extra_mailboxes', mailboxes.withExtraMailboxes(cell, me, ['bar@x.example'])]]);
  assert.deepEqual(mailboxes.packMailboxes(me, after), ['elad@x.example', 'bar@x.example']);
  assert.deepEqual(mailboxes.packMailboxes('office@x.example', after), ['office@x.example', 'elad@x.example']);
  assert.deepEqual(mailboxes.extraLines(['bar@x.example', 'office@x.example'], { 'office@x.example': 'at' }), [
    'EXTRA=bar@x.example,office@x.example',
    'NOT_CONNECTED=bar@x.example'
  ]);
  assert.deepEqual(mailboxes.extraLines([], {}), ['EXTRA=none']);
});

test('setup drops the old mailboxes row', () => {
  const grid = config.gridForSheet('Settings', [
    ['key', 'value', 'note'],
    ['mailboxes', 'elad@x.example', 'old']
  ]);
  assert.equal(grid.some((row) => row[0] === 'mailboxes'), false);
  assert.equal(grid.some((row) => row[0] === 'extra_mailboxes'), true);
});

test('every run collects and publishes for the runner; nothing waits on an owner', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const run = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  assert.match(run, /collectClientMonth\(config/);
  assert.match(run, /packMailboxes\(me, config\)/);
  assert.match(run, /sendOwnerError_\(error, month, me \|\| config\.owner_email, described\)/);
  assert.equal(/owner_email\)\s*\{|role\.|waiting/.test(run), false);
  const publish = source.slice(source.indexOf('function publishMonth_'), source.indexOf('function buildOwnerErrorMail'));
  assert.match(publish, /rowsForPack\(/);
  assert.match(publish, /mergedPdfNameFor\(month, me\)/);
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'mailboxes.js'), 'utf8');
  assert.equal(/sendEmail|createDraft/.test(page), false);
  const store = source.slice(source.indexOf('function storeClientPlan_'), source.indexOf('function collectClientMonth'));
  // Duplicates are judged across every mailbox (TASKS.md 9.4), so one invoice reaches the accountant once.
  assert.match(store, /classifyInvoice\(fields, settings, existing\.concat\(rows\.slice\(0, i\)\)\)/);
});
