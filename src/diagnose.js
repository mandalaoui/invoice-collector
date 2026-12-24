/**
 * Run diagnostics: where a run was, why it failed, and what fixes it.
 * Everything stays in this Workspace (RunLog, Script Properties, the run
 * page, the failure note to the runner). docs/TROUBLESHOOT.he.md explains
 * each `fix` id.
 */

var RUN_STEP_PREFIX = 'RUN_STEP_';

/** This run's step, kept in memory and in Script Properties (so a stopped run leaves it). */
var runStep_ = null;

/**
 * Where a run is, as one line: step, file, message and its date, seconds into the batch.
 * @param {Object|null} step {step, file, message, date, at, startedMs}
 * @return {string}
 */
function formatRunStep(step) {
  if (!step || !step.step) return 'step=start';
  var parts = ['step=' + step.step];
  if (step.file) parts.push('file=' + step.file);
  if (step.message) parts.push('message=' + step.message + (step.date ? ' (' + step.date + ')' : ''));
  var at = Number(step.at) - Number(step.startedMs);
  if (isFinite(at) && at >= 0) parts.push(Math.round(at / 1000) + 's into the batch');
  return parts.join(' ');
}

/**
 * The first lines of a V8 stack, the place in the code where it failed.
 * @return {string} 'at a (main:10:3) < at b (main:40:1)'
 */
function stackLines(error, count) {
  var stack = error && error.stack ? String(error.stack) : '';
  var lines = stack.split('\n');
  var found = [];
  for (var i = 0; i < lines.length && found.length < (count || 4); i++) {
    var line = lines[i].trim();
    if (/^at /.test(line)) found.push(line);
  }
  return found.join(' < ');
}

/**
 * What to do about a failure. The id names its section in docs/TROUBLESHOOT.he.md.
 * Most specific first.
 */
var FIX_HINTS = [
  {
    id: 'access',
    test: /אין לך גישה|access denied|do not have permission|don't have permission|PERMISSION_DENIED|not have access/i,
    text: 'ask Omer to share the Invoice Collector sheet and the Invoices folder with this account as editor'
  },
  {
    id: 'auth',
    test: /authoriz|requires? (a )?permission|scope/i,
    text: 'open the run page once with this account and approve the permissions again'
  },
  {
    id: 'drive-quota',
    test: /Drive OCR quota|User rate limit exceeded|rateLimitExceeded/i,
    text: 'Google limits Drive file reading for a while: run the same month again in an hour or tomorrow, it continues where it stopped'
  },
  {
    id: 'gmail-quota',
    test: /Gmail could not read|invoked too many times|too many times for one day|limit exceeded: gmail/i,
    text: "Gmail's daily quota: run the same month again tomorrow, it continues where it stopped"
  },
  {
    id: 'time-limit',
    test: /6-minute limit|Exceeded maximum execution time/i,
    text: "one step takes too long: the 'stopped while' text of the killed RunLog rows names the file; send it to Omer"
  },
  {
    id: 'no-progress',
    test: /^no progress/i,
    text: 'the same messages fail in every batch: run diagnoseMyRun() as this person and send Omer its log'
  },
  {
    id: 'settings',
    test: /accountant_email is empty|invoices_folder_id is empty|is empty in Settings/i,
    text: 'fill the named field in the Settings sheet, then run the month again'
  },
  { id: 'month', test: /month must be YYYY-MM/i, text: 'write the month as YYYY-MM, for example 2026-11' },
  {
    id: 'original-changed',
    test: /Original changed/i,
    text: 'an original file changed while the pack was made: run the month again'
  },
  {
    id: 'pdf-file',
    test: /pdf could not be normalized|pdf xref|pdf .*(ended|missing|not found)|not a pdf|encrypted|no media box|pdf page tree/i,
    text: 'the file named before the colon could not be merged (damaged or protected PDF): open it in Drive and tell Omer its name'
  },
  {
    id: 'google-passing',
    test: /service error|server error|internal error|backend|timed? ?out|try again|service unavailable|address unavailable/i,
    text: 'a passing Google error: run the same month again in a few minutes, it continues where it stopped'
  }
];

/**
 * @param {string} message
 * @return {{id: string, text: string}}
 */
function errorFixHint(message) {
  var text = String(message || '');
  for (var i = 0; i < FIX_HINTS.length; i++) {
    if (FIX_HINTS[i].test.test(text)) return { id: FIX_HINTS[i].id, text: FIX_HINTS[i].text };
  }
  return {
    id: 'unknown',
    text: 'run diagnoseMyRun() as this person and send Omer its log and this RunLog row'
  };
}

/**
 * Everything RunLog keeps about a failure, in its errors cell.
 * @return {{message: string, where: string, fix: string, stack: string, cell: string}}
 */
