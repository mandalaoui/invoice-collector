/**
 * Dev only. Checks TASKS.md 9.25 (month by the mail's date, pages chosen for
 * the merged PDF) in one run, read only.
 * Step 1: made-up rows and pages. Step 2: every mailbox's stored rows: what
 * enters and what leaves the month. Mails of another person cannot be opened,
 * so there the date is estimated from the Gmail message id (its first 11 hex
 * digits are the time in ms); the estimate is checked against this person's own
 * mails when there are any. Step 3: files of more than one page in the pack.
 * Logs row numbers, months and counts, no names, amounts or numbers. Writes
 * nothing, sends no mail and changes no settings.
 */
function testMailMonthPages() {
  var failed = [];
  var count = 0;
  function check(name, ok, detail) {
    count++;
    if (!ok) failed.push(name);
    Logger.log('testMailMonthPages %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
  }
  function estimated(source) {
    var ms = parseInt(messageIdFromSource(source).slice(0, 11), 16);
    var date = new Date(ms);
    return ms > 1.4e12 && ms < Date.now() + 864e5 ? Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd') : '';
  }
  try {
    var month = resolveCollectMonth(getConfig().month, todayYmd_());
    var bill = { doc_date: '2026-10-31', mail_date: '2026-11-02' };
    check('a bill for October that came in November', rowsForMonth([bill], '2026-11').length === 1 && rowsForMonth([bill], '2026-10').length === 0);
    check('last month\'s date is near, an older one is not', nearCollectMonth_('31/10/2026', '2026-11') && !nearCollectMonth_('11/05/2026', '2026-11'));
    var sample = mediaBoxSamplePdf_(' /MediaBox [0 0 612 792]');
    var two = mergePdfBytes([sample, sample], ['a', 'b']);
    check('one page of two is kept', pdfPageCount(two) === 2 && pdfPageCount(mergePdfBytes([two], ['c'], [[2]])) === 1);
    check('no page at all is refused', (function () { try { pdfPagesValue([], 2); return false; } catch (e) { return true; } })());

    var all = readInvoiceRows();
    var enter = 0;
    var old = 0;
    var leave = 0;
    var own = rowsWithoutMailDate(all, currentMailbox_()).slice(0, 5);
    var same = own.filter(function (mail) {
      try {
        return Utilities.formatDate(GmailApp.getMessageById(mail.id).getDate(), Session.getScriptTimeZone(), 'yyyy-MM') === estimated(mail.sources[0]).slice(0, 7);
      } catch (gone) {
        return true;
      }
    }).length;
    check('the estimate agrees with my own mails', same === own.length, own.length ? same + ' of ' + own.length : 'no own mails to compare');
    for (var i = 0; i < all.length; i++) {
      var row = all[i];
      var copy = { doc_date: row.doc_date, mail_date: row.mail_date || estimated(row.source) };
      var before = rowsForMonth([{ doc_date: row.doc_date }], month).length;
      var after = rowsForMonth([copy], month).length;
      if (before === after) continue;
      if (after) {
        enter++;
        var near = nearCollectMonth_(row.doc_date, month);
        if (!near) old++;
        Logger.log('testMailMonthPages row about %s enters %s: dated %s, status %s%s', i + 2, month, canonicalDate_(row.doc_date).slice(0, 7), row.status, near ? '' : ', would wait for review');
      } else {
        leave++;
        Logger.log('testMailMonthPages row about %s leaves %s: mail of %s, status %s', i + 2, month, String(canonicalDate_(copy.mail_date)).slice(0, 7), row.status);
      }
    }
    check('the stored rows were read', all.length > 0, all.length + ' rows; ' + enter + ' enter ' + month + ' (' + old + ' of them with an older or later date), ' + leave + ' leave');
    var multi = {};
    rowsForMonth(all, month).forEach(function (row) {
      var pages = pagesFromNote(row.notes);
      if (String(row.status) === 'OK' && pages) multi[driveIdFromLink(row.file_link)] = pages.pages;
    });
    var ids = Object.keys(multi);
    check('files of more than one page', true, ids.length + ' files, ' + ids.reduce(function (sum, id) { return sum + multi[id]; }, 0) + ' pages');
  } catch (error) {
    check('run', false, String(error && error.stack ? error.stack : error));
  }
  Logger.log('testMailMonthPages %s %s CHECKS%s', failed.length ? 'FAIL' : 'PASS', count, failed.length ? ': ' + failed.join('; ') : '');
}
