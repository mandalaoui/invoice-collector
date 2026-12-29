/**
 * Dev only. Checks TASKS.md 9.23 (Claude suggests missing fields) in one run,
 * read only. Step 1: made-up rows give the right list, and typed suggestions
 * are checked. Step 2: this person's real pack of the month: how many files
 * the skill would offer to Claude. Logs counts and field names only. Calls no
 * AI, writes nothing, sends no mail and changes no settings.
 */
function testClaudeSuggest() {
  var failed = [];
  var count = 0;
  function check(name, ok, detail) {
    count++;
    if (!ok) failed.push(name);
    Logger.log('testClaudeSuggest %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
  }
  try {
    var me = currentMailbox_();
    var link = 'https://drive.google.com/file/d/madeupmadeupmadeupmadeup1/view';
    var lines = missingItemLines(reviewPageItems([
      { source: 't1#0', mailbox: me, status: 'REVIEW', vendor_name: 'made up', file_link: link },
      { source: 't2#0', mailbox: 'someone.else@example.com', status: 'REVIEW', file_link: link },
      { source: 't3#0', mailbox: me, status: 'REVIEW', file_link: '' }
    ], me));
    check('only my own file is listed', lines.length === 3 && lines[2].indexOf('| t1#0 | doc_date,doc_number,total,vat_amount |') > 0);
    check('a mail with no file is only counted', lines[1] === 'NO_FILE=1');
    var parsed = parseSuggestions('t1#0 | made up | 2026-11-03 | 7 | 1,180.00 | x | ILS', '2026-11')[0];
    check('typed values are checked', parsed.fields.total === '1180.00' && parsed.dropped.length === 1);
    check('the page can run the parser', reviewPageScript_().indexOf('function parseSuggestions(') >= 0);
    var real = myMissingItems(resolveCollectMonth(getConfig().month, todayYmd_()));
    check('the real month is read', real[0] === 'STATUS=ok', [real[1], real[3], real[4]].join(', '));
    for (var i = 5; i < real.length; i++) Logger.log('testClaudeSuggest file %s: missing %s', i - 4, real[i].split(' | ')[2]);
  } catch (error) {
    check('run', false, String(error && error.stack ? error.stack : error));
  }
  Logger.log('testClaudeSuggest %s %s CHECKS%s', failed.length ? 'FAIL' : 'PASS', count, failed.length ? ': ' + failed.join('; ') : '');
}
