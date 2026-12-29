/**
 * Dev only. Checks TASKS.md 9.18 (the review page) in one run, without
 * changing anything. Step 1: made-up rows give the right cards, and a
 * decision changes the status only. Step 2: this person's real pack of the
 * month (Settings month, or the previous month) is read: the cards the page
 * would show, how many wait for a decision, the page builds, and the link the
 * draft would carry. Writes no row, makes no pack, sends no mail, and changes
 * no settings, properties or triggers. The buttons themselves are checked by
 * opening the page (?view=review_page) and deciding one file.
 */

function reviewPageCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testReviewPage %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testReviewPage() {
  var results = [];
  try {
    Logger.log('testReviewPage step 1: made-up rows');
    var me = currentMailbox_();
    var made = [
      { source: 't1#0', mailbox: me, status: 'REVIEW', auto_status: CLASSIFY_VERSION + ':REVIEW', file_link: 'https://drive.google.com/file/d/x1/view' },
      { source: 't2#0', mailbox: me, status: 'OK', auto_status: CLASSIFY_VERSION + ':OK', doc_date: '2026-11-03', total: 10 },
      { source: 't4#0', mailbox: me, status: 'OK', auto_status: CLASSIFY_VERSION + ':OK', doc_date: '2026-11-03', total: '' },
      { source: 't3#0', mailbox: 'someone.else@example.com', status: 'REVIEW', auto_status: '' }
    ];
    var items = reviewPageItems(made, me);
    reviewPageCheck_(results, 'a file waiting for review gets a card, one read fine does not', items.length === 3 && items[0].source === 't1#0');
    reviewPageCheck_(results, 'another mailbox has no buttons', items[2].editable === false);
    reviewPageCheck_(results, 'an invoice with no total waits for it', items[1].source === 't4#0' && items[1].decision === 'review');
    var change = reviewDecisionChange(made[0], 'invoice', me, CLASSIFY_VERSION);
    reviewPageCheck_(results, 'a decision changes the status only', change.status === 'OK' && change.auto_status === made[0].auto_status);

    Logger.log('testReviewPage step 2: my pack of the month, read only');
    var config = getConfig();
    var month = resolveCollectMonth(config.month, todayYmd_());
    var pack = rowsForPack(rowsForMonth(readInvoiceRows(), month), packMailboxes(me, config));
    var cards = reviewPageItems(pack, me);
    var waiting = cards.filter(function (c) { return c.editable && c.decision === 'review'; }).length;
    var others = cards.filter(function (c) { return !c.editable; }).length;
    for (var i = 0; i < cards.length; i++) {
      Logger.log('testReviewPage card %s: %s, %s, %s%s', i + 1, cards[i].vendor || '—', cards[i].decision,
        cards[i].fileId ? 'preview' : cards[i].mailLink ? 'no file, mail link' : 'no preview', cards[i].editable ? '' : ', of ' + cards[i].mailbox);
    }
    Logger.log('testReviewPage %s %s: %s cards, %s wait for my decision, %s belong to other mailboxes', me, month, cards.length, waiting, others);
    var html = reviewPageHtml({ email: me, month: month, items: cards });
    reviewPageCheck_(results, 'the page builds', html.indexOf('setReviewDecision') > 0 && html.indexOf('updateMyPack') > 0);
    var url = reviewPageUrl_(month);
    Logger.log('testReviewPage draft link: %s', url || 'none yet: open the run page once, then it is known');
    reviewPageCheck_(results, 'a pack update is allowed now', !packUpdateBlocked(readMonthlyProgress_(), month), packUpdateBlocked(readMonthlyProgress_(), month));
  } catch (error) {
    reviewPageCheck_(results, 'run', false, String(error && error.stack ? error.stack : error));
  }
  var failed = results.filter(function (r) { return !r.ok; });
  Logger.log('testReviewPage %s %s CHECKS%s', failed.length ? 'FAIL' : 'PASS', results.length,
    failed.length ? ': ' + failed.map(function (r) { return r.name; }).join('; ') : '');
}
