/**
 * Dev only. Checks TASKS.md 9.4 (duplicates across mailboxes) in one run.
 * Step 1 stores one fictional invoice from three mailboxes in memory and
 * checks the accountant gets it once. Step 2 walks the month's rows on the
 * sheet in order, every mailbox, and logs which rows the new rule makes a
 * DUPLICATE of an earlier row, and how many documents all packs together
 * send now and after. It changes no rows, files or settings. Run the month
 * again (each mailbox) to apply it.
 */

function crossDupCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testCrossMailboxDuplicates %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testCrossMailboxDuplicates() {
  var results = [];
  var detail = '';
  try {
    var cfg = getConfig();
    Logger.log('testCrossMailboxDuplicates step 1: one invoice, three mailboxes (in memory)');
    var people = ['office@example.co.il', 'elad@example.co.il', 'bar@example.co.il'];
    var rows = [];
    for (var p = 0; p < people.length; p++) {
      var fields = {
        vendor_name: 'ספק דמה',
        vendor_id: '990100075',
        doc_type: 'tax_invoice',
        doc_number: '2026115',
        amount_before_vat: 1000,
        vat_amount: 180,
        total: 1180,
        confidence: 0.9,
        notes: '',
        source: 'm' + p + '#0',
        file_link: 'https://drive.google.com/file/d/shared-dummy/view',
        mailbox: people[p]
      };
      applyClassification(fields, classifyInvoice(fields, cfg, rows), null);
      rows.push(fields);
    }
    var sent = 0;
    for (p = 0; p < people.length; p++) sent += summarizeMonth(rowsForPack(rows, [people[p]])).included.length;
    crossDupCheck_(results, 'sent once', sent === 1, rows.map(function (r) { return r.status; }).join(', '));
    crossDupCheck_(results, 'note names the first mailbox', /first in office@/.test(rows[2].notes), rows[2].notes);

    Logger.log('testCrossMailboxDuplicates step 2: rows of the month, every mailbox (read only)');
    var month = resolveCollectMonth(cfg.month, todayYmd_());
    var stored = rowsForMonth(readInvoiceRows(), month);
    var kept = [];
    var nowSent = 0;
    var afterSent = 0;
    var newDups = 0;
    for (var i = 0; i < stored.length; i++) {
      var row = stored[i];
      var status = String(row.status || '').toUpperCase();
      if (status !== 'DUPLICATE' && status !== 'NOT_INVOICE') nowSent++;
      if (status === 'NOT_INVOICE') continue;
      var found = duplicateOf_(row, kept);
      if (found) {
        if (status !== 'DUPLICATE') newDups++;
        Logger.log(
          'testCrossMailboxDuplicates DUP | %s | %s %s %s | was %s | %s',
          row.mailbox || '',
          String(row.vendor_name || '').slice(0, 25),
          row.doc_number || '-',
          row.total === '' || row.total == null ? '-' : row.total,
          status || '-',
          duplicateReason_(found, row)
        );
        continue;
      }
      afterSent++;
      kept.push(Object.assign({}, row, { status: 'OK' }));
    }
    crossDupCheck_(
      results,
      'month rows walked',
      afterSent <= nowSent,
      month + ': ' + stored.length + ' rows, all packs send ' + nowSent + ' now, ' + afterSent + ' after (' + newDups + ' new DUPLICATE)'
    );
  } catch (error) {
    crossDupCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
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
  Logger.log('testCrossMailboxDuplicates %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
