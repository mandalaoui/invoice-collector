/**
 * RunLog rows.
 * One row per run. The processed label is the only progress state.
 * A run takes the first batch of unlabeled messages. It does not resume
 * from a message id or a list index.
 */

var COLLECT_CURSOR_PROPERTY = 'COLLECT_CURSOR';
/** Counted from the start of the run, scan included; Apps Script stops a run at 6 minutes. */
var RUN_TIME_BUDGET_MS = 4 * 60 * 1000;

function normalizeBatchSize(value, fallback) {
  var number = Number(value);
  if (!isFinite(number) || number < 1) return fallback;
  return Math.floor(number);
}

/**
 * First unlabeled messages, in list order, up to batchSize.
 * `done` means there is nothing to process. `finishes` means this batch
 * includes every unlabeled message, including a short tail.
 * A message id is not an input. Sharing a threadId does not skip a message.
 * @param {Array<{id?: string, processed?: boolean}>} items
 * @param {number} batchSize
 * @return {{batch: Array<{index: number, item: Object}>, nextCursor: string, done: boolean, finishes: boolean}}
 */
function planBatch(items, batchSize) {
  var rows = items || [];
  var size = normalizeBatchSize(batchSize, rows.length || 1);
  var batch = [];
  var i;
  for (i = 0; i < rows.length && batch.length < size; i++) {
    if (rows[i].processed) continue;
    batch.push({ index: i, item: rows[i] });
  }
  var taken = {};
  for (i = 0; i < batch.length; i++) taken[batch[i].item.id] = true;
  var more = false;
  for (i = 0; i < rows.length; i++) {
    if (rows[i].processed || taken[rows[i].id]) continue;
    more = true;
    break;
  }
  return {
    batch: batch,
    nextCursor: '',
    done: batch.length === 0,
    finishes: !more
  };
}

/**
 * Why each fixture is in this run or not. Labels decide. No cursor.
 * @param {Array<{id?: string, threadId?: string, subject?: string, processed?: boolean}>} items
 * @param {number} batchSize
 * @return {{rows: Array<Object>, batch: Array<Object>, idle: boolean, finishes: boolean, selectedIds: string[]}}
 */
function describeFixtureBatch(items, batchSize) {
  var plan = planBatch(items, batchSize);
  var selected = {};
  var i;
  for (i = 0; i < plan.batch.length; i++) selected[String(plan.batch[i].item.id)] = true;
  var rows = [];
  var list = items || [];
  for (i = 0; i < list.length; i++) {
    var item = list[i] || {};
    var hasLabel = !!item.processed;
    var id = item.id == null ? '' : String(item.id);
    var decision = 'skipped';
    var reason;
    if (hasLabel) reason = 'has processed label';
    else if (selected[id]) {
      decision = 'selected';
      reason = 'unlabeled, within first batch_size';
    } else reason = 'unlabeled, after the first batch_size';
    rows.push({
      subject: item.subject == null ? '' : String(item.subject),
      threadId: item.threadId == null ? '' : String(item.threadId),
      messageId: id,
      hasLabel: hasLabel,
      decision: decision,
      reason: reason
    });
  }
  var selectedIds = [];
  for (i = 0; i < plan.batch.length; i++) selectedIds.push(String(plan.batch[i].item.id));
  return {
    rows: rows,
    batch: plan.batch,
    idle: plan.done,
    finishes: plan.finishes,
    selectedIds: selectedIds
  };
}

/**
 * One run with no time limit: the first unlabeled batch, or nothing.
 * A short tail is processed. `finishes` does not mean the run is idle.
 * @return {{processed: number, status: string, idle: boolean, finishes: boolean, rows: Array<Object>, batch: Array<Object>}}
 */
function fixtureRunSelection(items, batchSize) {
  var described = describeFixtureBatch(items, batchSize);
  if (described.idle) {
    return {
      processed: 0,
      status: 'ok',
      idle: true,
      finishes: true,
      rows: described.rows,
      batch: []
    };
  }
  return {
    processed: described.batch.length,
    status: described.finishes ? 'ok' : 'partial',
    idle: false,
    finishes: described.finishes,
    rows: described.rows,
    batch: described.batch
  };
}

/**
 * Stop before the next message when the batch is full or the time budget is spent.
 * @return {string} 'time', 'batch', or ''
 */
function runShouldStop(startedMs, nowMs, budgetMs, processedCount, batchSize) {
  if (budgetMs != null && nowMs - startedMs >= budgetMs) return 'time';
  if (batchSize && processedCount >= batchSize) return 'batch';
  return '';
}