function describeRunError(error, step) {
  var message = error && error.message ? String(error.message) : String(error || 'unknown error');
  var hint = errorFixHint(message);
  var where = formatRunStep(step);
  var stack = stackLines(error, 4);
  var fix = hint.text + ' (TROUBLESHOOT: ' + hint.id + ')';
  var cell = message.slice(0, 600) + ' | where: ' + where + ' | fix: ' + fix + (stack ? ' | stack: ' + stack : '');
  return { message: message, where: where, fix: fix, stack: stack, cell: cell.slice(0, 1500) };
}

/** The note a killed RunLog row gets: what the run was doing when it was stopped. */
function killedRowNote(step) {
  var base = 'stopped by the Apps Script 6-minute limit; the next batch continued';
  if (!step || !step.step) return base;
  return base + ' | stopped while: ' + formatRunStep(step) + ' | fix: ' + errorFixHint('6-minute limit').text + ' (TROUBLESHOOT: time-limit)';
}

function runStepKey_(mailbox) {
  return RUN_STEP_PREFIX + String(mailbox || '').trim().toLowerCase();
}

/** Starts the breadcrumb of the batch that writes RunLog row `row`. */
function beginRunSteps_(row, mailbox, startedMs) {
  runStep_ = { row: row, mailbox: String(mailbox || ''), startedMs: Number(startedMs) || Date.now(), step: 'start' };
  noteRunStep_('start');
}

/**
 * Notes the step the batch is about to do. It is written before the step, so
 * a run that Apps Script stops leaves it for the next batch. Never fails.
 * @param {string} step
 * @param {{message?: string, date?: string, file?: string}=} detail
 */
function noteRunStep_(step, detail) {
  if (!runStep_) return;
  var source = detail || {};
  runStep_.step = step;
  runStep_.message = source.message || '';
  runStep_.date = source.date || '';
  runStep_.file = source.file || '';
  runStep_.at = Date.now();
  try {
    if (runStep_.mailbox && typeof PropertiesService !== 'undefined') {
      PropertiesService.getScriptProperties().setProperty(runStepKey_(runStep_.mailbox), JSON.stringify(runStep_));
    }
  } catch (ignore) {
    // Only a breadcrumb.
  }
}

/** This batch's step, or null outside a batch. */
function currentRunStep_() {
  return runStep_;
}

/** The run ended (or its failure is written): the breadcrumb is not needed. */
function endRunSteps_() {
  var mailbox = runStep_ ? runStep_.mailbox : '';
  runStep_ = null;
  try {
    if (mailbox) PropertiesService.getScriptProperties().deleteProperty(runStepKey_(mailbox));
  } catch (ignore) {}
}

/** The breadcrumb a stopped batch of `mailbox` left, or null. */
function readRunStep_(mailbox) {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(runStepKey_(mailbox));
    return raw ? JSON.parse(raw) : null;
  } catch (ignore) {
    return null;
  }
}

/**
 * One verdict from what diagnoseMyRun reads.
 * @param {{lastRun: Object|null, progress: Object|null, continueTriggers: number, rows: Array<Object>, step: Object|null}} state
 *   lastRun is lastRunView() (so it can be `stalled`); rows are this
 *   mailbox's last RunLog rows, newest last
 * @return {{ok: boolean, lines: string[]}}
 */
function diagnoseVerdict(state) {
  var source = state || {};
  var run = source.lastRun || null;
  var progress = source.progress || null;
  var rows = source.rows || [];
  var lines = [];
  var ok = true;
  var killed = 0;
  for (var i = 0; i < rows.length; i++) if (String(rows[i].status) === 'killed') killed++;
  var status = run ? String(run.status || '') : '';
  if (!run) {
    lines.push('no run yet for this account');
  } else if (status === 'error') {
    ok = false;
    lines.push('the last run failed: ' + (run.error || ''));
    if (run.step) lines.push('where: ' + run.step);
    lines.push('fix: ' + (run.fix || errorFixHint(run.error).text));
  } else if (status === 'stalled') {
    ok = false;
    lines.push(
      'stalled: no batch for ' + run.idleMinutes + ' minutes (continuation triggers: ' + Number(source.continueTriggers || 0) + ')'
    );
    lines.push('fix: open the run page with ?run=' + run.month + ' once; it continues where it stopped (TROUBLESHOOT: stalled)');
  } else if (status === 'partial' || status === 'busy') {
    if (progress && !Number(source.continueTriggers)) {
      lines.push('running, but no continuation trigger is scheduled: if nothing changes in 15 minutes, open ?run=' + run.month + ' once');
    } else {
      lines.push('running: ' + (run.remaining != null ? run.remaining + ' messages left' : 'batches continue in the background'));
    }
  } else if (status === 'ok') {
    lines.push('the last month finished: ' + (run.month || '') + ', ' + (run.documents || 0) + ' documents');
  } else {
    lines.push('last status: ' + status);
  }
  if (killed) {
    lines.push(killed + ' of the last ' + rows.length + ' batches were stopped by the 6-minute limit (RunLog says what each was doing)');
  }
  if (source.step && source.step.step && status !== 'partial') {
    lines.push('a batch left this step unfinished: ' + formatRunStep(source.step));
  }
  return { ok: ok, lines: lines };
}

