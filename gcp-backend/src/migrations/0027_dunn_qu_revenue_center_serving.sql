BEGIN;

CREATE SCHEMA IF NOT EXISTS serving;

CREATE TABLE IF NOT EXISTS serving.dunn_qu_store_hour_rev_center_v1 (
  brand_key text NOT NULL DEFAULT 'dunn_brothers',
  business_date date NOT NULL,
  store_id bigint NOT NULL,
  source_store_id bigint NOT NULL,
  store_name text NOT NULL,
  hour_of_day smallint NOT NULL,
  revenue_center_key text NOT NULL,
  rev_center_id text,
  rev_center_name text NOT NULL,
  source_order_channel text NOT NULL,
  source_order_type text NOT NULL,
  mapping_method text NOT NULL,
  source_dataset text NOT NULL DEFAULT 'qu_legacy',
  source_check_rows integer NOT NULL DEFAULT 0,
  check_count integer NOT NULL DEFAULT 0,
  guest_count integer NOT NULL DEFAULT 0,
  net_sales_cents bigint NOT NULL DEFAULT 0,
  gross_sales_cents bigint NOT NULL DEFAULT 0,
  taxes_cents bigint NOT NULL DEFAULT 0,
  discounts_cents bigint NOT NULL DEFAULT 0,
  tips_cents bigint NOT NULL DEFAULT 0,
  total_cents bigint NOT NULL DEFAULT 0,
  extraction_version text NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dunn_qu_store_hour_rev_center_v1_pk PRIMARY KEY (
    brand_key,
    business_date,
    store_id,
    hour_of_day,
    source_dataset,
    source_order_channel,
    source_order_type
  ),
  CONSTRAINT dunn_qu_store_hour_rev_center_v1_brand_check
    CHECK (brand_key = 'dunn_brothers'),
  CONSTRAINT dunn_qu_store_hour_rev_center_v1_hour_check
    CHECK (hour_of_day BETWEEN -1 AND 23),
  CONSTRAINT dunn_qu_store_hour_rev_center_v1_mapping_check
    CHECK (mapping_method IN ('direct_channel', 'qu_order_type', 'unresolved')),
  CONSTRAINT dunn_qu_store_hour_rev_center_v1_source_check
    CHECK (source_dataset = 'qu_legacy'),
  CONSTRAINT dunn_qu_store_hour_rev_center_v1_counts_check
    CHECK (
      source_check_rows >= 0
      AND check_count >= 0
      AND guest_count >= 0
    )
);

CREATE INDEX IF NOT EXISTS dunn_qu_store_hour_rev_center_v1_store_date_idx
  ON serving.dunn_qu_store_hour_rev_center_v1 (store_id, business_date);

CREATE INDEX IF NOT EXISTS dunn_qu_store_hour_rev_center_v1_date_center_idx
  ON serving.dunn_qu_store_hour_rev_center_v1 (
    business_date,
    rev_center_id
  );

COMMENT ON TABLE serving.dunn_qu_store_hour_rev_center_v1 IS
  'Temporary additive Dunn QU revenue-center aggregate derived from canonical historical checks. Raw, Bronze, Silver, and the shared serving facts remain unchanged.';

COMMENT ON COLUMN serving.dunn_qu_store_hour_rev_center_v1.hour_of_day IS
  'Local check hour from the source timestamp; -1 is reserved for a missing timestamp.';

COMMENT ON COLUMN serving.dunn_qu_store_hour_rev_center_v1.mapping_method IS
  'direct_channel uses an explicit QU digital channel; qu_order_type uses the selected QU order type; unresolved preserves ambiguous legacy values.';

COMMIT;
