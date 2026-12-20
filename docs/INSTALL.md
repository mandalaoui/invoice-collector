# Install Invoice Collector

Hebrew translation: `docs/INSTALL.he.md`. Update it when this file changes.

One Google Workspace user runs this inside the company account. Client names, ids, and emails stay in the Settings tab. The script does not send the accountant email. It only creates a Gmail draft.

## Copy the code

Use a browser profile that is signed in to the client account only. Another signed-in account can make Apps Script save and run as the wrong user.

1. On the machine with this repo, run `npm run build:client`. It writes `dist/Code.gs` and `dist/appsscript.json`. Nothing under `src/dev` is included.
2. In that browser profile, open script.google.com and create a project.
3. Open `Code.gs`, replace all of it with `dist/Code.gs`, and save.
4. **Project Settings → Show "appsscript.json" manifest file in editor.** Open `appsscript.json`, replace it with `dist/appsscript.json`, and save.

## Admin, once

1. Admin console → **Apps → Google Workspace → Drive and Docs → Google Apps Script**. Turn Apps Script **on** for the people who will run it.
2. Admin console → **Apps → Google Workspace Marketplace apps → Settings**. Allow users to install **internal** apps.

## Advanced Drive service

The pasted manifest already turns on the **Drive API**, version **v2**, identifier `Drive`. In the editor, open **Services** and confirm that line is there. The script uses it to read scans. It does not send files out of the company Drive.

## First run

1. Open the spreadsheet named **Invoice Collector**. If it is not there yet, in the editor run `install` once and authorize Sheets, Drive, Gmail, and external requests. External requests are used only to download an invoice PDF from a link in a vendor's mail; nothing from the company is sent with it.
2. Reload the sheet. Use the menu **Invoice Collector → Install**.
3. When owner or accountant is empty, Install asks for those two addresses and nothing else. Put the company name, company id, and month in Settings yourself.
4. Install creates the tabs, the default Settings rows, the Gmail labels `invoices/processed` and `invoices/review`, and a My Drive folder named `Invoices`. Run it again: it keeps existing rows, labels, and that folder.

## Several mailboxes, one pack

Use this when invoices arrive in more than one office mailbox. Each mailbox is read by a trigger that runs as its own person. The owner's run makes one summary, one merged PDF, and one draft. With one mailbox, leave `mailboxes` empty and skip this section.

### Owner, once

1. Do the steps above (copy the code, admin, first run) signed in as the owner, the address in `owner_email`. Install saves the `Invoices` folder in `invoices_folder_id`.
2. In Settings, `mailboxes`: one address per line, every mailbox to collect. Add the owner's own address too if invoices arrive there.
3. Share the **Invoice Collector** spreadsheet and the **Invoices** folder with every listed person as **Editor**. Do not share the script project for editing: whoever can edit the code can read the mail of everyone who connected.
4. In the script editor: **Deploy → New deployment → Select type → Web app**. Execute as: **User accessing the web app**. Who has access: **Anyone within** the domain. Deploy, and copy the web app URL. That is the connect link.
5. In the sheet: **Invoice Collector → Turn monthly trigger on**. This is the owner's run: it collects the owner's mailbox when it is listed, and makes the pack.

### Each listed person, once

1. Open the connect link, signed in to the work account.
2. Approve the Google permissions. They let the script read this mailbox, save copies to the shared folder, and write the sheet. It sends no mail.
3. Click **חבר את התיבה שלי** (connect my mailbox). The page says when the monthly run is.

If the page says there is no access, the owner shares the sheet and the folder (owner step 3) or adds the address to `mailboxes`. If Google says you need access to the script itself, the owner shares the script project as **Viewer** only.

### Every month

- On day 2 at 08:00 each connected mailbox collects itself, in batches when needed. Runs wait for each other, so two mailboxes never write the sheet at the same time.
- The owner's run makes the pack once every listed mailbox has collected the month. Until then RunLog shows `waiting` and it checks again every hour. After 24 hours the owner gets an error mail naming the mailboxes that did not finish.
- An invoice that reached two people is marked `DUPLICATE`. The `mailbox` column shows which mailbox each row came from.
- **Invoice Collector → Mailbox status** shows who is connected, who has collected the month, and the connect link.
- **Run this month** by a listed person collects that person's mailbox only. A collector sends no mail; the owner hears about failures.

### After a code update

Paste the new code as usual (next section). Monthly triggers use the new code at once. The connect page does not: **Deploy → Manage deployments → Edit → Version: New version**. When an update asks for a new permission, each person opens the connect link again and approves it. Until then their run fails and Mailbox status shows them as not collected.

## Updating an existing copy

Paste the new `dist/Code.gs` and `dist/appsscript.json` the same way. When the manifest asks for a new permission, run any menu item once and approve it.

## After install

- **Test run (draft to me)** uses at most 3 documents. The draft is addressed to you. Nothing is sent. The file is `__test_run_YYYY-MM.pdf`. `YYYY-MM_merged.pdf` is left as it is.
- **Run this month** saves the month in batches of `batch_size` messages. While messages are left, RunLog shows `partial` and the next batch starts by itself about a minute later. The run that finishes the month builds the full pack and a draft to the accountant. A person sends that draft. If the run fails, the error mail goes only to the owner.
- **Turn monthly trigger on** runs on day 2 at 08:00, Asia/Jerusalem. **Turn monthly trigger off** removes it.

The copy that a client uses does not include the `dev` test functions. Those stay on the development account.

## Fill AnswerKey (accuracy check)
1. In `Invoices`, copy the month's rows (columns `vendor_name` to `status`) and paste values only (Ctrl+Shift+V) into `AnswerKey` under the header row. Both tabs have the same columns.
2. Open each `file_link` and correct every wrong cell to what the document says. Leave a field empty when the document has none (no VAT on a foreign invoice).
3. Delete rows that are not a separate real document (`DUPLICATE`, `NOT_INVOICE`). Add a row for a real invoice the run missed.
4. Keep `source` as copied: each answer row is paired with the `Invoices` row that has the same `source`.
5. Run `runThisMonth`. `Comparison` shows the percent of correct values per field. `confidence` and `status` are not scored.