/**
 * Read only. Run as the person whose run failed (their triggers and progress
 * are theirs alone): Apps Script editor, or the run page's ?view=diagnose.
 * Logs and returns everything needed to see why, ending in PASS or FAIL.
 */
function diagnoseMyRun() {
  var lines = [];
  var log = function (line) {
    lines.push(line);
    Logger.log('diagnoseMyRun ' + line);
  };
  var me = currentMailbox_();
  var now = Date.now();
  log('mailbox ' + me + ', code version ' + EXTRACT_VERSION + ', at ' + new Date(now).toISOString());
  var run = null;
  var progress = null;
  var continueTriggers = 0;
  var rows = [];
  var step = null;
  try {
    run = lastRunView(readLastRun_(), now);
    log('status: ' + runResultLines(run).join(' '));
  } catch (error) {
    log('status could not be read: ' + (error && error.message ? error.message : error));
  }
  try {
    progress = readMonthlyProgress_();
    log('month progress: ' + (progress ? JSON.stringify(progress) : 'none (no month running)'));
  } catch (error) {
    log('month progress could not be read: ' + (error && error.message ? error.message : error));
  }
  try {
    var triggers = ScriptApp.getProjectTriggers();
    var names = [];
    for (var t = 0; t < triggers.length; t++) {
      var name = triggers[t].getHandlerFunction();
      names.push(name);
      if (name === CONTINUE_TRIGGER_HANDLER) continueTriggers++;
    }
    log('triggers of this account: ' + (names.length ? names.join(', ') : 'none'));
  } catch (error) {
    log('triggers could not be read: ' + (error && error.message ? error.message : error));
  }
  step = readRunStep_(me);
  if (step) log('last breadcrumb: RunLog row ' + step.row + ', ' + formatRunStep(step));
  try {
    var sheet = runLogSheet_();
    var last = sheet.getLastRow();
    if (last >= 2) {
      var first = Math.max(2, last - 199);
      var values = sheet.getRange(first, 1, last - first + 1, RUN_LOG_HEADERS.length).getValues();
      for (var r = 0; r < values.length; r++) {
        if (String(values[r][10] || '').toLowerCase() !== me.toLowerCase()) continue;
        rows.push({
          row: first + r,
          started: values[r][0],
          status: values[r][7],
          errors: String(values[r][6] || ''),
          coverage: String(values[r][9] || '')
        });
      }
      rows = rows.slice(-10);
      for (var k = 0; k < rows.length; k++) {
        log(
          'RunLog row ' + rows[k].row + ' ' + rows[k].started + ' ' + rows[k].status +
            (rows[k].errors ? ' errors: ' + rows[k].errors.slice(0, 700) : '') +
            (rows[k].coverage ? ' coverage: ' + rows[k].coverage.slice(-300) : '')
        );
      }
    }
  } catch (error) {
    log('RunLog could not be read: ' + (error && error.message ? error.message : error));
  }
  var month = (progress && progress.month) || (run && run.month) || '';
  if (month) {
    try {
      var done = readCollectDone_(month, EXTRACT_VERSION);
      var started = Object.keys(done.s);
      log(
        'messages of ' + month + ': ' + Object.keys(done.w).length + ' saved, ' + Object.keys(done.n).length + ' with nothing to save, ' +
          started.length + ' started and not finished' + (started.length ? ' (' + started.slice(0, 10).join(', ') + ')' : '')
      );
    } catch (error) {
      log('collected messages could not be read: ' + (error && error.message ? error.message : error));
    }
  }
  var verdict = diagnoseVerdict({ lastRun: run, progress: progress, continueTriggers: continueTriggers, rows: rows, step: step });
  for (var v = 0; v < verdict.lines.length; v++) log(verdict.lines[v]);
  var result = verdict.ok ? 'PASS' : 'FAIL';
  log(result + ' ' + verdict.lines.join('; '));
  return { result: result, lines: lines };
}

if (typeof module !== 'undefined') {
  module.exports = {
    formatRunStep: formatRunStep,
    stackLines: stackLines,
    errorFixHint: errorFixHint,
    describeRunError: describeRunError,
    killedRowNote: killedRowNote,
    diagnoseVerdict: diagnoseVerdict,
    beginRunSteps_: beginRunSteps_,
    noteRunStep_: noteRunStep_,
    currentRunStep_: currentRunStep_,
    endRunSteps_: endRunSteps_,
    readRunStep_: readRunStep_,
    FIX_HINTS: FIX_HINTS
  };
}
