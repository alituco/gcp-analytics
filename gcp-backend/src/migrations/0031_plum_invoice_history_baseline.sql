BEGIN;

-- A composite unique key allows all brand-scoped fact/configuration tables to
-- enforce that brand_key and store_id refer to the same store row.
CREATE UNIQUE INDEX IF NOT EXISTS stores_brand_id_uq
  ON public.stores (brand_key, id);

-- These tables predated the numbered migration sequence in deployed databases.
-- Keeping the full, idempotent definition here makes a fresh environment
-- reproducible and preserves the shape expected by backfill_plum_invoices.ts.
CREATE TABLE IF NOT EXISTS public.plum_invoice_ingestion_runs (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL REFERENCES public.brands (brand_key) ON DELETE RESTRICT,
  trigger_type text NOT NULL,
  target_start_date date NOT NULL,
  target_end_date date NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  requested_by_user_id bigint REFERENCES public.users (id) ON DELETE SET NULL,
  started_at timestamptz,
  finished_at timestamptz,
  rows_attempted integer NOT NULL DEFAULT 0,
  rows_upserted integer NOT NULL DEFAULT 0,
  rows_failed integer NOT NULL DEFAULT 0,
  error_text text,
  created_at timestamptz NOT NULL DEFAULT now(),
  source_used text NOT NULL DEFAULT 'plum_pos',
  failed_rows jsonb NOT NULL DEFAULT '[]'::jsonb,
  upserted_rows jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT plum_invoice_ingestion_runs_trigger_type_check
    CHECK (trigger_type = ANY (ARRAY[
      'manual'::text,
      'scheduled'::text,
      'backfill'::text
    ])),
  CONSTRAINT plum_invoice_ingestion_runs_status_check
    CHECK (status = ANY (ARRAY[
      'pending'::text,
      'running'::text,
      'succeeded'::text,
      'failed'::text
    ])),
  CONSTRAINT plum_invoice_ingestion_runs_source_used_check
    CHECK (source_used = ANY (ARRAY['plum_pos'::text, 'altametrics'::text])),
  CONSTRAINT plum_invoice_ingestion_runs_start_date_check
    CHECK (target_start_date >= DATE '2025-01-01'),
  CONSTRAINT plum_invoice_ingestion_runs_end_date_check
    CHECK (target_end_date >= DATE '2025-01-01'),
  CONSTRAINT plum_invoice_ingestion_runs_date_order_check
    CHECK (target_start_date <= target_end_date),
  CONSTRAINT plum_invoice_ingestion_runs_counts_check
    CHECK (rows_attempted >= 0 AND rows_upserted >= 0 AND rows_failed >= 0),
  CONSTRAINT plum_invoice_ingestion_runs_failed_rows_array_check
    CHECK (jsonb_typeof(failed_rows) = 'array'),
  CONSTRAINT plum_invoice_ingestion_runs_upserted_rows_array_check
    CHECK (jsonb_typeof(upserted_rows) = 'array')
);

CREATE INDEX IF NOT EXISTS plum_invoice_ingestion_runs_brand_created_idx
  ON public.plum_invoice_ingestion_runs (brand_key, created_at DESC);

CREATE INDEX IF NOT EXISTS plum_invoice_ingestion_runs_brand_target_idx
  ON public.plum_invoice_ingestion_runs (
    brand_key,
    target_end_date DESC,
    target_start_date DESC
  );

