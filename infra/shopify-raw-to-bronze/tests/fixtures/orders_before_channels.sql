WITH
  ranked AS (
   SELECT
     o.*
   , row_number() OVER (PARTITION BY o.brand_id, o.shop_domain, o.order_id ORDER BY o.updated_at DESC NULLS LAST, o.captured_at DESC NULLS LAST, o.ingested_at DESC NULLS LAST, o.order_snapshot_id DESC) snapshot_rank
   FROM
     (gcp_bronze.shopify_api_order_snapshots_v1 o
   INNER JOIN gcp_bronze.shopify_api_published_batches_v1 p ON ((o.brand_id = p.brand_id) AND (o.shop_domain = p.shop_domain) AND (o.source_batch_id = p.source_batch_id) AND (o.source_manifest_key = p.source_manifest_key)))
   WHERE (o.source_system = 'shopify_api')
)
SELECT
  brand_id
, shop_domain
, source_system
, source_batch_id
, source_manifest_key
, source_object_key
, schema_version
, captured_at
, ingested_at
, order_id
, order_snapshot_id
, order_name
, created_at
, updated_at
, processed_at
, cancelled_at
, cancel_reason
, financial_status
, fulfillment_status
, is_test
, taxes_included
, currency
, presentment_currency
, original_total
, current_total
, original_subtotal
, current_subtotal
, original_discount
, current_discount
, original_tax
, current_tax
, shipping_amount
, refunded_amount
, CAST(at_timezone(with_timezone(created_at, 'UTC'), 'America/Chicago') AS date) order_date
FROM
  ranked
WHERE (snapshot_rank = 1)
