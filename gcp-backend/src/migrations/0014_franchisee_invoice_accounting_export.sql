-- NetSuite-style accounting CSV export configuration for weekly franchisee invoices.

CREATE TABLE IF NOT EXISTS public.franchisee_invoice_accounting_export_settings (
  brand_key text PRIMARY KEY
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  tran_id_template text NOT NULL DEFAULT '{customer}',
  account text NOT NULL DEFAULT '12100',
  subsidiary text NOT NULL DEFAULT '32',
  updated_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_accounting_export_tran_id_chk
    CHECK (btrim(tran_id_template) <> ''),
  CONSTRAINT franchisee_invoice_accounting_export_account_chk
    CHECK (btrim(account) <> ''),
  CONSTRAINT franchisee_invoice_accounting_export_subsidiary_chk
    CHECK (btrim(subsidiary) <> '')
);

COMMENT ON TABLE public.franchisee_invoice_accounting_export_settings IS
  'Brand-level defaults used to generate accounting-import CSV files from sent franchisee invoices.';

CREATE TABLE IF NOT EXISTS public.franchisee_invoice_accounting_customers (
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  store_id bigint NOT NULL
    REFERENCES public.stores(id) ON DELETE CASCADE,
  customer_name text NOT NULL,
  updated_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_key, store_id),
  CONSTRAINT franchisee_invoice_accounting_customers_store_brand_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores(brand_key, id)
    ON DELETE CASCADE,
  CONSTRAINT franchisee_invoice_accounting_customer_name_chk
    CHECK (btrim(customer_name) <> '')
);

COMMENT ON TABLE public.franchisee_invoice_accounting_customers IS
  'Exact accounting-system customer value for each store. This preserves punctuation and spacing required by CSV imports.';

INSERT INTO public.franchisee_invoice_accounting_export_settings (
  brand_key,
  tran_id_template,
  account,
  subsidiary
)
VALUES ('rusty_taco', '{customer}', '12100', '32')
ON CONFLICT (brand_key) DO NOTHING;

INSERT INTO public.franchisee_invoice_accounting_customers (
  brand_key,
  store_id,
  customer_name
)
SELECT
  s.brand_key,
  s.id,
  CASE
    WHEN s.store_key = '3972' THEN s.store_key || ' - ' || s.display_name
    WHEN s.store_key = '536' THEN '0536-' || s.display_name
    ELSE s.store_key || '-' || s.display_name
  END
FROM public.stores s
WHERE s.brand_key = 'rusty_taco'
ON CONFLICT (brand_key, store_id) DO NOTHING;
