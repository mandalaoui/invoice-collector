/**
 * Dev only. Checks English invoice references, English month dates, the
 * trailing "Invoice" word in a vendor name, a plain English "Invoice" title,
 * and the vendor of a later document in a combined file. Changes no settings. Logs PASS or FAIL.
 */
function testExtractV4() {
  var settings = getConfig();
  settings.company_name = 'סטודיו דמה לבדיקות בע"מ';
  settings.company_id = '990100091';
  settings.month = '2026-11';
  var checks = [];
  function check(name, ok, detail) {
    checks.push({ name: name, ok: !!ok, detail: detail || '' });
    Logger.log('%s %s %s', ok ? 'ok' : 'FAIL', name, detail || '');
  }
  Logger.log('extract version %s', EXTRACT_VERSION);
  check('extract version', EXTRACT_VERSION === '6', EXTRACT_VERSION);

  var subscription = extractInvoice(
    [
      'Northwind Cloud Services LLC Invoice',
      'Invoice reference: B4F2296031',
      'Bill to',
      'billing@example.com',
      'Subscription .... Renews on .... Dec 02, 2026 Billing period .... Nov 02, 2026 – Dec 02, 2026',
      'Subtotal in ILS .... ILS73.17 Total in ILS .... ILS73.17'
    ].join('\n'),
    settings,
    { senderName: 'Northwind Billing' }
  );
  check('english number', subscription.doc_number === 'B4F2296031', subscription.doc_number);
  check('english date', subscription.doc_date === '02/11/2026', subscription.doc_date);
  check('vendor without Invoice', subscription.vendor_name === 'Northwind Cloud Services LLC', subscription.vendor_name);
  check('english total', subscription.total === 73.17, String(subscription.total));
  check('english invoice type', subscription.doc_type === 'tax_invoice', subscription.doc_type);

  var mention = extractInvoice('Acme Ltd\nYour quote Q-17\nWe will send the invoice\nTotal 10.00', settings);
  check('invoice in a sentence is not a title', mention.doc_type === 'not_invoice', mention.doc_type);

  var dated = extractInvoice('Acme Ltd\nInvoice date: November 3, 2026\nTotal 10.00', settings);
  check('long month name', dated.doc_date === '03/11/2026', dated.doc_date);

  var file = [
    'ספק: סטודיו מרחב לדוגמה',
    'לקוח: חברת אופק לדוגמה',
    'עמוד 1 מתוך 3',
    'חשבונית INV-1001',
    'סה"כ לתשלום ₪1,770.00',
    'עמוד 2 מתוך 3',
    'קבלה לדוגמה',
    'מספר קבלה REC-2001',
    'סה"כ התקבל ₪1,770.00',
    'עמוד 3 מתוך 3'
  ].join('\n');
  var rows = invoiceRowsFromText(file, settings, { senderName: 'Test Sender' }, 'm1#0');
  check('two rows', rows.length === 2, String(rows.length));
  check('invoice vendor', rows[0] && rows[0].vendor_name === 'סטודיו מרחב לדוגמה', rows[0] && rows[0].vendor_name);
  check('receipt vendor from file', rows[1] && rows[1].vendor_name === 'סטודיו מרחב לדוגמה', rows[1] && rows[1].vendor_name);

  var single = invoiceRowsFromText('קבלה\nסה"כ 50.00', settings, { senderName: 'Test Sender' }, 'm2#0');
  check('single doc keeps sender', single[0] && single[0].vendor_name === 'Test Sender', single[0] && single[0].vendor_name);

  var failed = checks.filter(function (item) {
    return !item.ok;
  });
  var summary = failed.length
    ? 'FAIL ' + failed.map(function (item) { return item.name + ' (' + item.detail + ')'; }).join(', ')
    : 'PASS';
  Logger.log(summary);
  return { summary: summary, checks: checks };
}
