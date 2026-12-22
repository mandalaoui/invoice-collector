/**
 * Monthly publish: summary, merged PDF, and the accountant draft.
 * The draft is never sent. A failure mail goes to the person whose run failed (owner_email when unknown).
 */

var MONTHLY_TRIGGER_HANDLER = 'runMonthlyJob';

function monthlyTriggerSpec() {
  return { handler: MONTHLY_TRIGGER_HANDLER, day: 2, hour: 8 };
}

function collectInvoices() {
  return runMonthlyJob();
}

function todayYmd_() {
  var zone = Session.getScriptTimeZone() || 'Asia/Jerusalem';
  return Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd');
}

function noInvoicesError_(month, collected) {
  var text = 'no invoices for ' + month;
  var logs = collected && collected.queryLogs ? collected.queryLogs : [];
  if (logs.length) text += ' | ' + logs.join(' | ');
  return new Error(text);
}

function clientExtractConfig_(config, month) {
  var copy = {};
  var source = config || {};
  var keys = Object.keys(source);
  for (var i = 0; i < keys.length; i++) copy[keys[i]] = source[keys[i]];
  copy.month = month;
  return copy;
}

function clientSourceKey_(plan) {
  if (plan.rowOnly) return plan.sourceKey || (plan.fields && plan.fields.source) || '';
  if (plan.source === 'email_body' || plan.source === 'body-pdf') return plan.messageId + '#email_body';
  if (plan.source === 'link') return linkSourceKey(plan);
  return plan.messageId + '#' + String(plan.attachmentIndex);
}

/**
 * Rows this mailbox wrote. Rows without a mailbox (one-mailbox installs and
 * rows saved before mailboxes existed) count for everyone.
 */
function rowsOfMailbox(rows, mailbox) {
  var me = String(mailbox || '').trim().toLowerCase();
  var list = rows || [];
  if (!me) return list.slice();
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var owner = String((list[i] && list[i].mailbox) || '').trim().toLowerCase();
    if (!owner || owner === me) out.push(list[i]);
  }
  return out;
}

/** Message ids that already have a row on the Invoices sheet. */
function storedMessageIds_(rows) {
  var out = {};
  var list = rows || [];
  for (var i = 0; i < list.length; i++) {
    var id = messageIdFromSource(list[i] && list[i].source);
    if (id) out[id] = true;
  }
  return out;
}

function rowAlreadyStored_(rows, sourceKey) {
  var list = rows || [];
  var key = String(sourceKey || '');
  for (var i = 0; i < list.length; i++) {
    var id = invoiceSourceId(list[i] && list[i].source);
    if (id === key || (key && id.indexOf(key + '#p') === 0)) return true;
  }
  return false;
}

function clientAttachments_(message) {
  try {
    return message.getAttachments({ includeInlineImages: false, includeAttachments: true });
  } catch (ignore) {
    return message.getAttachments();
  }
}

function readClientSource_(plan) {
  var message = GmailApp.getMessageById(plan.messageId);
  if (!message) throw new Error('Gmail message was not found');
  if (plan.source === 'link' && plan.bytes && plan.bytes.length) {
    return { bytes: plan.bytes, mime: 'application/pdf' };
  }
  if (plan.source === 'email_body' || plan.source === 'body-pdf') {
    var fileName = buildInvoiceFileName(plan.date, plan.vendor, plan.originalName);
    return { pdfBytes: htmlBodyToPdfBlob(message.getBody(), fileName).getBytes() };
  }
  var files = clientAttachments_(message);
  var match = null;
  if (plan.attachmentIndex >= 0 && plan.attachmentIndex < files.length) {
    if (files[plan.attachmentIndex].getName() === plan.attachmentName) match = files[plan.attachmentIndex];
  }
  if (!match) {
    for (var i = 0; i < files.length; i++) {
      if (files[i].getName() === plan.attachmentName) {
        match = files[i];
        break;
      }
    }
  }
  if (!match) throw new Error('Attachment ' + plan.attachmentName + ' is not on the message');
  return { bytes: match.getBytes(), mime: match.getContentType() };
}

