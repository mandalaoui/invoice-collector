/**
 * Dev only. Checks TASKS.md 9.14 (pages whose size the merger could not
 * read) in one run. Step 1 merges made-up one-page PDFs whose box is an
 * array, a reference, inherited, a CropBox, or missing. Step 2, only if the
 * user property TEST_MEDIA_BOX_FILE holds a Drive file id or an exact file
 * name, logs where each page of that file gets its size (never its content)
 * and merges it in memory. Creates, changes and trashes no file, writes no
 * row, sends no mail, and changes no settings, properties or triggers.
 */

function mediaBoxCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testMediaBoxMerge %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

/** A made-up one-page PDF; `page` and `tree` add keys, `extra` adds object 4. */
function mediaBoxSamplePdf_(page, tree, extra) {
  var objects = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1' + (tree || '') + ' >>',
    3: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R' + (page || '') + ' >>',
    5: '<< /Length 0 >>\nstream\n\nendstream'
  };
  if (extra) objects[4] = extra;
  var text = '%PDF-1.4\n';
  var offsets = {};
  for (var id = 1; id <= 5; id++) {
    if (!objects[id]) continue;
    offsets[id] = text.length;
    text += id + ' 0 obj\n' + objects[id] + '\nendobj\n';
  }
  var xrefAt = text.length;
  text += 'xref\n0 6\n0000000000 65535 f \n';
  for (id = 1; id <= 5; id++) {
    text += offsets[id] != null ? ('0000000000' + offsets[id]).slice(-10) + ' 00000 n \n' : '0000000000 00000 f \n';
  }
  text += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
  var bytes = [];
  for (var i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i));
  return bytes;
}

/** Finds the file named in TEST_MEDIA_BOX_FILE: an id first, then an exact name. */
function mediaBoxTestFile_(value) {
  try {
    return DriveApp.getFileById(value);
  } catch (ignore) {
    var files = DriveApp.getFilesByName(value);
    return files.hasNext() ? files.next() : null;
  }
}

function testMediaBoxMerge() {
  var results = [];
  try {
    Logger.log('testMediaBoxMerge step 1: made-up PDFs');
    var samples = [
      ['array on the page', mediaBoxSamplePdf_(' /MediaBox [0 0 612 792]'), '0 0 612 792'],
      ['reference on the page', mediaBoxSamplePdf_(' /MediaBox 4 0 R', '', '[0 0 300 400]'), '0 0 300 400'],
      ['reference on the parent', mediaBoxSamplePdf_('', ' /MediaBox 4 0 R', '[0 0 500 600]'), '0 0 500 600'],
      ['CropBox only', mediaBoxSamplePdf_(' /CropBox [10 10 210 310]'), '10 10 210 310'],
      ['no box', mediaBoxSamplePdf_(''), A4_PAGE_BOX]
    ];
    var inputs = [];
    for (var s = 0; s < samples.length; s++) inputs.push(samples[s][1]);
    var merged = mergePdfBytes(inputs, ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf']);
    var boxes = pdfPageBoxes(merged);
    for (s = 0; s < samples.length; s++) {
      var got = boxes[s] ? boxes[s].mediaBox : '(no page)';
      mediaBoxCheck_(results, samples[s][0] + ' keeps its size', got === samples[s][2], got);
    }

    // 9.19: a turn written on the page tree moves to the page.
    var turned = pdfPageBoxes(mergePdfBytes([mediaBoxSamplePdf_('', ' /MediaBox [0 0 612 792] /Rotate 180')], ['turned.pdf']));
    mediaBoxCheck_(results, 'an inherited turn is kept', turned[0].rotate === '180', turned[0].rotate);

    Logger.log('testMediaBoxMerge step 2: a real file, in memory only');
    var value = PropertiesService.getUserProperties().getProperty('TEST_MEDIA_BOX_FILE');
    if (!value) {
      Logger.log('testMediaBoxMerge skipped: set the user property TEST_MEDIA_BOX_FILE to a file id or exact name to try it');
    } else {
      var file = mediaBoxTestFile_(value);
      if (!file) {
        mediaBoxCheck_(results, 'file ' + value + ' is found', false);
      } else {
        var bytes = file.getBlob().getBytes();
        var pages = pdfPageBoxes(bytes);
        var counts = {};
        for (var p = 0; p < pages.length; p++) counts[pages[p].boxFrom] = (counts[pages[p].boxFrom] || 0) + 1;
        Logger.log('testMediaBoxMerge %s: %s pages, size from %s', file.getName(), pages.length, JSON.stringify(counts));
        var out = pdfPageBoxes(mergePdfBytes([bytes], [file.getName()]));
        mediaBoxCheck_(results, file.getName() + ' merges with every page', out.length === pages.length, out.length + ' of ' + pages.length);
        var unchanged = file.getBlob().getBytes();
        mediaBoxCheck_(results, 'the original is unchanged', unchanged.length === bytes.length);
      }
    }
  } catch (error) {
    mediaBoxCheck_(results, 'no unexpected error', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) {
    return !r.ok;
  });
  var summary = failed.length
    ? 'FAIL ' + failed.length + ' of ' + results.length + ': ' + failed.map(function (r) { return r.name + ' (' + r.detail + ')'; }).join('; ')
    : 'PASS ' + results.length + ' checks';
  Logger.log('testMediaBoxMerge %s', summary);
  return summary;
}
