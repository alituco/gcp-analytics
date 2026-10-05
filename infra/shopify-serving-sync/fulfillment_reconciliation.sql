-- Read-only diagnostic over the existing order table; no new objects.
-- January 2024 through September 2026 in the Shopify shop's Chicago timezone.
-- These explicitly named candidates are not asserted to equal Shopify analytics.

-- Establish capture coverage before interpreting any historical comparison.
SELECT count(*) AS retained_orders,
       count(*) FILTER (WHERE fulfillment_history_version = 1) AS complete_captures,
       count(*) FILTER (WHERE fulfillment_history_version IS NULL) AS unknown_captures,
       count(*) FILTER (WHERE fulfillment_history_version = 1
                        AND jsonb_array_length(fulfillment_history->'fulfillments') = 0)
         AS complete_empty_captures,
       min(fulfillment_captured_at) AS oldest_complete_capture,
       max(fulfillment_captured_at) AS newest_complete_capture
FROM serving.shopify_orders
WHERE brand_id = 'dunn_brothers'
  AND shop_domain = 'dunn-brothers-coffee.myshopify.com';

WITH parameters AS (
  SELECT date '2024-01-01' AS start_day, date '2026-10-01' AS end_day,
         'America/Chicago'::text AS shop_timezone
), orders AS (
  SELECT order_id, created_at, cancelled_at, fulfillment_status,
         fulfillment_history
  FROM serving.shopify_orders
  WHERE brand_id = 'dunn_brothers'
    AND shop_domain = 'dunn-brothers-coffee.myshopify.com'
    AND is_test IS FALSE
    AND fulfillment_history_version = 1
), retained_fulfillments AS (
  SELECT o.order_id, o.cancelled_at, o.fulfillment_status,
         f->>'status' AS shipment_status, (f->>'totalQuantity')::bigint AS quantity,
         (f->>'createdAt')::timestamptz AS fulfilled_at,
         (f->>'inTransitAt')::timestamptz AS in_transit_at,
         (f->>'deliveredAt')::timestamptz AS delivered_at
  FROM orders o
  CROSS JOIN LATERAL jsonb_array_elements(o.fulfillment_history->'fulfillments') f
), successful AS (
  -- Partial orders qualify when at least one positive-quantity fulfillment
  -- succeeded. Cancelled/error/failure/pending fulfillment records do not.
  -- Later order cancellation does not undo the recorded shipment; report that
  -- subset separately, rather than silently erasing it from history.
  SELECT * FROM retained_fulfillments WHERE shipment_status = 'SUCCESS' AND quantity > 0
), events AS (
  SELECT order_id, 'orders_with_successful_fulfillment_created' AS metric,
         fulfilled_at AS happened_at FROM successful
  UNION ALL
  -- Actual Shopify report evidence includes four cancelled orders whose only
  -- retained fulfillment is CANCELLED/LABEL_VOIDED. Excluding all cancelled
  -- fulfillments therefore cannot reproduce this store's historical report.
  SELECT order_id, 'orders_with_successful_or_cancelled_fulfillment_created', fulfilled_at
  FROM retained_fulfillments WHERE shipment_status IN ('SUCCESS', 'CANCELLED') AND quantity > 0
  UNION ALL
  SELECT order_id, 'orders_with_any_positive_fulfillment_created', fulfilled_at
  FROM retained_fulfillments WHERE quantity > 0
  UNION ALL
  SELECT order_id, 'orders_with_successful_fulfillment_created_order_cancelled',
         fulfilled_at FROM successful WHERE cancelled_at IS NOT NULL
  UNION ALL
  SELECT order_id, 'orders_with_successful_fulfillment_created_status_now_fulfilled',
         fulfilled_at FROM successful WHERE fulfillment_status = 'FULFILLED'
  UNION ALL
  SELECT order_id, 'orders_first_successful_fulfillment_created', min(fulfilled_at)
  FROM successful GROUP BY order_id
  UNION ALL
  SELECT order_id, 'orders_latest_successful_fulfillment_created', max(fulfilled_at)
  FROM successful GROUP BY order_id
  UNION ALL
  SELECT order_id, 'orders_with_successful_fulfillment_in_transit', in_transit_at
  FROM successful WHERE in_transit_at IS NOT NULL
  UNION ALL
  SELECT order_id, 'orders_with_successful_fulfillment_delivered', delivered_at
  FROM successful WHERE delivered_at IS NOT NULL
  UNION ALL
  -- This intentionally different created-order cohort exposes why a current
  -- FULFILLED status count is not a fulfillment-event-period metric.
  SELECT order_id, 'orders_created_status_now_fulfilled', created_at
  FROM orders WHERE fulfillment_status = 'FULFILLED'
), in_period AS (
  SELECT e.order_id, e.metric,
         date_trunc('month', e.happened_at AT TIME ZONE p.shop_timezone)::date AS month
  FROM events e CROSS JOIN parameters p
  WHERE e.happened_at >= p.start_day::timestamp AT TIME ZONE p.shop_timezone
    AND e.happened_at < p.end_day::timestamp AT TIME ZONE p.shop_timezone
), metrics(metric) AS (
  VALUES ('orders_with_successful_fulfillment_created'),
         ('orders_with_successful_or_cancelled_fulfillment_created'),
         ('orders_with_any_positive_fulfillment_created'),
         ('orders_with_successful_fulfillment_created_order_cancelled'),
         ('orders_with_successful_fulfillment_created_status_now_fulfilled'),
         ('orders_first_successful_fulfillment_created'),
         ('orders_latest_successful_fulfillment_created'),
         ('orders_with_successful_fulfillment_in_transit'),
         ('orders_with_successful_fulfillment_delivered'),
         ('orders_created_status_now_fulfilled')
), months AS (
  SELECT generate_series(p.start_day::timestamp,
                         p.end_day::timestamp - interval '1 month',
                         interval '1 month')::date AS month
  FROM parameters p
), counts AS (
  SELECT metric, month, count(DISTINCT order_id) AS distinct_orders
  FROM in_period GROUP BY metric, month
), report AS (
  SELECT to_char(m.month, 'YYYY-MM') AS period, k.metric,
         coalesce(c.distinct_orders, 0) AS distinct_orders
  FROM months m CROSS JOIN metrics k
  LEFT JOIN counts c ON c.month = m.month AND c.metric = k.metric
  UNION ALL
  -- Recompute period distinct orders; never sum monthly distinct counts.
  SELECT 'TOTAL', k.metric, count(DISTINCT p.order_id)
  FROM metrics k LEFT JOIN in_period p ON p.metric = k.metric
  GROUP BY k.metric
)
SELECT period, metric, distinct_orders FROM report ORDER BY period, metric;