function storeClientPlan_(plan, month, settings, existing, folder, config, mailbox) {
  var target = folder;
  if (!target) {
    target = ensureMonthFolder(config.invoices_folder_id, month);
    rememberInvoicesFolderId(target.getId());
  }
  var saved = savePlannedCopies([plan], target, readClientSource_);
  if (!saved.length) throw new Error('file was not saved');
  var file = DriveApp.getFileById(saved[0].id);
  var read = readDriveFileText(file);
  var sourceKey = clientSourceKey_(plan);
  var context = {
    senderEmail: emailFromHeader(plan.from),
    senderName: plan.vendor
  };
  var rows = invoiceRowsFromText(read.text, settings, context, sourceKey);
  var i;
  for (i = 0; i < rows.length; i++) {
    var fields = rows[i];
    fields.extract_version = EXTRACT_VERSION;
    if (!fields.source) fields.source = sourceKey;
    fields.file_link = file.getUrl();
    fields.mailbox = mailbox || '';
    // A file split into several invoices has a title on each, so only a
    // single document can turn out to be no invoice at all.
    var notice =
      rows.length === 1 ? noticeWithoutInvoice(read.text) || notInvoiceNotice(read.text, fields, settings, plan.source) : null;
    // Duplicates count across every mailbox: an invoice that reached office@,
    // Elad and Bar goes to the accountant once, in the pack that has it first.
    // Earlier rows of this file are compared too (a split file is told apart
    // by its pages).
    applyClassification(fields, classifyInvoice(fields, settings, existing.concat(rows.slice(0, i))), notice);
  }
  appendInvoiceRows(rows);
  return { folder: target, rows: rows, row: rows[0] };
}

/**
 * Searches Gmail with Settings queries, the month window, and -label.
 * Does not filter by fixture subject. Saves new files and writes sheet rows.
 * @param {Object} config
 * @param {{messageLimit?: number, documentLimit?: number}=} limit
 * @return {{month: string, messages: number, rows: number, queryLogs: string[]}}
 */
function collectClientMonth(config, limit) {
  var source = config || {};
  var month = resolveCollectMonth(source.month, source.today || todayYmd_());
  var plan = buildCollectQueries({
    month: month,
    today: source.today || todayYmd_(),
    processed_label: source.processed_label,
    search_queries: source.search_queries,
    vendor_whitelist: source.vendor_whitelist
  });
  var zone = Session.getScriptTimeZone() || 'Asia/Jerusalem';
  var mailbox = currentMailbox_();
  var existing = readInvoiceRows();
  var searched = readClientMessages(plan.queries, zone);
  var partitioned = partitionCollectMessages(searched.messages, {
    month: plan.month,
    processedLabel: source.processed_label,
    storedMessageIds: storedMessageIds_(existing)
  });
  var selected = mergeClientMessages(
    partitioned.kept,
    fetchMessagesById(staleMessageIds(rowsOfMailbox(existing, mailbox), EXTRACT_VERSION), zone)
  );
  var skipped = partitioned.skipped;
  var keptLine = 'gmail kept=' + selected.length + ' month=' + plan.month;
  searched.queryLogs.push(keptLine);
  if (typeof Logger !== 'undefined' && Logger.log) Logger.log(keptLine);
  var responses = {};
  var s;
  for (s = 0; s < selected.length; s++) responses[selected[s].id] = responsesForMessage_(selected[s]);
  var plans = buildCollectWork(selected, responses, noticeWithoutInvoice).plans;
  var plannedIds = {};
  var p;
  for (p = 0; p < plans.length; p++) plannedIds[plans[p].messageId] = true;
  for (p = 0; p < selected.length; p++) {
    if (plannedIds[selected[p].id]) continue;
    skipped['no invoice attachment or body'] = (skipped['no invoice attachment or body'] || 0) + 1;
  }
  var coverage = formatRunCoverage(searched.queryCounts, skipped, searched.messages.length);
  var stored = splitStoredPlans(plans, existing, function (messageId) {
    return messageVersionStale(existing, messageId, EXTRACT_VERSION);
  });
  var capped = limitCollectPlans(stored.todo, limit || {});
  var settings = clientExtractConfig_(source, plan.month);
  var startedAt = Date.now();
  var seen = {};
  var processed = 0;
  var written = 0;
  var files = 0;
  var rateLimited = '';
  var folder = null;
  var finished = stored.done.slice();
  for (var i = 0; i < capped.length; i++) {
    var item = capped[i];
    if (!seen[item.messageId]) {
      // The first message always runs, so every run moves the month forward.
      if (processed > 0 && runShouldStop(startedAt, Date.now(), RUN_TIME_BUDGET_MS, processed, 0) === 'time') break;
      seen[item.messageId] = true;
      processed++;
      if (messageVersionStale(existing, item.messageId, EXTRACT_VERSION)) {
        deleteInvoiceSources_(sourcesForMessage(existing, item.messageId));
        var remain = [];
        var r;
        for (r = 0; r < existing.length; r++) {
          if (messageIdFromSource(existing[r] && existing[r].source) !== item.messageId) remain.push(existing[r]);
        }
        existing = remain;
      }
    }
    var key = clientSourceKey_(item);
    if (item.rowOnly) {
      if (!rowAlreadyStored_(existing, key)) {
        var row = item.fields || {};
        row.extract_version = EXTRACT_VERSION;
        row.mailbox = mailbox;
        appendInvoiceRows([row]);
        existing.push(row);
        written++;
      }
      finished.push(item);
      continue;
    }
    if (!rowAlreadyStored_(existing, key)) {
      try {
        var stored = storeClientPlan_(item, plan.month, settings, existing, folder, source, mailbox);
      } catch (error) {
        // Drive's OCR quota (after its own retries): end the batch here and
        // continue later. The item is not finished, so it runs again.
        if (!isDriveRateLimit_(error)) throw error;
        rateLimited = String(error && error.message ? error.message : error).slice(0, 200);
        break;
      }
      files++;
      folder = stored.folder;
      var storedRows = stored.rows || [stored.row];
      var s;
      for (s = 0; s < storedRows.length; s++) existing.push(storedRows[s]);
      written += storedRows.length;
    }
    finished.push(item);
  }
  var threadIds = clientThreadsToLabel(plans, finished);
  if (threadIds.length) labelClientThreads(threadIds, source.processed_label || 'invoices/processed');
  return {
    month: plan.month,
    messages: processed,
    rows: written,
    files: files,
    rateLimited: rateLimited,
    queryLogs: searched.queryLogs,
    scanned: searched.messages.length,
    coverage: coverage,
    remaining: remainingMessageCount(plans, finished)
  };
}

