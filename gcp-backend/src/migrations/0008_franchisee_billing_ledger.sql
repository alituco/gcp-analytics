-- Outgoing franchisee royalty/ad-fund invoice ledger.
--
-- This schema intentionally snapshots the sales/rate values used on each
-- invoice line. Sent invoices should not be mutated; if Plum sales change
-- later, the next invoice gets a prior_period_adjustment line that references
-- the previously billed line and carries the delta/credit.

CREATE TABLE IF NOT EXISTS public.franchisee_billing_runs (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  trigger_type text NOT NULL DEFAULT 'manual',
  status text NOT NULL DEFAULT 'queued',
  invoice_period_start date NOT NULL,
  invoice_period_end date NOT NULL,
  lookback_start_date date NOT NULL,
  lookback_end_date date NOT NULL,
  requested_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  started_at timestamp with time zone,
  finished_at timestamp with time zone,
  invoices_created integer NOT NULL DEFAULT 0,
  invoices_sent integer NOT NULL DEFAULT 0,
  sales_rows_examined integer NOT NULL DEFAULT 0,
  invoice_lines_created integer NOT NULL DEFAULT 0,
  adjustment_lines_created integer NOT NULL DEFAULT 0,
  error_text text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_billing_runs_trigger_type_chk
    CHECK (trigger_type IN ('manual', 'scheduled', 'dry_run', 'backfill')),
  CONSTRAINT franchisee_billing_runs_status_chk
    CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'canceled')),
  CONSTRAINT franchisee_billing_runs_period_order_chk
    CHECK (invoice_period_start <= invoice_period_end),
  CONSTRAINT franchisee_billing_runs_lookback_order_chk
    CHECK (lookback_start_date <= lookback_end_date),
  CONSTRAINT franchisee_billing_runs_nonnegative_counts_chk
    CHECK (
      invoices_created >= 0
      AND invoices_sent >= 0
      AND sales_rows_examined >= 0
      AND invoice_lines_created >= 0
      AND adjustment_lines_created >= 0
    )
);

CREATE INDEX IF NOT EXISTS franchisee_billing_runs_brand_created_idx
  ON public.franchisee_billing_runs (brand_key, created_at DESC);

CREATE INDEX IF NOT EXISTS franchisee_billing_runs_brand_period_idx
  ON public.franchisee_billing_runs (brand_key, invoice_period_start, invoice_period_end);

CREATE INDEX IF NOT EXISTS franchisee_billing_runs_status_created_idx
  ON public.franchisee_billing_runs (status, created_at DESC);

COMMENT ON TABLE public.franchisee_billing_runs IS
  'Weekly/outgoing franchisee billing job audit rows. Lookback dates describe the rescrape/recalc window used to catch credits and adjustments.';


