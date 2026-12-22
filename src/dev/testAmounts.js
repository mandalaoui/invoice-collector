/**
 * Dev only. Checks TASKS.md 9.1 (amounts) in one run.
 * Step 1 reads built-in fictional lines that broke in November 2026.
 * Step 2 reads the month's files on the sheet again (text from OcrCache
 * when cached) and logs the stored and the new before-VAT / VAT / total,
 * with the month's VAT and total sums before and after. It changes no rows,
 * files or settings; a file not read before is added to OcrCache, as any
 * run would. Run the month again to apply the new values.
 */

function amountsCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testAmounts %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function amountsNumber_(value) {
  if (value == null || value === '') return 0;
  var n = Number(value);
  return isFinite(n) ? n : 0;
}

function amountsTriple_(row) {
  return [row.amount_before_vat, row.vat_amount, row.total]
    .map(function (v) {
      return v == null || v === '' ? '-' : String(v);
    })
    .join(' / ');
}

function testAmounts() {
  var results = [];
  var started = Date.now();
  var detail = '';
  try {
    var cfg = getConfig();
    Logger.log('testAmounts step 1: fictional samples');
    var idLine = extractInvoice('Invoice\nBill to\nIL VAT 990100091\nTotal ₪635.24', cfg, {});
    amountsCheck_(results, 'company id on a VAT line is not VAT', idLine.vat_amount == null, amountsTriple_(idLine));
    var order = extractInvoice('קבלה מספר 26010\nסה"כ הזמנה SO26010252\nסה"כ 1,180.00', cfg, {});
    amountsCheck_(results, 'order code is not the total', order.total === 1180, amountsTriple_(order));
    var misread = extractInvoice('חשבונית מס קבלה A-2\nסה"כ לפני מע"מ: 18\nמע"מ: 452.52\nסה"כ לתשלום: 2,966.52', cfg, {});
    amountsCheck_(results, 'before-VAT 18 is left empty', misread.amount_before_vat == null, amountsTriple_(misread));
    var high = extractInvoice('חשבונית מס 4410\nמע"מ: 15,500.00\nסה"כ לתשלום: 18,290.00', cfg, {});
    amountsCheck_(results, 'VAT above the rate is left empty', high.vat_amount == null, amountsTriple_(high));
    var good = extractInvoice('חשבונית מס 55\nסה"כ לפני מע"מ: 1000\nמע"מ: 180\nסה"כ לתשלום: 1,180.00', cfg, {});
    amountsCheck_(
      results,
      'a normal invoice keeps all three',
      good.amount_before_vat === 1000 && good.vat_amount === 180 && good.total === 1180,
      amountsTriple_(good)
    );

    Logger.log('testAmounts step 2: files of the month on the sheet (read only)');
    var month = resolveCollectMonth(cfg.month, todayYmd_());
    var rows = rowsForMonth(readInvoiceRows(), month);
    var seen = {};
    var judged = 0;
    var changed = 0;
    var sums = { oldVat: 0, newVat: 0, oldTotal: 0, newTotal: 0 };
    for (var i = 0; i < rows.length; i++) {
      if (Date.now() - started > 4.5 * 60 * 1000) {
        Logger.log('testAmounts stopped at row %s of %s: time limit', i, rows.length);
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
        Logger.log('testAmounts cannot read %s: %s', row.file_link, error && error.message ? error.message : error);
        continue;
      }
      judged++;
      var now = extractInvoice(read.text, cfg, {});
      var before = amountsTriple_(row);
      var after = amountsTriple_(now);
      if (before !== after) changed++;
      sums.oldVat += amountsNumber_(row.vat_amount);
      sums.newVat += amountsNumber_(now.vat_amount);
      sums.oldTotal += amountsNumber_(row.total);
      sums.newTotal += amountsNumber_(now.total);
      Logger.log(
        'testAmounts %s | %s | %s | was %s | now %s',
        before === after ? 'same' : 'CHANGED',
        row.mailbox || '',
        String(row.vendor_name || '').slice(0, 30),
        before,
        after
      );
      if (amountsNumber_(row.total) > 0 && (now.total == null || now.total === '')) {
        // An invoice lost its total: show its text, to fix the rule.
        var text = String(read.text || '');
        var lines = text.split('\n');
        Logger.log('testAmounts   lost total: %s chars, %s lines, read from %s', text.length, lines.length, read.source || '?');
        var shown = 0;
        for (var n = 0; n < lines.length && shown < 25; n++) {
          if (/\d/.test(lines[n]) || shown < 3) {
            Logger.log('testAmounts   line %s | %s', n, lines[n].slice(0, 160));
            shown++;
          }
        }
      }
    }
    Logger.log(
      'testAmounts sums (all statuses): VAT %s -> %s, total %s -> %s',
      Math.round(sums.oldVat * 100) / 100,
      Math.round(sums.newVat * 100) / 100,
      Math.round(sums.oldTotal * 100) / 100,
      Math.round(sums.newTotal * 100) / 100
    );
    amountsCheck_(
      results,
      'month files read',
      judged > 0 || rows.length === 0,
      month + ': ' + judged + ' files, ' + changed + ' changed'
    );
    amountsCheck_(
      results,
      'new VAT sum is below the new total sum',
      sums.newVat <= sums.newTotal,
      'VAT ' + Math.round(sums.newVat) + ', total ' + Math.round(sums.newTotal)
    );
  } catch (error) {
    amountsCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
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
  Logger.log('testAmounts %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
