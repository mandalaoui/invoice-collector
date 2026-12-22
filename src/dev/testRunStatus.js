/**
 * Dev only. Checks TASKS.md 9.6 (run status) in one run, for the person who
 * runs it. Step 1 checks the stalled view and the OCR quota state on made-up
 * runs. Step 2 shows this person's last run as `?view=status` shows it and
 * whether a next batch is scheduled. Step 3 lists the latest RunLog rows of
 * this mailbox (status, rows, files, errors). Changes no rows, files,
 * settings, properties or triggers.
 */

function runStatusCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testRunStatus %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testRunStatus() {
  var results = [];
  var detail = '';
  try {
    Logger.log('testRunStatus step 1: made-up runs');
    var now = Date.now();
    var old = { status: 'partial', month: '2026-11', remaining: 39, at: new Date(now - 20 * 60000).toISOString() };
    var view = lastRunView(old, now);
    runStatusCheck_(results, 'partial 20 minutes ago is stalled', view.status === 'stalled', runResultLines(view).join(' '));
    var fresh = { status: 'partial', month: '2026-11', remaining: 39, at: new Date(now - 2 * 60000).toISOString() };
    runStatusCheck_(results, 'partial 2 minutes ago is partial', lastRunView(fresh, now).status === 'partial');
    runStatusCheck_(
      results,
      'OCR quota message is recognised',
      isDriveRateLimit_(new Error('User rate limit exceeded for OCR')),
      'User rate limit exceeded for OCR'
    );
    var limited = { messages: 2, remaining: 30, rateLimited: 'User rate limit exceeded for OCR' };
    runStatusCheck_(
      results,
      'OCR quota waits, then fails',
      monthlyRunState(limited, null, '2026-11') === 'ocr_wait' &&
        monthlyRunState(limited, { month: '2026-11', remaining: 30, ocrWaits: OCR_WAIT_LIMIT }, '2026-11') === 'ocr_limit',
      'waits ' + OCR_WAIT_MS / 60000 + ' minutes, up to ' + OCR_WAIT_LIMIT + ' times'
    );

    Logger.log('testRunStatus step 2: my last run');
    var me = currentMailbox_();
    var shown = myLastRun();
    Logger.log('testRunStatus %s status: %s', me, shown.join(' | '));
    var progress = readMonthlyProgress_();
    var waiting = ScriptApp.getProjectTriggers().filter(function (t) {
      return t.getHandlerFunction() === CONTINUE_TRIGGER_HANDLER;
    }).length;
    Logger.log('testRunStatus progress=%s next-batch triggers=%s', JSON.stringify(progress), waiting);
    if (shown[0] === 'STATUS=stalled') {
      Logger.log('testRunStatus your run is stalled: open ?run=%s on the run page (or press הרץ עכשיו) to continue', progress && progress.month ? progress.month : 'YYYY-MM');
    }
    runStatusCheck_(results, 'status has a STATUS line', /^STATUS=/.test(shown[0]), shown[0]);

    Logger.log('testRunStatus step 3: latest RunLog rows of %s', me);
    var sheet = openCollectorSpreadsheet_().getSheetByName('RunLog');
    var values = sheet.getDataRange().getValues();
    var header = values[0] || [];
    var col = {};
    for (var h = 0; h < header.length; h++) col[String(header[h])] = h;
    var mine = [];
    for (var r = values.length - 1; r >= 1 && mine.length < 8; r--) {
      if (col.mailbox != null && String(values[r][col.mailbox] || '').toLowerCase() !== me) continue;
      mine.push(values[r]);
    }
    for (var m = 0; m < mine.length; m++) {
      var row = mine[m];
      var pick = function (name) {
        return col[name] == null ? '' : row[col[name]];
      };
      Logger.log(
        'testRunStatus RunLog | %s | %s | messages=%s rows=%s files=%s | %s',
        pick('started_at'),
        pick('status'),
        pick('messages'),
        pick('rows'),
        pick('files'),
        String(pick('errors') || pick('coverage') || '').slice(0, 160)
      );
    }
    runStatusCheck_(results, 'RunLog read', true, mine.length + ' rows of ' + me);
  } catch (error) {
    runStatusCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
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
  Logger.log('testRunStatus %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