/** A bare number is the old list index. It is not a message id. */
function messageIdCursor_(value) {
  var text = value == null ? '' : String(value).trim();
  if (!text || /^\d+$/.test(text)) return '';
  return text;
}

/**
 * Last message id on an unfinished run. Index cursors are ignored.
 * @param {Object|null} entry last RunLog row
 * @return {string}
 */
function resumeCursor(entry) {
  if (!entry) return '';
  var status = String(entry.status || '');
  if (status === 'partial' || status === 'running' || status === 'error') {
    return messageIdCursor_(entry.cursor);
  }
  return '';
}

/**
 * @param {Object} entry
 * @return {Array<*>} cells in RUN_LOG_HEADERS order
 */
function buildRunLogRow(entry) {
  var source = entry || {};
  return [
    source.startedAt == null ? '' : source.startedAt,
    source.finishedAt == null ? '' : source.finishedAt,
    source.mode == null ? '' : source.mode,
    source.messages || 0,
    source.files || 0,
    source.rows || 0,
    source.errors == null ? '' : source.errors,
    source.status == null ? '' : source.status,
    source.cursor == null ? '' : source.cursor,
    source.coverage == null ? '' : source.coverage,
    source.mailbox == null ? '' : source.mailbox
  ];
}

function ensureHeaderRow_(sheet, headers) {
  if (!sheet || sheet.getLastRow() === 0) {
    sheet.appendRow(headers.slice());
    return;
  }
  var current = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  var same = true;
  for (var i = 0; i < headers.length; i++) {
    if (String(current[i] || '') !== headers[i]) same = false;
  }
  if (!same) sheet.getRange(1, 1, 1, headers.length).setValues([headers.slice()]);
}

function runLogSheet_() {
  var sheet = openCollectorSpreadsheet_().getSheetByName('RunLog');
  if (!sheet) throw new Error('RunLog tab is missing. Run setupCollectorSheet().');
  ensureHeaderRow_(sheet, RUN_LOG_HEADERS);
  return sheet;
}

function beginRunLog_(entry) {
  var sheet = runLogSheet_();
  sheet.appendRow(buildRunLogRow(entry));
  return sheet.getLastRow();
}

function updateRunLog_(rowNumber, entry) {
  var sheet = runLogSheet_();
  var row = buildRunLogRow(entry);
  sheet.getRange(rowNumber, 1, 1, row.length).setValues([row]);
  return rowNumber;
}

function readLastRunLogEntry_() {
  var sheet = runLogSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return null;
  var values = sheet.getRange(last, 1, 1, RUN_LOG_HEADERS.length).getValues()[0];
  var entry = {};
  for (var i = 0; i < RUN_LOG_HEADERS.length; i++) entry[RUN_LOG_HEADERS[i]] = values[i];
  return entry;
}

function loadCollectCursor_() {
  var raw = PropertiesService.getScriptProperties().getProperty(COLLECT_CURSOR_PROPERTY);
  if (raw != null && raw !== '') return messageIdCursor_(raw);
  return resumeCursor(readLastRunLogEntry_());
}

function saveCollectCursor_(cursor) {
  var value = cursor == null || cursor === '' ? '' : String(cursor);
  var props = PropertiesService.getScriptProperties();
  if (!value) props.deleteProperty(COLLECT_CURSOR_PROPERTY);
  else props.setProperty(COLLECT_CURSOR_PROPERTY, value);
  return value;
}

function clearCollectCursor_() {
  PropertiesService.getScriptProperties().deleteProperty(COLLECT_CURSOR_PROPERTY);
}

function invoiceSourceId(source) {
  var text = String(source || '').trim();
  if (!text) return '';
  return text.split(/\s+/)[0];
}

function messageIdFromSource(source) {
  var id = invoiceSourceId(source);
  var at = id.indexOf('#');
  return at < 0 ? id : id.slice(0, at);
}

function messageVersionStale(rows, messageId, version) {
  var wanted = String(version == null ? '' : version);
  var list = rows || [];
  var i;
  for (i = 0; i < list.length; i++) {
    if (messageIdFromSource(list[i] && list[i].source) !== messageId) continue;
    var current = list[i].extract_version == null ? '' : String(list[i].extract_version).trim();
    if (current !== wanted) return true;
  }
  return false;
}

function staleMessageIds(rows, version) {
  var seen = {};
  var out = [];
  var list = rows || [];
  var i;
  for (i = 0; i < list.length; i++) {
    var id = messageIdFromSource(list[i] && list[i].source);
    if (!id || seen[id]) continue;
    if (!messageVersionStale(list, id, version)) continue;
    seen[id] = true;
    out.push(id);
  }
  return out;
}

