/**
 * Dev only. Checks the batch fixes in one run, for the person who runs it:
 * step 1 the rules on made-up data (finished list, batch start, killed rows,
 * no OCR waits in a batch); step 2 times the light scan of this person's
 * month and shows how many messages a batch still has to read; step 3
 * schedules and removes the safety trigger; step 4 lists RunLog rows a
 * stopped run left `running`.
 * Reads the mailbox (ids, dates, labels only). Saves no file, row, label or
 * draft and sends no mail. While this person's month is running (a next
 * batch is scheduled) step 3 is skipped, so the live chain is not touched.
 */

function scanCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testScanBatches %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testScanBatches() {
  var results = [];
  var props = PropertiesService.getUserProperties();
  var savedProgress = props.getProperty(MONTHLY_PROGRESS_PROPERTY);
  var hadContinue = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === CONTINUE_TRIGGER_HANDLER;
  }).length;
  var detail = '';
  try {
    Logger.log('testScanBatches step 1: rules on made-up data, EXTRACT_VERSION %s', EXTRACT_VERSION);
    var done = collectDoneState({ month: '2026-11', version: EXTRACT_VERSION, w: ['w1'], n: ['n1'] }, '2026-11', EXTRACT_VERSION);
    var pending = pendingCollectMessages(
      [{ id: 'w1', threadId: 't1' }, { id: 'n1', threadId: 't2' }, { id: 'x1', threadId: 't3' }],
      [],
      done,
      { w1: true }
    );
    scanCheck_(results, 'finished messages are not read again', pending.length === 1 && pending[0].id === 'x1', JSON.stringify(pending));
    scanCheck_(results, 'a worked message with no rows is read again', !messageDone(done, {}, 'w1'));
    var start = startBatchProgress({ month: '2026-11', remaining: 39, version: EXTRACT_VERSION, unfinished: UNFINISHED_LIMIT }, '2026-11', EXTRACT_VERSION);
    scanCheck_(results, 'stops after ' + UNFINISHED_LIMIT + ' stopped batches', /6-minute limit/.test(start.error), start.error);
    scanCheck_(results, 'no OCR waits inside a batch', !driveRetryAllowed(new Error('User rate limit exceeded'), 0, false));
    scanCheck_(results, 'time budget under the 6-minute limit', RUN_TIME_BUDGET_MS <= 4 * 60 * 1000, RUN_TIME_BUDGET_MS / 1000 + ' s');

    Logger.log('testScanBatches step 2: light scan of my month');
    var config = getConfig();
    var month = resolveCollectMonth(config.month, todayYmd_());
    var plan = buildCollectQueries({
      month: month,
      today: todayYmd_(),
      processed_label: config.processed_label,
      search_queries: config.search_queries,
      vendor_whitelist: config.vendor_whitelist
    });
    var began = Date.now();
    var searched = readClientMessages(plan.queries, Session.getScriptTimeZone() || 'Asia/Jerusalem', {
      processedLabel: config.processed_label,
      month: plan.month
    });
    var scanMs = Date.now() - began;
    for (var q = 0; q < searched.queryLogs.length; q++) Logger.log('testScanBatches %s', searched.queryLogs[q]);
    var existing = readInvoiceRows();
    var kept = partitionCollectMessages(searched.messages, {
      month: plan.month,
      processedLabel: config.processed_label,
      storedMessageIds: storedMessageIds_(existing)
    }).kept;
    var left = pendingCollectMessages(
      kept,
      staleMessageIds(rowsOfMailbox(existing, currentMailbox_()), EXTRACT_VERSION),
      readCollectDone_(plan.month, EXTRACT_VERSION),
      storedMessageIds_(existing)
    );
    Logger.log(
      'testScanBatches %s %s: %s messages found, %s in the month, %s still to read; scan took %s s',
      currentMailbox_(), plan.month, searched.messages.length, kept.length, left.length, Math.round(scanMs / 100) / 10
    );
    var capped = cappedQueriesNote(searched.capped);
    if (capped) Logger.log('testScanBatches %s', capped);
    scanCheck_(results, 'no query stopped at the thread limit', !capped, capped || CLIENT_SEARCH_MAX_THREADS + ' threads a query');

    // Read only: counts merge copies a stopped pack left; the next pack trashes them.
    scanCheck_(results, 'a run of another month is named', /2026-10 was still running \(3 messages left\)/.test(switchedMonthNote({ month: '2026-10', remaining: 3 }, '2026-11')));
    if (config.invoices_folder_id) {
      try {
        var leftover = 0;
        var copies = ensureMonthFolder(config.invoices_folder_id, plan.month).searchFiles(
          'title contains "__merge_copy_" and trashed = false'
        );
        while (copies.hasNext()) if (isMergeCopyName(copies.next().getName())) leftover++;
        Logger.log('testScanBatches leftover merge copies in %s: %s (the next pack moves them to the trash)', plan.month, leftover);
      } catch (folderError) {
        Logger.log('testScanBatches merge copies not counted: %s', folderError && folderError.message ? folderError.message : folderError);
      }
    }
    scanCheck_(
      results,
      'light scan leaves most of the budget',
      scanMs < RUN_TIME_BUDGET_MS / 2,
      Math.round(scanMs / 1000) + ' s of ' + RUN_TIME_BUDGET_MS / 1000 + ' s'
    );

    Logger.log('testScanBatches step 3: safety trigger');
    if (hadContinue) {
      Logger.log('testScanBatches skipped: your month is running (a next batch is scheduled); run this again when it ends');
    } else {
      scheduleContinueRun_(SAFETY_CONTINUE_MS);
      var scheduled = ScriptApp.getProjectTriggers().filter(function (t) {
        return t.getHandlerFunction() === CONTINUE_TRIGGER_HANDLER;
      }).length;
      scanCheck_(results, 'one continuation trigger can be scheduled', scheduled === 1, 'found ' + scheduled);
      removeContinueTriggers_();
    }

    Logger.log('testScanBatches step 4: RunLog rows left running');
    var sheet = runLogSheet_();
    var values = sheet.getDataRange().getValues();
    var stopped = killedRunLogRows(values, Date.now(), 0);
    for (var s = 0; s < stopped.length && s < 10; s++) {
      var row = values[stopped[s] - 1];
      Logger.log('testScanBatches stopped run: row %s started %s mailbox %s', stopped[s], row[0], row[10]);
    }
    Logger.log('testScanBatches %s RunLog rows were left running; the next batch marks them killed', stopped.length);
  } catch (error) {
    scanCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
  } finally {
    try {
      if (!hadContinue) removeContinueTriggers_();
      if (savedProgress) props.setProperty(MONTHLY_PROGRESS_PROPERTY, savedProgress);
      else props.deleteProperty(MONTHLY_PROGRESS_PROPERTY);
      Logger.log('testScanBatches left the continuation trigger and progress property as they were');
    } catch (restoreError) {
      scanCheck_(results, 'restore', false, String(restoreError && restoreError.message ? restoreError.message : restoreError));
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
  Logger.log('testScanBatches %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
