-- Enrich the existing Shopify serving table without changing pipeline grants.
-- Some development databases do not have the separate Shopify pipeline yet.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('serving.shopify_orders') IS NOT NULL THEN
    ALTER TABLE serving.shopify_orders
      ADD COLUMN IF NOT EXISTS source_name text,
      ADD COLUMN IF NOT EXISTS sales_channel text,
      ADD COLUMN IF NOT EXISTS order_tags text[],
      ADD COLUMN IF NOT EXISTS source_metadata_snapshot_id text,
      ADD COLUMN IF NOT EXISTS source_metadata_captured_at timestamptz;
    COMMENT ON COLUMN serving.shopify_orders.source_metadata_snapshot_id IS
      'Metadata is usable only when this matches the current order_snapshot_id.';
    COMMENT ON COLUMN serving.shopify_orders.order_tags IS
      'NULL means tags were not captured; an empty array means a verified empty tag list.';
  END IF;
END $$;
COMMIT;
