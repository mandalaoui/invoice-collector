/**
 * Dev only. TASKS.md 9.20: which fields are missing in the month's rows, and
 * why, so the extraction rules are fixed by what repeats.
 * Step 1: made-up rows. Step 2: every OK, REVIEW and NEEDS_MANUAL row of the
 * month (Settings month, or the previous month) in every mailbox: the empty
 * fields, whether the saved text holds the value, and how its pages are
 * turned. Any person who can open the sheet and the folder can run it.
 * The log can be shared: names, numbers and mail text are masked (every
 * digit is 9, every word that is not a document word is אאא or xxx), and a
 * document is named only by its row number in the Invoices tab.
 * Reads the OCR cache only (no Gmail, no OCR). Writes no row, makes no pack,
 * sends no mail, and changes no file, settings, properties or triggers.
 */

var FIELD_GAPS_FIELDS_ = ['vendor_name', 'doc_type', 'doc_number', 'doc_date', 'total', 'vat_amount'];
var FIELD_GAPS_LABELS_ = {
  doc_type: 'keywords_doc_type',
  doc_number: 'keywords_doc_number',
  doc_date: 'keywords_date',
  total: 'keywords_total',
  vat_amount: 'keywords_vat'
};
/** Document words worth seeing in a masked line, beside the Settings keywords. */
var FIELD_GAPS_WORDS_ =
  'חשבון חשבונית חשבוניות מס קבלה זיכוי עסקה מקור העתק נאמן ממוחשב מסמך מספר אסמכתא הקצאה תאריך הפקה הדפסה ערך יום חודש תקופה עד מתאריך ' +
  'סהכ סה"כ סך הכל הכול סכום כולל כללי לתשלום ששולם שולם לחיוב חיוב חייב פטור יתרה ביניים לפני אחרי מע"מ מעמ ללא עם כולל בש"ח ש"ח שח שקלים דולר מטבע ' +
  'מחיר כמות יחידה הנחה עיגול תשלום אשראי מזומן העברה בנקאית לכבוד ח.פ ע.מ ח"פ עוסק מורשה פרטים תיאור עמוד מתוך של את ' +
  'tax invoice receipt credit note number no date issued issue due paid payment amount total subtotal grand balance vat gst sales excluding including incl excl ' +
  'net gross sum charge charges billed billing period bill to from order reference ref id account customer currency usd eur ils nis gbp page of price qty quantity unit description discount amounts';

function fieldGapsCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testFieldGaps %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

/** Every document word, folded, as a lookup. Only the keyword settings are used, never names. */
function fieldGapsWords_(settings) {
  var words = {};
  function add(value) {
    if (value == null) return;
    if (typeof value === 'object') {
      Object.keys(value).forEach(function (key) { add(value[key]); });
      return;
    }
    foldExtract_(value).split(/[\s|/_]+/).forEach(function (word) { if (word) words[word] = true; });
  }
  add(FIELD_GAPS_WORDS_);
  Object.keys(settings || {}).forEach(function (key) {
    if (/^keywords_/.test(key)) add(settings[key]);
  });
  return words;
}

