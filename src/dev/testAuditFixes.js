/**
 * Dev only. Checks the four audit fixes (TASKS.md 7.1-7.4) in one run:
 * 7.1 batches and the continuation trigger, 7.2 labeled threads,
 * 7.3 REVIEW reasons in notes, 7.4 the link-fetch permission.
 * Does not read the mailbox, save files, or make a draft. Any trigger or
 * script property it creates is put back as it was.
 */

function auditCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testAuditFixes %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function continueTriggerCount_() {
  var triggers = ScriptApp.getProjectTriggers();
  var count = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === CONTINUE_TRIGGER_HANDLER) count++;
  }
  return count;
}

function testAuditFixes() {
  var results = [];
  var props = PropertiesService.getUserProperties();
  var savedProgress = props.getProperty(MONTHLY_PROGRESS_PROPERTY);
  var hadContinue = 0;
  var detail = '';
  try {
    Logger.log('testAuditFixes step 1: 7.1 batches');
    var plans = [
      { messageId: 'm1', threadId: 't1', source: 'attachment', attachmentIndex: 0 },
      { messageId: 'm2', threadId: 't2', source: 'attachment', attachmentIndex: 0 }
    ];
    var split = splitStoredPlans(plans, [{ source: 'm1#0', extract_version: EXTRACT_VERSION }]);
    auditCheck_(results, 'stored plan is done', split.done.length === 1 && split.todo.length === 1);
    auditCheck_(results, 'one message left', remainingMessageCount(plans, split.done) === 1);
    auditCheck_(results, 'partial state', monthlyRunState({ messages: 1, remaining: 1 }, null, '2026-11') === 'partial');
    auditCheck_(
      results,
      'stuck state',
      monthlyRunState(
        { messages: 1, remaining: 1 },
        { month: '2026-11', remaining: 1, version: EXTRACT_VERSION },
        '2026-11',
        EXTRACT_VERSION
      ) === 'stuck'
    );

    Logger.log('testAuditFixes step 2: 7.1 continuation trigger and progress property');
    hadContinue = continueTriggerCount_();
    scheduleContinueRun_();
    scheduleContinueRun_();
    var scheduled = continueTriggerCount_();
    auditCheck_(results, 'one continuation trigger', scheduled === 1, 'found ' + scheduled);
    removeContinueTriggers_();
    auditCheck_(results, 'continuation trigger removed', continueTriggerCount_() === 0);
    writeMonthlyProgress_({ month: '2026-11', remaining: 4 });
    var progress = readMonthlyProgress_();
    auditCheck_(results, 'progress saved', progress && progress.month === '2026-11' && progress.remaining === 4);

    Logger.log('testAuditFixes step 3: 7.2 labeled threads');
    var labeled = ['invoices/processed'];
    var kept = partitionCollectMessages(
      [
        { id: 'old', subject: 's', dateYmd: '2026-11-02', labelNames: labeled },
        { id: 'new', subject: 's', dateYmd: '2026-11-20', labelNames: labeled }
      ],
      { month: '2026-11', processedLabel: 'invoices/processed', storedMessageIds: { old: true } }
    ).kept;
    auditCheck_(results, 'new message in labeled thread kept', kept.length === 1 && kept[0].id === 'new');
    var threads = clientThreadsToLabel(
      [
        { messageId: 'a', threadId: 't1' },
        { messageId: 'b', threadId: 't1' }
      ],
      [{ messageId: 'a', threadId: 't1' }]
    );
    auditCheck_(results, 'unfinished thread not labeled', threads.length === 0);

    Logger.log('testAuditFixes step 4: 7.3 REVIEW reasons');
    var row = { doc_type: 'tax_invoice', doc_number: '1', total: 100, confidence: 0.2 };
    applyClassification(row, classifyInvoice(row, getConfig(), []), null);
    auditCheck_(
      results,
      'review reason in notes',
      row.status === 'REVIEW' && /^review: .*low confidence/.test(row.notes || ''),
      row.notes
    );
    var month = resolveCollectMonth(getConfig().month, todayYmd_());
    var reviews = rowsForMonth(readInvoiceRows(), month).filter(function (r) {
      return r.status === 'REVIEW';
    });
    var explained = reviews.filter(function (r) {
      return String(r.notes || '').indexOf('review: ') >= 0;
    }).length;
    Logger.log('testAuditFixes info: %s of %s REVIEW rows in %s have a reason (rows saved before 7.3 have none)',
      explained, reviews.length, month);

    Logger.log('testAuditFixes step 5: 7.4 link fetch permission');
    var fetched = '';
    try {
      fetched = String(UrlFetchApp.fetch('https://www.google.com/robots.txt', { muteHttpExceptions: true }).getResponseCode());
    } catch (error) {
      fetched = String(error && error.message ? error.message : error);
    }
    auditCheck_(results, 'UrlFetchApp allowed', fetched === '200', fetched);
    var failed = interpretLinkFetch('https://vendor.example/invoice/1', { status: 0, bytes: [], error: 'boom' });
    auditCheck_(results, 'fetch error kept in note', failed.note.indexOf('(fetch failed: boom)') > 0, failed.note);
  } catch (error) {
    auditCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
  } finally {
    try {
      removeContinueTriggers_();
      for (var t = 0; t < hadContinue; t++) scheduleContinueRun_();
      if (savedProgress) props.setProperty(MONTHLY_PROGRESS_PROPERTY, savedProgress);
      else props.deleteProperty(MONTHLY_PROGRESS_PROPERTY);
      Logger.log('testAuditFixes restored the continuation trigger and progress property');
    } catch (restoreError) {
      auditCheck_(results, 'restore', false, String(restoreError && restoreError.message ? restoreError.message : restoreError));
    }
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
  Logger.log('testAuditFixes %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
