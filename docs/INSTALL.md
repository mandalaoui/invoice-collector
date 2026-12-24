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

## Several people, each their own pack

Whoever runs the collector has their own mailbox read and gets the draft in their own Gmail. Each person's pack holds only their own invoices. Everyone writes to the same sheet and the same `Invoices` folder; the `mailbox` column shows whose row it is.

### Owner, once

1. Do the steps above (copy the code, admin, first run). Install saves the `Invoices` folder in `invoices_folder_id`.
2. Share the **Invoice Collector** spreadsheet and the **Invoices** folder with each person as **Editor**. Do not share the script project for editing: whoever can edit the code can read the mail of everyone who runs it.
3. In the script editor: **Deploy → New deployment → Select type → Web app**. Execute as: **User accessing the web app**. Who has access: **Anyone within** the domain. Deploy, and copy the web app URL. That is the run page.

### Each person

Open the run page signed in to the work account and approve the Google permissions once. Then:

- **הרץ עכשיו** (run now) collects the month in the box (default: last month) from this mailbox and makes this person's summary, merged PDF (`YYYY-MM_name_merged.pdf`) and draft. The result block shows `STATUS=ok`, the number of documents, and links to the draft and the PDF. A long month runs in batches: `STATUS=partial`, and **רענן סטטוס** (refresh) shows when it is done. When Drive's OCR quota is reached, the batch stops as `partial` with a `NOTE=` and the next one starts 10 minutes later. `STATUS=stalled` means no batch ran for 15 minutes: press **הרץ עכשיו** again for the same month and it continues from where it stopped.
- **חבר הרצה חודשית** (connect) turns on this person's run on day 2 at 08:00 for the previous month. **נתק** turns it off.
- Add `?month=2026-11` to the link to open it with a month filled in.
- For tools: `?run=2026-11` runs that month and answers in plain text with the same `KEY=value` lines; `?view=status` shows the last run. The page itself sits in a Google frame that browser tools cannot read.
- Review page: `?view=review_page&month=2026-11` shows one card per file of the person's pack that was marked for review: the file itself beside what was read, and the buttons "חשבונית", "לא חשבונית", "השאר לבדיקה". A button sets that row's `status` in the sheet; when every file is decided the page makes the pack again (merged PDF and the same draft, no Gmail, no OCR, no mail). The draft and the run report link it once the run page has been opened after the update.

The skill `eb-invoice-collector` does the same from Claude: it opens the run page, runs the month, and checks that the draft is ready.

### Adding another mailbox to someone's pack

In Settings, `extra_mailboxes`, one line per person:

```
office@example.co.il: elad@example.co.il
```

Or let each person set their own line from the run link: `?set_extra=elad@example.co.il,bar@example.co.il` (and `?set_extra=none` to clear it). It changes only the visitor's own line, accepts only addresses of the same domain, and answers with `EXTRA=` and, for extra mailboxes whose owners have not connected their monthly run, `NOT_CONNECTED=`. `?view=status` shows the same lines. The skill does this when asked which mailboxes to include.

The office's pack then also holds Elad's invoices for the month. Elad's mailbox is still read only by Elad's own runs (his run page or his monthly run): that is his permission. If he has not collected the month yet, the result shows `MISSING=elad@...`.

### After a code update

Paste the new code as usual (next section), then update the existing web app deployment to a new version, keeping the same link: **Deploy → Manage deployments → Edit → Version: New version**. Until then the run page serves the old code. The executions page labels every past run with the deployment's current version, so it does not show which code a run used. When an update asks for a new permission, each person opens the run page again and approves it.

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
