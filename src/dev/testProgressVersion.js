/**
 * Dev only. Checks that a new EXTRACT_VERSION does not stop a month as
 * "no progress": MONTHLY_PROGRESS keeps the version, and the remaining count
 * is compared only with progress saved under the same version.
 * Step 1 checks monthlyRunState on made-up runs (Elad's 39 and 39).
 * Step 2 saves progress with the version, reads it back and shows this
 * person's own saved progress. Does not read the mailbox, save files, make a
 * draft or send mail. The progress property is put back as it was.
 */

function progressVersionCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testProgressVersion %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testProgressVersion() {
  var results = [];
  var props = PropertiesService.getUserProperties();
  var savedProgress = props.getProperty(MONTHLY_PROGRESS_PROPERTY);
  var detail = '';
  try {
    Logger.log('testProgressVersion step 1: made-up runs, EXTRACT_VERSION %s', EXTRACT_VERSION);
    var batch = { messages: 20, remaining: 39 };
    var other = EXTRACT_VERSION === '7' ? '6' : '7';
    var state = monthlyRunState(batch, { month: '2026-11', remaining: 39, version: other }, '2026-11', EXTRACT_VERSION);
    progressVersionCheck_(results, 'other version, 39 and 39 is partial', state === 'partial', state);
    state = monthlyRunState(batch, { month: '2026-11', remaining: 39, version: EXTRACT_VERSION }, '2026-11', EXTRACT_VERSION);
    progressVersionCheck_(results, 'same version, 39 and 39 is stuck', state === 'stuck', state);
    state = monthlyRunState(batch, { month: '2026-11', remaining: 39 }, '2026-11', EXTRACT_VERSION);
    progressVersionCheck_(results, 'old progress with no version is partial', state === 'partial', state);
    state = monthlyRunState({ messages: 0, remaining: 39 }, { month: '2026-11', remaining: 39, version: other }, '2026-11', EXTRACT_VERSION);
    progressVersionCheck_(results, 'a batch that moved nothing is stuck', state === 'stuck', state);
    var limited = { messages: 2, remaining: 30, rateLimited: 'User rate limit exceeded for OCR' };
    state = monthlyRunState(limited, { month: '2026-11', remaining: 30, ocrWaits: OCR_WAIT_LIMIT, version: other }, '2026-11', EXTRACT_VERSION);
    progressVersionCheck_(results, 'OCR wait count unchanged by version', state === 'ocr_limit', state);

    Logger.log('testProgressVersion step 2: progress property');
    Logger.log('testProgressVersion my saved progress before the check: %s', savedProgress || '(none)');
    writeMonthlyProgress_({ month: '2026-11', remaining: 39, version: EXTRACT_VERSION });
    var progress = readMonthlyProgress_();
    progressVersionCheck_(
      results,
      'progress keeps the version',
      progress && progress.month === '2026-11' && progress.remaining === 39 && String(progress.version) === EXTRACT_VERSION,
      JSON.stringify(progress)
    );
  } catch (error) {
    progressVersionCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
  } finally {
    try {
      if (savedProgress) props.setProperty(MONTHLY_PROGRESS_PROPERTY, savedProgress);
      else props.deleteProperty(MONTHLY_PROGRESS_PROPERTY);
      var restored = props.getProperty(MONTHLY_PROGRESS_PROPERTY);
      progressVersionCheck_(results, 'progress property restored', restored === savedProgress, restored || '(none)');
    } catch (restoreError) {
      progressVersionCheck_(results, 'restore', false, String(restoreError && restoreError.message ? restoreError.message : restoreError));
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
  Logger.log('testProgressVersion %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
