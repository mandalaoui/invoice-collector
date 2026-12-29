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
 * The REVIEW row for an email body that did not convert to a PDF. It has no
 * file; it names the message and the error, so a person can open the mail.
 * @param {Object} plan the email_body plan
 * @param {string} sourceKey
 * @param {*} error
 * @return {Object}
 */
function bodyPdfFailedRow(plan, sourceKey, error) {
  var text = String(error && error.message ? error.message : error || '').replace(/\s+/g, ' ').slice(0, 300);
  return {
    vendor_name: plan.vendor || '',
    doc_date: plan.date || '',
    mail_date: plan.date || '',
    status: 'REVIEW',
    notes: 'review: email body was not saved as a PDF, open the mail in Gmail (message ' + plan.messageId + '): ' + text,
    source: sourceKey,
    confidence: 0
  };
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
    fields.mail_date = plan.date || '';
    // A file split into several invoices has a title on each, so only a
    // single document can turn out to be no invoice at all.
    var notice =
      rows.length === 1 ? noticeWithoutInvoice(read.text) || notInvoiceNotice(read.text, fields, settings, plan.source) : null;
    // Duplicates count across every mailbox: an invoice that reached office@,
    // Elad and Bar goes to the accountant once, in the pack that has it first.
    // Earlier rows of this file are compared too (a split file is told apart
    // by its pages).
    applyClassification(fields, classifyInvoice(fields, settings, existing.concat(rows.slice(0, i))), notice);
    fields.auto_status = autoStatusValue(fields.status);
  }
  appendInvoiceRows(rows);
  return { folder: target, rows: rows, row: rows[0] };
}

var COLLECT_DONE_PROPERTY = 'COLLECT_DONE';
/** One Script Property value holds at most 9 KB. */
var COLLECT_DONE_CHUNK = 8000;

/**
 * Messages of `month` this person already finished under `version`:
 * w = worked (it has rows), n = nothing to save; s = started and not
 * finished (some of its files may be saved, its old rows may be gone), so it
 * stays pending even when the search or the stale list no longer brings it.
 * Another month or version starts empty, so a new EXTRACT_VERSION reads
 * every message again.
 * @return {{month: string, version: string, w: Object<string, boolean>, n: Object<string, boolean>, s: Object<string, boolean>}}
 */
function collectDoneState(saved, month, version) {
  var empty = { month: month, version: String(version == null ? '' : version), w: {}, n: {}, s: {} };
  if (!saved || saved.month !== month || String(saved.version == null ? '' : saved.version) !== empty.version) return empty;
  var lists = ['w', 'n', 's'];
  for (var l = 0; l < lists.length; l++) {
    var ids = saved[lists[l]] || [];
    for (var i = 0; i < ids.length; i++) if (ids[i]) empty[lists[l]][String(ids[i])] = true;
  }
  return empty;
}

/** The done state as property values: one header, then chunks of COLLECT_DONE_CHUNK characters. */
function encodeCollectDone(state) {
  var text = JSON.stringify({
    month: state.month,
    version: state.version,
    w: Object.keys(state.w || {}),
    n: Object.keys(state.n || {}),
    s: Object.keys(state.s || {})
  });
  var chunks = [];
  for (var i = 0; i < text.length; i += COLLECT_DONE_CHUNK) chunks.push(text.slice(i, i + COLLECT_DONE_CHUNK));
  return chunks.length ? chunks : ['{}'];
}

function decodeCollectDone(chunks) {
  try {
    return JSON.parse((chunks || []).join('')) || null;
  } catch (ignore) {
    return null;
  }
}

/**
 * A message is done when it is listed with nothing to save, or listed as
 * worked and still has rows (Reset month deletes rows, so it is read again).
 */
function messageDone(done, storedIds, id) {
  if (!done) return false;
  if (done.n[id]) return true;
  return !!(done.w[id] && storedIds && storedIds[id]);
}

/**
 * The messages this run still has to read, in order: the month's kept
 * candidates, then messages whose rows were saved by an older version, then
 * messages a stopped batch started.
 * @param {Array<{id: string, threadId?: string}>} kept
 * @param {string[]} staleIds
 * @return {Array<{id: string, threadId: string}>}
 */
