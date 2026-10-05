-- Dedicated Shopify serving tables; does not alter existing serving facts.
BEGIN;
CREATE SCHEMA IF NOT EXISTS serving;
CREATE TABLE IF NOT EXISTS serving.shopify_orders (
  brand_id text NOT NULL, shop_domain text NOT NULL, order_id text NOT NULL,
  source_system text, source_batch_id text NOT NULL, source_manifest_key text NOT NULL,
  source_object_key text, schema_version integer, captured_at timestamptz,
  ingested_at timestamptz, order_snapshot_id text NOT NULL, order_name text,
  created_at timestamptz, updated_at timestamptz, processed_at timestamptz,
  cancelled_at timestamptz, cancel_reason text, financial_status text,
  fulfillment_status text, is_test boolean, taxes_included boolean, currency text,
  presentment_currency text, original_total numeric(20,4), current_total numeric(20,4),
  original_subtotal numeric(20,4), current_subtotal numeric(20,4),
  original_discount numeric(20,4), current_discount numeric(20,4),
  original_tax numeric(20,4), current_tax numeric(20,4), shipping_amount numeric(20,4),
  refunded_amount numeric(20,4), order_date date,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, shop_domain, order_id)
);
CREATE INDEX IF NOT EXISTS shopify_orders_date_idx
  ON serving.shopify_orders (brand_id, shop_domain, order_date);
CREATE TABLE IF NOT EXISTS serving.shopify_order_items (
  brand_id text NOT NULL, shop_domain text NOT NULL, order_id text NOT NULL,
  line_item_id text NOT NULL, source_system text, source_batch_id text NOT NULL,
  source_manifest_key text NOT NULL, source_object_key text, schema_version integer,
  captured_at timestamptz, ingested_at timestamptz, order_snapshot_id text NOT NULL,
  product_id text, variant_id text, name text, title text, sku text, product_title text,
  variant_title text, variant_sku text, quantity bigint, current_quantity bigint,
  currency text, original_unit_price numeric(20,4), discounted_unit_price numeric(20,4),
  original_line_total numeric(20,4), discounted_line_total numeric(20,4), order_date date,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (brand_id, shop_domain, order_id, line_item_id),
  FOREIGN KEY (brand_id, shop_domain, order_id)
    REFERENCES serving.shopify_orders (brand_id, shop_domain, order_id)
);
CREATE TABLE IF NOT EXISTS public.shopify_sync_state (
  brand_id text NOT NULL, shop_domain text NOT NULL,
  processed_batches jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_success_at timestamptz, latest_source_publication_at timestamptz,
  PRIMARY KEY (brand_id, shop_domain)
);
CREATE TABLE IF NOT EXISTS public.shopify_sync_runs (
  id uuid PRIMARY KEY, brand_id text NOT NULL, shop_domain text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('sync', 'preview')),
  status text NOT NULL CHECK (status IN ('running','succeeded','failed','preview','noop','abandoned')),
  started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  order_count integer NOT NULL DEFAULT 0, item_count integer NOT NULL DEFAULT 0,
  batch_count integer NOT NULL DEFAULT 0, scanned_bytes bigint NOT NULL DEFAULT 0,
  source_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
  query_log jsonb NOT NULL DEFAULT '[]'::jsonb, error_code text
);
CREATE INDEX IF NOT EXISTS shopify_sync_runs_started_idx
  ON public.shopify_sync_runs (brand_id, shop_domain, started_at DESC);
COMMIT;
