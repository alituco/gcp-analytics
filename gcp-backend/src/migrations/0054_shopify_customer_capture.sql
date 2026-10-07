-- Identity data is separate from financial facts and deferred account mappings.
-- No AWS catalog tables, IAM permissions, or application API grants are needed.
BEGIN;
CREATE SCHEMA IF NOT EXISTS shopify_identity;
REVOKE ALL ON SCHEMA shopify_identity FROM PUBLIC;

CREATE TABLE IF NOT EXISTS shopify_identity.customers (
  shop_domain text NOT NULL, entity_id text NOT NULL,
  source_updated_at timestamptz NOT NULL, captured_at timestamptz NOT NULL,
  customer_id text, payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
  schema_version integer NOT NULL CHECK (schema_version=1),
  raw_key text NOT NULL, raw_sha256 text NOT NULL,
  PRIMARY KEY (shop_domain,entity_id)
);
CREATE TABLE IF NOT EXISTS shopify_identity.order_contacts
  (LIKE shopify_identity.customers INCLUDING ALL);
CREATE TABLE IF NOT EXISTS shopify_identity.companies
  (LIKE shopify_identity.customers INCLUDING ALL);
CREATE INDEX IF NOT EXISTS shopify_order_contacts_customer_idx
  ON shopify_identity.order_contacts(shop_domain,customer_id);
CREATE TABLE IF NOT EXISTS shopify_identity.sync_state (
  shop_domain text NOT NULL,
  entity text NOT NULL CHECK(entity IN ('customers','orders','companies')),
  revision bigint NOT NULL DEFAULT 0,
  progress jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_page_at timestamptz,
  PRIMARY KEY(shop_domain,entity)
);
COMMIT;
