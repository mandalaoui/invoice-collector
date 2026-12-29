const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config.js');
const report = require('../src/report.js');
const draft = require('../src/draft.js');
const extract = require('../src/extract.js');
const mailboxes = require('../src/mailboxes.js');

// Apps Script shares one scope: review.js calls report.js as globals.
global.reviewItemView = report.reviewItemView;
global.severalInvoicesText = report.severalInvoicesText;
global.pagesFromNote = report.pagesFromNote;
global.parsePageList = report.parsePageList;
global.canonicalDate_ = report.canonicalDate_;
global.driveIdFromLink = report.driveIdFromLink;
global.messageIdFromSource = require('../src/sheet.js').messageIdFromSource;
const review = require('../src/review.js');

const ME = 'elad@example.co.il';
const BAR = 'bar@example.co.il';
const link = (id) => 'https://drive.google.com/file/d/' + id + '/view?usp=drivesdk';

const rows = [
  { source: 'm1#0', mailbox: ME, status: 'REVIEW', auto_status: '1:REVIEW', vendor_name: 'נגריית דמה', doc_date: '2026-11-08', total: 85.17, currency: 'ILS', notes: 'review: low confidence', file_link: link('f1') },
  { source: 'm2#0', mailbox: ME, status: 'OK', auto_status: '1:REVIEW', vendor_name: 'מאפיית דמה', doc_date: '2026-11-09', total: 20, file_link: link('f2') },
  { source: 'm3#0', mailbox: ME, status: 'OK', auto_status: '1:OK', vendor_name: 'invoice read fine', doc_date: '2026-11-10', total: 30, file_link: link('f3') },
  { source: 'm4#0', mailbox: ME, status: 'NOT_INVOICE', auto_status: '1:NOT_INVOICE', file_link: link('f4') },
  { source: 'm5#0', mailbox: BAR, status: 'NEEDS_MANUAL', auto_status: '', vendor_name: 'של בר', file_link: link('f5') },
  { source: 'm6#email_body', mailbox: '', status: 'REVIEW', auto_status: '', vendor_name: 'ישן', file_link: '' }
];

test('the page lists files waiting for review and files a person already decided, and only the runner decides their own', () => {
  const items = review.reviewPageItems(rows, ME);
  assert.deepEqual(items.map((i) => [i.source, i.decision, i.editable]), [
    ['m1#0', 'review', true],
    ['m2#0', 'invoice', true],
    ['m5#0', 'review', false],
    ['m6#email_body', 'review', true]
  ]);
  assert.deepEqual(
    { vendor: items[0].vendor, date: items[0].date, fileId: items[0].fileId, reason: items[0].reason },
    { vendor: 'נגריית דמה', date: '08/11/2026', fileId: 'f1', reason: 'קריאה לא ודאית' }
  );
  assert.equal(items[3].fileId, '', 'no file, no preview');
  assert.equal(items[3].mailLink, 'https://mail.google.com/mail/?authuser=elad%40example.co.il#all/m6', 'the mail itself instead');
  assert.equal(items[2].mailLink, '', "another person's mail does not open from here");
  assert.equal(review.reviewAllDecided(items), false);
  assert.equal(review.reviewAllDecided(items.filter((i) => i.source === 'm2#0' || i.source === 'm5#0')), true, 'another mailbox does not wait on the runner');
});

test('a decision changes the status only, and a row from before 9.16 is stamped so the next sort keeps the decision', () => {
  assert.deepEqual(review.reviewDecisionChange(rows[0], 'invoice', ME, '1'), {
    source: 'm1#0', status: 'OK', notes: 'review: low confidence', auto_status: '1:REVIEW'
  });
  assert.deepEqual(review.reviewDecisionChange(rows[1], 'review', ME, '1').status, 'REVIEW', 'a decision can be taken back');
  const legacy = review.reviewDecisionChange(rows[5], 'not_invoice', ME, '1');
  assert.equal(legacy.status, 'NOT_INVOICE');
  assert.equal(legacy.auto_status, '1:REVIEW');

  // The sort that every pack runs first keeps it, now and under newer rules.
  const decided = Object.assign({}, rows[0], review.reviewDecisionChange(rows[0], 'invoice', ME, '1'));
  const settings = Object.assign(config.getConfig([]), { month: '2026-11' });
  const textOf = () => 'הזמנה נקלטה בהצלחה, בהמתנה לאישור סופי';
  assert.deepEqual(extract.reclassifyRows([decided], settings, textOf, null, '1').changes, [], 'same rules: not sorted again');
  const later = extract.reclassifyRows([decided], settings, textOf, null, '2').changes[0];
  assert.equal(later.status, 'OK');
  assert.equal(later.manual, true);
});

