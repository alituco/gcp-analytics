-- Weekly franchisee invoice run settings and canary-ready invoice checklist.

ALTER TABLE public.franchisee_invoice_store_settings
  ADD COLUMN IF NOT EXISTS invoice_generation_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS missing_sales_threshold numeric(14,2) NOT NULL DEFAULT 100.00;

ALTER TABLE public.franchisee_invoices
  DROP CONSTRAINT IF EXISTS franchisee_invoices_status_chk;

ALTER TABLE public.franchisee_invoices
  ADD CONSTRAINT franchisee_invoices_status_chk
    CHECK (status IN (
      'draft',
      'finalized',
      'pending_email',
      'sent',
      'partially_paid',
      'paid',
      'voided',
      'failed',
      'missing_email',
      'missing_rate',
      'missing_data'
    ));

CREATE TABLE IF NOT EXISTS public.franchisee_invoice_run_settings (
  brand_key text PRIMARY KEY
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  schedule_enabled boolean NOT NULL DEFAULT false,
  schedule_frequency text NOT NULL DEFAULT 'weekly',
  schedule_day_of_week integer NOT NULL DEFAULT 2,
  schedule_time_local text NOT NULL DEFAULT '08:00',
  schedule_timezone text NOT NULL DEFAULT 'America/Phoenix',
  recipient_override_email text,
  subject_label text NOT NULL DEFAULT 'TEST / INTERNAL REVIEW',
  missing_sales_threshold numeric(14,2) NOT NULL DEFAULT 100.00,
  updated_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_run_settings_frequency_chk
    CHECK (schedule_frequency = 'weekly'),
  CONSTRAINT franchisee_invoice_run_settings_dow_chk
    CHECK (schedule_day_of_week BETWEEN 0 AND 6),
  CONSTRAINT franchisee_invoice_run_settings_time_chk
    CHECK (schedule_time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT franchisee_invoice_run_settings_email_chk
    CHECK (
      recipient_override_email IS NULL
      OR recipient_override_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    ),
  CONSTRAINT franchisee_invoice_run_settings_threshold_chk
    CHECK (missing_sales_threshold >= 0)
);

COMMENT ON TABLE public.franchisee_invoice_run_settings IS
  'Controls weekly franchisee invoice generation/sending. recipient_override_email supports canary sends.';

INSERT INTO public.franchisee_invoice_run_settings (
  brand_key,
  schedule_enabled,
  schedule_frequency,
  schedule_day_of_week,
  schedule_time_local,
  schedule_timezone,
  recipient_override_email,
  subject_label,
  missing_sales_threshold
)
VALUES (
  'rusty_taco',
  true,
  'weekly',
  2,
  '08:00',
  'America/Phoenix',
  'aaltaraif@galacapitalpartners.com',
  'TEST / INTERNAL REVIEW',
  100.00
)
ON CONFLICT (brand_key) DO NOTHING;

-- Seed invoice checklist/settings from the current Rusty Plum daily-sales report checklist.
INSERT INTO public.franchisee_invoice_store_settings (
  store_id,
  brand_key,
  franchisee_id,
  invoice_generation_enabled,
  invoice_email_enabled,
  missing_sales_threshold
)
SELECT
  s.id,
  s.brand_key,
  s.owner_franchisee_id,
  true,
  true,
  100.00
FROM public.report_delivery_configs c
JOIN public.report_delivery_selected_stores ss
  ON ss.config_id = c.id
JOIN public.stores s
  ON s.brand_key = c.brand_key
 AND s.store_key ~ '^[0-9]+$'
 AND COALESCE(NULLIF(ltrim(s.store_key, '0'), ''), '0')::int = ss.store_id_num
WHERE c.brand_key = 'rusty_taco'
  AND c.report_key = 'plum_daily_sales'
ON CONFLICT (store_id) DO UPDATE SET
  invoice_generation_enabled = true,
  invoice_email_enabled = EXCLUDED.invoice_email_enabled,
  missing_sales_threshold = EXCLUDED.missing_sales_threshold,
  updated_at = now();

-- Canary recipient for every invoice-checklist store. Real franchisee emails can replace this later.
INSERT INTO public.franchisee_invoice_store_recipients (
  store_id,
  brand_key,
  franchisee_id,
  email,
  recipient_name,
  recipient_type,
  is_active
)
SELECT
  cfg.store_id,
  cfg.brand_key,
  cfg.franchisee_id,
  'aaltaraif@galacapitalpartners.com',
  'Internal invoice canary',
  'to',
  true
FROM public.franchisee_invoice_store_settings cfg
WHERE cfg.brand_key = 'rusty_taco'
  AND cfg.invoice_generation_enabled = true
ON CONFLICT (brand_key, store_id, lower(email), recipient_type)
WHERE is_active = true
DO NOTHING;
