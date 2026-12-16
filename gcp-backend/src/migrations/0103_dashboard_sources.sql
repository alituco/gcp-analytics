-- Apply only after 0100–0102 and reconciliation. All readers start disabled.
CREATE TABLE sales_history.dashboard_sources (
  brand_key text NOT NULL CHECK (brand_key IN ('dunn_brothers','rusty_taco','mooyah')),
  dashboard text NOT NULL CHECK (dashboard IN ('daily','weekly','hourly')),
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (brand_key, dashboard)
);
REVOKE ALL ON sales_history.dashboard_sources FROM PUBLIC;
INSERT INTO sales_history.dashboard_sources (brand_key, dashboard)
SELECT brand_key, dashboard
FROM (VALUES ('dunn_brothers'), ('rusty_taco'), ('mooyah')) brands(brand_key)
CROSS JOIN (VALUES ('daily'), ('weekly'), ('hourly')) pages(dashboard);
