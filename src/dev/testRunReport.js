/**
 * Dev only. Checks TASKS.md 9.7 (run report mail) in one run.
 * Builds the run report of this month from the runner's pack, as a finished
 * run would, and sends it to the runner only, with "[בדיקה]" in the subject.
 * Links to the draft and the merged PDF are filled when they exist. Changes
 * no rows, files or settings. The mail goes to the person who runs this, to
 * nobody else.
 */

function runReportCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testRunReport %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testRunReport() {
  var results = [];
  var detail = '';
  try {
    var cfg = getConfig();
    var me = currentMailbox_();
    var month = resolveCollectMonth(cfg.month, todayYmd_());
    Logger.log('testRunReport step 1: the pack of %s for %s', me, month);
    var mailboxes = packMailboxes(me, cfg);
    var rows = rowsForPack(rowsForMonth(readInvoiceRows(), month), mailboxes);
    runReportCheck_(results, 'pack has rows', rows.length > 0, rows.length + ' rows');

    Logger.log('testRunReport step 2: links that exist now');
    var folder = ensureMonthFolder(cfg.invoices_folder_id, month);
    var pdfUrl = '';
    var files = folder.getFilesByName(mergedPdfNameFor(month, me));
    if (files.hasNext()) pdfUrl = files.next().getUrl();
    var mail = buildRunReportMail({
      to: me,
      month: month,
      scanned: 0,
      mailboxes: mailboxes,
      missing: missingMailboxes(mailboxes.slice(1), readCollectedState_(), month),
      rows: rows,
      draftUrl: 'https://mail.google.com/mail/u/0/#drafts',
      pdfUrl: pdfUrl,
      sheetUrl: openCollectorSpreadsheet_().getUrl(),
      folderUrl: folder.getUrl()
    });
    runReportCheck_(results, 'addressed to me only', mail.to === me, mail.to);
    runReportCheck_(results, 'has a mailbox table', mail.body.indexOf('תיבה | מסמכים | בחבילה') >= 0);
    runReportCheck_(results, 'html is right to left', mail.htmlBody.indexOf('<div dir="rtl"') === 0);

    Logger.log('testRunReport step 3: send it to %s', me);
    GmailApp.sendEmail(me, '[בדיקה] ' + mail.subject, mail.body, { htmlBody: mail.htmlBody });
    runReportCheck_(results, 'sent to me', true, '[בדיקה] ' + mail.subject);
  } catch (error) {
    runReportCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
  }
  var failedNames = results
    .filter(function (r) {
      return !r.ok;
    })
    .map(function (r) {
      return r.name + (r.detail ? ' (' + r.detail + ')' : '');
    });
  var pass = failedNames.length === 0;
  detail = pass ? results.length + ' checks' : failedNames.join('; ');
  Logger.log('testRunReport %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