/** A line with only document words, punctuation and the shape of its numbers. */
function maskedLine_(line, words) {
  return normalizeExtractText(line)
    .replace(/[A-Za-z\u00c0-\u024f\u0590-\u05ff]+(?:["'.][A-Za-z\u0590-\u05ff]+)*/g, function (word) {
      var folded = word.toLowerCase();
      if (words[folded] || (/^[ולבהמש]/.test(folded) && words[folded.slice(1)])) return word;
      return /[\u0590-\u05ff]/.test(word) ? 'אאא' : 'xxx';
    })
    // Any other script is hidden too.
    .replace(/[^\u0000-\u024f\u0590-\u05ff\u2000-\u20cf]/g, '?')
    .replace(/\d/g, '9')
    .slice(0, 110);
}

function fieldGapEmpty_(field, value) {
  if (value == null || String(value).trim() === '') return true;
  return (field === 'total') && Number(value) === 0;
}

function fieldGapHasValue_(field, line) {
  if (field === 'doc_date') return dateTokens_(line).length > 0;
  if (field === 'total' || field === 'vat_amount') return listAmounts_(line).length > 0;
  if (field === 'doc_number') return /\d{3,}/.test(stripDates_(line));
  return false;
}

/**
 * Why `field` is empty, with up to three masked lines to look at. Pure.
 * no text: nothing was read. reads now: today's rules find it, the row is
 * old. label, no value: its label is there and was not used. value, no
 * label: a date or amount is there with no known label. not in text.
 * @return {{why: string, lines: Array<string>}}
 */
function fieldGapReason_(field, text, now, settings, words) {
  if (String(text || '').replace(/\s/g, '').length < 40) return { why: 'no text', lines: [] };
  if (!fieldGapEmpty_(field, now[field])) return { why: 'reads now', lines: [] };
  var lines = extractLines_(text);
  var labels = settings[FIELD_GAPS_LABELS_[field]] || [];
  if (field === 'doc_type' || field === 'vendor_name') {
    return { why: 'not recognized', lines: lines.slice(0, 3).map(function (line) { return maskedLine_(line, words); }) };
  }
  var i;
  var shown = [];
  for (i = 0; i < lines.length && shown.length < 3; i++) {
    var hit = labels.some(function (label) { return phraseHits_(lines[i], label); });
    if (hit) shown.push(maskedLine_(lines[i] + ' ⏎ ' + (lines[i + 1] || ''), words));
  }
  if (shown.length) return { why: 'label, no value', lines: shown };
  var valued = lines.filter(function (line) { return fieldGapHasValue_(field, line); });
  // The amounts that matter are at the end of an invoice, its date at the top.
  if (field !== 'doc_date') valued = valued.slice(-3);
  if (valued.length) {
    return { why: 'value, no label', lines: valued.slice(0, 3).map(function (line) { return maskedLine_(line, words); }) };
  }
  return { why: 'not in text', lines: [] };
}

/** The part of the file's text this row was read from ("#p2-3"), or all of it. */
function fieldGapsRowText_(row, text, settings) {
  var range = sourcePages_(row.source).replace('#p', '');
  if (!range) return text;
  var docs = splitDocuments(text, settings);
  for (var i = 0; i < docs.length; i++) if (docs[i].range === range) return docs[i].text;
  return text;
}

/**
 * The empty fields of one row and the reason of each. Pure.
 * @return {Array<{field: string, why: string, lines: Array<string>}>}
 */
function rowFieldGaps(row, text, settings) {
  var words = fieldGapsWords_(settings);
  var part = fieldGapsRowText_(row, text || '', settings);
  var now = extractInvoice(part, settings, {});
  var gaps = [];
  for (var i = 0; i < FIELD_GAPS_FIELDS_.length; i++) {
    var field = FIELD_GAPS_FIELDS_[i];
    if (!fieldGapEmpty_(field, row[field])) continue;
    var reason = row.file_link ? fieldGapReason_(field, part, now, settings, words) : { why: 'no file', lines: [] };
    gaps.push({ field: field, why: reason.why, lines: reason.lines });
  }
  return gaps;
}

/** How the file's pages are turned: "pdf 90,0", "jpg turn 180", or why it was not read. */
function fieldGapsTurn_(file) {
  var bytes = file.getBlob().getBytes();
  if (isPdfHeader_(bytes)) {
    return 'pdf turns ' + pdfPageBoxes(bytes).map(function (page) { return page.rotate || '0'; }).slice(0, 10).join(',');
  }
  var data = toByteArray_(bytes);
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpg turn ' + jpegTurn(data);
  return 'other image';
}

function testFieldGaps() {
  var results = [];
  var startedMs = Date.now();
  try {
    Logger.log('testFieldGaps step 1: made-up rows');
    var config = getConfig();
    var sample = 'חנות לדוגמה\nחשבונית מס\nתאריך\nדנה כהן 0521234567\nמחיר סופי 1,234.50\nתודה שקניתם אצלנו ונתראה שוב בקרוב';
    var made = rowFieldGaps({ source: 'dev#0', file_link: 'x', vendor_name: 'x', doc_type: 'tax_invoice', doc_number: '1', vat_amount: 1 }, sample, config);
    var said = made.map(function (gap) { return gap.field + ': ' + gap.why; }).join('; ');
    fieldGapsCheck_(results, 'an empty date and total are explained', said === 'doc_date: label, no value; total: value, no label', said);
    var shown = JSON.stringify(made);
    fieldGapsCheck_(results, 'names and numbers are masked', !/דנה|כהן|[0-8]/.test(shown));

    var month = resolveCollectMonth(config.month, todayYmd_());
    Logger.log('testFieldGaps step 2: %s, every mailbox, read only', month);
    var settings = clientExtractConfig_(config, month);
    var all = readInvoiceRows();
    var counts = {};
    var examined = 0;
    var wanted = 0;
    var complete = 0;
    var included = 0;
    var noTotal = 0;
    var turned = 0;
    var unread = 0;
    for (var i = 0; i < all.length; i++) {
      var row = all[i];
      var status = String(row.status || '').trim();
      if (!/^(OK|REVIEW|NEEDS_MANUAL)$/.test(status) || !rowsForMonth([row], month).length) continue;
      wanted++;
      if (Date.now() - startedMs > 4.5 * 60 * 1000) continue;
      examined++;
      if (status === 'OK') {
        included++;
        if (fieldGapEmpty_('total', row.total)) noTotal++;
      }
      var id = driveIdFromLink(row.file_link);
      var cached = id ? readOcrCache_(id) : null;
      var gaps = rowFieldGaps(row, cached && cached.text ? inLogicalOrder_(cached.text) : '', settings);
      var turn = 'no file';
      if (id) {
        try {
          turn = fieldGapsTurn_(DriveApp.getFileById(id));
        } catch (error) {
          turn = 'pages not read';
          unread++;
        }
      }
      var isTurned = /turns? .*[1-9]/.test(turn);
      if (isTurned) turned++;
      if (!gaps.length) complete++;
      if (!gaps.length && !isTurned) continue;
      Logger.log('row %s | %s%s | %s | text %s | %s', i + 2, status, reviewManualStatus_(reviewAutoStatus_(row.auto_status)) && status === 'OK' ? ' by hand' : '',
        turn, cached && cached.text ? cached.text.length : 0, gaps.map(function (gap) { return gap.field + ': ' + gap.why; }).join('; ') || 'no empty field');
      gaps.forEach(function (gap) {
        var key = gap.field + ' | ' + gap.why;
        counts[key] = (counts[key] || 0) + 1;
        gap.lines.forEach(function (line) { Logger.log('    %s > %s', gap.field, line); });
      });
    }
    Logger.log('testFieldGaps SUMMARY %s: %s rows, %s with no empty field, %s with turned pages, %s files not read', month, examined, complete, turned, unread);
    Logger.log('testFieldGaps in the pack: %s rows, %s of them with no total (counted as 0)', included, noTotal);
    Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).forEach(function (key) {
      Logger.log('testFieldGaps COUNT %s | %s', counts[key], key);
    });
    fieldGapsCheck_(results, 'every row was examined', examined === wanted, examined + ' of ' + wanted);
  } catch (error) {
    fieldGapsCheck_(results, 'run', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) { return !r.ok; });
  Logger.log('testFieldGaps %s %s CHECKS%s', failed.length ? 'FAIL' : 'PASS', results.length,
    failed.length ? ': ' + failed.map(function (r) { return r.name; }).join('; ') : '');
}