function pendingCollectMessages(kept, staleIds, done, storedIds) {
  var out = [];
  var seen = {};
  var list = kept || [];
  var i;
  for (i = 0; i < list.length; i++) {
    var id = String((list[i] && list[i].id) || '');
    if (!id || seen[id]) continue;
    seen[id] = true;
    if (messageDone(done, storedIds, id)) continue;
    out.push({ id: id, threadId: String(list[i].threadId || '') });
  }
  var stale = staleIds || [];
  for (i = 0; i < stale.length; i++) {
    var sid = String(stale[i] || '');
    if (!sid || seen[sid]) continue;
    seen[sid] = true;
    if (messageDone(done, storedIds, sid)) continue;
    out.push({ id: sid, threadId: '' });
  }
  var started = Object.keys((done && done.s) || {});
  for (i = 0; i < started.length; i++) {
    if (seen[started[i]]) continue;
    seen[started[i]] = true;
    if (messageDone(done, storedIds, started[i])) continue;
    out.push({ id: started[i], threadId: '' });
  }
  return out;
}

/**
 * Threads to label processed: touched by this run, not labeled yet, at least
 * one message with rows, and every candidate message of the month in them done.
 * @param {Array<{id: string, threadId: string, labelNames?: string[]}>} kept
 * @param {Object<string, boolean>} touched thread ids this run finished a message in
 */
function threadsDoneToLabel(kept, done, storedIds, touched, processedLabel) {
  var open = {};
  var worked = {};
  var labeled = {};
  var order = [];
  var list = kept || [];
  for (var i = 0; i < list.length; i++) {
    var threadId = String(list[i].threadId || '');
    if (!threadId || !touched[threadId]) continue;
    if (!Object.prototype.hasOwnProperty.call(open, threadId)) {
      open[threadId] = false;
      order.push(threadId);
    }
    if (hasProcessedLabel_(list[i].labelNames, processedLabel)) labeled[threadId] = true;
    if (!messageDone(done, storedIds, list[i].id)) open[threadId] = true;
    if (done.w[list[i].id]) worked[threadId] = true;
  }
  var out = [];
  for (i = 0; i < order.length; i++) {
    if (!open[order[i]] && worked[order[i]] && !labeled[order[i]]) out.push(order[i]);
  }
  return out;
}

function readCollectDone_(month, version) {
  var props = PropertiesService.getUserProperties();
  var head = props.getProperty(COLLECT_DONE_PROPERTY);
  var count = Number(head) || 0;
  var chunks = [];
  for (var i = 1; i <= count; i++) chunks.push(props.getProperty(COLLECT_DONE_PROPERTY + '_' + i) || '');
  return collectDoneState(decodeCollectDone(chunks), month, version);
}

function writeCollectDone_(state) {
  var props = PropertiesService.getUserProperties();
  var before = Number(props.getProperty(COLLECT_DONE_PROPERTY)) || 0;
  var chunks = encodeCollectDone(state);
  var values = {};
  for (var i = 0; i < chunks.length; i++) values[COLLECT_DONE_PROPERTY + '_' + (i + 1)] = chunks[i];
  values[COLLECT_DONE_PROPERTY] = String(chunks.length);
  props.setProperties(values);
  for (var k = chunks.length + 1; k <= before; k++) props.deleteProperty(COLLECT_DONE_PROPERTY + '_' + k);
}

/** Reset month: this person's finished list starts over. */
function clearCollectDone_() {
  var props = PropertiesService.getUserProperties();
  var count = Number(props.getProperty(COLLECT_DONE_PROPERTY)) || 0;
  for (var i = 1; i <= count; i++) props.deleteProperty(COLLECT_DONE_PROPERTY + '_' + i);
  props.deleteProperty(COLLECT_DONE_PROPERTY);
}

/**
 * Where a batch spent its time, for RunLog: before the collection (lock,
 * settings), the light scan, the messages, the labels; and how many of the
 * pending messages it read.
 */
function formatBatchTiming(t) {
  var source = t || {};
  var secs = function (ms) {
    var n = Number(ms);
    return (isFinite(n) && n > 0 ? Math.round(n / 1000) : 0) + 's';
  };
  return (
    'timing wait ' + secs(source.waitMs) + ', scan ' + secs(source.scanMs) + ', work ' + secs(source.workMs) +
    ', label ' + secs(source.labelMs) + '; read ' + (Number(source.read) || 0) + ' of ' + (Number(source.pending) || 0) + ' pending'
  );
}

/**
 * Searches Gmail with Settings queries and the month window, light (ids,
 * dates, labels). Then reads, one message at a time and inside the time
 * budget, only the messages not finished yet: their body, files and links,
 * and saves their files and rows. A finished message is remembered, so the
 * next batch does not read it again.
 * @param {Object} config
 * @param {{messageLimit?: number, documentLimit?: number, startedAt?: number, budgetMs?: number}=} limit
 *   startedAt is when the run began (the budget counts the scan too)
 * @return {{month: string, messages: number, rows: number, files: number, remaining: number, queryLogs: string[]}}
 */