test('a decision is refused for another mailbox, a file never marked for review, or an unknown button', () => {
  assert.throws(() => review.reviewDecisionChange(rows[4], 'invoice', ME, '1'), /belongs to bar@example\.co\.il/);
  assert.throws(() => review.reviewDecisionChange(rows[3], 'invoice', ME, '1'), /not marked for review/);
  assert.throws(() => review.reviewDecisionChange({ ...rows[2], status: 'DUPLICATE', auto_status: '1:DUPLICATE' }, 'invoice', ME, '1'), /not marked for review/);
  assert.throws(() => review.reviewDecisionChange(rows[0], 'delete', ME, '1'), /unknown decision/);
  assert.equal(review.reviewDecisionStatus('not_invoice'), 'NOT_INVOICE');
});

test('the pack is not made from the page while the same month is still collecting', () => {
  assert.match(review.packUpdateBlocked({ month: '2026-11', remaining: 40 }, '2026-11'), /עוד רץ/);
  assert.equal(review.packUpdateBlocked({ month: '2026-10', remaining: 40 }, '2026-11'), '');
  assert.equal(review.packUpdateBlocked(null, '2026-11'), '');
});

test('the page is Hebrew, right to left, calls the server for each button, and no file name can break out of its script', () => {
  const items = review.reviewPageItems(
    [Object.assign({}, rows[0], { vendor_name: '</script><script>alert(1)</script>' })],
    ME
  );
  const html = review.reviewPageHtml({ email: ME, month: '2026-11', items });
  assert.match(html, /<html lang="he" dir="rtl">/);
  assert.ok(!html.includes('</script><script>alert'), 'the name stays data');
  assert.match(html, /\.setReviewDecision\(DATA\.month,item\.source,d,values\)/);
  assert.match(html, /\.updateMyPack\(DATA\.month\)/);
  assert.match(html, /drive\.google\.com\/file\/d\/"\+encodeURIComponent\(item\.fileId\)\+"\/preview/);
  const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  assert.doesNotThrow(() => new Function(script), 'the page script parses');
  assert.match(review.reviewPageHtml({ email: ME, noAccess: true }), /אין גישה/);
});

test('?view=review_page opens the page, with or without a month', () => {
  assert.deepEqual(mailboxes.webRequest({ view: 'review_page', month: '2026-11' }), { kind: 'review_page', month: '2026-11' });
  assert.deepEqual(mailboxes.webRequest({ view: 'review_page', month: 'nov' }), { kind: 'review_page', month: '' });
  assert.deepEqual(mailboxes.webRequest({ view: 'review' }), { kind: 'review', month: '' });
});

test('the draft and the run report link the review page when its address is known', () => {
  const summary = report.summarizeMonth(rows.slice(0, 1));
  const url = 'https://script.google.com/a/macros/example.co.il/s/X/exec?view=review_page&month=2026-11';
  const withPage = draft.buildAccountantDraft({ to: 'cpa@example.com', month: '2026-11', summary, reviewUrl: url });
  assert.ok(withPage.body.includes('בדף הבדיקה') && withPage.body.includes(url));
  assert.ok(withPage.htmlBody.includes('<a href="' + url.replace(/&/g, '&amp;') + '">דף הבדיקה</a>'));
  const without = draft.buildAccountantDraft({ to: 'cpa@example.com', month: '2026-11', summary });
  assert.ok(!without.body.includes('בדף הבדיקה'));

  const mail = report.buildRunReportMail({ to: ME, month: '2026-11', rows: rows.slice(0, 1), reviewUrl: url });
  assert.ok(mail.body.includes(url));
  assert.ok(mail.htmlBody.includes('פתיחת דף הבדיקה'));
  assert.ok(!report.buildRunReportMail({ to: ME, month: '2026-11', rows: rows.slice(0, 1) }).body.includes('דף הבדיקה'));
});