function sourcesForMessage(rows, messageId) {
  var out = [];
  var list = rows || [];
  for (var i = 0; i < list.length; i++) {
    if (messageIdFromSource(list[i] && list[i].source) !== messageId) continue;
    var id = invoiceSourceId(list[i].source);
    if (id) out.push(id);
  }
  return out;
}

function invoiceDocKey(row) {
  var vendor = row && row.vendor_id != null ? String(row.vendor_id).trim() : '';
  var number = row && row.doc_number != null ? String(row.doc_number).trim() : '';
  if (!vendor || !number) return '';
  return vendor + '|' + number;
}

/**
 * Skip a source already stored. A new source with the same vendor id and
 * document number is kept once and marked DUPLICATE.
 * @return {Array<Object>}
 */
function planInvoiceRows(existing, incoming, version) {
  var replace = {};
  var batch = incoming || [];
  if (version != null && version !== '') {
    var ids = {};
    var n;
    for (n = 0; n < batch.length; n++) {
      var mid = messageIdFromSource(batch[n] && batch[n].source);
      if (mid) ids[mid] = true;
    }
    var keys = Object.keys(ids);
    for (n = 0; n < keys.length; n++) {
      if (messageVersionStale(existing, keys[n], version)) replace[keys[n]] = true;
    }
  }
  var seenSource = {};
  var seenDoc = {};
  var rows = existing || [];
  var i;
  for (i = 0; i < rows.length; i++) {
    var existingId = messageIdFromSource(rows[i] && rows[i].source);
    if (replace[existingId]) continue;
    var sourceId = invoiceSourceId(rows[i] && rows[i].source);
    if (sourceId) seenSource[sourceId] = true;
    var docKey = invoiceDocKey(rows[i]);
    // A DUPLICATE or NOT_INVOICE row is not an original: when the first
    // mailbox runs again, its row must not turn into a duplicate as well.
    var status = String((rows[i] && rows[i].status) || '').trim().toUpperCase();
    if (docKey && status !== 'DUPLICATE' && status !== 'NOT_INVOICE') seenDoc[docKey] = true;
  }
  var writes = [];
  for (i = 0; i < batch.length; i++) {
    var row = batch[i] || {};
    var id = invoiceSourceId(row.source);
    if (id && seenSource[id]) continue;
    var key = invoiceDocKey(row);
    var copy = {};
    var fields = Object.keys(row);
    for (var k = 0; k < fields.length; k++) copy[fields[k]] = row[fields[k]];
    if (version != null && version !== '') copy.extract_version = version;
    if (key && seenDoc[key]) {
      copy.status = 'DUPLICATE';
      // The system set it, so auto_status says so: it is not a status set by hand.
      if (copy.auto_status) copy.auto_status = String(copy.auto_status).split(':')[0] + ':DUPLICATE';
    }
    writes.push(copy);
    if (id) seenSource[id] = true;
    if (key) seenDoc[key] = true;
  }
  return writes;
}

var SHEET_DATE_FORMAT = 'yyyy-mm-dd';

/**
 * One calendar date for DD/MM/YYYY (also with . or -, and a 2-digit year)
 * and YYYY-MM-DD. Blank stays blank.
 * @return {Date|string}
 */
function sheetDateValue(value) {
  if (value == null || value === '') return '';
  var year;
  var month;
  var day;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    if (isNaN(value.getTime())) return '';
    year = value.getFullYear();
    month = value.getMonth() + 1;
    day = value.getDate();
  } else {
    var text = String(value).trim();
    var iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    var dmy = text.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4}|\d{2})(?!\d)/);
    if (iso) {
      year = Number(iso[1]);
      month = Number(iso[2]);
      day = Number(iso[3]);
    } else if (dmy) {
      // 03-11-26 is how many invoices print it; a short year is 20xx.
      year = Number(dmy[3]) + (dmy[3].length === 2 ? 2000 : 0);
      month = Number(dmy[2]);
      day = Number(dmy[1]);
    } else {
      return '';
    }
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return new Date(year, month - 1, day);
}

function invoiceNumberFormat(key) {
  if (key === 'doc_date' || key === 'mail_date') return SHEET_DATE_FORMAT;
  if (
    key === 'vendor_id' ||
    key === 'doc_number' ||
    key === 'allocation_number' ||
    key === 'source' ||
    key === 'extract_version' ||
    key === 'pdf_pages'
  ) {
    return '@';
  }
  return 'General';
}

/**
 * Text that Sheets would take as a formula (=== מסמך ממוחשב ===, +972…)
 * gets a leading apostrophe, so the cell keeps the text and not #ERROR!.
 * Sheets does not return the apostrophe when the cell is read.
 */
