# Install Invoice Collector

Hebrew translation: `docs/INSTALL.he.md`. Update it when this file changes.

One Google Workspace user runs this inside the company account. Client names, ids, and emails stay in the Settings tab. The script does not send the accountant email. It only creates a Gmail draft.

## Several people in one domain: one central mailbox

The script reads only the Gmail of the account that installs it. When several people in the same Workspace domain receive invoices, install it once, on one central mailbox, and have a copy of every invoice delivered there. The result is one sheet, one Drive folder, and one draft to the accountant. Nobody else installs or runs anything.

### 1. Pick the mailbox

- It must be a user with its own Gmail mailbox (a Workspace license). A Google Group does not work: the script cannot read a group's mail.
- An existing shared office mailbox works and needs no new license.
- Do every step in this file signed in as that mailbox.

### 2. Copy invoices to it (admin, once)

Recommended: one content compliance rule. Employees change nothing and still get their mail as before.

1. Admin console → **Apps → Google Workspace → Gmail → Compliance → Content compliance → Configure**.
2. Apply it to the organizational unit of the people whose invoices are collected (or the top unit for everyone).
3. **Email messages to affect:** Inbound. Also tick Internal - receiving if invoices are sent from inside the domain.
4. **Expressions:** If ANY of the following match. Add expressions that describe invoice mail, for example the words `חשבונית`, `קבלה`, `invoice`, `receipt` in the subject or body. Keep them narrow.
5. **Also deliver to:** tick **Add more recipients** and add the central mailbox. Leave the normal delivery as it is.
6. Save. Admin changes can take a while to apply.

The central mailbox gets a copy of the original message, so the vendor stays the sender.

Privacy: the rule copies every message that matches, personal mail included. Keep the expressions narrow and tell the employees that the rule exists. Everything stays inside the company Workspace.

Other way: a Gmail filter per person with **Forward it to** the central mailbox. The admin must allow automatic forwarding first (it can be limited to internal addresses), Gmail asks the central mailbox to confirm the address once, and every person sets up their own filter. Whether the admin setting covers these filters was not checked: try it with one person before relying on it.

### 3. Check it with one mail

1. Have one person receive an invoice PDF from an outside address.
2. In the central mailbox, open the copy. The From line must show the vendor, not the employee. If it shows the employee, `vendor_whitelist` cannot match by sender, and the vendor is read from the document only.
3. After install (below), run **Test run (draft to me)** and check the row in `Invoices`.

### What changes in a run

- No code change.
- An invoice that reached two people arrives twice. The second copy is marked `DUPLICATE` and is left out of the merged PDF and the summary. A document with no document number is not caught this way: check the month for the same file twice.
- Share the spreadsheet and the `Invoices` folder with the people who need to see them.

## Copy the code

Use a browser profile that is signed in to the client account only (the central mailbox, when you use one). Another signed-in account can make Apps Script save and run as the wrong user.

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
