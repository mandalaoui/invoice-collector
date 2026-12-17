/**
 * Dev only. Checks that AnswerKey rows copied from Invoices pair by source.
 * Pure check: reads and writes no sheet.
 */
function testAnswerKeyPairing() {
  var checks = [];
  function check(name, ok, detail) {
    checks.push({ name: name, ok: !!ok, detail: detail });
    Logger.log((ok ? 'ok   ' : 'FAIL ') + name + (detail == null ? '' : ' -> ' + detail));
  }
  var invoices = [
    { source: 'msg-a#1', vendor_name: 'Northwind Labs, PBC', doc_type: 'receipt', doc_number: '1111-2222-3333', total: 20, doc_date: '2026-11-23' },
    { source: 'msg-a#0', vendor_name: 'Invoice', doc_type: 'tax_invoice', doc_number: 'B12XKQ90-0004', total: 20, doc_date: '2026-11-23' }
  ];
  var answers = [
    { source: 'msg-a#0', vendor_name: 'Northwind Labs, PBC', doc_type: 'tax_invoice', doc_number: 'B12XKQ90-0004', total: '20', doc_date: '23/11/2026' },
    { source: 'msg-a#1', vendor_name: 'Northwind Labs, PBC', doc_type: 'receipt', doc_number: '1111-2222-3333', total: '20.00', doc_date: '23/11/2026' }
  ];
  var scored = compareInvoicesToAnswerKey(invoices, answers);
  var byField = {};
  for (var i = 0; i < scored.rows.length; i++) byField[scored.rows[i].field] = scored.rows[i].match_percent;
  check('all rows paired', scored.unmatched === 0, scored.unmatched);
  check('doc_number 100%', byField.doc_number === '100%', byField.doc_number);
  check('vendor_name 50%', byField.vendor_name === '50%', byField.vendor_name);
  var other = compareInvoicesToAnswerKey([{ source: 'msg-a#0', doc_number: '1' }], [{ source: 'msg-b#0', doc_number: '1' }]);
  check('unknown source unmatched', other.unmatched === 1, other.unmatched);
  var failed = checks.filter(function (c) { return !c.ok; });
  var summary = failed.length ? 'FAIL' : 'PASS';
  Logger.log(summary + (failed.length ? ': ' + failed.map(function (c) { return c.name; }).join(', ') : ''));
  return { summary: summary, checks: checks };
}
