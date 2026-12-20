/**
 * Dev only. Checks "each person runs for themselves" (TASKS.md 8.6) on the
 * dev account:
 * 1. Settings has extra_mailboxes and no mailboxes row; the mailbox columns exist.
 * 2. connectMyMailbox turns on this person's monthly run; disconnect removes it.
 * 3. The run page renders for this account with the month and the run button.
 * 4. LAST_RUN round-trips into the KEY=value lines the skill reads.
 * 5. This person's pack mailboxes start with their own address.
 * 6. ?set_extra= sets only this person's line; none removes it; other domains are refused.
 * Every setting, trigger, and property it touches is put back.
 * Reads no mail, saves no file, makes no draft, sends nothing.
 */

function multiCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testMultiMailbox %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function testMultiMailbox() {
  var results = [];
  var scriptProps = PropertiesService.getScriptProperties();
  var userProps = PropertiesService.getUserProperties();
  var saved = {};
  var hadMonthly = 0;
  try {
    Logger.log('testMultiMailbox step 1: Settings and columns');
    if (!readSettingValue_('extra_mailboxes') || readSettingValue_('mailboxes')) {
      Logger.log('testMultiMailbox: updating the Settings rows with setupCollectorSheet()');
      setupCollectorSheet();
    }
    multiCheck_(results, 'extra_mailboxes row', !!readSettingValue_('extra_mailboxes'));
    multiCheck_(results, 'no mailboxes row', !readSettingValue_('mailboxes'));
    saved.extras = readSettingValue_('extra_mailboxes').value;
    saved.connected = scriptProps.getProperty(CONNECTED_STATE_PROPERTY);
    saved.lastRun = userProps.getProperty(LAST_RUN_PROPERTY);
    hadMonthly = listMonthlyTriggers().length;
    var me = currentMailbox_();
    multiCheck_(results, 'current mailbox', me.indexOf('@') > 0, me);
    var header = openCollectorSpreadsheet_().getSheetByName('Invoices').getRange(1, 1, 1, INVOICE_HEADERS.length).getValues()[0];
    multiCheck_(results, 'Invoices has mailbox column', header[INVOICE_HEADERS.length - 1] === 'mailbox');

    Logger.log('testMultiMailbox step 2: connect and disconnect');
    var connected = connectMyMailbox();
    multiCheck_(results, 'connect turns on the monthly run', connected.connected && listMonthlyTriggers().length === 1, connected.message);
    multiCheck_(results, 'connect is recorded', !!readConnectedState_()[me]);
    var gone = disconnectMyMailbox();
    multiCheck_(results, 'disconnect removes it', !gone.connected && listMonthlyTriggers().length === 0);

    Logger.log('testMultiMailbox step 3: run page');
    var html = doGet({ parameter: { month: '2026-11' } }).getContent();
    multiCheck_(results, 'page shows this account', html.indexOf(me) >= 0);
    multiCheck_(results, 'page fills the month', /id="month"[^>]*value="2026-11"/.test(html));
    multiCheck_(results, 'page has the run button', html.indexOf('id="run"') >= 0);

    Logger.log('testMultiMailbox step 4: last run lines');
    writeLastRun_({ status: 'ok', month: '2026-11', mailbox: me, documents: 2, review: 1, draftUrl: 'https://mail.google.com/x' });
    var lines = myLastRun();
    multiCheck_(results, 'last run lines', lines[0] === 'STATUS=ok' && lines.indexOf('DOCUMENTS=2') > 0, lines.join(' | '));
    var text = doGet({ parameter: { view: 'status' } }).getContent();
    multiCheck_(results, '?view=status is plain text', text.indexOf('STATUS=ok') === 0, text.split('\n')[0]);
    var bad = doGet({ parameter: { run: 'november' } }).getContent();
    multiCheck_(results, '?run= checks the month', bad.indexOf('STATUS=error') === 0, bad.split('\n')[0]);

    Logger.log('testMultiMailbox step 5: pack mailboxes');
    writeSettingValue_('extra_mailboxes', me + ': someone@example.invalid');
    var pack = packMailboxes(me, getConfig());
    multiCheck_(results, 'own mailbox first, then the extra', pack[0] === me && pack[1] === 'someone@example.invalid', pack.join(', '));

    Logger.log('testMultiMailbox step 6: ?set_extra=');
    writeSettingValue_('extra_mailboxes', 'other@example.invalid: x@example.invalid');
    var extra = 'test-extra@' + me.slice(me.indexOf('@') + 1);
    var set = doGet({ parameter: { set_extra: extra } }).getContent();
    var cell = String(readSettingValue_('extra_mailboxes').value);
    multiCheck_(results, '?set_extra= adds this person\'s line', set.indexOf('STATUS=ok') === 0 && set.indexOf('EXTRA=' + extra) > 0, set.replace(/\n/g, ' | '));
    multiCheck_(results, 'other lines are kept', cell.indexOf('other@example.invalid: x@example.invalid') === 0 && cell.indexOf(me + ': ' + extra) > 0, cell);
    multiCheck_(results, 'status shows EXTRA=', doGet({ parameter: { view: 'status' } }).getContent().indexOf('EXTRA=' + extra) > 0);
    var refused = doGet({ parameter: { set_extra: 'someone@gmail.com' } }).getContent();
    multiCheck_(results, 'another domain is refused', refused.indexOf('STATUS=error') === 0, refused.split('\n')[1]);
    doGet({ parameter: { set_extra: 'none' } });
    multiCheck_(results, 'none removes the line', String(readSettingValue_('extra_mailboxes').value) === 'other@example.invalid: x@example.invalid');
  } catch (error) {
    multiCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
  } finally {
    try {
      if (saved.extras !== undefined) writeSettingValue_('extra_mailboxes', saved.extras);
      if (saved.connected) scriptProps.setProperty(CONNECTED_STATE_PROPERTY, saved.connected);
      else scriptProps.deleteProperty(CONNECTED_STATE_PROPERTY);
      if (saved.lastRun) userProps.setProperty(LAST_RUN_PROPERTY, saved.lastRun);
      else userProps.deleteProperty(LAST_RUN_PROPERTY);
      if (hadMonthly && !listMonthlyTriggers().length) installMonthlyTrigger();
      if (!hadMonthly) removeMonthlyTrigger();
      Logger.log('testMultiMailbox restored Settings, triggers, and properties');
    } catch (restoreError) {
      multiCheck_(results, 'restore', false, String(restoreError && restoreError.message ? restoreError.message : restoreError));
    }
  }
  var failed = results
    .filter(function (r) {
      return !r.ok;
    })
    .map(function (r) {
      return r.name + (r.detail ? ' (' + r.detail + ')' : '');
    });
  var pass = failed.length === 0;
  var detail = pass ? results.length + ' checks' : failed.join('; ');
  Logger.log('testMultiMailbox %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