function collectClientMonth(config, limit) {
  var source = config || {};
  var options = limit || {};
  var startedAt = Number(options.startedAt) || Date.now();
  var budgetMs = options.budgetMs != null ? Number(options.budgetMs) : RUN_TIME_BUDGET_MS;
  var messageCap = Number(options.messageLimit) > 0 ? Number(options.messageLimit) : Infinity;
  var documentCap = Number(options.documentLimit) > 0 ? Number(options.documentLimit) : Infinity;
  var enteredAt = Date.now();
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
  noteRunStep_('scan');
  var searched = readClientMessages(plan.queries, zone, { processedLabel: source.processed_label, month: plan.month });
  var partitioned = partitionCollectMessages(searched.messages, {
    month: plan.month,
    processedLabel: source.processed_label,
    storedMessageIds: storedMessageIds_(existing)
  });
  var done = readCollectDone_(plan.month, EXTRACT_VERSION);
  var pending = pendingCollectMessages(
    partitioned.kept,
    staleMessageIds(rowsOfMailbox(existing, mailbox), EXTRACT_VERSION),
    done,
    storedMessageIds_(existing)
  );
  var keptLine = 'gmail kept=' + partitioned.kept.length + ' pending=' + pending.length + ' month=' + plan.month;
  searched.queryLogs.push(keptLine);
  if (typeof Logger !== 'undefined' && Logger.log) Logger.log(keptLine);
  var settings = clientExtractConfig_(source, plan.month);
  var scannedAt = Date.now();
  var read = 0;
  var processed = 0;
  var finishedCount = 0;
  var written = 0;
  var files = 0;
  var rateLimited = '';
  var folder = null;
  var touched = {};
  var unsaved = 0;
  var stop = false;
  var waitsBefore = setDriveRetryWaits_(false);
  try {
    for (var i = 0; i < pending.length && !stop; i++) {
      if (processed >= messageCap || files >= documentCap) break;
      // The first message always runs, so every run moves the month forward.
      if (read > 0 && runShouldStop(startedAt, Date.now(), budgetMs, 0, 0) === 'time') break;
      var message = null;
      var readError = null;
      noteRunStep_('read message', { message: pending[i].id, date: pending[i].dateYmd });
      try {
        message = readClientMessage_(pending[i].id, zone);
      } catch (error) {
        readError = error;
      }
      read++;
      var kind = '';
      if (!message) {
        // The search just found it, or Gmail failed for a while (quota): never
        // "nothing to save". End the batch and try again, or fail clearly.
        if (pending[i].threadId || (readError && gmailFailureIsPassing(readError))) {
          if (files > 0 || written > 0 || finishedCount > 0) break;
          throw new Error(
            'Gmail could not read message ' + pending[i].id + ': ' +
              String(readError && readError.message ? readError.message : readError || 'not found')
          );
        }
        kind = 'n'; // a stale or started message that is no longer in Gmail
      } else {
        var responses = {};
        responses[message.id] = responsesForMessage_(message);
        var plans = buildCollectWork([message], responses, noticeWithoutInvoice).plans;
        if (!plans.length) {
          kind = 'n';
        } else {
          var isStale = messageVersionStale(existing, message.id, EXTRACT_VERSION);
          var split = splitStoredPlans(plans, existing, function () {
            return isStale;
          });
          if (split.todo.length) {
            processed++;
            // Saved before any file or delete: if the batch stops inside this
            // message, the next batch still reads it.
            done.s[message.id] = true;
            writeCollectDone_(done);
            if (isStale) {
              deleteInvoiceSources_(sourcesForMessage(existing, message.id));
              var remain = [];
              for (var r = 0; r < existing.length; r++) {
                if (messageIdFromSource(existing[r] && existing[r].source) !== message.id) remain.push(existing[r]);
              }
              existing = remain;
            }
          }
          var all = true;
          for (var t = 0; t < split.todo.length; t++) {
            var item = split.todo[t];
            // Between files too: one message with several scans must not run past the budget.
            if ((files > 0 || written > 0) && runShouldStop(startedAt, Date.now(), budgetMs, 0, 0) === 'time') {
              all = false;
              stop = true;
              break;
            }
            if (!item.rowOnly && files >= documentCap) {
              all = false;
              stop = true;
              break;
            }
            var key = clientSourceKey_(item);
            if (rowAlreadyStored_(existing, key)) continue;
            if (item.rowOnly) {
              var row = item.fields || {};
              row.extract_version = EXTRACT_VERSION;
              row.mailbox = mailbox;
              appendInvoiceRows([row]);
              existing.push(row);
              written++;
              continue;
            }
            noteRunStep_('save file', { message: message.id, date: pending[i].dateYmd, file: item.originalName || item.source });
            try {
              var stored = storeClientPlan_(item, plan.month, settings, existing, folder, source, mailbox);
            } catch (error) {
              // An email body that no conversion could turn into a PDF: one
              // REVIEW row says so, the message counts as done, and the run
              // goes on. Quota, permission and time errors are not this.
              if (isBodyPdfSource_(item.source) && isBodyPdfConversionError(error)) {
                var failedRow = bodyPdfFailedRow(item, key, error);
                failedRow.extract_version = EXTRACT_VERSION;
                failedRow.mailbox = mailbox;
                appendInvoiceRows([failedRow]);
                existing.push(failedRow);
                written++;
                if (typeof Logger !== 'undefined' && Logger.log) Logger.log('REVIEW ' + failedRow.notes);
                continue;
              }
              // Drive's OCR quota: end the batch here and continue later. The
              // file is not finished, so its message runs again.
              if (!isDriveRateLimit_(error)) throw error;
              rateLimited = String(error && error.message ? error.message : error).slice(0, 200);
              all = false;
              stop = true;
              break;
            }
            files++;
            folder = stored.folder;
            var storedRows = stored.rows || [stored.row];
            for (var s = 0; s < storedRows.length; s++) existing.push(storedRows[s]);
            written += storedRows.length;
          }
          if (all) kind = 'w';
        }
      }
      if (!kind) continue;
      done[kind][pending[i].id] = true;
      delete done.s[pending[i].id];
      finishedCount++;
      if (message && message.threadId) touched[message.threadId] = true;
      // Saved as it goes: a run Apps Script stops does not lose what it finished.
      unsaved++;
      if (kind === 'w' || unsaved >= 10) {
        writeCollectDone_(done);
        unsaved = 0;
      }
    }
  } finally {
    setDriveRetryWaits_(waitsBefore);
    if (unsaved) writeCollectDone_(done);
  }
  var workedAt = Date.now();
  noteRunStep_('label threads');
  var storedIds = storedMessageIds_(existing);
  var threadIds = threadsDoneToLabel(partitioned.kept, done, storedIds, touched, source.processed_label);
  if (threadIds.length) labelClientThreads(threadIds, source.processed_label || 'invoices/processed');
  var skipped = partitioned.skipped;
  var nothing = 0;
  for (var k = 0; k < partitioned.kept.length; k++) if (done.n[partitioned.kept[k].id]) nothing++;
  if (nothing) skipped['no invoice attachment or body'] = nothing;
  var coverage = formatRunCoverage(searched.queryCounts, skipped, searched.messages.length);
  var capped = cappedQueriesNote(searched.capped);
  if (capped) coverage += '; ' + capped;
  coverage +=
    '; ' +
    formatBatchTiming({
      waitMs: enteredAt - startedAt,
      scanMs: scannedAt - enteredAt,
      workMs: workedAt - scannedAt,
      labelMs: Date.now() - workedAt,
      read: read,
      pending: pending.length
    });
  return {
    month: plan.month,
    messages: read,
    rows: written,
    files: files,
    rateLimited: rateLimited,
    queryLogs: searched.queryLogs,
    scanned: searched.messages.length,
    coverage: coverage,
    remaining: pending.length - finishedCount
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
 * Scheduled when a batch starts. Apps Script stops a run at 6 minutes with no
 * error and no `finally`; this trigger then starts the next batch anyway. A
 * batch that ends normally replaces it.
 */
var SAFETY_CONTINUE_MS = 10 * 60 * 1000;
/** Batches in a row that started and never ended before the run fails. */
var UNFINISHED_LIMIT = 3;
/** A RunLog row still `running` after this long was stopped by Apps Script. */
var KILLED_AFTER_MS = 7 * 60 * 1000;

/**
 * Progress to save when a batch starts. Keeps the last finished batch's
 * remaining, version and OCR waits for this month, and counts batches that
 * started without ending. Another month starts fresh.
 * @return {{progress: Object, error: string}}
 */
function startBatchProgress(previous, month, version) {
  var progress = { month: month, remaining: 1e9, version: String(version == null ? '' : version) }; // JSON keeps no Infinity
  if (previous && previous.month === month) {
    progress = {};
    var keys = Object.keys(previous);
    for (var i = 0; i < keys.length; i++) progress[keys[i]] = previous[keys[i]];
  }
  var unfinished = Number(progress.unfinished) || 0;
  if (unfinished >= UNFINISHED_LIMIT) {
    return {
      progress: progress,
      error:
        'Apps Script stopped ' + unfinished + ' batches in a row at its 6-minute limit for ' + month +
        '. Lower batch_size in Settings, or check the newest message left, and run the month again.'
    };
  }
  progress.unfinished = unfinished + 1;
  return { progress: progress, error: '' };
}

/**
 * RunLog rows (1-based, data rows from 2) still `running` long after they
 * started: Apps Script stopped them. `values` is the sheet's rows with header.
 */
function killedRunLogRows(values, nowMs, skipRow) {
  var out = [];
  var grid = values || [];
  for (var r = 1; r < grid.length; r++) {
    if (r + 1 === skipRow) continue;
    if (String(grid[r][7] || '') !== 'running') continue;
    var started = grid[r][0] instanceof Date ? grid[r][0].getTime() : Date.parse(grid[r][0]);
    if (isFinite(started) && nowMs - started >= KILLED_AFTER_MS) out.push(r + 1);
  }
  return out;
}

/** Marks stopped runs `killed`; returns how many of them were `mailbox`'s. */
function markKilledRunLogRows_(skipRow, mailbox) {
  var sheet = runLogSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var first = Math.max(2, last - 49);
  var values = [RUN_LOG_HEADERS].concat(sheet.getRange(first, 1, last - first + 1, RUN_LOG_HEADERS.length).getValues());
  var rows = killedRunLogRows(values, Date.now(), skipRow - first + 2);
  var mine = 0;
  for (var i = 0; i < rows.length; i++) {
    var sheetRow = rows[i] - 2 + first;
    var owner = String(values[rows[i] - 1][10] || '');
    // The breadcrumb that batch left before each step, if it is that row's.
    var step = readRunStep_(owner);
    sheet.getRange(sheetRow, 7).setValue(killedRowNote(step && Number(step.row) === sheetRow ? step : null));
    sheet.getRange(sheetRow, 8).setValue('killed');
    if (owner.toLowerCase() === String(mailbox || '').toLowerCase()) mine++;
  }
  return mine;
}

/**
 * LAST_RUN while a batch runs: the status page shows the batch is running
 * and, when the batch before it was stopped by Apps Script, says so.
 */
function runningLastRun(month, mailbox, previous, killedMine) {
  var run = { status: 'partial', month: month, mailbox: mailbox };
  if (previous && previous.month === month && Number(previous.remaining) < 1e9) run.remaining = Number(previous.remaining);
  run.note = killedMine
    ? 'the last batch was stopped by the Apps Script 6-minute limit; the next batch is running'
    : 'a batch is running';
  return run;
}

/**
 * complete: nothing is left, publish the month.
 * partial: messages are left and this run moved forward, so continue.
 * ocr_wait: the batch stopped on Drive's OCR quota; continue after OCR_WAIT_MS.
 * ocr_limit: the quota stopped OCR_WAIT_LIMIT batches in a row.
 * stuck: messages are left, the batch saved no file or row, and the count
 * did not drop since the last partial run of the same month and the same
 * EXTRACT_VERSION. After the
 * version changes, saved messages come back as stale, so the count is not
 * compared with progress saved under another version, or with none.
 * @param {{messages?: number, remaining?: number, files?: number, rows?: number, rateLimited?: string}} collected
 * @param {{month: string, remaining: number, version?: string, ocrWaits?: number}|null} previous
 * @param {string} month
 * @param {string=} version EXTRACT_VERSION of this run
 * @return {string}
 */
function monthlyRunState(collected, previous, month, version) {
  var remaining = Number(collected && collected.remaining) || 0;
  if (remaining <= 0) return 'complete';
  if (collected.rateLimited) return ocrWaitsBefore(previous, month) >= OCR_WAIT_LIMIT ? 'ocr_limit' : 'ocr_wait';
  if (!(Number(collected.messages) > 0)) return 'stuck';
  // A batch that saved files or rows moved forward, even when one long
  // message is still not finished.
  var saved = Number(collected.files) > 0 || Number(collected.rows) > 0;
  if (!saved && sameProgressVersion(previous, month, version) && remaining >= Number(previous.remaining)) return 'stuck';
  return 'partial';
}

/** `previous` was saved for `month` by a run with the same EXTRACT_VERSION. */
function sameProgressVersion(previous, month, version) {
  if (!previous || previous.month !== month) return false;
  var saved = previous.version == null ? '' : String(previous.version);
  return saved !== '' && saved === String(version == null ? '' : version);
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
  // The time budget counts the wait for the lock too.
  var startedMs = Date.now();
  // A time trigger passes an event object, not a month.
  var wanted = typeof month === 'string' && /^\d{4}-\d{2}$/.test(month) ? month : '';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) {
    // Another person's batch is running. Try again later instead of losing this run.
    if (wanted) queueMonthProgress_(wanted);
    scheduleContinueRun_();
    return { busy: true };
  }
  try {
    return runMonthlyJobLocked_(wanted, startedMs);
  } finally {
    lock.releaseLock();
  }
}

function secondsSince_(ms) {
  return Math.round((Date.now() - ms) / 1000) + 's';
}

/**
 * When `month` replaces another month whose batches were still running
 * (MONTHLY_PROGRESS is cleared when a month ends or fails), that month stops
 * here. Says so, with what was left, so it is not lost quietly.
 * @return {string} empty when nothing is replaced
 */
function switchedMonthNote(previous, month) {
  if (!previous || !previous.month || previous.month === month) return '';
  var left = Number(previous.remaining);
  var count = isFinite(left) && left < 1e9 ? left + ' messages left' : 'not finished';
  return previous.month + ' was still running (' + count + ') and stopped; run ' + previous.month + ' again to finish it';
}

/** Remembers `month` for continueMonthlyJob, keeping its progress if it is the same month. */
function queueMonthProgress_(month) {
  var previous = readMonthlyProgress_();
  if (previous && previous.month === month) return previous;
  var progress = { month: month, remaining: 1e9, version: EXTRACT_VERSION }; // JSON keeps no Infinity
  writeMonthlyProgress_(progress);
  return progress;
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
function failRunLog_(logRow, entry, error, described) {
  var details = described || describeRunError(error, null);
  entry.finishedAt = new Date();
  entry.errors = details.cell;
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
function runMonthlyJobLocked_(monthOverride, startedAt) {
  var startedMs = Number(startedAt) || Date.now();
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
    var killedMine = 0;
    try {
      killedMine = markKilledRunLogRows_(logRow, me);
    } catch (ignore) {
      // Only a label on old rows; never a reason to stop the batch.
    }
    // After the killed rows read the breadcrumbs that stopped batches left.
    beginRunSteps_(logRow, me, startedMs);
    var previous = readMonthlyProgress_();
    // The monthly trigger can start the next month while another one runs.
    var switched = switchedMonthNote(previous, month);
    if (switched) entry.coverage = switched;
    var start = startBatchProgress(previous, month, EXTRACT_VERSION);
    if (start.error) throw new Error(start.error);
    // Before any work: if Apps Script stops this run, the chain still goes on.
    writeMonthlyProgress_(start.progress);
    scheduleContinueRun_(SAFETY_CONTINUE_MS);
    writeLastRun_(runningLastRun(month, me, previous, killedMine));
    var collected = collectClientMonth(config, {
      messageLimit: normalizeBatchSize(config.batch_size, 20),
      startedAt: startedMs
    });
    entry.messages = collected.messages || 0;
    entry.coverage = (switched ? switched + '; ' : '') + (collected.coverage || '');
    var state = monthlyRunState(collected, previous, month, EXTRACT_VERSION);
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
      var progress = { month: month, remaining: collected.remaining, version: EXTRACT_VERSION };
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
      entry.coverage += '; run ' + secondsSince_(startedMs);
      updateRunLog_(logRow, entry);
      var last = { status: 'partial', month: month, mailbox: me, remaining: collected.remaining };
      if (ocrWait) last.note = 'Drive OCR quota reached, next batch in ' + OCR_WAIT_MS / 60000 + ' minutes';
      writeLastRun_(last);
      return { month: month, partial: true, messages: entry.messages, remaining: collected.remaining, ocrWait: ocrWait };
    }
    if (collected.messages > 0) {
      // Collection is done, but this run already worked: the summary, merged
      // PDF and draft get a run of their own, with the whole time limit.
      // remaining is not 0: a message that arrives meanwhile must not look like no progress.
      writeMonthlyProgress_({ month: month, remaining: 1e9, version: EXTRACT_VERSION, pack: true });
      scheduleContinueRun_(CONTINUE_DELAY_MS);
      entry.finishedAt = new Date();
      entry.status = 'partial';
      entry.rows = collected.rows || 0;
      entry.files = collected.files || 0;
      entry.coverage += '; all messages collected, the pack is made in the next run in 1 minute; run ' + secondsSince_(startedMs);
      updateRunLog_(logRow, entry);
      writeLastRun_({ status: 'partial', month: month, mailbox: me, remaining: 0, note: 'all messages collected, making the pack next' });
      return { month: month, partial: true, messages: entry.messages, remaining: 0, ocrWait: false };
    }
    var states = markMailboxCollected_(month, me, collected.scanned || 0);
    var mailboxes = packMailboxes(me, config);
    var missing = missingMailboxes(mailboxes.slice(1), states, month);
    if (missing.length) entry.coverage += '; not collected by their owners yet: ' + missing.join(', ');
    var packStarted = Date.now();
    noteRunStep_('pack');
    var result = publishMonth_(config, month, { scanned: collected.scanned || 0 }, mailboxes);
    entry.coverage += '; pack ' + secondsSince_(packStarted);
    // Only now: a pack run that Apps Script stops is tried again by the safety
    // trigger; once the pack is made, the chain ends (and the report is not sent twice).
    writeMonthlyProgress_(null);
    removeContinueTriggers_();
    noteRunStep_('run report mail');
    var reportNote = sendRunReport_(me, config, month, collected.scanned || 0, mailboxes, missing, result);
    if (reportNote) entry.coverage += '; ' + reportNote;
    delete result.packRows;
    entry.coverage += '; run ' + secondsSince_(startedMs);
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
    // Where it was, what to do, and the place in the code: RunLog, the run page and the note.
    var described = describeRunError(error, currentRunStep_());
    failRunLog_(logRow, entry || newRunLogEntry_(config, me), error, described);
    try {
      // A failed chain starts over on the next run instead of looking stuck.
      writeMonthlyProgress_(null);
      writeLastRun_({
        status: 'error',
        month: month,
        mailbox: me,
        error: described.message.slice(0, 300),
        step: described.where,
        fix: described.fix
      });
    } catch (ignore) {}
    try {
      // The safety trigger of this batch must not start the failed month again.
      removeContinueTriggers_();
    } catch (ignore) {}
    // The failure note goes to the person whose run failed.
    sendOwnerError_(error, month, me || config.owner_email, described);
    throw error;
  } finally {
    // Ended or failed: the breadcrumb is only for a batch Apps Script stops.
    endRunSteps_();
  }
}

function publishMonth_(config, month, collected, mailboxes) {
  var me = mailboxes && mailboxes.length ? mailboxes[0] : '';
  noteRunStep_('pack: mail dates');
  fillMailDates_(me);
  noteRunStep_('pack: sort again');
  reclassifyPack_(config, month, mailboxes || []);
  var invoices = rowsForPack(rowsForMonth(readInvoiceRows(), month), mailboxes || []);
  if (!invoices.length) throw noInvoicesError_(month, collected);
  var answers = rowsForMonth(readAnswerKeyRows(), month);
  if (answers.length) writeAccuracyReport(invoices, answers);
  noteRunStep_('pack: summary');
  var summary = writeMonthlySummary(invoices, month);
  noteRunStep_('pack: merged pdf');
  var pdf = createMergedInvoicePdf(invoices, month, { name: mergedPdfNameFor(month, me) });
  var folder = ensureMonthFolder(config.invoices_folder_id, month);
  var sheetUrl = openCollectorSpreadsheet_().getUrl();
  noteRunStep_('pack: draft');
  var saved = draftMonthlyPack(summary, month, {
    folderUrl: folder.getUrl(),
    sheetUrl: sheetUrl,
    pdfUrl: pdf.url || '',
    pdfFileId: pdf.fileId || '',
    reviewUrl: reviewPageUrl_(month)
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

/** Stored rows of `me` with no mail_date, newest first: message id -> its sources. Pure. */
function rowsWithoutMailDate(rows, me) {
  var owner = String(me || '').trim().toLowerCase();
  var byMessage = {};
  var order = [];
  for (var i = (rows || []).length - 1; i >= 0; i--) {
    var row = rows[i];
    if (!owner || String(row.mailbox || '').trim().toLowerCase() !== owner || row.mail_date) continue;
    var id = messageIdFromSource(row.source);
    if (!id) continue;
    if (!byMessage[id]) {
      byMessage[id] = [];
      order.push(id);
    }
    byMessage[id].push(String(row.source));
  }
  return order.map(function (id) {
    return { id: id, sources: byMessage[id] };
  });
}

var MAIL_DATES_BUDGET_MS = 60 * 1000;

/**
 * Rows saved before mail_date existed get the date their mail arrived, once.
 * Only the runner's own mail is open to them. A mail that is gone, or was not
 * reached in time, leaves its row on the document's date as before.
 * @return {number} rows filled
 */
function fillMailDates_(me) {
  var list = rowsWithoutMailDate(readInvoiceRows(), me);
  var zone = Session.getScriptTimeZone();
  var until = Date.now() + MAIL_DATES_BUDGET_MS;
  var fills = [];
  var missed = 0;
  for (var i = 0; i < list.length; i++) {
    if (Date.now() > until) {
      missed += list.length - i;
      break;
    }
    try {
      var date = Utilities.formatDate(GmailApp.getMessageById(list[i].id).getDate(), zone, 'yyyy-MM-dd');
      list[i].sources.forEach(function (source) {
        fills.push({ source: source, fields: { mail_date: date } });
      });
    } catch (ignore) {
      missed++;
    }
  }
  writeFilledFields(fills);
  if (list.length) Logger.log('Mail dates: %s rows filled, %s mails not read', fills.length, missed);
  return fills.length;
}

/**
 * Fills the pack's empty fields from the saved text, then sorts its rows
 * again when the status rules changed (CLASSIFY_VERSION),
 * from the OCR cache: no Gmail, no new OCR. A status a person changed stays.
 * @return {{changed: number, manual: number, skipped: number}}
 */
function reclassifyPack_(config, month, mailboxes) {
  var all = readInvoiceRows();
  var inPack = {};
  var pack = rowsForPack(rowsForMonth(all, month), mailboxes || []);
  for (var i = 0; i < pack.length; i++) inPack[String(pack[i].source || '')] = true;
  var settings = clientExtractConfig_(config, month);
  var texts = {};
  function textOf(row) {
    var id = driveIdFromLink(row.file_link);
    if (!Object.prototype.hasOwnProperty.call(texts, id)) {
      var cached = readOcrCache_(id);
      texts[id] = cached && cached.text ? inLogicalOrder_(cached.text) : null;
    }
    return texts[id];
  }
  function wanted(row) {
    return !!inPack[String(row.source || '')];
  }
  // First the empty fields today's rules can read, so the sort sees them.
  var filled = writeFilledFields(fillEmptyFields(all, settings, textOf, wanted));
  if (filled) all = readInvoiceRows();
  Logger.log('Filled %s empty cells from the saved text', filled);
  var result = reclassifyRows(all, settings, textOf, wanted);
  var changed = result.changes.filter(function (c) {
    return c.status !== c.before;
  }).length;
  var manual = result.changes.filter(function (c) {
    return c.manual;
  }).length;
  if (result.changes.length) writeInvoiceClassification(result.changes);
  Logger.log(
    'Sorted again under rules version %s: %s rows, %s changed status, %s kept a status set by hand, %s had no cached text',
    CLASSIFY_VERSION, result.changes.length, changed, manual, result.skipped
  );
  return { changed: changed, manual: manual, skipped: result.skipped };
}

function buildOwnerErrorMail(error, month, described) {
  var message = error && error.message ? String(error.message) : String(error || 'unknown error');
  var body = 'The monthly run failed.\n\n' + message.slice(0, 500) + '\n';
  if (described) {
    body += '\nWhere: ' + described.where + '\nWhat to do: ' + described.fix + '\n';
    if (described.stack) body += '\nFor Omer: ' + described.stack + '\n';
  }
  return { subject: 'Invoice Collector failed' + (month ? ' ' + month : ''), body: body };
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
      folderUrl: result.folderUrl,
      reviewUrl: reviewPageUrl_(month)
    });
    GmailApp.sendEmail(me, mail.subject, mail.body, { htmlBody: mail.htmlBody });
    return '';
  } catch (error) {
    return 'run report not sent: ' + String(error && error.message ? error.message : error).slice(0, 200);
  }
}

/** Sends the failure note to one address. No copy, no attachment. */
function sendOwnerError_(error, month, ownerEmail, described) {
  var to = ownerErrorRecipient(ownerEmail);
  if (!to) return { sent: false, to: '' };
  var mail = buildOwnerErrorMail(error, month, described);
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
    rowsWithoutMailDate: rowsWithoutMailDate,
    monthlyTriggerSpec: monthlyTriggerSpec,
    splitStoredPlans: splitStoredPlans,
    remainingMessageCount: remainingMessageCount,
    monthlyRunState: monthlyRunState,
    sameProgressVersion: sameProgressVersion,
    startBatchProgress: startBatchProgress,
    killedRunLogRows: killedRunLogRows,
    markKilledRunLogRows_: markKilledRunLogRows_,
    runningLastRun: runningLastRun,
    switchedMonthNote: switchedMonthNote,
    UNFINISHED_LIMIT: UNFINISHED_LIMIT,
    SAFETY_CONTINUE_MS: SAFETY_CONTINUE_MS,
    collectDoneState: collectDoneState,
    encodeCollectDone: encodeCollectDone,
    decodeCollectDone: decodeCollectDone,
    messageDone: messageDone,
    pendingCollectMessages: pendingCollectMessages,
    threadsDoneToLabel: threadsDoneToLabel,
    collectClientMonth: collectClientMonth,
    bodyPdfFailedRow: bodyPdfFailedRow,
    formatBatchTiming: formatBatchTiming,
    ocrWaitsBefore: ocrWaitsBefore,
    OCR_WAIT_LIMIT: OCR_WAIT_LIMIT,
    OCR_WAIT_MS: OCR_WAIT_MS,
    rowsOfMailbox: rowsOfMailbox,
    runMonthlyJobLocked_: runMonthlyJobLocked_,
    buildOwnerErrorMail: buildOwnerErrorMail,
    ownerErrorRecipient: ownerErrorRecipient
  };
}