/**
 * Plans whose rows are already on the sheet need no work and do not count
 * toward the batch. A message stored by an older extract version is redone.
 * @param {Array<Object>} plans
 * @param {Array<Object>} existing Invoices rows
 * @param {function(string): boolean=} isStale
 * @return {{done: Array<Object>, todo: Array<Object>}}
 */
function splitStoredPlans(plans, existing, isStale) {
  var stale = isStale || function () {
    return false;
  };
  var done = [];
  var todo = [];
  var list = plans || [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!stale(item.messageId) && rowAlreadyStored_(existing, clientSourceKey_(item))) done.push(item);
    else todo.push(item);
  }
  return { done: done, todo: todo };
}

/**
 * Messages that still have a planned file this run did not finish.
 * @return {number}
 */
function remainingMessageCount(plans, finished) {
  var left = {};
  var list = plans || [];
  var i;
  for (i = 0; i < list.length; i++) {
    var id = String(list[i].messageId || '');
    left[id] = (left[id] || 0) + 1;
  }
  var done = finished || [];
  for (i = 0; i < done.length; i++) {
    var fid = String(done[i].messageId || '');
    if (left[fid]) left[fid]--;
  }
  var count = 0;
  var ids = Object.keys(left);
  for (i = 0; i < ids.length; i++) {
    if (left[ids[i]] > 0) count++;
  }
  return count;
}

var CONTINUE_TRIGGER_HANDLER = 'continueMonthlyJob';
var CONTINUE_DELAY_MS = 60 * 1000;
/** After Drive's OCR quota is hit, the next batch waits this long. */
var OCR_WAIT_MS = 10 * 60 * 1000;
/** Batches in a row that may stop on the OCR quota before the run fails (about an hour). */
var OCR_WAIT_LIMIT = 6;
var MONTHLY_PROGRESS_PROPERTY = 'MONTHLY_PROGRESS';

/**
 * complete: nothing is left, publish the month.
 * partial: messages are left and this run moved forward, so continue.
 * ocr_wait: the batch stopped on Drive's OCR quota; continue after OCR_WAIT_MS.
 * ocr_limit: the quota stopped OCR_WAIT_LIMIT batches in a row.
 * stuck: messages are left and the count did not drop since the last
 * partial run of the same month.
 * @param {{messages?: number, remaining?: number, rateLimited?: string}} collected
 * @param {{month: string, remaining: number, ocrWaits?: number}|null} previous
 * @param {string} month
 * @return {string}
 */
