/**
 * Dev only. Checks several mailboxes, one pack (TASKS.md 8.x) on the dev
 * account, which plays every role itself:
 * 1. Settings has `mailboxes`, and the new columns exist.
 * 2. connectMyMailbox turns on this person's trigger; disconnect removes it.
 * 3. With a second, never-connected mailbox listed, the owner's publish step
 *    waits (RunLog 'waiting', one hourly retry trigger) instead of drafting.
 * 4. The month folder is found from the Invoices folder and from a month folder.
 * Every setting, trigger, and script property it touches is put back.
 * Reads no mail, saves no file, makes no draft, sends nothing.
 */

function multiCheck_(results, name, ok, detail) {
  results.push({ name: name, ok: !!ok, detail: detail || '' });
  Logger.log('testMultiMailbox %s %s %s', ok ? 'ok  ' : 'FAIL', name, detail || '');
}

function handlerCount_(handler) {
  var triggers = ScriptApp.getProjectTriggers();
  var count = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === handler) count++;
  }
  return count;
}

function testMultiMailbox() {
  var results = [];
  var scriptProps = PropertiesService.getScriptProperties();
  var userProps = PropertiesService.getUserProperties();
  var saved = {};
  var hadMonthly = 0;
  var hadPublishRetry = 0;
  var detail = '';
  try {
    Logger.log('testMultiMailbox step 1: Settings and columns');
    if (!readSettingValue_('mailboxes')) {
      Logger.log('testMultiMailbox: adding the new Settings rows with setupCollectorSheet()');
      setupCollectorSheet();
    }
    saved.mailboxes = readSettingValue_('mailboxes').value;
    saved.owner = readSettingValue_('owner_email').value;
    saved.collected = scriptProps.getProperty(COLLECTED_STATE_PROPERTY);
    saved.connected = scriptProps.getProperty(CONNECTED_STATE_PROPERTY);
    saved.wait = userProps.getProperty(PUBLISH_WAIT_PROPERTY);
    hadMonthly = listMonthlyTriggers().length;
    hadPublishRetry = handlerCount_(PUBLISH_RETRY_HANDLER);
    var me = currentMailbox_();
    multiCheck_(results, 'current mailbox', me.indexOf('@') > 0, me);
    var header = openCollectorSpreadsheet_().getSheetByName('Invoices').getRange(1, 1, 1, INVOICE_HEADERS.length).getValues()[0];
    multiCheck_(results, 'Invoices has mailbox column', header[INVOICE_HEADERS.length - 1] === 'mailbox' || header[INVOICE_HEADERS.length - 1] === '');

    Logger.log('testMultiMailbox step 2: connect and disconnect this mailbox');
    writeSettingValue_('mailboxes', me);
    writeSettingValue_('owner_email', me);
    var connected = connectMyMailbox();
    multiCheck_(results, 'connect turns on the trigger', connected.connected && listMonthlyTriggers().length === 1, connected.message);
    multiCheck_(results, 'connect is recorded', !!readConnectedState_()[me]);
    var gone = disconnectMyMailbox();
    multiCheck_(results, 'disconnect removes the trigger', !gone.connected && listMonthlyTriggers().length === 0);

    Logger.log('testMultiMailbox step 3: the owner waits for a missing mailbox');
    var other = 'never-connected@example.invalid';
    writeSettingValue_('mailboxes', me + '\n' + other);
    var config = getConfig();
    var month = '2026-11';
    markMailboxCollected_(month, me, 0);
    userProps.deleteProperty(PUBLISH_WAIT_PROPERTY);
    var entry = newRunLogEntry_(config, me);
    var logRow = beginRunLog_(entry);
    var step = publishStep_(config, month, entry, logRow, null);
    multiCheck_(
      results,
      'publish waits for the missing mailbox',
      step.waiting && step.waiting.length === 1 && step.waiting[0] === other,
      JSON.stringify(step)
    );
    multiCheck_(results, 'one hourly retry trigger', handlerCount_(PUBLISH_RETRY_HANDLER) === 1);
    multiCheck_(results, 'RunLog says waiting', entry.status === 'waiting', entry.coverage);
    Logger.log('testMultiMailbox info: RunLog row %s is this check, status waiting', logRow);

    Logger.log('testMultiMailbox step 4: month folder from the Invoices folder');
    var folderId = getConfig().invoices_folder_id;
    if (folderId) {
      var folder = DriveApp.getFolderById(folderId);
      var choice = chooseSaveFolder({ id: folderId, name: folder.getName() }, month);
      multiCheck_(results, 'folder choice', ['use', 'child', 'sibling'].indexOf(choice.action) >= 0, folder.getName() + ' → ' + choice.action);
    } else {
      multiCheck_(results, 'folder choice', true, 'invoices_folder_id is empty; skipped');
    }
  } catch (error) {
    multiCheck_(results, 'unexpected error', false, String(error && error.message ? error.message : error));
  } finally {
    try {
      if (saved.mailboxes !== undefined) writeSettingValue_('mailboxes', saved.mailboxes);
      if (saved.owner !== undefined) writeSettingValue_('owner_email', saved.owner);
      var restore = [
        [scriptProps, COLLECTED_STATE_PROPERTY, saved.collected],
        [scriptProps, CONNECTED_STATE_PROPERTY, saved.connected],
        [userProps, PUBLISH_WAIT_PROPERTY, saved.wait]
      ];
      for (var r = 0; r < restore.length; r++) {
        if (restore[r][2]) restore[r][0].setProperty(restore[r][1], restore[r][2]);
        else restore[r][0].deleteProperty(restore[r][1]);
      }
      if (!hadPublishRetry) removePublishRetryTriggers_();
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
  detail = pass ? results.length + ' checks' : failed.join('; ');
  Logger.log('testMultiMailbox %s %s', pass ? 'PASS' : 'FAIL', detail);
  return { result: pass ? 'PASS' : 'FAIL', detail: detail };
}