function sheetTextCell(value) {
  if (typeof value !== 'string') return value;
  return /^[=+]|^-\d/.test(value) ? "'" + value : value;
}

function buildInvoiceRow(entry) {
  var source = entry || {};
  return INVOICE_HEADERS.map(function (key) {
    var value = source[key];
    if (value == null || value === '') return '';
    if (key === 'doc_date' || key === 'mail_date') return sheetDateValue(value);
    return sheetTextCell(value);
  });
}

function invoiceSheet_() {
  var sheet = openCollectorSpreadsheet_().getSheetByName('Invoices');
  if (!sheet) throw new Error('Invoices tab is missing. Run setupCollectorSheet().');
  ensureHeaderRow_(sheet, INVOICE_HEADERS);
  return sheet;
}

function mergeInvoiceNote_(existing, note) {
  var sentence = String(note || '').trim();
  var text = String(existing || '')
    .replace(/File .+ has \d+ pages; pages to keep:.*$/gm, '')
    .trim();
  if (!sentence) return text;
  if (text.indexOf(sentence) >= 0) return text;
  return text ? text + '\n' + sentence : sentence;
}

/**
 * Writes multipage notices into the notes column, matched by file id.
 * @param {Array<{id: string, note: string}>} updates
 * @return {number}
 */
function writeInvoiceNotes(updates) {
  var list = updates || [];
  var byId = {};
  var i;
  for (i = 0; i < list.length; i++) {
    if (list[i] && list[i].id && list[i].note) byId[String(list[i].id)] = list[i].note;
  }
  var ids = Object.keys(byId);
  if (!ids.length) return 0;
  var sheet = invoiceSheet_();
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return 0;
  var linkCol = -1;
  var notesCol = -1;
  for (i = 0; i < values[0].length; i++) {
    if (String(values[0][i]) === 'file_link') linkCol = i;
    if (String(values[0][i]) === 'notes') notesCol = i;
  }
  if (linkCol < 0 || notesCol < 0) return 0;
  var written = 0;
  for (var r = 1; r < values.length; r++) {
    var id = driveIdFromLink(values[r][linkCol]);
    if (!id || !byId[id]) continue;
    var next = mergeInvoiceNote_(values[r][notesCol], byId[id]);
    if (String(values[r][notesCol] || '') === next) continue;
    sheet.getRange(r + 1, notesCol + 1).setValue(next);
    written++;
  }
  return written;
}

/**
 * Writes status, notes and auto_status of the rows a new sort changed,
 * found by their source. One read, one write per column.
 * @param {Array<{source: string, status: string, notes: string, auto_status: string}>} changes
 * @return {number} rows written
 */
function writeInvoiceClassification(changes) {
  var bySource = {};
  var list = changes || [];
  var i;
  for (i = 0; i < list.length; i++) if (list[i] && list[i].source) bySource[String(list[i].source)] = list[i];
  if (!Object.keys(bySource).length) return 0;
  var sheet = invoiceSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var col = {};
  for (i = 0; i < INVOICE_HEADERS.length; i++) col[INVOICE_HEADERS[i]] = i;
  var values = sheet.getRange(2, 1, last - 1, INVOICE_HEADERS.length).getValues();
  var written = 0;
  for (var r = 0; r < values.length; r++) {
    var change = bySource[String(values[r][col.source] || '')];
    if (!change) continue;
    values[r][col.status] = change.status;
    values[r][col.notes] = change.notes;
    values[r][col.auto_status] = change.auto_status;
    written++;
  }
  if (!written) return 0;
  ['status', 'notes', 'auto_status'].forEach(function (name) {
    sheet.getRange(2, col[name] + 1, values.length, 1).setValues(
      values.map(function (row) {
        return [row[col[name]]];
      })
    );
  });
  return written;
}

/**
 * Writes fields found for empty cells (fillEmptyFields), one row at a time by
 * source. A cell that is no longer empty is left alone, unless `replace`: a
 * person typed the value on the review page.
 * @param {Array<{source: string, fields: Object}>} fills
 * @param {boolean=} replace
 * @return {number} cells written
 */
