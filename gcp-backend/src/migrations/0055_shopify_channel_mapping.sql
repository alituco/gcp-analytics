-- Application-owned decisions only; Shopify ingestion never writes these tables.
BEGIN;
CREATE SCHEMA IF NOT EXISTS app_shopify_channels;
REVOKE ALL ON SCHEMA app_shopify_channels FROM PUBLIC;
CREATE TABLE IF NOT EXISTS app_shopify_channels.revisions (
  shop_domain text PRIMARY KEY, revision integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS app_shopify_channels.accounts (
  shop_domain text NOT NULL, id text NOT NULL, name text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('ecomm','wholesale','fh_roasted','cpg','unclassified')),
  require_review boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1, source text NOT NULL DEFAULT 'admin',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_domain,id), UNIQUE (shop_domain,name)
);
CREATE TABLE IF NOT EXISTS app_shopify_channels.customer_links (
  shop_domain text NOT NULL, customer_id text NOT NULL, account_id text,
  channel text CHECK (channel IN ('ecomm','wholesale','fh_roasted','cpg','unclassified')),
  require_review boolean NOT NULL DEFAULT false,
  accepted_signals text[] NOT NULL DEFAULT '{}',
  source text NOT NULL DEFAULT 'admin', updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_domain,customer_id),
  FOREIGN KEY (shop_domain,account_id) REFERENCES app_shopify_channels.accounts(shop_domain,id),
  CHECK (account_id IS NOT NULL OR channel IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS app_shopify_channels.order_overrides (
  shop_domain text NOT NULL, order_id text NOT NULL, account_id text,
  channel text NOT NULL CHECK (channel IN ('ecomm','wholesale','fh_roasted','cpg','unclassified')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_domain,order_id),
  FOREIGN KEY (shop_domain,account_id) REFERENCES app_shopify_channels.accounts(shop_domain,id)
);
CREATE TABLE IF NOT EXISTS app_shopify_channels.review_resolutions (
  shop_domain text NOT NULL, order_id text NOT NULL, evidence_hash text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(shop_domain,order_id)
);
CREATE TABLE IF NOT EXISTS app_shopify_channels.audit (
  id bigserial PRIMARY KEY, shop_domain text NOT NULL, revision integer NOT NULL,
  actor text NOT NULL, action text NOT NULL, reason text NOT NULL,
  before_value jsonb, after_value jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shopify_channels_links_account
  ON app_shopify_channels.customer_links(shop_domain,account_id);
CREATE INDEX IF NOT EXISTS shopify_channels_audit_revision
  ON app_shopify_channels.audit(shop_domain,revision);
INSERT INTO app_shopify_channels.revisions(shop_domain)
VALUES ('dunn-brothers-coffee.myshopify.com') ON CONFLICT DO NOTHING;
COMMIT;
