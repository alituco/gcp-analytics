-- App-owned invoice evidence; the serving sync uses explicit columns and leaves
-- this value untouched. No changes to captured Shopify financial history.
BEGIN;
ALTER TABLE serving.shopify_orders
  ADD COLUMN IF NOT EXISTS invoice_reporting jsonb;
COMMENT ON COLUMN serving.shopify_orders.invoice_reporting IS
  'Audited external invoice freight evidence, including source/date/currency and financial-history fingerprint. Never inferred from Shopify list shipping rates.';
COMMIT;
