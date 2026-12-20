# TASKS.md — do one task per session, mark ✅ when done

## Phase 0 — Setup
- [x] 0.1 Create repo structure (`src/`, `tests/fixtures/`, `worker/`), `clasp` project bound to a test Google account. Done when: `clasp push` works. ✅
- [x] 0.2 Create the Sheet with tabs `Invoices, RunLog, Comparison, AnswerKey, Settings` + `config.js` that reads Settings. Done when: `getConfig()` returns all keys. ✅
- [x] 0.3 Test data: 8 fictional fixtures in `tests/fixtures/` plus `expected.json`. Regenerate with `python scripts/generate_fixtures.py`. On the test account, `npm run push:dev` then run `sendTestFixtures`. ✅

## Phase 1 — Pipeline skeleton (no extraction yet)
- [x] 1.1 `gmail.js`: search by month + queries, skip processed. Done when: lists test messages. ✅
- [x] 1.2 `drive.js`: save originals to `Invoices/YYYY-MM/` with naming rule; email body → PDF. Done when: all test files appear, unchanged. ✅
- [x] 1.3 Labels + idempotency. Done when: second run creates 0 new files. ✅
- [x] 1.4 `RunLog` + batching for the 6-minute limit. Done when: run logs counts and resumes. ✅

## Phase 2 — Text + extraction
- [x] 2.1 `ocr.js`: text layer first, Drive OCR fallback (Hebrew). Done when: text returned for all fixture types. ✅
- [x] 2.2 `extract.js` (pure): total, date, doc_number, vendor_id, VAT, doc_type, allocation_number + confidence. Done when: unit tests pass on fixtures. ✅
- [x] 2.3 Validation rules + statuses. Done when: bad samples get REVIEW with a reason. ✅
- [x] 2.4 Write rows to `Invoices`. Done when: sheet filled for test month. ✅

## Phase 3 — Real month (tuning)
- [x] 3.1 Fill `AnswerKey` manually for last month (steps in `docs/INSTALL.md`, rows pair by `source`). ✅ November 2026: 7 documents, 100% on every field (checked against the document text; small sample, mostly test documents).
- [x] 3.2 Accuracy report: compare `Invoices` vs `AnswerKey` per field. Done when: % per field shown. ✅
- [x] 3.3 Improve rules in `RULES.md`/Settings until MVP criteria met. ✅ Skipped by owner's decision. MVP accuracy checked on November 2026 only (7 documents, 100%); run time for 100 documents was not measured.

## Phase 4 — Output
- [x] 4.1 Monthly summary + merged PDF (copies only). ✅
- [x] 4.2 Gmail draft to accountant (never send). ✅
- [x] 4.3 Monthly time trigger + error email to owner only. ✅

## Phase 5 — Local AI mode (optional)
- [ ] 5.1 Export REVIEW docs to `queue/`.
- [ ] 5.2 `worker/` Python: pull queue, Tesseract/Ollama Qwen3-VL extract JSON, write back + tokens.
- [ ] 5.3 `compare` mode + `Comparison` sheet (accuracy, time, tokens, manual work).

## Phase 6 — First install
- [x] 6.1 `install()`: sheet tabs, Settings defaults, Gmail labels, Drive folder. Idempotent. Asks only for owner and accountant emails. ✅
- [x] 6.2 Sheet menu: Install / Run this month / Test run (draft to me) / trigger on / off. Test run is a limited batch and never sends. ✅
- [x] 6.3 `docs/INSTALL.md` for a Workspace user, including admin checks and the Advanced Drive service. ✅
- [x] 6.4 Production `clasp push` excludes `src/dev`. `testPhase6` covers the menu, a second install, and a self-addressed draft. ✅

## Phase 7 — Audit fixes (2026-12-20)
- [x] 7.1 A month larger than `batch_size` continues by itself (RunLog `partial`, next batch in 1 minute). Summary, PDF and draft only when nothing is left. A run that does not move forward fails with an owner mail. ✅
- [x] 7.2 A new invoice in a thread that already has `invoices/processed` is collected. A thread is labeled only when every planned message in it is done. ✅
- [x] 7.3 REVIEW and DUPLICATE rows say why in `notes`. ✅
- [x] 7.4 Manifest asks for `script.external_request`, so invoice links can be fetched. A fetch error is written into the row's note. ✅ Existing copies must approve the new permission once.

## Phase 8 — Several mailboxes, one pack (2026-12-20)
- [x] 8.1 Settings `mailboxes`, column `mailbox` in `Invoices` and `RunLog`. Empty list works as before. ✅
- [x] 8.2 Each listed mailbox collects itself under its own trigger. The owner publishes one pack once all have collected; rechecks hourly, error mail after 24 hours. ✅
- [x] 8.3 Connect page (web app, runs as the person) and **Mailbox status** in the menu. ✅
- [x] 8.4 The month folder is found from the `Invoices` folder or from last month's folder, so the next month no longer fails. ✅
Checked by unit tests and `testMultiMailbox()`; not yet run with a second real mailbox.
- [x] 8.5 Body search fixed: the default had `"סה\"כ לתשלום"`, and Gmail has no `\"` escape, so the whole body line found nothing. Now `"סה״כ לתשלום"`; every default line ends with `-from:me` so the office's own payment demands are not collected. Setup and Reset month replace that old default, and Reset month no longer overwrites a search the office tuned. `mailboxes` also accepts commas. ✅
- [x] 8.6 Each person runs for themselves: their mailbox, their pack (`YYYY-MM_name_merged.pdf`), their draft, duplicates judged within their own rows. `mailboxes` and the owner's wait are replaced by `extra_mailboxes`. The web app is a run page (month, run now, refresh, connect) with a `KEY=value` result for the `eb-invoice-collector` skill. ✅
- [x] 8.7 `?set_extra=a@x,b@x` (or `none`) lets each person set only their own `extra_mailboxes` line from the run link, same domain only; `?view=status` and the answer show `EXTRA=` and `NOT_CONNECTED=` for the skill. ✅
