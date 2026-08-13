const DEFAULT_SOURCE_LOOKBACK_DAYS = 120;

function sqlDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid reconciliation date: ${value}`);
  }
  return value;
}

export function buildOloPosReconciliationQuery(input: {
  startDate: string;
  endDate: string;
  sourceLookbackDays?: number;
}): string {
  const startDate = sqlDate(input.startDate);
  const endDate = sqlDate(input.endDate);
  const sourceLookbackDays = Number.isInteger(input.sourceLookbackDays)
    ? Math.max(1, Number(input.sourceLookbackDays))
    : DEFAULT_SOURCE_LOOKBACK_DAYS;

  return `
WITH olo_source AS (
  SELECT
    CASE
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'ezcater'
        THEN 'ezcater:' || coalesce(
          nullif(trim(external_reference), ''),
          CAST(order_id AS varchar)
        )
      ELSE 'olo:' || CAST(order_id AS varchar)
    END AS logical_order_key,
    CAST(order_id AS varchar) AS order_id,
    pos_ref,
    CAST(try_cast(store_number AS integer) AS varchar) AS store_id,
    CAST(coalesce(time_wanted_ts, time_placed_ts) AS date) AS fulfillment_date,
    CASE
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'doordash' THEN 'doordash'
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'uber' THEN 'uber'
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'grubhub' THEN 'grubhub'
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'postmates' THEN 'postmates'
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'ezcater'
        AND lower(delivery_method) = 'delivery' THEN 'ezcater_delivery'
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'ezcater'
        AND lower(delivery_method) = 'pickup' THEN 'ezcater_pickup'
      WHEN lower(coalesce(ordering_provider_slug, '')) = 'favor' THEN 'olo_pickup'
      WHEN ordering_provider_slug IS NULL
        AND lower(delivery_method) = 'dispatch' THEN 'olo_dispatch'
      WHEN ordering_provider_slug IS NULL
        AND lower(delivery_method) = 'curbside' THEN 'olo_curbside'
      WHEN ordering_provider_slug IS NULL
        AND lower(delivery_method) = 'pickup' THEN 'olo_pickup'
      ELSE 'unmapped_olo'
    END AS channel,
    CAST(round(
      (
        subtotal - coalesce(discount, 0)
        + CASE
            WHEN lower(coalesce(ordering_provider_slug, '')) = 'ezcater'
              AND lower(delivery_method) = 'pickup'
              THEN coalesce(fees_total, 0)
            WHEN (
              lower(coalesce(ordering_provider_slug, '')) = 'ezcater'
              AND lower(delivery_method) = 'delivery'
            ) OR (
              ordering_provider_slug IS NULL
              AND lower(delivery_method) = 'dispatch'
            ) THEN coalesce(customer_delivery, 0) + coalesce(tip, 0)
            ELSE 0
          END
      ) * 100
    ) AS bigint) AS comparable_sales_cents,
    ingested_at
  FROM gcp_bronze.olo_orders_clean
  WHERE landing_date BETWEEN date_add('day', -${sourceLookbackDays}, DATE '${startDate}')
      AND date_add('day', 2, DATE '${endDate}')
),
olo_lifecycle_ranked AS (
  SELECT
    *,
    row_number() OVER (
      PARTITION BY store_id, logical_order_key
      ORDER BY ingested_at DESC, fulfillment_date DESC, order_id DESC
    ) AS lifecycle_rank
  FROM olo_source
),
olo_variants AS (
  SELECT
    logical_order_key,
    order_id,
    pos_ref,
    store_id,
    fulfillment_date,
    channel,
    comparable_sales_cents,
    ingested_at
  FROM olo_lifecycle_ranked
  WHERE (
      channel NOT IN ('ezcater_delivery', 'ezcater_pickup')
      OR lifecycle_rank = 1
    )
    AND fulfillment_date
      BETWEEN date_add('day', -1, DATE '${startDate}')
      AND date_add('day', 1, DATE '${endDate}')
),
pos_checks AS (
  SELECT
    check_key AS pos_check_key,
    CAST(try_cast(store_id AS integer) AS varchar) AS store_id,
    business_date,
    net_sales_cents,
    json_extract_scalar(raw_json, '$.onlineID') AS online_id,
    CASE revenue_center_id
      WHEN '777789' THEN 'doordash'
      WHEN '777788' THEN 'uber'
      WHEN '777791' THEN 'grubhub'
      WHEN '777794' THEN 'postmates'
      WHEN '7777851' THEN 'ezcater_delivery'
      WHEN '7777852' THEN 'ezcater_pickup'
      WHEN '777782' THEN 'olo_dispatch'
      WHEN '777779' THEN 'olo_curbside'
      WHEN '777784' THEN 'olo_pickup'
      ELSE 'unmapped_pos'
    END AS channel
  FROM gcp_bronze.rusty_checks_plum_current_source_v2
  WHERE business_date BETWEEN date_add('day', -1, DATE '${startDate}')
      AND date_add('day', 1, DATE '${endDate}')
    AND lower(order_type) = 'olo'
),
pos_ref_candidates AS (
  SELECT
    o.*,
    p.pos_check_key,
    p.business_date AS pos_business_date,
    p.net_sales_cents,
    abs(date_diff('day', o.fulfillment_date, p.business_date)) AS date_distance,
    row_number() OVER (
      PARTITION BY o.logical_order_key
      ORDER BY
        abs(date_diff('day', o.fulfillment_date, p.business_date)),
        o.ingested_at DESC,
        p.pos_check_key
    ) AS olo_rank,
    row_number() OVER (
      PARTITION BY p.pos_check_key
      ORDER BY
        abs(date_diff('day', o.fulfillment_date, p.business_date)),
        o.ingested_at DESC,
        o.logical_order_key
    ) AS pos_rank
  FROM olo_variants o
  JOIN pos_checks p
    ON p.store_id = o.store_id
   AND p.channel = o.channel
   AND p.online_id = o.pos_ref
   AND abs(date_diff('day', o.fulfillment_date, p.business_date)) <= 1
),
pos_ref_matches AS (
  SELECT *, 'pos_ref_online_id' AS exact_match_method
  FROM pos_ref_candidates
  WHERE olo_rank = 1 AND pos_rank = 1
),
order_id_candidates AS (
  SELECT
    o.*,
    p.pos_check_key,
    p.business_date AS pos_business_date,
    p.net_sales_cents,
    abs(date_diff('day', o.fulfillment_date, p.business_date)) AS date_distance,
    row_number() OVER (
      PARTITION BY o.logical_order_key
      ORDER BY
        abs(date_diff('day', o.fulfillment_date, p.business_date)),
        o.ingested_at DESC,
        p.pos_check_key
    ) AS olo_rank,
    row_number() OVER (
      PARTITION BY p.pos_check_key
      ORDER BY
        abs(date_diff('day', o.fulfillment_date, p.business_date)),
        o.ingested_at DESC,
        o.logical_order_key
    ) AS pos_rank
  FROM olo_variants o
  JOIN pos_checks p
    ON p.store_id = o.store_id
   AND p.channel = o.channel
   AND p.online_id = o.order_id
   AND abs(date_diff('day', o.fulfillment_date, p.business_date)) <= 1
  LEFT JOIN pos_ref_matches olo_match
    ON olo_match.logical_order_key = o.logical_order_key
  LEFT JOIN pos_ref_matches pos_match
    ON pos_match.pos_check_key = p.pos_check_key
  WHERE olo_match.logical_order_key IS NULL
    AND pos_match.pos_check_key IS NULL
),
order_id_matches AS (
  SELECT *, 'order_id_online_id' AS exact_match_method
  FROM order_id_candidates
  WHERE olo_rank = 1 AND pos_rank = 1
),
exact_matches AS (
  SELECT * FROM pos_ref_matches
  UNION ALL
  SELECT * FROM order_id_matches
),
unmatched_olo_variants AS (
  SELECT o.*
  FROM olo_variants o
  LEFT JOIN exact_matches e ON e.logical_order_key = o.logical_order_key
  WHERE e.logical_order_key IS NULL
),
unmatched_pos_checks AS (
  SELECT p.*
  FROM pos_checks p
  LEFT JOIN exact_matches e ON e.pos_check_key = p.pos_check_key
  WHERE e.pos_check_key IS NULL
),
fallback_candidate_rows AS (
  SELECT
    o.*,
    p.pos_check_key,
    p.business_date AS pos_business_date,
    p.net_sales_cents,
    row_number() OVER (
      PARTITION BY o.logical_order_key, p.pos_check_key
      ORDER BY o.ingested_at DESC, o.order_id
    ) AS pair_rank
  FROM unmatched_olo_variants o
  JOIN unmatched_pos_checks p
    ON p.store_id = o.store_id
   AND p.business_date = o.fulfillment_date
   AND p.channel = o.channel
   AND p.net_sales_cents = o.comparable_sales_cents
),
fallback_pairs AS (
  SELECT *
  FROM fallback_candidate_rows
  WHERE pair_rank = 1
),
fallback_counts AS (
  SELECT
    f.*,
    count(*) OVER (PARTITION BY logical_order_key) AS olo_candidate_count,
    count(*) OVER (PARTITION BY pos_check_key) AS pos_candidate_count
  FROM fallback_pairs f
),
inferred_matches AS (
  SELECT *
  FROM fallback_counts
  WHERE olo_candidate_count = 1 AND pos_candidate_count = 1
),
ambiguous_logical_orders AS (
  SELECT DISTINCT logical_order_key
  FROM fallback_counts
  WHERE olo_candidate_count > 1 OR pos_candidate_count > 1
),
remaining_olo_ranked AS (
  SELECT
    o.*,
    row_number() OVER (
      PARTITION BY o.logical_order_key
      ORDER BY o.ingested_at DESC, o.order_id
    ) AS representative_rank
  FROM unmatched_olo_variants o
  LEFT JOIN inferred_matches i ON i.logical_order_key = o.logical_order_key
  WHERE i.logical_order_key IS NULL
),
remaining_olo AS (
  SELECT
    r.*,
    CASE WHEN a.logical_order_key IS NULL THEN 'olo_only' ELSE 'ambiguous' END
      AS remaining_status
  FROM remaining_olo_ranked r
  LEFT JOIN ambiguous_logical_orders a
    ON a.logical_order_key = r.logical_order_key
  WHERE r.representative_rank = 1
),
remaining_pos AS (
  SELECT p.*
  FROM unmatched_pos_checks p
  LEFT JOIN inferred_matches i ON i.pos_check_key = p.pos_check_key
  WHERE i.pos_check_key IS NULL
),
reconciled AS (
  SELECT
    e.pos_business_date AS business_date,
    e.store_id,
    e.channel,
    e.logical_order_key,
    e.pos_check_key,
    CASE WHEN e.date_distance = 0 THEN 'exact' ELSE 'date_shifted' END
      AS match_status,
    e.comparable_sales_cents AS olo_comparable_sales_cents,
    e.net_sales_cents AS pos_net_sales_cents
  FROM exact_matches e

  UNION ALL

  SELECT
    i.pos_business_date,
    i.store_id,
    i.channel,
    i.logical_order_key,
    i.pos_check_key,
    'inferred',
    i.comparable_sales_cents,
    i.net_sales_cents
  FROM inferred_matches i

  UNION ALL

  SELECT
    r.fulfillment_date,
    r.store_id,
    r.channel,
    r.logical_order_key,
    CAST(NULL AS varchar),
    r.remaining_status,
    r.comparable_sales_cents,
    CAST(0 AS bigint)
  FROM remaining_olo r

  UNION ALL

  SELECT
    p.business_date,
    p.store_id,
    p.channel,
    CAST(NULL AS varchar),
    p.pos_check_key,
    'pos_only',
    CAST(0 AS bigint),
    p.net_sales_cents
  FROM remaining_pos p
)
SELECT
  CAST(business_date AS varchar) AS business_date,
  store_id,
  channel,
  count_if(logical_order_key IS NOT NULL) AS olo_orders,
  count_if(pos_check_key IS NOT NULL) AS pos_checks,
  count_if(match_status IN ('exact', 'date_shifted')) AS exact_matches,
  count_if(match_status = 'inferred') AS inferred_matches,
  count_if(match_status = 'date_shifted') AS date_shifted_matches,
  count_if(match_status = 'ambiguous') AS ambiguous_orders,
  count_if(match_status = 'olo_only') AS olo_only,
  count_if(match_status = 'pos_only') AS pos_only,
  sum(olo_comparable_sales_cents) AS olo_sales_cents,
  sum(pos_net_sales_cents) AS pos_sales_cents,
  CAST(current_timestamp AS varchar) AS queried_at
FROM reconciled
WHERE business_date BETWEEN DATE '${startDate}' AND DATE '${endDate}'
GROUP BY 1, 2, 3
ORDER BY 1 DESC, 3, 2
  `.trim();
}
