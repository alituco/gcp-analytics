-- Audit trail for store royalty/ad-fund rate edits.
--
-- Rates affect invoices, so every admin edit should leave a durable
-- old-value/new-value trail with who changed it and when.

ALTER TABLE public.store_royalty_rates
  ADD COLUMN IF NOT EXISTS created_by_user_id bigint,
  ADD COLUMN IF NOT EXISTS updated_by_user_id bigint;

ALTER TABLE public.store_ad_fund_rates
  ADD COLUMN IF NOT EXISTS created_by_user_id bigint,
  ADD COLUMN IF NOT EXISTS updated_by_user_id bigint;

CREATE INDEX IF NOT EXISTS store_royalty_rates_updated_by_idx
  ON public.store_royalty_rates (updated_by_user_id);

CREATE INDEX IF NOT EXISTS store_ad_fund_rates_updated_by_idx
  ON public.store_ad_fund_rates (updated_by_user_id);

CREATE TABLE IF NOT EXISTS public.store_rate_change_audit (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL
    REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  store_key text NOT NULL,
  rate_kind text NOT NULL,
  rate_row_id bigint,
  action text NOT NULL,
  old_effective_start_date date,
  old_effective_end_date date,
  old_rate_bps integer,
  new_effective_start_date date,
  new_effective_end_date date,
  new_rate_bps integer,
  changed_by_user_id bigint
    REFERENCES public.users(id) ON DELETE SET NULL,
  changed_at timestamp with time zone NOT NULL DEFAULT now(),
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT store_rate_change_audit_kind_chk
    CHECK (rate_kind IN ('royalty', 'ad_fund')),
  CONSTRAINT store_rate_change_audit_action_chk
    CHECK (action IN ('insert', 'update', 'truncate')),
  CONSTRAINT store_rate_change_audit_old_rate_chk
    CHECK (old_rate_bps IS NULL OR (old_rate_bps >= 0 AND old_rate_bps <= 10000)),
  CONSTRAINT store_rate_change_audit_new_rate_chk
    CHECK (new_rate_bps IS NULL OR (new_rate_bps >= 0 AND new_rate_bps <= 10000))
);

CREATE INDEX IF NOT EXISTS store_rate_change_audit_store_idx
  ON public.store_rate_change_audit (brand_key, store_key, changed_at DESC);

CREATE INDEX IF NOT EXISTS store_rate_change_audit_rate_row_idx
  ON public.store_rate_change_audit (rate_kind, rate_row_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS store_rate_change_audit_changed_by_idx
  ON public.store_rate_change_audit (changed_by_user_id, changed_at DESC);

COMMENT ON TABLE public.store_rate_change_audit IS
  'Immutable audit trail for royalty/ad-fund rate changes. Stores old and new period/rate values plus the user and timestamp.';
