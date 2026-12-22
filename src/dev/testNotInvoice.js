/**
 * Dev only. Checks TASKS.md 9.3 (files that are not invoices) in one run.
 * Step 1 judges built-in fictional samples. Step 2 reads the month's files
 * on the sheet (text from OcrCache when cached) and logs which ones would
 * now be NOT_INVOICE. It changes no rows, files or settings; a file not read
 * before is added to OcrCache, as any run would.
 * Run the month again (Reset month or ?run=) to apply the new rule.
 */

function notInvoiceCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testNotInvoice %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function notInvoiceSourceKind_(source) {
  var text = String(source || '');
  if (/#email_body$/.test(text)) return 'email_body';
  if (/#link$/.test(text)) return 'link';
  return 'attachment';
}

function testNotInvoice() {
  var results = [];
  var started = Date.now();
  var detail = '';
  try {
    var cfg = getConfig();
    Logger.log('testNotInvoice step 1: fictional samples');
    var spec = [];
    // Over LONG_DOCUMENT_CHARS (15000): a spec chapter often has a "סה"כ" quantity,
    // so it is caught by its length and the missing invoice title, not by a missing total.
    for (var s = 0; s < 200; s++) {
      spec.push('40.0' + (s % 9) + ' מדידה ותשלום. המדידה נטו לפי מ"ק. סה"כ כמות משוערת 1,250 מ"ק לפי כתב הכמויות.');
    }
    var specText = 'פרק 40 - עבודות בטון (פיקטיבי)\n' + spec.join('\n');
    var specNotice = notInvoiceNotice(specText, extractInvoice(specText, cfg, {}), cfg, 'attachment');
    notInvoiceCheck_(results, 'spec chapter is NOT_INVOICE', specNotice && specNotice.status === 'NOT_INVOICE');
    var mail = 'אהלן,\nתוכלו להוציא לי בבקשה חשבונית על התשלום של 18,290 ש"ח?\nתודה';
    var mailNotice = notInvoiceNotice(mail, extractInvoice(mail, cfg, {}), cfg, 'email_body');
    notInvoiceCheck_(results, 'mail asking for an invoice is NOT_INVOICE', mailNotice && mailNotice.status === 'NOT_INVOICE');
    var invoice =
      'חשבונית מס 7712\nספק דמה בע"מ\nח.פ 990100059\nתאריך: 01/11/2026\nסה"כ לפני מע"מ: 1,500.00\nמע"מ 18%: 270.00\nסה"כ לתשלום: 1,770.00';
    notInvoiceCheck_(
      results,
      'tax invoice is kept',
      notInvoiceNotice(invoice, extractInvoice(invoice, cfg, {}), cfg, 'attachment') === null
    );
    var reversed = 'מ"עב המד קפס\n7712 רפסמ סמ תינובשח\n990100059 השרומ קסוע\nמסמך פיקטיבי לבדיקות תוכנה';
    notInvoiceCheck_(
      results,
      'reversed invoice is kept',
      notInvoiceNotice(reversed, extractInvoice(reversed, cfg, {}), cfg, 'attachment') === null
    );

    Logger.log('testNotInvoice step 2: files of the month on the sheet (read only)');
    var month = resolveCollectMonth(cfg.month, todayYmd_());
    var rows = rowsForMonth(readInvoiceRows(), month);
    var seen = {};
    var judged = 0;
    var dropped = 0;
    var unread = 0;
    for (var i = 0; i < rows.length; i++) {
      if (Date.now() - started > 4.5 * 60 * 1000) {
        Logger.log('testNotInvoice stopped at row %s of %s: time limit', i, rows.length);
        break;
      }
      var row = rows[i];
      var id = driveIdFromLink(row.file_link);
      if (!id || seen[id] || /#p\d/.test(String(row.source || ''))) continue;
      seen[id] = true;
      var read;
      try {
        read = readDriveFileText(DriveApp.getFileById(id));
      } catch (error) {
        unread++;
        Logger.log('testNotInvoice cannot read %s: %s', row.file_link, error && error.message ? error.message : error);
        continue;
      }
      judged++;
      var notice = notInvoiceNotice(read.text, extractInvoice(read.text, cfg, {}), cfg, notInvoiceSourceKind_(row.source));
      if (notice) dropped++;
      Logger.log(
        'testNotInvoice %s | %s | was %s | %s | %s %s',
        notice ? 'DROP' : 'keep',
        row.mailbox || '',
        row.status || '',
        String(row.vendor_name || '').slice(0, 40),
        notice ? notice.notes : '',
        notice ? row.file_link || '' : ''
      );
    }
    notInvoiceCheck_(results, 'month files judged', judged > 0 || rows.length === 0, month + ': ' + judged + ' files, ' + dropped + ' NOT_INVOICE, ' + unread + ' unreadable');
  } catch (error) {
    notInvoiceCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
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
  Logger.log('testNotInvoice %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
