/**
 * Dev only. Checks TASKS.md 9.5 (the accountant draft) in one run.
 * Builds this month's draft from the runner's pack, addressed to the runner
 * with a "[בדיקה]" subject, so the real draft to the accountant is not
 * touched. Attaches this person's merged PDF when it is there and small
 * enough. Checks the body and logs the draft link to look at it in Gmail.
 * Never sends. The test draft is left for viewing; delete it after.
 * Changes no rows, files or settings.
 */

function draftCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testAccountantDraft %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testAccountantDraft() {
  var results = [];
  var detail = '';
  try {
    var cfg = getConfig();
    var me = currentMailbox_();
    var month = resolveCollectMonth(cfg.month, todayYmd_());
    Logger.log('testAccountantDraft step 1: the pack of %s for %s', me, month);
    var pack = rowsForPack(rowsForMonth(readInvoiceRows(), month), packMailboxes(me, cfg));
    var summary = summarizeMonth(pack);
    draftCheck_(results, 'pack has documents', summary.included.length > 0, summary.included.length + ' of ' + pack.length + ' rows');

    Logger.log('testAccountantDraft step 2: the merged PDF');
    var attachments = [];
    var pdfUrl = '';
    var folder = ensureMonthFolder(cfg.invoices_folder_id, month);
    var files = folder.getFilesByName(mergedPdfNameFor(month, me));
    if (files.hasNext()) {
      var pdf = files.next();
      pdfUrl = pdf.getUrl();
      if (pdf.getSize() <= DRAFT_ATTACH_LIMIT_BYTES) attachments.push(pdf.getBlob());
      Logger.log('testAccountantDraft pdf %s, %s bytes, attached=%s', pdf.getName(), pdf.getSize(), attachments.length > 0);
    } else {
      Logger.log('testAccountantDraft no merged PDF for %s yet: the draft has no attachment', me);
    }

    Logger.log('testAccountantDraft step 3: build and save the test draft to %s', me);
    var draft = buildAccountantDraft({
      to: me,
      month: month,
      summary: summary,
      companyName: cfg.company_name,
      pdfUrl: pdfUrl,
      pdfAttached: attachments.length > 0
    });
    var rowsInBody = draft.body.split('\n').filter(function (line) {
      return line.split(' | ').length === 4;
    }).length;
    draftCheck_(results, 'opening line', draft.body.indexOf('שלום,') === 0);
    draftCheck_(results, 'one table row per document', rowsInBody - 1 === summary.included.length, String(rowsInBody - 1));
    draftCheck_(results, 'no technical lines', !/Folder:|Sheet:|Coverage:|pages to keep|status_|total_/.test(draft.body));
    draftCheck_(results, 'html is right to left', draft.htmlBody.indexOf('<div dir="rtl"') === 0);
    draft.subject = '[בדיקה] ' + draft.subject;
    draft.legacySubjects = [];
    var saved = saveAccountantDraft(draft, attachments);
    var message = GmailApp.getDraft(saved.id).getMessage();
    draftCheck_(results, 'draft addressed to me', String(message.getTo() || '').toLowerCase().indexOf(me) >= 0, message.getTo());
    draftCheck_(
      results,
      'pdf attached or linked',
      message.getAttachments().length > 0 || !pdfUrl || message.getPlainBody().indexOf(pdfUrl) >= 0,
      message.getAttachments().length + ' attachments'
    );
    Logger.log('testAccountantDraft open the draft: %s', draftUrl_(saved.id));
  } catch (error) {
    draftCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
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
  Logger.log('testAccountantDraft %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