CREATE TABLE IF NOT EXISTS public.franchisee_invoices (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  franchisee_id bigint NOT NULL
    REFERENCES public.franchisees(id) ON DELETE RESTRICT,
  billing_run_id bigint
    REFERENCES public.franchisee_billing_runs(id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  invoice_period_start date NOT NULL,
  invoice_period_end date NOT NULL,
  issue_date date NOT NULL DEFAULT CURRENT_DATE,
  due_date date,
  status text NOT NULL DEFAULT 'draft',
  currency_code text NOT NULL DEFAULT 'USD',
  net_sales_basis numeric(14,2) NOT NULL DEFAULT 0,
  gross_sales_basis numeric(14,2) NOT NULL DEFAULT 0,
  royalty_amount numeric(14,2) NOT NULL DEFAULT 0,
  ad_fund_amount numeric(14,2) NOT NULL DEFAULT 0,
  adjustment_amount numeric(14,2) NOT NULL DEFAULT 0,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  amount_paid numeric(14,2) NOT NULL DEFAULT 0,
  balance_due numeric(14,2) NOT NULL DEFAULT 0,
  finalized_at timestamp with time zone,
  sent_at timestamp with time zone,
  voided_at timestamp with time zone,
  external_accounting_id text,
  notes text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoices_scope_uq UNIQUE (id, brand_key, franchisee_id),
  CONSTRAINT franchisee_invoices_status_chk
    CHECK (status IN ('draft', 'finalized', 'sent', 'partially_paid', 'paid', 'voided', 'failed')),
  CONSTRAINT franchisee_invoices_period_order_chk
    CHECK (invoice_period_start <= invoice_period_end),
  CONSTRAINT franchisee_invoices_due_date_chk
    CHECK (due_date IS NULL OR due_date >= issue_date),
  CONSTRAINT franchisee_invoices_currency_code_chk
    CHECK (currency_code ~ '^[A-Z]{3}$'),
  CONSTRAINT franchisee_invoices_nonnegative_basis_chk
    CHECK (
      net_sales_basis >= 0
      AND gross_sales_basis >= 0
      AND royalty_amount >= 0
      AND ad_fund_amount >= 0
      AND amount_paid >= 0
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS franchisee_invoices_brand_invoice_number_uq
  ON public.franchisee_invoices (brand_key, invoice_number);

CREATE INDEX IF NOT EXISTS franchisee_invoices_brand_period_idx
  ON public.franchisee_invoices (brand_key, invoice_period_start, invoice_period_end);

CREATE INDEX IF NOT EXISTS franchisee_invoices_franchisee_created_idx
  ON public.franchisee_invoices (franchisee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS franchisee_invoices_billing_run_idx
  ON public.franchisee_invoices (billing_run_id);

CREATE INDEX IF NOT EXISTS franchisee_invoices_status_created_idx
  ON public.franchisee_invoices (status, created_at DESC);

COMMENT ON TABLE public.franchisee_invoices IS
  'Outgoing royalty/ad-fund invoices sent to franchisees. Totals are cached for fast display; invoice lines remain the immutable audit detail.';


CREATE TABLE IF NOT EXISTS public.franchisee_invoice_lines (
  id bigserial PRIMARY KEY,
  invoice_id bigint NOT NULL,
  brand_key text NOT NULL,
  franchisee_id bigint NOT NULL,
  store_id bigint
    REFERENCES public.stores(id) ON DELETE RESTRICT,
  store_key_snapshot text,
  store_name_snapshot text,
  business_date date,
  line_type text NOT NULL,
  fee_type text NOT NULL,
  description text,
  source_sales_table text NOT NULL DEFAULT 'plum_daily_store_sales',
  source_sales_id bigint
    REFERENCES public.plum_daily_store_sales(id) ON DELETE SET NULL,
  source_sales_source text,
  source_sales_scraped_at timestamp with time zone,
  source_sales_updated_at timestamp with time zone,
  source_sales_no_data boolean,
  trans_count_snapshot integer,
  net_sales_snapshot numeric(14,2) NOT NULL DEFAULT 0,
  gross_sales_snapshot numeric(14,2) NOT NULL DEFAULT 0,
  tax_snapshot numeric(14,2) NOT NULL DEFAULT 0,
  prior_invoice_line_id bigint
    REFERENCES public.franchisee_invoice_lines(id) ON DELETE RESTRICT,
  prior_net_sales_snapshot numeric(14,2),
  prior_line_amount numeric(14,2),
  net_sales_delta numeric(14,2) NOT NULL DEFAULT 0,
  rate_bps integer,
  rate_effective_start_date date,
  rate_effective_end_date date,
  line_amount numeric(14,2) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_lines_invoice_scope_fkey
    FOREIGN KEY (invoice_id, brand_key, franchisee_id)
    REFERENCES public.franchisee_invoices(id, brand_key, franchisee_id)
    ON DELETE CASCADE,
  CONSTRAINT franchisee_invoice_lines_line_type_chk
    CHECK (line_type IN ('current_charge', 'prior_period_adjustment', 'manual_adjustment')),
  CONSTRAINT franchisee_invoice_lines_fee_type_chk
    CHECK (fee_type IN ('royalty', 'ad_fund', 'manual')),
  CONSTRAINT franchisee_invoice_lines_store_day_required_chk
    CHECK (
      line_type = 'manual_adjustment'
      OR (
        store_id IS NOT NULL
        AND store_key_snapshot IS NOT NULL
        AND store_name_snapshot IS NOT NULL
        AND business_date IS NOT NULL
      )
    ),
  CONSTRAINT franchisee_invoice_lines_prior_ref_chk
    CHECK (
      (line_type = 'prior_period_adjustment' AND prior_invoice_line_id IS NOT NULL)
      OR (line_type <> 'prior_period_adjustment' AND prior_invoice_line_id IS NULL)
    ),
  CONSTRAINT franchisee_invoice_lines_rate_required_chk
    CHECK (fee_type = 'manual' OR rate_bps IS NOT NULL),
  CONSTRAINT franchisee_invoice_lines_rate_range_chk
    CHECK (rate_bps IS NULL OR (rate_bps >= 0 AND rate_bps <= 10000)),
  CONSTRAINT franchisee_invoice_lines_nonnegative_snapshots_chk
    CHECK (
      net_sales_snapshot >= 0
      AND gross_sales_snapshot >= 0
      AND tax_snapshot >= 0
      AND (trans_count_snapshot IS NULL OR trans_count_snapshot >= 0)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS franchisee_invoice_lines_current_charge_uq
  ON public.franchisee_invoice_lines (invoice_id, store_id, business_date, fee_type)
  WHERE line_type = 'current_charge';

CREATE UNIQUE INDEX IF NOT EXISTS franchisee_invoice_lines_adjustment_uq
  ON public.franchisee_invoice_lines (invoice_id, prior_invoice_line_id)
  WHERE line_type = 'prior_period_adjustment' AND prior_invoice_line_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS franchisee_invoice_lines_invoice_idx
  ON public.franchisee_invoice_lines (invoice_id);

CREATE INDEX IF NOT EXISTS franchisee_invoice_lines_brand_store_day_idx
  ON public.franchisee_invoice_lines (brand_key, store_id, business_date);

CREATE INDEX IF NOT EXISTS franchisee_invoice_lines_franchisee_day_idx
  ON public.franchisee_invoice_lines (franchisee_id, business_date);

CREATE INDEX IF NOT EXISTS franchisee_invoice_lines_source_sales_idx
  ON public.franchisee_invoice_lines (source_sales_id);

CREATE INDEX IF NOT EXISTS franchisee_invoice_lines_prior_line_idx
  ON public.franchisee_invoice_lines (prior_invoice_line_id);

COMMENT ON TABLE public.franchisee_invoice_lines IS
  'Immutable billing detail. current_charge lines bill the current period; prior_period_adjustment lines show credits/debits when previously billed sales changed.';

COMMENT ON COLUMN public.franchisee_invoice_lines.net_sales_snapshot IS
  'The source net sales value at invoice generation time after any correction represented by this line.';

COMMENT ON COLUMN public.franchisee_invoice_lines.net_sales_delta IS
  'For current charges this is normally net_sales_snapshot. For adjustments this is new net sales minus the previously billed net sales.';

COMMENT ON COLUMN public.franchisee_invoice_lines.line_amount IS
  'Dollar amount for this line. Negative values are credits.';


CREATE TABLE IF NOT EXISTS public.franchisee_invoice_documents (
  id bigserial PRIMARY KEY,
  invoice_id bigint NOT NULL
    REFERENCES public.franchisee_invoices(id) ON DELETE CASCADE,
  document_type text NOT NULL DEFAULT 'pdf',
  version_no integer NOT NULL DEFAULT 1,
  storage_uri text NOT NULL,
  sha256 text,
  byte_size bigint,
  generated_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  generated_at timestamp with time zone NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_documents_type_chk
    CHECK (document_type IN ('pdf', 'csv', 'html')),
  CONSTRAINT franchisee_invoice_documents_version_chk
    CHECK (version_no >= 1),
  CONSTRAINT franchisee_invoice_documents_byte_size_chk
    CHECK (byte_size IS NULL OR byte_size >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS franchisee_invoice_documents_invoice_type_version_uq
  ON public.franchisee_invoice_documents (invoice_id, document_type, version_no);

CREATE INDEX IF NOT EXISTS franchisee_invoice_documents_invoice_idx
  ON public.franchisee_invoice_documents (invoice_id);

COMMENT ON TABLE public.franchisee_invoice_documents IS
  'Stored rendered invoice artifacts, usually PDF files in object storage.';


CREATE TABLE IF NOT EXISTS public.franchisee_invoice_deliveries (
  id bigserial PRIMARY KEY,
  invoice_id bigint NOT NULL
    REFERENCES public.franchisee_invoices(id) ON DELETE CASCADE,
  document_id bigint
    REFERENCES public.franchisee_invoice_documents(id) ON DELETE SET NULL,
  channel text NOT NULL DEFAULT 'email',
  status text NOT NULL DEFAULT 'queued',
  recipient_email text NOT NULL,
  recipient_name text,
  email_subject text,
  provider text,
  provider_message_id text,
  attempted_at timestamp with time zone,
  sent_at timestamp with time zone,
  failed_at timestamp with time zone,
  error_text text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_deliveries_channel_chk
    CHECK (channel IN ('email')),
  CONSTRAINT franchisee_invoice_deliveries_status_chk
    CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'canceled')),
  CONSTRAINT franchisee_invoice_deliveries_email_chk
    CHECK (recipient_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

CREATE INDEX IF NOT EXISTS franchisee_invoice_deliveries_invoice_idx
  ON public.franchisee_invoice_deliveries (invoice_id);

CREATE INDEX IF NOT EXISTS franchisee_invoice_deliveries_status_created_idx
  ON public.franchisee_invoice_deliveries (status, created_at DESC);

CREATE INDEX IF NOT EXISTS franchisee_invoice_deliveries_provider_message_idx
  ON public.franchisee_invoice_deliveries (provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

COMMENT ON TABLE public.franchisee_invoice_deliveries IS
  'Email/send attempts for outgoing franchisee invoices.';


CREATE TABLE IF NOT EXISTS public.franchisee_invoice_payments (
  id bigserial PRIMARY KEY,
  invoice_id bigint NOT NULL
    REFERENCES public.franchisee_invoices(id) ON DELETE RESTRICT,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  franchisee_id bigint NOT NULL
    REFERENCES public.franchisees(id) ON DELETE RESTRICT,
  payment_date date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(14,2) NOT NULL,
  payment_method text,
  reference_number text,
  status text NOT NULL DEFAULT 'posted',
  notes text,
  external_payment_id text,
  created_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_payments_status_chk
    CHECK (status IN ('posted', 'voided')),
  CONSTRAINT franchisee_invoice_payments_amount_chk
    CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS franchisee_invoice_payments_invoice_idx
  ON public.franchisee_invoice_payments (invoice_id);

CREATE INDEX IF NOT EXISTS franchisee_invoice_payments_franchisee_date_idx
  ON public.franchisee_invoice_payments (franchisee_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS franchisee_invoice_payments_external_idx
  ON public.franchisee_invoice_payments (external_payment_id)
  WHERE external_payment_id IS NOT NULL;

COMMENT ON TABLE public.franchisee_invoice_payments IS
  'Payments/collections recorded against outgoing franchisee invoices.';


CREATE TABLE IF NOT EXISTS public.franchisee_account_ledger_entries (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  franchisee_id bigint NOT NULL
    REFERENCES public.franchisees(id) ON DELETE RESTRICT,
  invoice_id bigint
    REFERENCES public.franchisee_invoices(id) ON DELETE RESTRICT,
  payment_id bigint
    REFERENCES public.franchisee_invoice_payments(id) ON DELETE RESTRICT,
  entry_type text NOT NULL,
  occurred_on date NOT NULL DEFAULT CURRENT_DATE,
  amount numeric(14,2) NOT NULL,
  description text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_account_ledger_entries_type_chk
    CHECK (entry_type IN ('invoice_posted', 'payment_received', 'manual_credit', 'manual_debit', 'invoice_void')),
  CONSTRAINT franchisee_account_ledger_entries_amount_chk
    CHECK (amount <> 0)
);

CREATE INDEX IF NOT EXISTS franchisee_account_ledger_franchisee_date_idx
  ON public.franchisee_account_ledger_entries (franchisee_id, occurred_on DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS franchisee_account_ledger_invoice_idx
  ON public.franchisee_account_ledger_entries (invoice_id);

CREATE INDEX IF NOT EXISTS franchisee_account_ledger_payment_idx
  ON public.franchisee_account_ledger_entries (payment_id);

COMMENT ON TABLE public.franchisee_account_ledger_entries IS
  'Account-level receivable ledger. Positive amounts increase franchisee balance; negative amounts reduce it via payments, credits, or voids.';


CREATE OR REPLACE VIEW public.franchisee_invoice_computed_totals AS
SELECT
  l.invoice_id,
  COALESCE(SUM(l.net_sales_delta) FILTER (
    WHERE l.line_type = 'current_charge' AND l.fee_type IN ('royalty', 'ad_fund')
  ), 0)::numeric(14,2) AS current_net_sales_basis,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'current_charge' AND l.fee_type = 'royalty'
  ), 0)::numeric(14,2) AS current_royalty_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'current_charge' AND l.fee_type = 'ad_fund'
  ), 0)::numeric(14,2) AS current_ad_fund_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'royalty'
  ), 0)::numeric(14,2) AS adjustment_royalty_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'ad_fund'
  ), 0)::numeric(14,2) AS adjustment_ad_fund_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'manual_adjustment'
  ), 0)::numeric(14,2) AS manual_adjustment_amount,
  COALESCE(SUM(l.line_amount), 0)::numeric(14,2) AS total_amount
FROM public.franchisee_invoice_lines l
GROUP BY l.invoice_id;

COMMENT ON VIEW public.franchisee_invoice_computed_totals IS
  'Computed invoice totals from immutable invoice lines. Useful for QA against cached totals on franchisee_invoices.';


CREATE OR REPLACE VIEW public.franchisee_latest_billed_store_day_fee AS
SELECT DISTINCT ON (l.brand_key, l.store_id, l.business_date, l.fee_type)
  l.brand_key,
  l.franchisee_id,
  l.store_id,
  l.store_key_snapshot,
  l.store_name_snapshot,
  l.business_date,
  l.fee_type,
  l.id AS invoice_line_id,
  l.invoice_id,
  i.invoice_number,
  i.status AS invoice_status,
  i.finalized_at,
  i.sent_at,
  l.net_sales_snapshot,
  l.gross_sales_snapshot,
  l.tax_snapshot,
  l.trans_count_snapshot,
  l.rate_bps,
  l.line_amount,
  l.source_sales_id,
  l.source_sales_scraped_at,
  l.source_sales_updated_at,
  l.created_at AS line_created_at
FROM public.franchisee_invoice_lines l
JOIN public.franchisee_invoices i
  ON i.id = l.invoice_id
WHERE l.store_id IS NOT NULL
  AND l.business_date IS NOT NULL
  AND l.fee_type IN ('royalty', 'ad_fund')
  AND l.line_type IN ('current_charge', 'prior_period_adjustment')
  AND i.status IN ('finalized', 'sent', 'partially_paid', 'paid')
ORDER BY
  l.brand_key,
  l.store_id,
  l.business_date,
  l.fee_type,
  COALESCE(i.sent_at, i.finalized_at, i.created_at) DESC,
  i.id DESC,
  l.id DESC;

COMMENT ON VIEW public.franchisee_latest_billed_store_day_fee IS
  'Latest billed sales/rate snapshot per store/day/fee. Weekly billing can compare this to current plum_daily_store_sales and create adjustment lines.';
