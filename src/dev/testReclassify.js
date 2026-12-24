/**
 * Dev only. Checks TASKS.md 9.16 (sort stored rows again from the OCR cache)
 * and previews new status rules before a deployment. Run it from the editor:
 * it runs the code just pushed, not the deployment.
 * Step 1: made-up rows (a plan is sorted again, a status set by hand stays).
 * Step 2: this person's pack of the month (Settings month, or the previous
 * month), sorted in memory under the code's rules as if every row were old:
 * logs each row whose status would change and how many rows the next pack
 * sorts again. Writes no row, makes no draft, sends no mail, and changes no
 * settings, properties or triggers.
 */

function reclassifyCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testReclassify %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testReclassify() {
  var results = [];
  try {
    Logger.log('testReclassify step 1: made-up rows');
    var config = getConfig();
    var plan = 'תוכנית קומה\nקבלה\n39 9 כניסה ראשית 8 24 0 58 5 290 150 10 חדר ישיבות 28.7 m2 מנהלת חשבונות 10.1 m2';
    var link = 'https://drive.google.com/file/d/devplanabcdefghij/view';
    var made = reclassifyRows(
      [
        { source: 'dev1#0', file_link: link, status: 'REVIEW', notes: 'review: total was not found', auto_status: '' },
        { source: 'dev2#0', file_link: link.replace('plan', 'hand'), status: 'OK', notes: '', auto_status: '0:REVIEW' }
      ],
      clientExtractConfig_(config, '2026-11'),
      function () {
        return plan;
      }
    );
    reclassifyCheck_(results, 'a plan sorted again is not an invoice', made.rows[0].status === 'NOT_INVOICE', made.rows[0].notes);
    reclassifyCheck_(results, 'a status set by hand stays', made.rows[1].status === 'OK' && made.changes[1].manual, made.rows[1].auto_status);

    Logger.log('testReclassify step 2: my pack of the month, in memory');
    var month = resolveCollectMonth(config.month, todayYmd_());
    var me = currentMailbox_();
    var all = readInvoiceRows();
    var inPack = {};
    var pack = rowsForPack(rowsForMonth(all, month), packMailboxes(me, config));
    for (var i = 0; i < pack.length; i++) inPack[String(pack[i].source || '')] = true;
    var wanted = function (row) {
      return !!inPack[String(row.source || '')];
    };
    var textOf = function (row) {
      var cached = readOcrCache_(driveIdFromLink(row.file_link));
      return cached && cached.text ? inLogicalOrder_(cached.text) : null;
    };
    var due = pack.filter(function (row) {
      return String(row.auto_status || '').split(':')[0] !== String(CLASSIFY_VERSION);
    }).length;
    Logger.log('testReclassify %s %s: %s rows in the pack, %s are sorted again at the next pack (rules version %s)', me, month, pack.length, due, CLASSIFY_VERSION);
    var preview = reclassifyRows(all, clientExtractConfig_(config, month), textOf, wanted, 'preview');
    var moved = preview.changes.filter(function (c) {
      return c.status !== c.before;
    });
    var bySource = {};
    for (i = 0; i < pack.length; i++) bySource[String(pack[i].source || '')] = pack[i];
    for (i = 0; i < moved.length; i++) {
      var row = bySource[moved[i].source] || {};
      Logger.log(
        'testReclassify would change: %s -> %s | %s | %s | %s',
        moved[i].before, moved[i].status, row.vendor_name || '—', String(moved[i].notes || '').split('\n').pop(), row.file_link || '—'
      );
    }
    var hand = preview.changes.filter(function (c) {
      return c.manual;
    }).length;
    Logger.log('testReclassify %s rows would change, %s keep a status set by hand, %s have no cached text', moved.length, hand, preview.skipped);
    reclassifyCheck_(results, 'the preview read the pack', preview.changes.length + preview.skipped === pack.length, preview.changes.length + ' + ' + preview.skipped + ' of ' + pack.length);
  } catch (error) {
    reclassifyCheck_(results, 'no unexpected error', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) {
    return !r.ok;
  });
  var text = failed.length
    ? 'FAIL ' + failed.length + ' of ' + results.length + ': ' + failed.map(function (r) { return r.name + ' (' + r.detail + ')'; }).join('; ')
    : 'PASS ' + results.length + ' checks';
  Logger.log('testReclassify %s', text);
  return text;
}

