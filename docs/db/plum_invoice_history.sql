-- Plum invoice history schema (correct endpoint):
--   POST /hwot007/rest/auth/ajax/EOSiteFoodGroup.invoiceHistoryData
--
-- Payload mapping:
--   responseResult.result.data.eoDvlInvoiceArray            -> plum_daily_store_invoices
--   responseResult.result.data.eoDvlInvoiceArray[].dvlInvoiceArray -> plum_daily_store_invoice_items
--   responseResult.result.data.eoSupplierArray              -> plum_store_invoice_suppliers
--
-- Style intentionally matches existing Plum daily sales/labor tables:
-- - brand_key + store_id FKs
-- - business_date checks
-- - source/no_data/scraped_at/raw_payload
-- - created_at/updated_at
-- - brand/day + store/day indexes

BEGIN;

CREATE TABLE IF NOT EXISTS public.plum_daily_store_invoices (
  id                      BIGSERIAL PRIMARY KEY,
  brand_key               TEXT NOT NULL,
  store_id                BIGINT NOT NULL,
  business_date           DATE NOT NULL,   -- eoDvlInvoiceArray[].busiDate
  receive_date            DATE,            -- eoDvlInvoiceArray[].receiveDate
  invoice_pk              BIGINT NOT NULL, -- eoDvlInvoiceArray[].primaryKey

  invoice_num             TEXT NOT NULL,
  supplier_id             TEXT,            -- eoDvlInvoiceArray[].supplierID
  supplier_name           TEXT,            -- eoDvlInvoiceArray[].supplierName
  po_number               TEXT,
  status                  TEXT,

  connector_pk            BIGINT,
  poll_seq_no             BIGINT NOT NULL DEFAULT 0,
  no_of_items             INTEGER NOT NULL DEFAULT 0,
  no_of_credit_memo       INTEGER NOT NULL DEFAULT 0,

  rec_inv_amt             NUMERIC NOT NULL DEFAULT 0,
  dvl_total_amount        NUMERIC NOT NULL DEFAULT 0,
  ttl_credit_amount       NUMERIC NOT NULL DEFAULT 0,

  is_e_vendor             BOOLEAN NOT NULL DEFAULT false,
  is_delivery_in_future   BOOLEAN NOT NULL DEFAULT false,
  is_show_dvl_date        BOOLEAN NOT NULL DEFAULT false,
  is_manual               BOOLEAN NOT NULL DEFAULT false,
  can_delete_manual       BOOLEAN NOT NULL DEFAULT false,
  show_mismatch           BOOLEAN NOT NULL DEFAULT false,
  is_attachment_attached  BOOLEAN NOT NULL DEFAULT false,

  constructed_at_text     TEXT,            -- source is local-formatted text
  last_updated_at_text    TEXT,            -- source is local-formatted text

  scraped_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  no_data                 BOOLEAN NOT NULL DEFAULT false,
  source                  TEXT NOT NULL DEFAULT 'plum_pos',
  raw_payload             JSONB,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT plum_daily_store_invoices_uq
    UNIQUE (brand_key, store_id, invoice_pk),
  CONSTRAINT plum_daily_store_invoices_business_date_check
    CHECK (business_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoices_receive_date_check
    CHECK (receive_date IS NULL OR receive_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoices_no_of_items_check
    CHECK (no_of_items >= 0),
  CONSTRAINT plum_daily_store_invoices_no_of_credit_memo_check
    CHECK (no_of_credit_memo >= 0),
  CONSTRAINT plum_daily_store_invoices_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::TEXT, 'altametrics'::TEXT])),
  CONSTRAINT plum_daily_store_invoices_brand_key_fkey
    FOREIGN KEY (brand_key) REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  CONSTRAINT plum_daily_store_invoices_store_id_fkey
    FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_brand_day_idx
  ON public.plum_daily_store_invoices USING btree (brand_key, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_store_day_idx
  ON public.plum_daily_store_invoices USING btree (store_id, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_receive_date_idx
  ON public.plum_daily_store_invoices USING btree (receive_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoices_supplier_idx
  ON public.plum_daily_store_invoices USING btree (brand_key, store_id, supplier_id, supplier_name);


CREATE TABLE IF NOT EXISTS public.plum_daily_store_invoice_items (
  id                        BIGSERIAL PRIMARY KEY,
  brand_key                 TEXT NOT NULL,
  store_id                  BIGINT NOT NULL,
  business_date             DATE NOT NULL,   -- dvlInvoiceArray[].busiDate
  receive_date              DATE,            -- dvlInvoiceArray[].receiveDate
  invoice_pk                BIGINT NOT NULL, -- parent eoDvlInvoiceArray[].primaryKey
  invoice_line_pk           BIGINT NOT NULL, -- dvlInvoiceArray[].primaryKey

  invoice_num               TEXT,
  invoice_type              TEXT,
  invoice_status            TEXT,
  invoice_po_number         TEXT,
  is_credit_invoice         BOOLEAN NOT NULL DEFAULT false,
  is_posted                 BOOLEAN NOT NULL DEFAULT false,

  eo_site_vit_pk            BIGINT,
  unique_key                TEXT,
  sku_number                TEXT,
  item_name                 TEXT,
  cust_ing_catgry_name      TEXT,

  case_unit_str             TEXT,
  case_description          TEXT,
  rpt_unit_desc             TEXT,
  ordered_unit              TEXT,
  item_unit_detail          TEXT,
  vit_unit_detail           TEXT,
  obj_url                   TEXT,

  ordered_qnt               NUMERIC NOT NULL DEFAULT 0,
  shipped_qnt               NUMERIC NOT NULL DEFAULT 0,
  received_qnt              NUMERIC NOT NULL DEFAULT 0,
  shipped_base_unit_qty     NUMERIC NOT NULL DEFAULT 0,
  received_base_unit_qty    NUMERIC NOT NULL DEFAULT 0,
  shipped_rpt_unit_qty      NUMERIC NOT NULL DEFAULT 0,
  received_rpt_unit_qty     NUMERIC NOT NULL DEFAULT 0,
  num_base_units_per_case   NUMERIC NOT NULL DEFAULT 0,
  num_rpt_units_per_case    NUMERIC NOT NULL DEFAULT 0,
  conv_value                NUMERIC NOT NULL DEFAULT 0,

  unit_price                NUMERIC NOT NULL DEFAULT 0,
  base_price                NUMERIC NOT NULL DEFAULT 0,
  ui_item_price             NUMERIC NOT NULL DEFAULT 0,
  dvl_cost                  NUMERIC NOT NULL DEFAULT 0,
  total_price               NUMERIC NOT NULL DEFAULT 0,
  unit_taxes                NUMERIC NOT NULL DEFAULT 0,
  base_unit_tax             NUMERIC NOT NULL DEFAULT 0,

  is_ack_exp_for_invoice    BOOLEAN NOT NULL DEFAULT false,
  is_catch_item             BOOLEAN NOT NULL DEFAULT false,
  is_lto_item               BOOLEAN NOT NULL DEFAULT false,
  is_new_case_unit          BOOLEAN NOT NULL DEFAULT false,
  is_tax_based              BOOLEAN NOT NULL DEFAULT false,

  scraped_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  no_data                   BOOLEAN NOT NULL DEFAULT false,
  source                    TEXT NOT NULL DEFAULT 'plum_pos',
  raw_payload               JSONB,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT plum_daily_store_invoice_items_uq
    UNIQUE (brand_key, store_id, invoice_line_pk),
  CONSTRAINT plum_daily_store_invoice_items_business_date_check
    CHECK (business_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoice_items_receive_date_check
    CHECK (receive_date IS NULL OR receive_date >= DATE '2025-01-01'),
  CONSTRAINT plum_daily_store_invoice_items_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::TEXT, 'altametrics'::TEXT])),
  CONSTRAINT plum_daily_store_invoice_items_brand_key_fkey
    FOREIGN KEY (brand_key) REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  CONSTRAINT plum_daily_store_invoice_items_store_id_fkey
    FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT,
  CONSTRAINT plum_daily_store_invoice_items_invoice_fkey
    FOREIGN KEY (brand_key, store_id, invoice_pk)
    REFERENCES public.plum_daily_store_invoices(brand_key, store_id, invoice_pk)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_brand_day_idx
  ON public.plum_daily_store_invoice_items USING btree (brand_key, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_store_day_idx
  ON public.plum_daily_store_invoice_items USING btree (store_id, business_date DESC);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_invoice_pk_idx
  ON public.plum_daily_store_invoice_items USING btree (brand_key, store_id, invoice_pk);

CREATE INDEX IF NOT EXISTS plum_daily_store_invoice_items_sku_idx
  ON public.plum_daily_store_invoice_items USING btree (brand_key, sku_number);


CREATE TABLE IF NOT EXISTS public.plum_store_invoice_suppliers (
  id                        BIGSERIAL PRIMARY KEY,
  brand_key                 TEXT NOT NULL,
  store_id                  BIGINT NOT NULL,
  supplier_pk               BIGINT NOT NULL, -- eoSupplierArray[].primaryKey

  vendor_pk                 BIGINT,          -- eoSupplierArray[].eoCustVendor.primaryKey
  supplier_name             TEXT,            -- eoSupplierArray[].eoCustVendor.name
  supplier_identifier       TEXT,            -- eoSupplierArray[].eoCustVendor.idenNo
  vendor_type               INTEGER,

  is_active                 BOOLEAN NOT NULL DEFAULT false,
  is_item_level_tax         BOOLEAN NOT NULL DEFAULT false,
  is_auto_credit_gen        BOOLEAN NOT NULL DEFAULT false,
  is_allow_edit_tax         BOOLEAN NOT NULL DEFAULT false,
  is_allow_edit_price       BOOLEAN NOT NULL DEFAULT false,

  active_vit_count          INTEGER NOT NULL DEFAULT 0,
  active_item_count         INTEGER,
  item_count                INTEGER,

  scraped_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  source                    TEXT NOT NULL DEFAULT 'plum_pos',
  raw_payload               JSONB,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT plum_store_invoice_suppliers_uq
    UNIQUE (brand_key, store_id, supplier_pk),
  CONSTRAINT plum_store_invoice_suppliers_active_vit_count_check
    CHECK (active_vit_count >= 0),
  CONSTRAINT plum_store_invoice_suppliers_source_check
    CHECK (source = ANY (ARRAY['plum_pos'::TEXT, 'altametrics'::TEXT])),
  CONSTRAINT plum_store_invoice_suppliers_brand_key_fkey
    FOREIGN KEY (brand_key) REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  CONSTRAINT plum_store_invoice_suppliers_store_id_fkey
    FOREIGN KEY (store_id) REFERENCES public.stores(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS plum_store_invoice_suppliers_brand_store_idx
  ON public.plum_store_invoice_suppliers USING btree (brand_key, store_id);

CREATE INDEX IF NOT EXISTS plum_store_invoice_suppliers_vendor_idx
  ON public.plum_store_invoice_suppliers USING btree (brand_key, supplier_name, supplier_identifier);


CREATE TABLE IF NOT EXISTS public.plum_invoice_ingestion_runs (
  id                        BIGSERIAL PRIMARY KEY,
  brand_key                 TEXT NOT NULL,
  trigger_type              TEXT NOT NULL,
  target_start_date         DATE NOT NULL,
  target_end_date           DATE NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending',
  requested_by_user_id      BIGINT,
  started_at                TIMESTAMPTZ,
  finished_at               TIMESTAMPTZ,
  rows_attempted            INTEGER NOT NULL DEFAULT 0,
  rows_upserted             INTEGER NOT NULL DEFAULT 0,
  rows_failed               INTEGER NOT NULL DEFAULT 0,
  error_text                TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_used               TEXT NOT NULL DEFAULT 'plum_pos',
  failed_rows               JSONB NOT NULL DEFAULT '[]'::jsonb,
  upserted_rows             JSONB NOT NULL DEFAULT '[]'::jsonb,

  CONSTRAINT plum_invoice_ingestion_runs_date_order_check
    CHECK (target_start_date <= target_end_date),
  CONSTRAINT plum_invoice_ingestion_runs_start_date_check
    CHECK (target_start_date >= DATE '2025-01-01'),
  CONSTRAINT plum_invoice_ingestion_runs_end_date_check
    CHECK (target_end_date >= DATE '2025-01-01'),
  CONSTRAINT plum_invoice_ingestion_runs_status_check
    CHECK (status = ANY (ARRAY['pending'::TEXT, 'running'::TEXT, 'succeeded'::TEXT, 'failed'::TEXT])),
  CONSTRAINT plum_invoice_ingestion_runs_trigger_type_check
    CHECK (trigger_type = ANY (ARRAY['manual'::TEXT, 'scheduled'::TEXT, 'backfill'::TEXT])),
  CONSTRAINT plum_invoice_ingestion_runs_source_used_check
    CHECK (source_used = ANY (ARRAY['plum_pos'::TEXT, 'altametrics'::TEXT])),
  CONSTRAINT plum_invoice_ingestion_runs_failed_rows_array_check
    CHECK (jsonb_typeof(failed_rows) = 'array'),
  CONSTRAINT plum_invoice_ingestion_runs_upserted_rows_array_check
    CHECK (jsonb_typeof(upserted_rows) = 'array'),
  CONSTRAINT plum_invoice_ingestion_runs_brand_key_fkey
    FOREIGN KEY (brand_key) REFERENCES public.brands(brand_key) ON DELETE RESTRICT,
  CONSTRAINT plum_invoice_ingestion_runs_requested_by_user_id_fkey
    FOREIGN KEY (requested_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS plum_invoice_ingestion_runs_brand_created_idx
  ON public.plum_invoice_ingestion_runs USING btree (brand_key, created_at DESC);

CREATE INDEX IF NOT EXISTS plum_invoice_ingestion_runs_brand_target_idx
  ON public.plum_invoice_ingestion_runs USING btree (brand_key, target_end_date DESC, target_start_date DESC);

CREATE INDEX IF NOT EXISTS plum_invoice_ingestion_runs_status_created_idx
  ON public.plum_invoice_ingestion_runs USING btree (status, created_at DESC);

COMMIT;
