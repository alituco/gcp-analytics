-- Add fulfillment history to the existing order table only. No new tables or grants.
-- Apply after 0050_shopify_serving_sync.sql before enabling the serving feature gate.
BEGIN;
ALTER TABLE serving.shopify_orders
  ADD COLUMN IF NOT EXISTS fulfillment_history_version integer,
  ADD COLUMN IF NOT EXISTS fulfillment_captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS fulfillment_history jsonb;
COMMIT;