function monthlyRunState(collected, previous, month) {
  var remaining = Number(collected && collected.remaining) || 0;
  if (remaining <= 0) return 'complete';
  if (collected.rateLimited) return ocrWaitsBefore(previous, month) >= OCR_WAIT_LIMIT ? 'ocr_limit' : 'ocr_wait';
  if (!(Number(collected.messages) > 0)) return 'stuck';
  if (previous && previous.month === month && remaining >= Number(previous.remaining)) return 'stuck';
  return 'partial';
}

/** Batches of `month` in a row that stopped on the OCR quota. */
function ocrWaitsBefore(previous, month) {
  if (!previous || previous.month !== month) return 0;
  return Number(previous.ocrWaits) || 0;
}

function readMonthlyProgress_() {
  // Per person: each person runs their own batches.
  var raw = PropertiesService.getUserProperties().getProperty(MONTHLY_PROGRESS_PROPERTY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (ignore) {
    return null;
  }
}

function writeMonthlyProgress_(progress) {
  var props = PropertiesService.getUserProperties();
  if (progress) props.setProperty(MONTHLY_PROGRESS_PROPERTY, JSON.stringify(progress));
  else props.deleteProperty(MONTHLY_PROGRESS_PROPERTY);
}

function removeContinueTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() !== CONTINUE_TRIGGER_HANDLER) continue;
    ScriptApp.deleteTrigger(triggers[i]);
    removed++;
  }
  return removed;
}

/** One pending continuation at most. */
function scheduleContinueRun_(delayMs) {
  removeContinueTriggers_();
  ScriptApp.newTrigger(CONTINUE_TRIGGER_HANDLER).timeBased().after(delayMs || CONTINUE_DELAY_MS).create();
}

/** Trigger handler: the next batch of an unfinished month. */
function continueMonthlyJob() {
  removeContinueTriggers_();
  var progress = readMonthlyProgress_();
  return runMonthlyJob(progress && progress.month ? progress.month : '');
}

/**
 * Saves the next batch of the month for the person the script runs as.
 * While messages are left, the run logs `partial` and schedules the next
 * batch. The summary, merged PDF, and draft are made only by the run that
 * finishes the month, in this person's Gmail.
 * @param {string=} month YYYY-MM; empty uses Settings month or the previous month
 * @return {Object}
 */
function runMonthlyJob(month) {
  // A time trigger passes an event object, not a month.
  var wanted = typeof month === 'string' && /^\d{4}-\d{2}$/.test(month) ? month : '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    // Another person's batch is running. Try again later instead of losing this run.
    if (wanted) writeMonthlyProgress_({ month: wanted, remaining: 1e9 }); // JSON keeps no Infinity
    scheduleContinueRun_();
    return { busy: true };
  }
  try {
    return runMonthlyJobLocked_(wanted);
  } finally {
    lock.releaseLock();
  }
}

function newRunLogEntry_(config, mailbox) {
  return {
    startedAt: new Date(),
    finishedAt: '',
    mode: config.mode,
    messages: 0,
    files: 0,
    rows: 0,
    errors: '',
    status: 'running',
    cursor: '',
    coverage: '',
    mailbox: mailbox || ''
  };
}

/** Writes `error` to the run's RunLog row, or adds the row when the run failed before writing it. */
function failRunLog_(logRow, entry, error) {
  var message = error && error.message ? String(error.message) : String(error);
  entry.finishedAt = new Date();
  entry.errors = message.slice(0, 500);
  entry.status = 'error';
  try {
    if (logRow) updateRunLog_(logRow, entry);
    else beginRunLog_(entry);
  } catch (ignore) {}
}

/**
 * Collects the runner's own mailbox, then makes the runner's pack: their
 * rows plus the rows of their extra mailboxes that are already collected.
 */