CREATE INDEX IF NOT EXISTS plum_invoice_ingestion_runs_status_created_idx
  ON public.plum_invoice_ingestion_runs (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.plum_daily_store_invoices (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  receive_date date,
  invoice_pk bigint NOT NULL,
  invoice_num text NOT NULL,
  supplier_id text,
  supplier_name text,
  po_number text,
  status text,
  connector_pk bigint,
  poll_seq_no bigint NOT NULL DEFAULT 0,
  no_of_items integer NOT NULL DEFAULT 0,
  no_of_credit_memo integer NOT NULL DEFAULT 0,
  rec_inv_amt numeric NOT NULL DEFAULT 0,
  dvl_total_amount numeric NOT NULL DEFAULT 0,
  ttl_credit_amount numeric NOT NULL DEFAULT 0,
  is_e_vendor boolean NOT NULL DEFAULT false,
  is_delivery_in_future boolean NOT NULL DEFAULT false,
  is_show_dvl_date boolean NOT NULL DEFAULT false,
  is_manual boolean NOT NULL DEFAULT false,
  can_delete_manual boolean NOT NULL DEFAULT false,
  show_mismatch boolean NOT NULL DEFAULT false,
  is_attachment_attached boolean NOT NULL DEFAULT false,
  constructed_at_text text,
  last_updated_at_text text,
  scraped_at timestamptz NOT NULL DEFAULT now(),
  no_data boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'plum_pos',
  source_active boolean NOT NULL DEFAULT true,
  last_seen_invoice_run_id bigint,
  source_removed_at timestamptz,
  raw_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plum_daily_store_invoices_brand_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT plum_daily_store_invoices_last_seen_run_fkey
    FOREIGN KEY (last_seen_invoice_run_id)
    REFERENCES public.plum_invoice_ingestion_runs (id)
    ON DELETE SET NULL,
  CONSTRAINT plum_daily_store_invoices_uq
    UNIQUE (brand_key, store_id, invoice_pk),
  CONSTRAINT plum_daily_store_invoices_business_date_check
    CHECK (business_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoices_receive_date_check
    CHECK (receive_date IS NULL OR receive_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoices_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text])),
  CONSTRAINT plum_daily_store_invoices_no_of_items_check
    CHECK (no_of_items >= 0),
  CONSTRAINT plum_daily_store_invoices_no_of_credit_memo_check
    CHECK (no_of_credit_memo >= 0),
  CONSTRAINT plum_daily_store_invoices_source_state_check
    CHECK (
      (source_active = true AND source_removed_at IS NULL)
      OR (source_active = false AND source_removed_at IS NOT NULL)
    )
);