test('a file behind a link that was not saved reads in Hebrew, and its card opens the mail', () => {
  const row = { source: 'abc123#link-1', mailbox: ME, status: 'REVIEW', vendor_name: 'Microsoft', notes: 'review: invoice behind link: https://example.com/bill (fetch failed: 404)' };
  assert.equal(report.reviewItemView(row).reason, 'החשבונית מאחורי קישור שלא נשמר: https://example.com/bill (ההורדה נכשלה: 404)');
  const [item] = review.reviewPageItems([row], ME);
  assert.equal(item.mailLink, 'https://mail.google.com/mail/?authuser=elad%40example.co.il#all/abc123');
  assert.ok(review.reviewPageHtml({ email: ME, month: '2026-11', items: [item] }).includes('פתיחת המייל ב-Gmail'));
});

test('an invoice with no total waits for it, its card is filled from the saved text, and one with no date is shown', () => {
  const row = { ...rows[1], total: '', doc_date: '' };
  const help = () => ({ fields: { doc_date: '03-11-26' }, choices: [118, 100, 18] });
  const [item] = review.reviewPageItems([row], ME, help);
  assert.equal(item.decision, 'review');
  assert.match(item.reason, /חסר סה"כ/);
  assert.equal(item.fields.doc_date, '2026-11-03');
  assert.deepEqual(item.read, ['doc_date']);
  assert.deepEqual(item.choices, [118, 100, 18]);
  assert.equal(review.reviewAllDecided([item]), false);
  const [dated] = review.reviewPageItems([{ ...rows[2], doc_date: '' }], ME);
  assert.deepEqual([dated.decision, dated.reason], ['invoice', 'חסר תאריך']);
});

test('typed fields are checked, and only what changed is written', () => {
  const row = { vendor_name: 'דמה', doc_date: '2026-11-03', total: '', vat_amount: '', currency: 'ILS' };
  const change = (sent) => review.reviewFieldChanges(row, sent, '2026-11');
  assert.deepEqual(change({ vendor_name: 'דמה', doc_date: '2026-11-03', total: '1,180.00 ₪', vat_amount: '180', currency: 'ILS' }), { total: 1180, vat_amount: 180, amount_before_vat: 1000 });
  assert.deepEqual(change({}), {});
  assert.deepEqual(change({ total: '0' }), { total: 0 });
  assert.throws(() => change({ total: 'abc' }), /לא תקין/);
  assert.throws(() => change({ total: '10', vat_amount: '18' }), /גדול/);
  assert.throws(() => change({ doc_date: '2026-09-03' }), /ייצא מהחבילה/);
  assert.throws(() => change({ doc_date: '2026-11-31' }), /תאריך לא תקין/);
});

test('the list for Claude holds only the runner\'s own files with no vendor, date or total, and no values', () => {
  const full = { vendor_name: 'דמה', doc_date: '2026-11-03', total: 5 };
  const items = review.reviewPageItems([
    { source: 'a#0', mailbox: ME, status: 'OK', auto_status: '1:OK', vendor_name: 'ספק סודי', file_link: link('fa') },
    { source: 'b#0', mailbox: ME, status: 'REVIEW', ...full, file_link: link('fb') },
    { source: 'c#0', mailbox: BAR, status: 'REVIEW', file_link: link('fc') },
    { source: 'd#0', mailbox: ME, status: 'NOT_INVOICE', auto_status: '1:REVIEW', file_link: link('fd') },
    { source: 'e#0', mailbox: ME, status: 'REVIEW', file_link: '' }
  ], ME);
  assert.deepEqual(review.missingItemLines(items), [
    'MISSING_COUNT=1', 'NO_FILE=1', 'ITEM=1 | a#0 | doc_date,doc_number,total,vat_amount | ' + link('fa')
  ]);
  assert.deepEqual(mailboxes.webRequest({ view: 'missing', month: '2026-11' }), { kind: 'missing', month: '2026-11' });
});

test('typed suggestions are checked, and a wrong value is dropped and named', () => {
  const parse = (text) => review.parseSuggestions(text, '2026-11');
  assert.deepEqual(parse('a#0 | דמה בע"מ | 2026-11-03 | 20417 | ₪1,180.00 | 180 | ILS\n\nb#0||||12.5'), [
    { source: 'a#0', fields: { vendor_name: 'דמה בע"מ', doc_date: '2026-11-03', doc_number: '20417', total: '1180.00', vat_amount: '180', currency: 'ILS' }, dropped: [] },
    { source: 'b#0', fields: { total: '12.5' }, dropped: [] }
  ]);
  assert.deepEqual(parse('a#0 | | 2026-09-03 | | about 5 | | NIS'), [{ source: 'a#0', fields: {}, dropped: ['תאריך 2026-09-03', 'סה"כ about 5'] }]);
});
