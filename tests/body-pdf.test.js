const test = require('node:test');
const assert = require('node:assert/strict');
const drive = require('../src/drive.js');

const PDF = Array.from(Buffer.from('%PDF-1.4\n%fake\n'));
const BROKEN = '<html><body><table><tr><td>חשבונית מס 1234 &amp; קבלה<td>סה"כ 117.00 ₪</div></span></html';

/** Fake HtmlService / Utilities. `fail` says which ways throw; calls are recorded. */
function withServices(fail, run) {
  const saved = { HtmlService: global.HtmlService, Utilities: global.Utilities, MimeType: global.MimeType };
  const calls = [];
  const pdfBlob = (from) => ({ getBytes: () => (fail.notPdf && fail.notPdf.indexOf(from) >= 0 ? [1, 2, 3] : PDF) });
  global.MimeType = { PDF: 'application/pdf' };
  global.HtmlService = {
    createHtmlOutput(html) {
      const clean = html.indexOf('<!DOCTYPE html><html dir="rtl"') === 0;
      calls.push({ way: clean ? 'html-clean' : 'html', html });
      const error = clean ? fail.htmlClean : fail.html;
      if (error) throw new Error(error);
      return { getAs: () => pdfBlob(clean ? 'html-clean' : 'html') };
    }
  };
  global.Utilities = {
    newBlob(data, mime, name) {
      if (mime === 'text/html') {
        const clean = String(data).indexOf('<!DOCTYPE html><html dir="rtl"') === 0;
        const way = clean ? 'blob-clean' : 'blob';
        return {
          getAs() {
            calls.push({ way, html: data });
            const error = clean ? fail.blobClean : fail.blob;
            if (error) throw new Error(error);
            return pdfBlob(way);
          }
        };
      }
      return { bytes: data, mime, name, getBytes: () => data };
    }
  };
  try {
    return run(calls);
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete global[key];
      else global[key] = saved[key];
    }
  }
}

test('valid HTML: HtmlService makes the PDF and no fallback runs', () => {
  withServices({}, (calls) => {
    const blob = drive.htmlBodyToPdfBlob('<p>חשבונית מס 1</p>', 'a.pdf');
    assert.equal(blob.name, 'a.pdf');
    assert.equal(blob.mime, 'application/pdf');
    assert.ok(drive.isPdfBytes(blob.bytes));
    assert.deepEqual(calls.map((c) => c.way), ['html']);
  });
});

test('broken HTML: HtmlService fails, the HTML blob conversion makes the PDF', () => {
  withServices({ html: 'Malformed HTML content: ' + BROKEN }, (calls) => {
    const blob = drive.htmlBodyToPdfBlob(BROKEN, 'b.pdf');
    assert.ok(drive.isPdfBytes(blob.bytes));
    assert.deepEqual(calls.map((c) => c.way), ['html', 'blob']);
    assert.equal(calls[1].html, BROKEN, 'the original HTML, unchanged');
  });
});

test('broken HTML that the blob cannot convert either: the clean RTL text page makes the PDF', () => {
  withServices({ html: 'Malformed HTML content: x', blob: 'Conversion failed' }, (calls) => {
    const blob = drive.htmlBodyToPdfBlob(BROKEN, 'c.pdf');
    assert.ok(drive.isPdfBytes(blob.bytes));
    assert.deepEqual(calls.map((c) => c.way), ['html', 'blob', 'html-clean']);
    const page = calls[2].html;
    assert.match(page, /<html dir="rtl"/);
    assert.match(page, /<meta charset="UTF-8">/);
    assert.match(page, /חשבונית מס 1234 &amp; קבלה/);
    assert.match(page, /סה&quot;כ 117.00 ₪/);
    assert.equal(/<td|<\/div|<table/.test(page), false, 'no tag of the email is left');
  });
});

test('a conversion that returns bytes that are not a PDF moves on to the next way', () => {
  withServices({ notPdf: ['html'] }, (calls) => {
    assert.ok(drive.isPdfBytes(drive.htmlBodyToPdfBlob(BROKEN, 'd.pdf').bytes));
    assert.deepEqual(calls.map((c) => c.way), ['html', 'blob']);
  });
});

test('every conversion fails: one marked error that names each way', () => {
  const fail = { html: 'Malformed HTML content: x', blob: 'Conversion failed', htmlClean: 'odd', blobClean: 'still odd' };
  withServices(fail, (calls) => {
    let error = null;
    try {
      drive.htmlBodyToPdfBlob(BROKEN, 'e.pdf');
    } catch (e) {
      error = e;
    }
    assert.ok(error);
    assert.equal(drive.isBodyPdfConversionError(error), true);
    assert.match(error.message, /^Email body did not convert to a PDF \(way 1: Malformed HTML.*; way 2: Conversion failed; way 3: still odd\)$/);
    assert.deepEqual(calls.map((c) => c.way), ['html', 'blob', 'html-clean', 'blob-clean']);
  });
});

test('quota, permission and time errors are thrown as they are, with no fallback', () => {
  const limits = [
    'Service invoked too many times for one day: urlfetch.',
    'User rate limit exceeded',
    'You do not have permission to call HtmlService.createHtmlOutput',
    'Exceeded maximum execution time'
  ];
  for (const text of limits) {
    withServices({ html: text }, (calls) => {
      assert.throws(() => drive.htmlBodyToPdfBlob(BROKEN, 'f.pdf'), (e) => e.message === text && !drive.isBodyPdfConversionError(e));
      assert.equal(calls.length, 1);
    });
  }
  // A broken-HTML error quotes the email, which may say "permission" or "quota": still a fallback.
  withServices({ html: 'Malformed HTML content: <p>permission quota rate limit exceeded' }, (calls) => {
    assert.ok(drive.isPdfBytes(drive.htmlBodyToPdfBlob(BROKEN, 'g.pdf').bytes));
    assert.equal(calls.length, 2);
  });
});

test('an empty body is still an error of its own, not a conversion failure', () => {
  withServices({}, () => {
    assert.throws(() => drive.htmlBodyToPdfBlob('  ', 'h.pdf'), (e) => /Email body is empty/.test(e.message) && !drive.isBodyPdfConversionError(e));
  });
});

test('plain text of a body: no scripts or tags, lines kept, entities decoded', () => {
  const text = drive.emailBodyPlainText(
    '<head><style>p{color:red}</style></head><script>alert(1)</script>' +
      '<p>\u200fשלום&nbsp;רב</p><div>Total&#58; 117 &#x20AA;</div>a<br>b<!-- hidden --><td>x</td><td>y'
  );
  assert.equal(text, '\u200fשלום רב\nTotal: 117 ₪\na\nb x y');
  assert.equal(drive.emailBodyPlainText('<b'), '');
});

test('the clean page escapes every character that could make HTML', () => {
  const page = drive.plainTextBodyHtml('<script>"a" & \'b\'</script>');
  assert.match(page, /&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;\/script&gt;/);
  assert.equal(page.indexOf('<script>'), -1);
});
