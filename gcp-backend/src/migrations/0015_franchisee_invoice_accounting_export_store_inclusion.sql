ALTER TABLE public.franchisee_invoice_accounting_customers
  ADD COLUMN IF NOT EXISTS include_in_export boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.franchisee_invoice_accounting_customers.include_in_export IS
  'When false, the store is omitted from accounting CSV exports without affecting invoice generation or email delivery.';
