/**
 * Dev only. Checks TASKS.md 9.24 (several invoices in one file) in one run,
 * read only. Step 1: made-up texts. Step 2: every mailbox's rows of the month
 * (Settings month, or the previous one), from the OCR cache: which files hold
 * several invoice numbers, and what the next pack would do with each. Logs
 * row numbers and counts, no names or invoice numbers. Writes nothing, sends no
 * mail and changes no settings.
 */
function testSeveralInvoices() {
  var failed = [];
  var count = 0;
  function check(name, ok, detail) {
    count++;
    if (!ok) failed.push(name);
    Logger.log('testSeveralInvoices %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
  }
  try {
    var month = resolveCollectMonth(getConfig().month, todayYmd_());
    var settings = clientExtractConfig_(getConfig(), month);
    check('two invoices are found', invoiceNumbersIn('חשבונית מס 01/000417\nא\nחשבונית מס 01/000431', settings).length === 2);
    check('a copy is one invoice', invoiceNumbersIn('חשבונית מס 20417 מקור\nא\nחשבונית מס 20417 העתק', settings).length === 1);
    check('a receipt that lists invoices is not marked', invoiceNumbersIn('קבלה מספר 88\nחשבונית מס 20300\nחשבונית מס 20301', settings).length === 0);
    check('the reason is in Hebrew', severalInvoicesText(['1', '2']).indexOf('כמה חשבוניות') >= 0);

    var all = readInvoiceRows();
    var inMonth = rowsForMonth(all, month);
    var line = {};
    for (var i = 0; i < all.length; i++) line[String(all[i].source || '')] = i + 2;
    var read = 0;
    var several = 0;
    inMonth.forEach(function (row) {
      var cached = row.file_link ? readOcrCache_(driveIdFromLink(row.file_link)) : null;
      if (!cached || !cached.text) return;
      read++;
      var part = documentTextOf_(row.source, inLogicalOrder_(cached.text), settings) || '';
      var found = invoiceNumbersIn(part, settings).length;
      if (found < 2) return;
      several++;
      var auto = autoStatusParts_(row.auto_status).status;
      var byHand = !!auto && auto !== String(row.status || '').trim().toUpperCase();
      Logger.log('testSeveralInvoices row about %s: %s invoice numbers, status %s, %s', line[String(row.source || '')], found, row.status, byHand ? 'set by hand, stays' : 'sorted again at the next pack');
    });
    check('the real month is read', read > 0, month + ': ' + inMonth.length + ' rows, ' + read + ' with saved text, ' + several + ' with several invoices');
  } catch (error) {
    check('run', false, String(error && error.stack ? error.stack : error));
  }
  Logger.log('testSeveralInvoices %s %s CHECKS%s', failed.length ? 'FAIL' : 'PASS', count, failed.length ? ': ' + failed.join('; ') : '');
}
