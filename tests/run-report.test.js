const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const report = require('../src/report.js');

const ME = 'office@example.co.il';
const BAR = 'bar@example.co.il';

const rows = [
  { mailbox: ME, status: 'OK', vendor_name: 'נגריית דמה בע"מ', doc_number: '2026115', total: 1180, vat_amount: 180, currency: 'ILS' },
  { mailbox: ME, status: 'REVIEW', vendor_name: 'מאפיית <דמה>', doc_number: '', total: 50, currency: 'ILS', notes: 'review: total was not found; low confidence', file_link: 'https://drive.google.com/file/d/r1/view' },
  { mailbox: ME, status: 'NOT_INVOICE', vendor_name: 'פרק מפרט', notes: 'not an invoice: long document without an invoice title' },
  { mailbox: BAR, status: 'DUPLICATE', vendor_name: 'נגריית דמה בע"מ', notes: 'duplicate: same file, first in ' + ME },
  { mailbox: BAR, status: 'OK', vendor_name: 'Northwind Models, Inc.', total: 49, currency: 'USD' }
];

function built(extra) {
  return report.buildRunReportMail(
    Object.assign(
      {
        to: ME,
        month: '2026-11',
        scanned: 40,
        mailboxes: [ME, BAR],
        missing: [],
        rows,
        draftUrl: 'https://mail.google.com/mail/u/0/#drafts?compose=d1',
        pdfUrl: 'https://drive.google.com/file/d/pdf1/view',
        pages: 7,
        sheetUrl: 'https://docs.google.com/spreadsheets/d/s1',
        folderUrl: 'https://drive.google.com/drive/folders/f1'
      },
      extra
    )
  );
}

test('the run report says what was read, from which mailboxes, and what came out', () => {
  const mail = built();
  assert.equal(mail.to, ME);
  assert.equal(mail.subject, 'דוח איסוף חשבוניות 11/2026 – ' + ME);
  const lines = mail.body.split('\n');
  // REVIEW is not in the pack: it is counted and listed apart, and left out of the totals.
  assert.ok(lines.includes('ההרצה של 11/2026 הסתיימה. 2 מסמכים בחבילה לרואה החשבון. 1 מסמכים לבדיקה ידנית לא נכללו בחבילה: צריך להחליט על כל אחד.'));
  assert.ok(lines.includes('נבדקו 40 מיילים של 11/2026 בתיבה ' + ME + '.'));
  assert.ok(lines.includes('נכללו גם המסמכים שכבר נאספו מ: ' + BAR + '.'));
  assert.ok(lines.includes(ME + ' | 3 | 1 | 1 | 1 | 0'));
  assert.ok(lines.includes(BAR + ' | 2 | 1 | 0 | 0 | 1'));
  assert.ok(lines.includes('סה"כ 1,180.00 ₪, מתוכו מע"מ 180.00 ₪'));
  assert.ok(lines.includes('סה"כ 49.00 $'));
  assert.ok(lines.includes('לבדיקה ידנית (לא בחבילה):'));
  assert.ok(lines.includes('מאפיית <דמה> | — | 50.00 ₪ | לא נמצא סה"כ; קריאה לא ודאית | https://drive.google.com/file/d/r1/view'));
  assert.ok(lines.includes('הטיוטה לרואה החשבון (לא נשלחה): https://mail.google.com/mail/u/0/#drafts?compose=d1'));
  assert.ok(lines.includes('ה-PDF הממוזג (7 עמודים): https://drive.google.com/file/d/pdf1/view'));
  assert.ok(mail.body.includes('המייל הזה נשלח רק אליך.'));
});

test('the HTML report is right to left and escapes text from documents', () => {
  const html = built().htmlBody;
  assert.ok(html.startsWith('<div dir="rtl"'));
  // The address is marked left to right, after the Hebrew, so the line does not turn around.
  assert.ok(html.includes('בתיבה <span dir="ltr">' + ME + '</span>.'));
  assert.ok(html.includes('מאפיית &lt;דמה&gt;'));
  assert.equal(html.includes('<דמה>'), false);
  assert.ok(html.includes('href="https://drive.google.com/file/d/pdf1/view"'));
  assert.ok(html.includes('<a href="https://drive.google.com/file/d/r1/view">פתיחה</a>'));
});

test('mailboxes not collected yet are named, and an empty review list is left out', () => {
  const mail = built({ missing: [BAR], rows: rows.filter((r) => r.status !== 'REVIEW') });
  assert.ok(mail.body.includes('עוד לא נאספו: ' + BAR + '.'));
  assert.equal(mail.body.includes('לבדיקה ידנית:'), false);
  assert.throws(() => report.buildRunReportMail({ to: '', month: '2026-11' }), /runner/);
});

test('the report goes only to the runner, after the pack is made, and can be turned off', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const send = source.slice(source.indexOf('function sendRunReport_'), source.indexOf('function sendOwnerError_'));
  assert.match(send, /GmailApp\.sendEmail\(me, mail\.subject, mail\.body, \{ htmlBody: mail\.htmlBody \}\)/);
  assert.equal(/accountant|cc:|bcc:/i.test(send), false);
  assert.match(send, /run_report \|\| 'yes'\)[\s\S]*?=== 'no'/);
  const run = source.slice(source.indexOf('function runMonthlyJobLocked_'), source.indexOf('function publishMonth_'));
  assert.ok(run.indexOf('sendRunReport_(me,') > run.indexOf('publishMonth_('));
  assert.ok(run.indexOf('delete result.packRows') > run.indexOf('sendRunReport_(me,'));
  // The accountant draft is still never sent.
  const draft = fs.readFileSync(path.join(__dirname, '..', 'src', 'draft.js'), 'utf8');
  assert.equal(/sendEmail|MailApp/.test(draft), false);
  const config = require('../src/config.js').getConfig([]);
  assert.equal(config.run_report, 'yes');
});
