# Franchisee Invoices

- Routes: `/app/analytics/franchisee-invoices`, `/app/analytics/royalty`
- Frontend: `src/features/franchiseeInvoices/`
- API: `/api/rusty/franchisee-invoices/admin/*`
- Backend: `franchiseeInvoiceAdmin.controller.ts`,
  `franchiseeInvoiceRun.service.ts`,
  `franchiseeInvoiceAccountingExport.service.ts`,
  `franchiseeInvoiceTestEmail.ts`

## Main Sources

- `public.plum_daily_store_sales`
- `public.franchisee_invoices`
- `public.franchisee_invoice_lines`
- `public.franchisee_billing_runs`

## Supporting Tables

- `public.franchisee_invoice_run_settings`
- `public.franchisee_invoice_accounting_export_settings`
- `public.franchisee_invoice_accounting_customers`
- `public.store_royalty_rates`
- `public.store_ad_fund_rates`
- `public.fiscal_periods`

## Weekly Run And Summary Email

- `startFranchiseeInvoiceScheduler` starts with the backend process. The enabled
  flag, local weekday, local time, timezone, and summary recipients come from
  `public.franchisee_invoice_run_settings`.
- `FRANCHISEE_INVOICE_SCHEDULER_ENABLED` is the process-level kill switch.
- A full scheduled or manual run with email delivery enabled sends one internal
  master summary to `summary_recipient_emails`. A store-only run does not send
  the master summary.
- The summary displays the billing run's persisted creation date and time in
  `America/Los_Angeles` (PST/PDT). The numeric run ID remains available in logs
  and billing-run metadata for technical troubleshooting.
- The summary attaches the combined Royalty and Advertising Fund CSV generated
  by `buildAccountingInvoiceCsv`. The email export is restricted to the invoice
  IDs in that run so a retry cannot re-export unrelated invoices from the same
  week.
- The Royalty page download remains period-wide and is not restricted to one
  invoice run.
- If the run-scoped export has no rows, the summary is sent without an
  attachment. If CSV generation fails, the summary is still sent, an operations
  alert is raised, and the export status is recorded in
  `public.franchisee_billing_runs.metadata`.

## Accounting CSV

- The attached file uses the same settings, fiscal label, columns, and combined
  fund format as the default download from `/app/analytics/royalty`.
- Filename format:
  `RT_Royalty_and_Advertising_Fund_<fiscal-label>_<week-end>.csv`.
- Only invoices in a delivered state and stores enabled for accounting export
  are eligible. Zero-value fund lines are omitted.

## Test Invoice Package

- Invoice admins can use **Send Test Run** in the Manual Run card to send a QA
  snapshot for the previous completed Monday-Sunday week. Both the frontend and
  `POST /api/rusty/franchisee-invoices/admin/runs/test-email` derive the current
  business date in `America/Los_Angeles`; the backend rejects a historical or
  future as-of date for this bulk-test endpoint.
- The package sends one production-shaped invoice email for each store that is
  currently eligible for production delivery, followed by one master summary.
  Every SMTP envelope is replaced with the single address entered in the modal;
  configured franchisee, CC, and summary recipient lists are never used.
- Eligibility still uses the real production configuration. A store with
  missing sales, disabled invoice email, or no active production recipient is
  reported as blocked instead of being made eligible by the test address.
- Subjects, HTML, text, preview invoice numbers, and CSV filenames are marked
  `TEST` / `DO NOT PAY`. The master summary uses the same renderer as production
  and attaches a `TEST_ONLY_` combined Royalty and Advertising Fund CSV built
  from all production-eligible in-memory previews. The CSV also prefixes its
  transaction IDs and replaces the account field with
  `TEST ONLY - DO NOT IMPORT` so it cannot be mistaken for a live import.
- Test preparation reads the current sales, rates, prior-period adjustments,
  recipients, accounting settings, and fiscal period. It does not create,
  replace, void, finalize, or mark sent any production invoice, line, document,
  delivery, or account-ledger record, and it does not pause or approve the
  weekly scheduler. Preview preparation uses one repeatable-read database
  snapshot so every store sees the same source state. The content can still
  differ from a later production run if source data or settings change.
- The only database write is an audit row in
  `public.franchisee_billing_runs` with `trigger_type = 'dry_run'`; its normal
  invoice and line counters remain zero. Metadata records the requester, target,
  period, idempotency key, content hashes, per-message delivery outcomes, and
  final result without storing the rendered invoice or CSV contents.
- A UUID idempotency key prevents retries from sending the package again. The
  POST creates the audit job and returns immediately. If that initial response
  is lost to a network or server failure, the browser retries the exact request
  with the same UUID until it recovers the accepted, running, or final result;
  4xx responses are not retried. The browser then polls
  `GET /api/rusty/franchisee-invoices/admin/runs/test-email/:testRunId` while
  keeping production-send controls locked. Only one test package
  can run at a time, the per-package limit is 60 invoice emails plus the
  summary, and the same address and period have a five-minute explicit-resend
  cooldown across admins.
- Test delivery runs in the backend process and writes audit heartbeats while it
  prepares and sends. It has a 20-minute work window and stops the batch after
  three consecutive delivery failures, so a degraded SMTP connection cannot
  work through all 61 possible messages one timeout at a time. A process restart
  does not resume an interrupted batch: status polling marks an expired
  25-minute heartbeat terminal (`partial` if any delivery was attempted,
  otherwise `failed`) to avoid duplicate or uncertain delivery.
- Set `FRANCHISEE_INVOICE_TEST_EMAIL_ALLOWLIST` to a comma-, semicolon-, or
  whitespace-separated list of exact addresses and/or `@domain` entries to
  replace the permitted test destinations. When it is unset, destinations are
  restricted to `@galacapitalpartners.com` and `@dashboard360.cloud`.

## Verification

- Run backend tests, formatting, lint, typecheck, and build.
- Verify a full run attaches a non-empty CSV and records `attached` metadata.
- Verify a zero-row or failed export still sends the summary without an
  attachment and records the corresponding status.
- Verify the Royalty page still exports all eligible invoices for the selected
  period.
- Verify a test package reaches only the chosen inbox, every message has the
  `TEST` banner, and the summary CSV filename starts with `TEST_ONLY_`.
- Compare production invoice, line, document, delivery, ledger, settings, rate,
  and recipient rows before and after a test package; they must be unchanged.
  Exactly one `dry_run` billing audit row may be added.
- Retry the same idempotency key and verify no email is resent. Confirm missing
  data/recipient stores and partial SMTP failures are reported in the modal and
  dry-run audit metadata.
