/**
 * Dev only (TASKS.md 9.12). Checks run diagnostics on this account in one run:
 * fix hints, the RunLog error cell, a breadcrumb round trip (under a test key,
 * removed at the end), then runs diagnoseMyRun() and logs what it found.
 * Changes nothing else. Ends with PASS or FAIL.
 */
function testRunDiagnostics() {
  var results = [];
  var check = function (name, ok, detail) {
    results.push({ name: name, ok: !!ok, detail: detail || '' });
    Logger.log('testRunDiagnostics %s %s %s', ok ? 'ok' : 'FAIL', name, detail || '');
  };
  var testMailbox = 'diagnose-test@invoice-collector.local';
  try {
    var samples = [
      ['Gmail could not read message x: Service invoked too many times for one day: gmail.', 'gmail-quota'],
      ['Apps Script stopped 3 batches in a row at its 6-minute limit', 'time-limit'],
      ['Exception: Service error: Drive', 'google-passing'],
      ['no progress: 4 messages are still left for 2026-11', 'no-progress']
    ];
    for (var i = 0; i < samples.length; i++) {
      var hint = errorFixHint(samples[i][0]);
      check('fix for ' + samples[i][1], hint.id === samples[i][1], hint.text);
    }

    var error;
    try {
      throw new Error('Exception: Service error: Drive');
    } catch (e) {
      error = e;
    }
    var described = describeRunError(error, { step: 'save file', file: 'a.pdf', message: 'm1', date: '2026-11-03', at: 9000, startedMs: 0 });
    check('error cell has where, fix and stack', /\| where: step=save file .*\| fix: .*\| stack: at /.test(described.cell), described.cell);

    beginRunSteps_(999999, testMailbox, Date.now());
    noteRunStep_('save file', { message: 'm1', date: '2026-11-03', file: 'test.pdf' });
    var crumb = readRunStep_(testMailbox);
    check('a breadcrumb is kept for a stopped batch', crumb && crumb.file === 'test.pdf' && crumb.row === 999999, JSON.stringify(crumb));
    check('the killed note names the step', /stopped while: step=save file file=test\.pdf/.test(killedRowNote(crumb)), killedRowNote(crumb));
    endRunSteps_();
    check('an ended run leaves no breadcrumb', readRunStep_(testMailbox) === null);

    var diagnosis = diagnoseMyRun();
    check('diagnoseMyRun answers', diagnosis.lines.length > 2, diagnosis.result + ': ' + diagnosis.lines[diagnosis.lines.length - 1]);
  } catch (unexpected) {
    check('unexpected error', false, String(unexpected && unexpected.message ? unexpected.message : unexpected));
  } finally {
    try {
      PropertiesService.getScriptProperties().deleteProperty('RUN_STEP_' + testMailbox);
    } catch (restoreError) {
      check('restore', false, String(restoreError && restoreError.message ? restoreError.message : restoreError));
    }
  }
  var failed = [];
  for (var r = 0; r < results.length; r++) if (!results[r].ok) failed.push(results[r].name);
  var pass = failed.length === 0;
  var detail = pass ? results.length + ' checks' : 'failed: ' + failed.join(', ');
  Logger.log('testRunDiagnostics %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
