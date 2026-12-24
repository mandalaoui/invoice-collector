/**
 * Dev only. Checks TASKS.md 9.15 (REVIEW out of the pack, plans and order
 * mails as NOT_INVOICE) in one run. Step 1 checks made-up rows and texts.
 * Step 2 reads this person's rows of the month (Settings month, or the
 * previous month) and logs how many are in the pack, to review, not an
 * invoice and duplicate, and which REVIEW files would be listed apart. Writes
 * no row or file, makes no draft, sends no mail, and changes no settings,
 * properties or triggers.
 */

function packReviewCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testPackReview %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testPackReview() {
  var results = [];
  try {
    Logger.log('testPackReview step 1: made-up rows and texts');
    var link = function (id) {
      return 'https://drive.google.com/file/d/' + id + 'abcdefghij/view';
    };
    var rows = [
      { status: 'OK', total: 100, currency: 'ILS', file_link: link('ok1') },
      { status: 'REVIEW', total: 50, currency: 'ILS', file_link: link('rev1') },
      { status: 'NOT_INVOICE', file_link: link('not1') }
    ];
    var summary = summarizeMonth(rows);
    packReviewCheck_(results, 'REVIEW is out of the pack and listed apart', summary.included.length === 1 && summary.review.length === 1);
    packReviewCheck_(results, 'the merged PDF has only the OK file', selectMergeFiles(rows).length === 1);
    var plan = notInvoiceNotice('תוכנית קומה\nקבלה\n39 9 כניסה ראשית 8 24 0 58 5 290 150 10 חדר ישיבות 28.7 m2', {}, getConfig(), 'attachment');
    packReviewCheck_(results, 'a plan with "קבלה" and no total is not an invoice', plan && plan.status === 'NOT_INVOICE', plan && plan.notes);
    var order = noticeWithoutInvoice('סיכום הזמנה\nהזמנה נקלטה בהצלחה, בהמתנה לאישור\nחשבונית תישלח בנפרד');
    packReviewCheck_(results, 'an order confirmation is not an invoice', order && order.status === 'NOT_INVOICE', order && order.notes);
    var draft = buildAccountantDraft({ to: 'accountant@example.com', month: '2026-11', summary: summary });
    packReviewCheck_(results, 'the draft lists the REVIEW file at the top', draft.body.indexOf('לבדיקה שלך לפני השליחה') === 4);

    Logger.log('testPackReview step 2: my rows of the month, read only');
    var month = resolveCollectMonth(getConfig().month, todayYmd_());
    var mine = rowsOfMailbox(rowsForMonth(readInvoiceRows(), month), currentMailbox_());
    var real = summarizeMonth(mine);
    Logger.log(
      'testPackReview %s %s: %s rows, %s in the pack, %s to review, by status %s',
      currentMailbox_(), month, mine.length, real.included.length, real.review.length, JSON.stringify(real.byStatus)
    );
    for (var i = 0; i < real.review.length; i++) {
      var row = real.review[i];
      Logger.log('testPackReview review: %s | %s | %s', row.vendor_name || '—', String(row.notes || '').split('\n')[0], row.file_link || '—');
    }
    var listed = myReviewItems(month);
    Logger.log('testPackReview ?view=review answers:\n%s', listed.join('\n'));
    packReviewCheck_(
      results,
      '?view=review lists the REVIEW files of my pack',
      listed[0] === 'STATUS=ok' && listed.indexOf('REVIEW_COUNT=' + (listed.length - 4)) === 3,
      listed.slice(0, 4).join(' ')
    );
    var stale = mine.filter(function (r) {
      return String(r.extract_version || '') !== String(EXTRACT_VERSION);
    }).length;
    Logger.log('testPackReview %s of %s rows were saved before version %s: the next run of %s reads them again', stale, mine.length, EXTRACT_VERSION, month);
  } catch (error) {
    packReviewCheck_(results, 'no unexpected error', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) {
    return !r.ok;
  });
  var text = failed.length
    ? 'FAIL ' + failed.length + ' of ' + results.length + ': ' + failed.map(function (r) { return r.name + ' (' + r.detail + ')'; }).join('; ')
    : 'PASS ' + results.length + ' checks';
  Logger.log('testPackReview %s', text);
  return text;
}