function writeFilledFields(fills, replace) {
  var bySource = {};
  var list = fills || [];
  var i;
  for (i = 0; i < list.length; i++) if (list[i] && list[i].source) bySource[String(list[i].source)] = list[i].fields;
  if (!Object.keys(bySource).length) return 0;
  var sheet = invoiceSheet_();
  var values = sheet.getDataRange().getValues();
  var sourceCol = INVOICE_HEADERS.indexOf('source');
  var written = 0;
  for (var r = 1; r < values.length; r++) {
    var fields = bySource[String(values[r][sourceCol] || '')];
    if (!fields) continue;
    var cells = buildInvoiceRow(fields);
    for (var c = 0; c < INVOICE_HEADERS.length; c++) {
      if (cells[c] === '' || (!replace && values[r][c] !== '' && values[r][c] != null)) continue;
      sheet.getRange(r + 1, c + 1).setNumberFormat(invoiceNumberFormat(INVOICE_HEADERS[c])).setValue(cells[c]);
      written++;
    }
  }
  return written;
}

function readInvoiceRows() {
  var sheet = invoiceSheet_();
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = {};
    var blank = true;
    for (var c = 0; c < INVOICE_HEADERS.length; c++) {
      row[INVOICE_HEADERS[c]] = values[r][c];
      if (values[r][c] !== '' && values[r][c] != null) blank = false;
    }
    if (!blank) rows.push(row);
  }
  return rows;
}

/**
 * Appends rows that are not already on the sheet. A second call adds nothing.
 * @return {{added: number, skipped: number}}
 */
function deleteInvoiceSources_(sourceIds) {
  var wanted = {};
  var list = sourceIds || [];
  var i;
  for (i = 0; i < list.length; i++) wanted[String(list[i] || '')] = true;
  var sheet = invoiceSheet_();
  if (sheet.getLastRow() < 2) return 0;
  var values = sheet.getDataRange().getValues();
  var sourceCol = -1;
  for (i = 0; i < values[0].length; i++) {
    if (String(values[0][i]) === 'source') sourceCol = i;
  }
  if (sourceCol < 0) return 0;
  var removed = 0;
  for (var r = values.length - 1; r >= 1; r--) {
    if (!wanted[invoiceSourceId(values[r][sourceCol])]) continue;
    sheet.deleteRow(r + 1);
    removed++;
  }
  return removed;
}

function appendInvoiceRows(rows) {
  var incoming = rows || [];
  var existing = readInvoiceRows();
  var version = typeof EXTRACT_VERSION === 'undefined' ? '' : EXTRACT_VERSION;
  if (version) {
    var drop = [];
    var seen = {};
    var i;
    for (i = 0; i < incoming.length; i++) {
      var mid = messageIdFromSource(incoming[i] && incoming[i].source);
      if (!mid || seen[mid] || !messageVersionStale(existing, mid, version)) continue;
      seen[mid] = true;
      drop = drop.concat(sourcesForMessage(existing, mid));
    }
    if (drop.length) {
      deleteInvoiceSources_(drop);
      existing = readInvoiceRows();
    }
  }
  var writes = planInvoiceRows(existing, incoming, version || undefined);
  if (!writes.length) return { added: 0, skipped: incoming.length };
  var sheet = invoiceSheet_();
  var grid = writes.map(buildInvoiceRow);
  var formats = grid.map(function () {
    return INVOICE_HEADERS.map(invoiceNumberFormat);
  });
  var range = sheet.getRange(sheet.getLastRow() + 1, 1, grid.length, INVOICE_HEADERS.length);
  range.setNumberFormats(formats);
  range.setValues(grid);
  return { added: writes.length, skipped: incoming.length - writes.length };
}

if (typeof module !== 'undefined') {
  module.exports = {
    writeInvoiceClassification: writeInvoiceClassification,
    writeFilledFields: writeFilledFields,
    COLLECT_CURSOR_PROPERTY: COLLECT_CURSOR_PROPERTY,
    RUN_TIME_BUDGET_MS: RUN_TIME_BUDGET_MS,
    normalizeBatchSize: normalizeBatchSize,
    planBatch: planBatch,
    describeFixtureBatch: describeFixtureBatch,
    fixtureRunSelection: fixtureRunSelection,
    runShouldStop: runShouldStop,
    resumeCursor: resumeCursor,
    buildRunLogRow: buildRunLogRow,
    invoiceSourceId: invoiceSourceId,
    messageIdFromSource: messageIdFromSource,
    messageVersionStale: messageVersionStale,
    staleMessageIds: staleMessageIds,
    sourcesForMessage: sourcesForMessage,
    planInvoiceRows: planInvoiceRows,
    buildInvoiceRow: buildInvoiceRow,
    sheetTextCell: sheetTextCell,
    mergeInvoiceNote_: mergeInvoiceNote_,
    sheetDateValue: sheetDateValue,
    invoiceNumberFormat: invoiceNumberFormat,
    SHEET_DATE_FORMAT: SHEET_DATE_FORMAT
  };
}
