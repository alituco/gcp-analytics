# Franchisee Invoices

- Routes: `/app/analytics/franchisee-invoices`, `/app/analytics/royalty`
- Frontend: `src/features/franchiseeInvoices/`
- API: `/api/rusty/franchisee-invoices/admin/*`
- Backend: `franchiseeInvoiceAdmin.controller.ts`,
  `franchiseeInvoiceRun.service.ts`,
  `franchiseeInvoiceAccountingExport.service.ts`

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

## Verification

- Run backend tests, formatting, lint, typecheck, and build.
- Verify a full run attaches a non-empty CSV and records `attached` metadata.
- Verify a zero-row or failed export still sends the summary without an
  attachment and records the corresponding status.
- Verify the Royalty page still exports all eligible invoices for the selected
  period.
