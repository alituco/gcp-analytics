WITH
  business AS (
   WITH
     business AS (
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
      , source_name
      , sales_channel
      , CAST(at_timezone(with_timezone(created_at, 'UTC'), 'America/Chicago') AS date) order_date
      FROM
        ranked
      WHERE (snapshot_rank = 1)
   )
,    histories AS (
      SELECT
        o.brand_id
      , o.shop_domain
      , o.order_id
      , o.fulfillment_history_version
      , o.fulfillment_captured_at
      , o.fulfillment_history_json
      , row_number() OVER (PARTITION BY o.brand_id, o.shop_domain, o.order_id ORDER BY o.fulfillment_captured_at DESC NULLS LAST, o.updated_at DESC NULLS LAST, o.ingested_at DESC NULLS LAST, o.order_snapshot_id DESC) history_rank
      FROM
        (gcp_bronze.shopify_api_order_snapshots_v1 o
      INNER JOIN gcp_bronze.shopify_api_published_batches_v1 p ON ((o.brand_id = p.brand_id) AND (o.shop_domain = p.shop_domain) AND (o.source_batch_id = p.source_batch_id) AND (o.source_manifest_key = p.source_manifest_key)))
      WHERE ((o.source_system = 'shopify_api') AND (o.fulfillment_history_version = 1) AND (o.fulfillment_captured_at IS NOT NULL) AND (o.fulfillment_history_json IS NOT NULL))
   )
   SELECT
     b.brand_id
   , b.shop_domain
   , b.source_system
   , b.source_batch_id
   , b.source_manifest_key
   , b.source_object_key
   , b.schema_version
   , b.captured_at
   , b.ingested_at
   , b.order_id
   , b.order_snapshot_id
   , b.order_name
   , b.created_at
   , b.updated_at
   , b.processed_at
   , b.cancelled_at
   , b.cancel_reason
   , b.financial_status
   , b.fulfillment_status
   , b.is_test
   , b.taxes_included
   , b.currency
   , b.presentment_currency
   , b.original_total
   , b.current_total
   , b.original_subtotal
   , b.current_subtotal
   , b.original_discount
   , b.current_discount
   , b.original_tax
   , b.current_tax
   , b.shipping_amount
   , b.refunded_amount
   , b.source_name
   , b.sales_channel
   , h.fulfillment_history_version
   , h.fulfillment_captured_at
   , h.fulfillment_history_json
   , b.order_date
   FROM
     (business b
   LEFT JOIN histories h ON ((b.brand_id = h.brand_id) AND (b.shop_domain = h.shop_domain) AND (b.order_id = h.order_id) AND (h.history_rank = 1)))
)
, financial_histories AS (
   SELECT
     o.brand_id
   , o.shop_domain
   , o.order_id
   , o.financial_history_version
   , o.financial_order_updated_at
   , o.financial_captured_at
   , o.financial_history_json
   , row_number() OVER (PARTITION BY o.brand_id, o.shop_domain, o.order_id ORDER BY o.financial_order_updated_at DESC NULLS LAST, o.financial_captured_at DESC NULLS LAST, o.ingested_at DESC NULLS LAST, o.order_snapshot_id DESC) financial_history_rank
   FROM
     (gcp_bronze.shopify_api_order_snapshots_v1 o
   INNER JOIN gcp_bronze.shopify_api_published_batches_v1 p ON ((o.brand_id = p.brand_id) AND (o.shop_domain = p.shop_domain) AND (o.source_batch_id = p.source_batch_id) AND (o.source_manifest_key = p.source_manifest_key)))
   WHERE ((o.source_system = 'shopify_api') AND (o.financial_history_version = 1) AND (o.financial_order_updated_at IS NOT NULL) AND (o.financial_captured_at IS NOT NULL) AND (o.financial_history_json IS NOT NULL))
)
SELECT
  b.brand_id
, b.shop_domain
, b.source_system
, b.source_batch_id
, b.source_manifest_key
, b.source_object_key
, b.schema_version
, b.captured_at
, b.ingested_at
, b.order_id
, b.order_snapshot_id
, b.order_name
, b.created_at
, b.updated_at
, b.processed_at
, b.cancelled_at
, b.cancel_reason
, b.financial_status
, b.fulfillment_status
, b.is_test
, b.taxes_included
, b.currency
, b.presentment_currency
, b.original_total
, b.current_total
, b.original_subtotal
, b.current_subtotal
, b.original_discount
, b.current_discount
, b.original_tax
, b.current_tax
, b.shipping_amount
, b.refunded_amount
, b.source_name
, b.sales_channel
, b.fulfillment_history_version
, b.fulfillment_captured_at
, b.fulfillment_history_json
, f.financial_history_version
, f.financial_order_updated_at
, f.financial_captured_at
, f.financial_history_json
, b.order_date
FROM
  (business b
LEFT JOIN financial_histories f ON ((b.brand_id = f.brand_id) AND (b.shop_domain = f.shop_domain) AND (b.order_id = f.order_id) AND (f.financial_history_rank = 1)))
