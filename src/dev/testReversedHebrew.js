/**
 * Dev only. Checks TASKS.md 9.2 (reversed and shifted Hebrew) in one run.
 * Step 1 fixes built-in fictional lines. Step 2 takes the month's files
 * from OcrCache as Drive returned them, and logs for each file that was
 * reversed how many lines were turned around and the stored vs the new
 * vendor name and vendor id. It changes no rows, files, settings or cache.
 * Run the month again to apply it.
 */

function reversedCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testReversedHebrew %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testReversedHebrew() {
  var results = [];
  var detail = '';
  try {
    var cfg = getConfig();
    Logger.log('testReversedHebrew step 1: fictional samples');
    var fixed = logicalHebrewText(
      ['תיירגנ המד מ"עב', 'קסוע השרומ570001099', 'תינובשח סמ רפסמ 5112026', 'םכרפסמ: 0144', 'כ"הס םולשתל: 00.081,1'].join('\n')
    ).split('\n');
    reversedCheck_(results, 'vendor line', fixed[0] === 'נגריית דמה בע"מ', fixed[0]);
    reversedCheck_(results, 'glued id line', fixed[1] === 'עוסק מורשה 990100075', fixed[1]);
    reversedCheck_(results, 'title line', fixed[2].indexOf('חשבונית מס מספר') === 0, fixed[2]);
    reversedCheck_(results, 'label keeps its colon', fixed[3] === 'מספרכם: 4410', fixed[3]);
    reversedCheck_(results, 'total line', fixed[4] === 'סה"כ לתשלום: 1,180.00', fixed[4]);
    var shifted = logicalHebrewText(
      'ʤʰʥʮʩʣ ʩʥʹʩʸ ʺʥʹʸ\nʤʩʩʰʡʤ ʬʲ ʧʥʷʩʴʥ ʩʥʹʩʸ ʳʢʠ\nʭʩʸʡʣʤ ʭʫʩʬʠ ʭʩʧʬʥʹ'
    ).split('\n');
    reversedCheck_(results, 'shifted Hebrew', shifted[0] === 'דימונה רישוי רשות', shifted[0]);
    var normal = 'חשבונית מס 55\nספק דמה בעמ\nסה"כ לתשלום: 118.00';
    reversedCheck_(results, 'normal text unchanged', logicalHebrewText(normal) === normal);

    Logger.log('testReversedHebrew step 2: month files as cached (read only)');
    var month = resolveCollectMonth(cfg.month, todayYmd_());
    var rows = rowsForMonth(readInvoiceRows(), month);
    var seen = {};
    var cached = 0;
    var turned = 0;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var id = driveIdFromLink(row.file_link);
      if (!id || seen[id]) continue;
      seen[id] = true;
      var hit = readOcrCache_(id);
      if (!hit || !hit.text) continue;
      cached++;
      var raw = String(hit.text).replace(/[\u200e\u200f\u202a-\u202e]/g, '');
      var now = logicalHebrewText(raw);
      if (now === raw) continue;
      turned++;
      var rawLines = raw.split('\n');
      var nowLines = now.split('\n');
      var flipped = 0;
      for (var n = 0; n < rawLines.length; n++) if (rawLines[n] !== nowLines[n]) flipped++;
      var fields = extractInvoice(now, cfg, {});
      Logger.log(
        'testReversedHebrew TURNED %s/%s lines | %s | vendor "%s" -> "%s" | id %s -> %s | total %s -> %s',
        flipped,
        rawLines.length,
        row.mailbox || '',
        String(row.vendor_name || '').slice(0, 30),
        String(fields.vendor_name || '').slice(0, 30),
        row.vendor_id || '-',
        fields.vendor_id || '-',
        row.total === '' || row.total == null ? '-' : row.total,
        fields.total == null ? '-' : fields.total
      );
      var had = Number(row.total);
      if (row.total !== '' && row.total != null && isFinite(had) && (fields.total == null || Math.abs(fields.total - had) > 1)) {
        // The total got lost when the text was turned: show the money lines, raw and turned, to fix the rule.
        var money = /₪|\d[\d,]*\.\d\d|מע"מ|מ"עמ|סה"כ|כ"הס/;
        for (n = 0; n < rawLines.length; n++) {
          if (!money.test(rawLines[n])) continue;
          Logger.log('testReversedHebrew   raw  %s | %s', n, rawLines[n].slice(0, 160));
          Logger.log('testReversedHebrew   now  %s | %s', n, String(nowLines[n] || '').slice(0, 160));
        }
      }
    }
    reversedCheck_(results, 'month files checked', true, month + ': ' + cached + ' cached files, ' + turned + ' turned around');
  } catch (error) {
    reversedCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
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
  Logger.log('testReversedHebrew %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