function runMonthlyJobLocked_(monthOverride) {
  var config = null;
  var month = monthOverride || '';
  var me = '';
  var entry = null;
  var logRow = 0;
  try {
    // Inside the try: a failure here is an `error` too, not an old `partial` left showing.
    me = currentMailbox_();
    config = getConfig();
    month = monthOverride || resolveCollectMonth(config.month, todayYmd_());
    config.month = month;
    entry = newRunLogEntry_(config, me);
    logRow = beginRunLog_(entry);
    var collected = collectClientMonth(config, {
      messageLimit: normalizeBatchSize(config.batch_size, 20)
    });
    entry.messages = collected.messages || 0;
    entry.coverage = collected.coverage || '';
    var previous = readMonthlyProgress_();
    var state = monthlyRunState(collected, previous, month);
    if (state === 'stuck') {
      throw new Error('no progress: ' + collected.remaining + ' messages are still left for ' + month);
    }
    if (state === 'ocr_limit') {
      throw new Error(
        'Drive OCR quota still reached after ' + OCR_WAIT_LIMIT + ' waits of ' + OCR_WAIT_MS / 60000 +
          ' minutes; ' + collected.remaining + ' messages are left for ' + month + '. Run the month again later.'
      );
    }
    if (state === 'partial' || state === 'ocr_wait') {
      var ocrWait = state === 'ocr_wait';
      var progress = { month: month, remaining: collected.remaining };
      if (ocrWait) progress.ocrWaits = ocrWaitsBefore(previous, month) + 1;
      writeMonthlyProgress_(progress);
      scheduleContinueRun_(ocrWait ? OCR_WAIT_MS : CONTINUE_DELAY_MS);
      entry.finishedAt = new Date();
      entry.status = 'partial';
      entry.rows = collected.rows || 0;
      entry.files = collected.files || 0;
      entry.coverage += ocrWait
        ? '; Drive OCR quota reached, left ' + collected.remaining + ' messages, next batch in ' + OCR_WAIT_MS / 60000 + ' minutes'
        : '; left ' + collected.remaining + ' messages, next batch in 1 minute';
      updateRunLog_(logRow, entry);
      var last = { status: 'partial', month: month, mailbox: me, remaining: collected.remaining };
      if (ocrWait) last.note = 'Drive OCR quota reached, next batch in ' + OCR_WAIT_MS / 60000 + ' minutes';
      writeLastRun_(last);
      return { month: month, partial: true, messages: entry.messages, remaining: collected.remaining, ocrWait: ocrWait };
    }
    writeMonthlyProgress_(null);
    var states = markMailboxCollected_(month, me, collected.scanned || 0);
    var mailboxes = packMailboxes(me, config);
    var missing = missingMailboxes(mailboxes.slice(1), states, month);
    if (missing.length) entry.coverage += '; not collected by their owners yet: ' + missing.join(', ');
    var result = publishMonth_(config, month, { scanned: collected.scanned || 0 }, mailboxes);
    var reportNote = sendRunReport_(me, config, month, collected.scanned || 0, mailboxes, missing, result);
    if (reportNote) entry.coverage += '; ' + reportNote;
    delete result.packRows;
    entry.finishedAt = new Date();
    entry.files = result.pages || 0;
    entry.rows = result.documents || 0;
    entry.status = 'ok';
    updateRunLog_(logRow, entry);
    result.missing = missing;
    writeLastRun_({
      status: 'ok',
      month: month,
      mailbox: me,
      documents: result.documents,
      review: result.review,
      draftUrl: result.draftUrl,
      pdfUrl: result.pdfUrl,
      missing: missing
    });
    return result;
  } catch (error) {
    config = config || {};
    failRunLog_(logRow, entry || newRunLogEntry_(config, me), error);
    try {
      // A failed chain starts over on the next run instead of looking stuck.
      writeMonthlyProgress_(null);
      writeLastRun_({
        status: 'error',
        month: month,
        mailbox: me,
        error: String(error && error.message ? error.message : error).slice(0, 300)
      });
    } catch (ignore) {}
    // The failure note goes to the person whose run failed.
    sendOwnerError_(error, month, me || config.owner_email);
    throw error;
  }
}

