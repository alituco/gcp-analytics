BEGIN;

CREATE SCHEMA IF NOT EXISTS serving;

CREATE TABLE serving.dunn_bi_refresh_slots (
  slot timestamptz PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error text
);

-- A published parent row distinguishes a valid empty report from a missing one.
CREATE TABLE serving.dunn_bi_store_days (
  store_number bigint NOT NULL CHECK (store_number > 0),
  business_date date NOT NULL,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (store_number, business_date)
);

CREATE TABLE serving.dunn_bi_item_sales (
  store_number bigint NOT NULL,
  business_date date NOT NULL,
  item_code text NOT NULL CHECK (item_code ~ '^[0-9]{1,60}$'),
  item_name text NOT NULL,
  quantity numeric NOT NULL,
  net_sales numeric NOT NULL,
  PRIMARY KEY (store_number, business_date, item_code),
  FOREIGN KEY (store_number, business_date)
    REFERENCES serving.dunn_bi_store_days(store_number, business_date) ON DELETE CASCADE
);
CREATE INDEX dunn_bi_item_sales_catalog
  ON serving.dunn_bi_item_sales (store_number, item_code, business_date DESC)
  INCLUDE (item_name);

COMMIT;
