# RULES.md — extraction rules (later moved to Settings sheet)

## Normalization (before any match)
- Remove RTL/LTR marks (U+200E, U+200F, U+202A–U+202E).
- Unify quotes: ״ " ” “ → `"`; ׳ ' → `'`. So `סה״כ` = `סה"כ`.
- Collapse whitespace; unify digits; remove thousands separators when parsing (`1,234.50` → 1234.50).
- OCR may reverse Hebrew word order — match keywords in both orders where cheap.

## Document type
| Type | Keywords |
|---|---|
| tax_invoice_receipt | חשבונית מס קבלה, חשבונית מס/קבלה, tax invoice receipt |
| tax_invoice | חשבונית מס, tax invoice, חשבונית |
| receipt | קבלה, receipt |
| credit_note | חשבונית זיכוי, זיכוי, credit note |
| not_invoice | הצעת מחיר, quote, newsletter, promotion, "הזמנה התקבלה" without amounts |
Check longest match first.
- A line that starts with a type phrase is a title and wins over a phrase found anywhere.
- Plain English `Invoice` → tax_invoice, but only as a title: a line that starts with it (`Invoice #10482`), or the first line or a company line that ends with it (`Acme LLC Invoice`). "We will send the invoice" does not count.

## Total
- Keywords (priority order): `סה"כ לתשלום`, `סכום לתשלום`, `סה"כ כולל מע"מ`, `סה"כ לזיכוי`, `סה"כ`, `Total due`, `Amount due`, `Total`.
- Take the number on the same line or the next line. If several, prefer the largest near the keyword.

## Before VAT / VAT
- Before: `סה"כ לפני מע"מ`, `סכום לפני מע"מ`, `Subtotal`.
- VAT: `מע"מ`, `VAT` (+ optional `18%`).
- Check: total ≈ before × 1.18 (±1 ₪). If only total exists → before = total / 1.18 (mark as estimated).

## Date
- Patterns: `DD/MM/YYYY`, `DD.MM.YYYY`, `DD-MM-YY`, `YYYY-MM-DD`. Israeli order = day first.
- English month names too: `Nov 02, 2026`, `November 2, 2026`, `2 Nov 2026`. Stored as `DD/MM/YYYY`. They are never read as amounts.
- With no date keyword, use the first date in the target month on any line (a line may hold several, e.g. a renewal date and a billing period).
- Prefer near `תאריך`, `תאריך הפקה`, `Date`, `Invoice date`. Must fall in or near the target month.
- On a line with several dates, take the date right after the label (`Renews on Dec 02 … Invoice date Nov 02` → Nov 02).
- The month a document belongs to is the month its **mail arrived** (`mail_date`), so each mail is in one month's pack: a bill dated 31/10 that came on 02/11 is in November. With no mail date, the document's date decides.
- A document dated neither in the month nor in the one before → REVIEW.

## Document number
- Near `מס' חשבונית`, `חשבונית מס מספר`, `מספר מסמך`, `מס' מסמך`, `קבלה מספר`, `Invoice #`, `Invoice No`, `Invoice reference`, `Invoice number`, `Receipt number`, `הצעת מחיר`, `מספר`, `Quote`.
- A document number is digits, or letters, digits, and dashes (`10482`, `INV-44190`, `Q-17`, `A7E7515791`, `C765TNO0-0008`, `2392-6189-7039`).
- A receipt takes the number after `Receipt number` / `מספר קבלה`, not the invoice number it pays.

## Vendor ID
- `ח.פ`, `ע.מ`, `עוסק מורשה`, `ח"פ` followed by 9 digits. Exclude the company's own ID (from Settings).

## Allocation number
- Near `מספר הקצאה`, `מס' הקצאה`. Threshold from Settings (confirm with accountant).

## Vendor name
1. Vendor whitelist by sender email/domain (Settings).
2. Else first strong line at top of doc.
3. Else, in a file with several documents, the vendor found on another document in the same file.
4. Else sender display name.
- A line that is only `Invoice` or `Receipt` is a title, not a vendor. `PBC`, `LLP`, `PLC`, `Limited`, `Corporation` mark a company line like `Ltd`, `Inc`, `LLC`, `בע"מ`.
- A document word at the end of the vendor line is dropped: `Acme LLC Invoice` → `Acme LLC`.

## Duplicates
- Rows of every mailbox are compared, in sheet order: the first row is the original, a later one is DUPLICATE and its note names the first mailbox (`duplicate: same file, first in elad@…`). So an invoice that reached several people goes to the accountant once.
- Same saved file → DUPLICATE. Drive keeps one file for the same name and bytes; a file split into documents is compared page range by page range.
- Same vendor id and document number → DUPLICATE.
- No vendor id (foreign vendors): same document type, number and total → DUPLICATE. The vendor name is not compared, because without a printed name it is the sender's display name, which differs between mailboxes. An invoice and its receipt have their own numbers and stay two rows.
- A DUPLICATE or NOT_INVOICE row is never the original, so when the first mailbox runs again its row stays the original.

## Several invoices in one file
- More than one tax invoice number on title lines of one document → REVIEW, `several invoices in one file: …`. The file is not split and no page is removed: a person decides on the review page.
- Not counted: the same number again (a copy, the next page), a line with an amount (a list of paid invoices), a receipt, a credit note's own number.
- A file whose saved text has page breaks and a title on each invoice is still split into a row per invoice, as before, and is not marked.
- A decision a person already made stays.

## Links in the email
- A message with an invoice attachment (PDF, JPG, PNG) is not followed through its links: they are copies.
- Image links and a bare `/download` page are not invoice links.

## Confidence (simple scoring)
+0.25 total found, +0.2 date in month or the one before, +0.15 doc_number, +0.15 vendor_id, +0.15 VAT check passes, +0.1 known vendor.
< 0.7 → REVIEW.

## Vendor-specific rules
Add per vendor when a pattern repeats (e.g. specific layout, fixed keyword). Format:
| vendor | sender | rule | example |
|---|---|---|---|
