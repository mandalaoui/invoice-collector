/**
 * Dev only. Checks TASKS.md 9.13 (an email body that does not convert) in
 * one run. Step 1 converts made-up bodies with the real HtmlService and
 * Utilities: valid HTML, broken HTML, and the clean RTL text page. Step 2
 * checks which errors the run turns into a REVIEW row. Step 3, only if the
 * user property TEST_BODY_PDF_MESSAGE_ID names a Gmail message, converts that
 * message's body in memory. Saves no file, writes no row, labels nothing,
 * sends no mail, and changes no settings, properties or triggers.
 */

function bodyPdfCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testBodyPdfFallback %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function bodyPdfTry_(html) {
  try {
    var bytes = htmlBodyToPdfBlob(html, 'test.pdf').getBytes();
    return { ok: isPdfBytes(bytes), detail: bytes.length + ' bytes' };
  } catch (error) {
    return { ok: false, detail: String(error && error.message ? error.message : error).slice(0, 300) };
  }
}

function testBodyPdfFallback() {
  var results = [];
  try {
    Logger.log('testBodyPdfFallback step 1: made-up bodies');
    var valid = bodyPdfTry_('<html><body dir="rtl"><p>חשבונית מס 1001</p><p>סה"כ לתשלום 117.00 ₪</p></body></html>');
    bodyPdfCheck_(results, 'valid HTML makes a PDF', valid.ok, valid.detail);
    var broken = bodyPdfTry_('<html><body><table><tr><td>חשבונית מס 1002<td>סה"כ 234 ₪</div></span></html');
    bodyPdfCheck_(results, 'broken HTML makes a PDF', broken.ok, broken.detail);
    var page = plainTextBodyHtml(emailBodyPlainText('<p>קבלה 77 &amp; "מע״מ"</p><script>x</script>'));
    var clean = bodyPdfTry_(page);
    bodyPdfCheck_(results, 'the clean RTL text page makes a PDF', clean.ok, clean.detail);

    Logger.log('testBodyPdfFallback step 2: which errors become a REVIEW row');
    var marked = new Error('Email body did not convert to a PDF (way 1: x)');
    marked.bodyPdfConversion = true;
    bodyPdfCheck_(results, 'a failed conversion is a REVIEW row', isBodyPdfConversionError(marked));
    bodyPdfCheck_(
      results,
      'quota, permission and time errors are not',
      !isBodyPdfConversionError(new Error('Service invoked too many times for one day')) &&
        isServiceLimitError_(new Error('Service invoked too many times for one day')) &&
        isServiceLimitError_(new Error('You do not have permission to call HtmlService')) &&
        isServiceLimitError_(new Error('Exceeded maximum execution time'))
    );
    var row = bodyPdfFailedRow({ messageId: 'm1', vendor: 'Vendor', date: '2026-11-03' }, 'm1#email_body', marked);
    bodyPdfCheck_(results, 'the REVIEW row names the message', row.status === 'REVIEW' && row.notes.indexOf('m1') > 0, row.notes);

    Logger.log('testBodyPdfFallback step 3: a real message, in memory only');
    var id = PropertiesService.getUserProperties().getProperty('TEST_BODY_PDF_MESSAGE_ID');
    if (!id) {
      Logger.log('testBodyPdfFallback skipped: set the user property TEST_BODY_PDF_MESSAGE_ID to a message id to try it');
    } else {
      var message = GmailApp.getMessageById(id);
      if (!message) {
        bodyPdfCheck_(results, 'message ' + id + ' is in this mailbox', false);
      } else {
        var real = bodyPdfTry_(message.getBody());
        bodyPdfCheck_(results, 'message ' + id + ' body makes a PDF', real.ok, real.detail);
      }
    }
  } catch (error) {
    bodyPdfCheck_(results, 'no unexpected error', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) {
    return !r.ok;
  });
  var summary = failed.length
    ? 'FAIL ' + failed.length + ' of ' + results.length + ': ' + failed.map(function (r) { return r.name + ' (' + r.detail + ')'; }).join('; ')
    : 'PASS ' + results.length + ' checks';
  Logger.log('testBodyPdfFallback %s', summary);
  return summary;
}
