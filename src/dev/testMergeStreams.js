/**
 * Dev only. Checks TASKS.md 9.17 (PDFs the merger misread and sent through
 * the lossy Google Docs conversion) in one run. Step 1 merges made-up PDFs:
 * a stream length kept in object 15, and a stream with no `endstream`.
 * Step 2 reads every file of this person's pack of the month (Settings
 * month, or the previous month) and logs, by file name only, which files
 * the merger takes as they are and which would still be converted.
 * Creates, changes and trashes no file, writes no row, sends no mail, and
 * changes no settings, properties or triggers.
 */

function mergeStreamsCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testMergeStreams %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

/** A made-up one-page PDF; `contents` is object 4, `extra` adds objects. */
function mergeStreamsSamplePdf_(contents, extra) {
  var objects = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>',
    4: contents
  };
  for (var key in extra || {}) objects[key] = extra[key];
  var ids = Object.keys(objects).map(Number).sort(function (a, b) { return a - b; });
  var text = '%PDF-1.4\n';
  var offsets = {};
  for (var i = 0; i < ids.length; i++) {
    offsets[ids[i]] = text.length;
    text += ids[i] + ' 0 obj\n' + objects[ids[i]] + '\nendobj\n';
  }
  var size = ids[ids.length - 1] + 1;
  var xrefAt = text.length;
  text += 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (var id = 1; id < size; id++) {
    text += offsets[id] != null ? ('0000000000' + offsets[id]).slice(-10) + ' 00000 n \n' : '0000000000 00000 f \n';
  }
  text += 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
  var bytes = [];
  for (var c = 0; c < text.length; c++) bytes.push(text.charCodeAt(c));
  return bytes;
}

function testMergeStreams() {
  var results = [];
  try {
    Logger.log('testMergeStreams step 1: made-up PDFs');
    var draw = 'BT /F1 12 Tf 72 720 Td (Made up) Tj ET';
    var samples = [
      ['length kept in object 15', mergeStreamsSamplePdf_('<< /Length 15 0 R >>\nstream\n' + draw + '\nendstream', { 15: String(draw.length) })],
      ['no endstream before endobj', mergeStreamsSamplePdf_('<< /Length ' + draw.length + ' >>\nstream\n' + draw)]
    ];
    for (var s = 0; s < samples.length; s++) {
      try {
        var merged = mergePdfBytes([samples[s][1]], ['sample.pdf']);
        mergeStreamsCheck_(results, samples[s][0] + ' merges as it is', pdfPageCount(merged) === 1);
      } catch (error) {
        mergeStreamsCheck_(results, samples[s][0] + ' merges as it is', false, String(error && error.message ? error.message : error));
      }
    }

    Logger.log('testMergeStreams step 2: my pack of the month, read only');
    var config = getConfig();
    var month = resolveCollectMonth(config.month, todayYmd_());
    var me = currentMailbox_();
    var pack = rowsForPack(rowsForMonth(readInvoiceRows(), month), packMailboxes(me, config));
    var files = selectMergeFiles(pack);
    var asIs = 0;
    var converted = [];
    for (var f = 0; f < files.length; f++) {
      var file = DriveApp.getFileById(files[f].id);
      var bytes = bytesForMergeCopy_(file);
      try {
        parsePdf_(bytes);
        asIs++;
      } catch (error) {
        converted.push(file.getName() + ' (' + String(error && error.message ? error.message : error).slice(0, 80) + ')');
      }
    }
    for (var k = 0; k < converted.length; k++) Logger.log('testMergeStreams would convert %s', converted[k]);
    Logger.log('testMergeStreams %s %s: %s files in the pack, %s merge as they are, %s would be converted', me, month, files.length, asIs, converted.length);
    mergeStreamsCheck_(results, 'every file of the pack was read', asIs + converted.length === files.length);
  } catch (error) {
    mergeStreamsCheck_(results, 'run', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) { return !r.ok; });
  Logger.log('testMergeStreams %s %s CHECKS%s', failed.length ? 'FAIL' : 'PASS', results.length,
    failed.length ? ': ' + failed.map(function (r) { return r.name; }).join('; ') : '');
}
