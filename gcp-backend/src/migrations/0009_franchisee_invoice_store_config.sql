-- Per-store outgoing invoice configuration.
--
-- The actual active store set should remain synced from the existing Rusty Plum
-- daily sales report checklist. These tables only store invoice-specific
-- email settings and optional send disablement per store.

CREATE UNIQUE INDEX IF NOT EXISTS stores_brand_id_uq
  ON public.stores (brand_key, id);

CREATE TABLE IF NOT EXISTS public.franchisee_invoice_store_settings (
  store_id bigint PRIMARY KEY
    REFERENCES public.stores(id) ON DELETE CASCADE,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  franchisee_id bigint NOT NULL
    REFERENCES public.franchisees(id) ON DELETE RESTRICT,
  invoice_email_enabled boolean NOT NULL DEFAULT true,
  notes text,
  updated_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_store_settings_scope_uq
    UNIQUE (brand_key, store_id),
  CONSTRAINT franchisee_invoice_store_settings_store_brand_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores(brand_key, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS franchisee_invoice_store_settings_brand_enabled_idx
  ON public.franchisee_invoice_store_settings (brand_key, invoice_email_enabled);

CREATE INDEX IF NOT EXISTS franchisee_invoice_store_settings_franchisee_idx
  ON public.franchisee_invoice_store_settings (franchisee_id);

COMMENT ON TABLE public.franchisee_invoice_store_settings IS
  'Invoice-specific per-store settings. The active store universe is still sourced from the Rusty Plum daily sales report checklist.';


CREATE TABLE IF NOT EXISTS public.franchisee_invoice_store_recipients (
  id bigserial PRIMARY KEY,
  store_id bigint NOT NULL
    REFERENCES public.stores(id) ON DELETE CASCADE,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  franchisee_id bigint NOT NULL
    REFERENCES public.franchisees(id) ON DELETE RESTRICT,
  email text NOT NULL,
  recipient_name text,
  recipient_type text NOT NULL DEFAULT 'to',
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  updated_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT franchisee_invoice_store_recipients_type_chk
    CHECK (recipient_type IN ('to', 'cc')),
  CONSTRAINT franchisee_invoice_store_recipients_email_chk
    CHECK (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  CONSTRAINT franchisee_invoice_store_recipients_store_brand_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores(brand_key, id)
    ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS franchisee_invoice_store_recipients_active_uq
  ON public.franchisee_invoice_store_recipients (brand_key, store_id, lower(email), recipient_type)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS franchisee_invoice_store_recipients_store_idx
  ON public.franchisee_invoice_store_recipients (store_id, is_active);

CREATE INDEX IF NOT EXISTS franchisee_invoice_store_recipients_franchisee_idx
  ON public.franchisee_invoice_store_recipients (franchisee_id, is_active);

COMMENT ON TABLE public.franchisee_invoice_store_recipients IS
  'Per-store recipient list for outgoing franchisee invoice emails.';