ALTER TABLE public.plum_daily_store_invoices
  ADD COLUMN IF NOT EXISTS source_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_invoice_run_id bigint,
  ADD COLUMN IF NOT EXISTS source_removed_at timestamptz;

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_brand_day_idx
  ON public.plum_daily_store_invoices (brand_key, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_store_day_idx
  ON public.plum_daily_store_invoices (store_id, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_receive_date_idx
  ON public.plum_daily_store_invoices (receive_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_supplier_idx
  ON public.plum_daily_store_invoices (
    brand_key,
    store_id,
    supplier_id,
    supplier_name
  );

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_activity_idx
  ON public.plum_daily_store_invoices (
    brand_key,
    store_id,
    business_date,
    invoice_pk
  )
  WHERE no_data = false AND source_active = true;

CREATE TABLE IF NOT EXISTS public.plum_daily_store_invoice_items (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  business_date date NOT NULL,
  receive_date date,
  invoice_pk bigint NOT NULL,
  invoice_line_pk bigint NOT NULL,
  invoice_num text,
  invoice_type text,
  invoice_status text,
  invoice_po_number text,
  is_credit_invoice boolean NOT NULL DEFAULT false,
  is_posted boolean NOT NULL DEFAULT false,
  eo_site_vit_pk bigint,
  unique_key text,
  sku_number text,
  item_name text,
  cust_ing_catgry_name text,
  case_unit_str text,
  case_description text,
  rpt_unit_desc text,
  ordered_unit text,
  item_unit_detail text,
  vit_unit_detail text,
  obj_url text,
  ordered_qnt numeric NOT NULL DEFAULT 0,
  shipped_qnt numeric NOT NULL DEFAULT 0,
  received_qnt numeric NOT NULL DEFAULT 0,
  shipped_base_unit_qty numeric NOT NULL DEFAULT 0,
  received_base_unit_qty numeric NOT NULL DEFAULT 0,
  shipped_rpt_unit_qty numeric NOT NULL DEFAULT 0,
  received_rpt_unit_qty numeric NOT NULL DEFAULT 0,
  num_base_units_per_case numeric NOT NULL DEFAULT 0,
  num_rpt_units_per_case numeric NOT NULL DEFAULT 0,
  conv_value numeric NOT NULL DEFAULT 0,
  unit_price numeric NOT NULL DEFAULT 0,
  base_price numeric NOT NULL DEFAULT 0,
  ui_item_price numeric NOT NULL DEFAULT 0,
  dvl_cost numeric NOT NULL DEFAULT 0,
  total_price numeric NOT NULL DEFAULT 0,
  unit_taxes numeric NOT NULL DEFAULT 0,
  base_unit_tax numeric NOT NULL DEFAULT 0,
  is_ack_exp_for_invoice boolean NOT NULL DEFAULT false,
  is_catch_item boolean NOT NULL DEFAULT false,
  is_lto_item boolean NOT NULL DEFAULT false,
  is_new_case_unit boolean NOT NULL DEFAULT false,
  is_tax_based boolean NOT NULL DEFAULT false,
  scraped_at timestamptz NOT NULL DEFAULT now(),
  no_data boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'plum_pos',
  source_active boolean NOT NULL DEFAULT true,
  last_seen_invoice_run_id bigint,
  source_removed_at timestamptz,
  raw_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plum_daily_store_invoice_items_brand_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT plum_daily_store_invoice_items_invoice_fkey
    FOREIGN KEY (brand_key, store_id, invoice_pk)
    REFERENCES public.plum_daily_store_invoices (brand_key, store_id, invoice_pk)
    ON DELETE CASCADE,
  CONSTRAINT plum_daily_store_invoice_items_last_seen_run_fkey
    FOREIGN KEY (last_seen_invoice_run_id)
    REFERENCES public.plum_invoice_ingestion_runs (id)
    ON DELETE SET NULL,
  CONSTRAINT plum_daily_store_invoice_items_uq
    UNIQUE (brand_key, store_id, invoice_line_pk),
  CONSTRAINT plum_daily_store_invoice_items_business_date_check
    CHECK (business_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoice_items_receive_date_check
    CHECK (receive_date IS NULL OR receive_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoice_items_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text])),
  CONSTRAINT plum_daily_store_invoice_items_source_state_check
    CHECK (
      (source_active = true AND source_removed_at IS NULL)
      OR (source_active = false AND source_removed_at IS NOT NULL)
    )
);

ALTER TABLE public.plum_daily_store_invoice_items
  ADD COLUMN IF NOT EXISTS source_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_seen_invoice_run_id bigint,
  ADD COLUMN IF NOT EXISTS source_removed_at timestamptz;

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_brand_day_idx
  ON public.plum_daily_store_invoice_items (brand_key, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_store_day_idx
  ON public.plum_daily_store_invoice_items (store_id, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_invoice_pk_idx
  ON public.plum_daily_store_invoice_items (brand_key, store_id, invoice_pk);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_sku_idx
  ON public.plum_daily_store_invoice_items (brand_key, sku_number);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_active_invoice_idx
  ON public.plum_daily_store_invoice_items (
    brand_key,
    store_id,
    business_date,
    invoice_pk
  )
  WHERE no_data = false AND source_active = true;

CREATE TABLE IF NOT EXISTS public.plum_store_invoice_suppliers (
  id bigserial PRIMARY KEY,
  brand_key text NOT NULL,
  store_id bigint NOT NULL,
  supplier_pk bigint NOT NULL,
  vendor_pk bigint,
  supplier_name text,
  supplier_identifier text,
  vendor_type integer,
  is_active boolean NOT NULL DEFAULT false,
  is_item_level_tax boolean NOT NULL DEFAULT false,
  is_auto_credit_gen boolean NOT NULL DEFAULT false,
  is_allow_edit_tax boolean NOT NULL DEFAULT false,
  is_allow_edit_price boolean NOT NULL DEFAULT false,
  active_vit_count integer NOT NULL DEFAULT 0,
  active_item_count integer,
  item_count integer,
  scraped_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'plum_pos',
  raw_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plum_store_invoice_suppliers_brand_store_fkey
    FOREIGN KEY (brand_key, store_id)
    REFERENCES public.stores (brand_key, id)
    ON DELETE RESTRICT,
  CONSTRAINT plum_store_invoice_suppliers_uq
    UNIQUE (brand_key, store_id, supplier_pk),
  CONSTRAINT plum_store_invoice_suppliers_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::text, 'altametrics'::text])),
  CONSTRAINT plum_store_invoice_suppliers_active_vit_count_check
    CHECK (active_vit_count >= 0)
);

CREATE INDEX IF NOT EXISTS plum_store_invoice_suppliers_brand_store_idx
  ON public.plum_store_invoice_suppliers (brand_key, store_id);

CREATE INDEX IF NOT EXISTS plum_store_invoice_suppliers_vendor_idx
  ON public.plum_store_invoice_suppliers (
    brand_key,
    supplier_name,
    supplier_identifier
  );

-- Bring already-deployed tables under the stronger referential/source-state
-- contract without failing when the constraint already exists.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_daily_store_invoices_brand_store_fkey'
      AND conrelid = 'public.plum_daily_store_invoices'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_invoices
      ADD CONSTRAINT plum_daily_store_invoices_brand_store_fkey
      FOREIGN KEY (brand_key, store_id)
      REFERENCES public.stores (brand_key, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_daily_store_invoices_last_seen_run_fkey'
      AND conrelid = 'public.plum_daily_store_invoices'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_invoices
      ADD CONSTRAINT plum_daily_store_invoices_last_seen_run_fkey
      FOREIGN KEY (last_seen_invoice_run_id)
      REFERENCES public.plum_invoice_ingestion_runs (id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_daily_store_invoices_source_state_check'
      AND conrelid = 'public.plum_daily_store_invoices'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_invoices
      ADD CONSTRAINT plum_daily_store_invoices_source_state_check
      CHECK (
        (source_active = true AND source_removed_at IS NULL)
        OR (source_active = false AND source_removed_at IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_daily_store_invoice_items_brand_store_fkey'
      AND conrelid = 'public.plum_daily_store_invoice_items'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_invoice_items
      ADD CONSTRAINT plum_daily_store_invoice_items_brand_store_fkey
      FOREIGN KEY (brand_key, store_id)
      REFERENCES public.stores (brand_key, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_daily_store_invoice_items_last_seen_run_fkey'
      AND conrelid = 'public.plum_daily_store_invoice_items'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_invoice_items
      ADD CONSTRAINT plum_daily_store_invoice_items_last_seen_run_fkey
      FOREIGN KEY (last_seen_invoice_run_id)
      REFERENCES public.plum_invoice_ingestion_runs (id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_daily_store_invoice_items_source_state_check'
      AND conrelid = 'public.plum_daily_store_invoice_items'::regclass
  ) THEN
    ALTER TABLE public.plum_daily_store_invoice_items
      ADD CONSTRAINT plum_daily_store_invoice_items_source_state_check
      CHECK (
        (source_active = true AND source_removed_at IS NULL)
        OR (source_active = false AND source_removed_at IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'plum_store_invoice_suppliers_brand_store_fkey'
      AND conrelid = 'public.plum_store_invoice_suppliers'::regclass
  ) THEN
    ALTER TABLE public.plum_store_invoice_suppliers
      ADD CONSTRAINT plum_store_invoice_suppliers_brand_store_fkey
      FOREIGN KEY (brand_key, store_id)
      REFERENCES public.stores (brand_key, id)
      ON DELETE RESTRICT;
  END IF;
END;
$$;

COMMIT;
