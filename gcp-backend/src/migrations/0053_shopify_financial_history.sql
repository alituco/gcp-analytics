-- Carry complete sales-agreement history through the existing Shopify order table.
-- NULL remains distinct from a verified complete history with no events.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('serving.shopify_orders') IS NOT NULL THEN
    ALTER TABLE serving.shopify_orders
      ADD COLUMN IF NOT EXISTS financial_history_version integer,
      ADD COLUMN IF NOT EXISTS financial_order_updated_at timestamptz,
      ADD COLUMN IF NOT EXISTS financial_captured_at timestamptz,
      ADD COLUMN IF NOT EXISTS financial_history jsonb,
      ADD COLUMN IF NOT EXISTS financial_first_event_date date,
      ADD COLUMN IF NOT EXISTS financial_last_event_date date;
    COMMENT ON COLUMN serving.shopify_orders.financial_history IS
      'Versioned, complete signed Shopify sales-agreement history; use only when its parent updated_at matches the current order.';
    COMMENT ON COLUMN serving.shopify_orders.financial_order_updated_at IS
      'Shopify order updated_at associated with this complete financial capture.';
    CREATE INDEX IF NOT EXISTS shopify_orders_financial_event_dates_idx
      ON serving.shopify_orders
      (brand_id, shop_domain, financial_first_event_date, financial_last_event_date)
      WHERE financial_history_version = 1;
  END IF;
END $$;
COMMIT;
