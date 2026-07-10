-- Internal master summary recipients for weekly franchisee invoice runs.

ALTER TABLE public.franchisee_invoice_run_settings
  ADD COLUMN IF NOT EXISTS summary_recipient_emails text[] NOT NULL DEFAULT ARRAY[]::text[];

COMMENT ON COLUMN public.franchisee_invoice_run_settings.summary_recipient_emails IS
  'Internal recipients for the master weekly invoice summary email. One summary is sent after a run creates/sends invoices.';
