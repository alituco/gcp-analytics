BEGIN;

-- Portal financial snapshots are separate from API ingestion. No inferred brand
-- or application-store foreign key: the portal's own identifiers are evidence.
CREATE TABLE IF NOT EXISTS public.ezcater_portal_payments (
  payment_id TEXT PRIMARY KEY,
  amount NUMERIC(20, 2) NOT NULL,
  sent_on DATE NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  name TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  order_count INTEGER NOT NULL CHECK (order_count >= 0),
  ad_spend_count INTEGER NOT NULL CHECK (ad_spend_count >= 0),
  order_payout_total NUMERIC(20, 2) NOT NULL,
  advertising_total NUMERIC(20, 2) NOT NULL,
  snapshot_path TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  source_files_sha256 JSONB NOT NULL,
  run_id TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (start_date <= end_date),
  CHECK (amount = order_payout_total + advertising_total)
);

CREATE INDEX IF NOT EXISTS ezcater_portal_payments_sent_on_idx
  ON public.ezcater_portal_payments (sent_on DESC, payment_id);

CREATE TABLE IF NOT EXISTS public.ezcater_portal_payment_orders (
  payment_id TEXT NOT NULL REFERENCES public.ezcater_portal_payments(payment_id) ON DELETE CASCADE,
  payment_item_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_uuid UUID NOT NULL,
  order_number TEXT NOT NULL,
  store_number TEXT,
  amount_paid NUMERIC(20, 2) NOT NULL,
  food_total NUMERIC(20, 2) NOT NULL,
  commission NUMERIC(20, 2) NOT NULL,
  sales_tax NUMERIC(20, 2) NOT NULL,
  payment_transaction_fee NUMERIC(20, 2) NOT NULL,
  caterer_total_due NUMERIC(20, 2) NOT NULL,
  raw_financial_row JSONB NOT NULL,
  source_order_line INTEGER NOT NULL CHECK (source_order_line > 0),
  source_workbook_row INTEGER NOT NULL CHECK (source_workbook_row > 0),
  PRIMARY KEY (payment_id, payment_item_id),
  UNIQUE (payment_id, order_uuid),
  UNIQUE (payment_id, order_number),
  CHECK (amount_paid = caterer_total_due)
);

CREATE INDEX IF NOT EXISTS ezcater_portal_payment_orders_store_idx
  ON public.ezcater_portal_payment_orders (store_number, payment_id);

CREATE TABLE IF NOT EXISTS public.ezcater_portal_payment_ad_spend (
  payment_id TEXT NOT NULL REFERENCES public.ezcater_portal_payments(payment_id) ON DELETE CASCADE,
  row_index INTEGER NOT NULL CHECK (row_index > 0),
  store_number TEXT,
  transaction_date TIMESTAMP,
  charge_type TEXT NOT NULL,
  cost NUMERIC(20, 2) NOT NULL,
  tax NUMERIC(20, 2) NOT NULL,
  credit NUMERIC(20, 2) NOT NULL,
  total NUMERIC(20, 2) NOT NULL,
  order_count INTEGER,
  raw_financial_row JSONB NOT NULL,
  PRIMARY KEY (payment_id, row_index),
  CHECK (order_count IS NULL OR order_count >= 0),
  CHECK (total = cost + tax + credit)
);

COMMENT ON COLUMN public.ezcater_portal_payment_orders.raw_financial_row IS
  'Allowlisted source financial cells only. Customer, delivery address, driver, account, item and modifier details remain in local snapshot files.';
COMMENT ON COLUMN public.ezcater_portal_payment_ad_spend.raw_financial_row IS
  'Allowlisted source advertising financial cells; source workbook row is row_index.';
COMMENT ON COLUMN public.ezcater_portal_payments.snapshot_path IS
  'Local evidence directory; contains payment.json, workbook.json, orders.ndjson, reconciliation.json, manifest.json and source workbook.';

COMMIT;