function publishMonth_(config, month, collected, mailboxes) {
  var me = mailboxes && mailboxes.length ? mailboxes[0] : '';
  var invoices = rowsForPack(rowsForMonth(readInvoiceRows(), month), mailboxes || []);
  if (!invoices.length) throw noInvoicesError_(month, collected);
  var answers = rowsForMonth(readAnswerKeyRows(), month);
  if (answers.length) writeAccuracyReport(invoices, answers);
  var summary = writeMonthlySummary(invoices, month);
  var pdf = createMergedInvoicePdf(invoices, month, { name: mergedPdfNameFor(month, me) });
  var folder = ensureMonthFolder(config.invoices_folder_id, month);
  var sheetUrl = openCollectorSpreadsheet_().getUrl();
  var saved = draftMonthlyPack(summary, month, {
    folderUrl: folder.getUrl(),
    sheetUrl: sheetUrl,
    pdfUrl: pdf.url || '',
    pdfFileId: pdf.fileId || ''
  }, {
    coverage: {
      scanned: collected && collected.scanned ? collected.scanned : 0,
      documents: summary.documents
    },
    notices: noticeLines_(pdf.notices)
  });
  writeInvoiceNotes(pdf.notices);
  var review = 0;
  for (var i = 0; i < invoices.length; i++) if (invoices[i].status === 'REVIEW') review++;
  return {
    month: month,
    documents: summary.documents,
    included: summary.included.length,
    review: review,
    pages: pdf.pages,
    pdfUrl: pdf.url || '',
    draftId: saved.id,
    draftUrl: draftUrl_(saved.id),
    draftTo: saved.to,
    draftAction: saved.action,
    // For the run report only; taken off before the result is returned.
    packRows: invoices,
    folderUrl: folder.getUrl(),
    sheetUrl: sheetUrl
  };
}

function buildOwnerErrorMail(error, month) {
  var message = error && error.message ? String(error.message) : String(error || 'unknown error');
  return {
    subject: 'Invoice Collector failed' + (month ? ' ' + month : ''),
    body: 'The monthly run failed.\n\n' + message.slice(0, 500) + '\n'
  };
}

function ownerErrorRecipient(ownerEmail) {
  var owner = String(ownerEmail || '').trim();
  if (owner.indexOf('@') < 1) return '';
  return owner;
}

/**
 * Mails the run report to the person who ran the month, and only to them
 * (TASKS.md 9.7). Settings run_report "no" turns it off. A failure to send
 * does not fail the run; it is returned as a note for RunLog.
 * @return {string} '' when sent or off, else what went wrong
 */
function sendRunReport_(me, config, month, scanned, mailboxes, missing, result) {
  if (String(config.run_report || 'yes').trim().toLowerCase() === 'no') return '';
  if (!me) return 'run report not sent: no runner address';
  try {
    var mail = buildRunReportMail({
      to: me,
      month: month,
      scanned: scanned,
      mailboxes: mailboxes,
      missing: missing,
      rows: result.packRows,
      draftUrl: result.draftUrl,
      pdfUrl: result.pdfUrl,
      pages: result.pages,
      sheetUrl: result.sheetUrl,
      folderUrl: result.folderUrl
    });
    GmailApp.sendEmail(me, mail.subject, mail.body, { htmlBody: mail.htmlBody });
    return '';
  } catch (error) {
    return 'run report not sent: ' + String(error && error.message ? error.message : error).slice(0, 200);
  }
}

/** Sends the failure note to one address. No copy, no attachment. */
function sendOwnerError_(error, month, ownerEmail) {
  var to = ownerErrorRecipient(ownerEmail);
  if (!to) return { sent: false, to: '' };
  var mail = buildOwnerErrorMail(error, month);
  GmailApp.sendEmail(to, mail.subject, mail.body);
  return { sent: true, to: to };
}

function installMonthlyTrigger() {
  removeMonthlyTrigger();
  var spec = monthlyTriggerSpec();
  ScriptApp.newTrigger(spec.handler).timeBased().onMonthDay(spec.day).atHour(spec.hour).create();
  return spec;
}

function removeMonthlyTrigger() {
  var handler = monthlyTriggerSpec().handler;
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() !== handler) continue;
    ScriptApp.deleteTrigger(triggers[i]);
    removed++;
  }
  return removed;
}

function listMonthlyTriggers() {
  var handler = monthlyTriggerSpec().handler;
  var found = [];
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === handler) found.push(triggers[i].getUniqueId());
  }
  return found;
}

if (typeof module !== 'undefined') {
  module.exports = {
    monthlyTriggerSpec: monthlyTriggerSpec,
    splitStoredPlans: splitStoredPlans,
    remainingMessageCount: remainingMessageCount,
    monthlyRunState: monthlyRunState,
    ocrWaitsBefore: ocrWaitsBefore,
    OCR_WAIT_LIMIT: OCR_WAIT_LIMIT,
    OCR_WAIT_MS: OCR_WAIT_MS,
    rowsOfMailbox: rowsOfMailbox,
    runMonthlyJobLocked_: runMonthlyJobLocked_,
    buildOwnerErrorMail: buildOwnerErrorMail,
    ownerErrorRecipient: ownerErrorRecipient
  };
}
