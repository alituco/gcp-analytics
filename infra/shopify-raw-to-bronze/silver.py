"""Published-snapshot deduplication and explicitly labeled sales diagnostics.

Current views follow new bronze publications automatically. The materialized
Iceberg table is an as-of snapshot, not a Shopify Analytics event ledger.
"""
from schema import DATABASE, ORDERS, ITEMS, BATCHES, SCHEMAS, FULFILLMENT_ORDER_COLUMNS, FINANCIAL_ORDER_COLUMNS

SILVER = 'gcp_silver'
CURRENT_ORDERS = 'shopify_api_orders_current_v1'
CURRENT_ITEMS = 'shopify_api_order_items_current_v1'
SALES = 'shopify_api_order_sales_snapshot_v1'
CURRENT_EVENTS = 'shopify_api_sales_events_current_v1'
RECONCILIATION = 'shopify_api_sales_reconciliation_v1'


def orders_select(include_fulfillments=False, include_financials=False):
    if include_financials:
        return financial_orders_select(include_fulfillments)
    if include_fulfillments:
        return fulfillment_orders_select()
    columns = ', '.join(name for name, _ in SCHEMAS[ORDERS])
    return f"""WITH ranked AS (
      SELECT o.*, row_number() OVER (
        PARTITION BY o.brand_id, o.shop_domain, o.order_id
        ORDER BY o.updated_at DESC NULLS LAST, o.captured_at DESC NULLS LAST,
                 o.ingested_at DESC NULLS LAST, o.order_snapshot_id DESC
      ) AS snapshot_rank
      FROM {DATABASE}.{ORDERS} o
      JOIN {DATABASE}.{BATCHES} p
        ON o.brand_id=p.brand_id AND o.shop_domain=p.shop_domain
        AND o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key
      WHERE o.source_system='shopify_api'
    ) SELECT {columns},
        CAST(at_timezone(with_timezone(created_at, 'UTC'), 'America/Chicago') AS date) AS order_date
      FROM ranked WHERE snapshot_rank=1"""


def fulfillment_orders_select():
    """Choose complete history independently so a newer legacy order cannot erase it."""
    columns = ', '.join('b.' + name for name, _ in SCHEMAS[ORDERS])
    return f"""WITH business AS ({orders_select()}), histories AS (
      SELECT o.brand_id,o.shop_domain,o.order_id,o.fulfillment_history_version,
        o.fulfillment_captured_at,o.fulfillment_history_json,
        row_number() OVER (PARTITION BY o.brand_id,o.shop_domain,o.order_id
          ORDER BY o.fulfillment_captured_at DESC NULLS LAST,o.updated_at DESC NULLS LAST,
            o.ingested_at DESC NULLS LAST,o.order_snapshot_id DESC) AS history_rank
      FROM {DATABASE}.{ORDERS} o JOIN {DATABASE}.{BATCHES} p
        ON o.brand_id=p.brand_id AND o.shop_domain=p.shop_domain
        AND o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key
      WHERE o.source_system='shopify_api' AND o.fulfillment_history_version=1
        AND o.fulfillment_captured_at IS NOT NULL AND o.fulfillment_history_json IS NOT NULL
    ) SELECT {columns}, h.fulfillment_history_version,h.fulfillment_captured_at,
        h.fulfillment_history_json,b.order_date
      FROM business b LEFT JOIN histories h ON b.brand_id=h.brand_id
        AND b.shop_domain=h.shop_domain AND b.order_id=h.order_id AND h.history_rank=1"""


def financial_orders_select(include_fulfillments=True):
    """Retain whole complete histories, with order-version precedence over capture time."""
    columns = list(SCHEMAS[ORDERS]) + (FULFILLMENT_ORDER_COLUMNS if include_fulfillments else [])
    business_columns = ', '.join('b.' + name for name, _ in columns)
    financial_columns = ', '.join('f.' + name for name, _ in FINANCIAL_ORDER_COLUMNS)
    return f"""WITH business AS ({orders_select(include_fulfillments)}), financial_histories AS (
      SELECT o.brand_id,o.shop_domain,o.order_id,{', '.join('o.' + name for name, _ in FINANCIAL_ORDER_COLUMNS)},
        row_number() OVER (PARTITION BY o.brand_id,o.shop_domain,o.order_id
          ORDER BY o.financial_order_updated_at DESC NULLS LAST,o.financial_captured_at DESC NULLS LAST,
            o.ingested_at DESC NULLS LAST,o.order_snapshot_id DESC) AS financial_history_rank
      FROM {DATABASE}.{ORDERS} o JOIN {DATABASE}.{BATCHES} p
        ON o.brand_id=p.brand_id AND o.shop_domain=p.shop_domain
        AND o.source_batch_id=p.source_batch_id AND o.source_manifest_key=p.source_manifest_key
      WHERE o.source_system='shopify_api' AND o.financial_history_version=1
        AND o.financial_order_updated_at IS NOT NULL AND o.financial_captured_at IS NOT NULL
        AND o.financial_history_json IS NOT NULL
    ) SELECT {business_columns}, {financial_columns},b.order_date
      FROM business b LEFT JOIN financial_histories f ON b.brand_id=f.brand_id
        AND b.shop_domain=f.shop_domain AND b.order_id=f.order_id AND f.financial_history_rank=1"""


def items_select():
    columns = ', '.join('i.' + name for name, _ in SCHEMAS[ITEMS])
    return f"""SELECT {columns}, o.order_date
      FROM {DATABASE}.{ITEMS} i JOIN {SILVER}.{CURRENT_ORDERS} o
        ON i.brand_id=o.brand_id AND i.shop_domain=o.shop_domain
        AND i.order_id=o.order_id AND i.order_snapshot_id=o.order_snapshot_id
        AND i.source_batch_id=o.source_batch_id
        AND i.source_manifest_key=o.source_manifest_key"""


def sales_select():
    return f"""WITH lines AS (
      SELECT brand_id, shop_domain, order_snapshot_id,
        count(*) AS item_rows, sum(quantity) AS units,
        CASE WHEN count(original_line_total)=count(*) THEN sum(original_line_total) END AS item_gross
      FROM {SILVER}.{CURRENT_ITEMS} GROUP BY 1,2,3
    ) SELECT o.*, coalesce(l.item_rows,0) AS item_rows, l.units,
      l.item_gross AS gross_sales_snapshot,
      CASE WHEN NOT o.taxes_included THEN o.original_subtotal-l.item_gross END AS merchandise_discounts_snapshot,
      CASE WHEN NOT o.taxes_included THEN o.current_subtotal-o.original_subtotal END AS merchandise_adjustment_snapshot,
      CASE WHEN NOT o.taxes_included THEN o.current_subtotal END AS net_merchandise_snapshot,
      CASE WHEN NOT o.taxes_included THEN o.original_total-o.original_subtotal-o.original_tax END AS shipping_and_other_charges_inferred,
      o.current_tax AS taxes_snapshot, o.current_total AS total_sales_snapshot,
      CAST(current_timestamp AS timestamp) AS materialized_at
      FROM {SILVER}.{CURRENT_ORDERS} o LEFT JOIN lines l
        ON o.brand_id=l.brand_id AND o.shop_domain=l.shop_domain
        AND o.order_snapshot_id=l.order_snapshot_id"""


def comparison_sql(start='2024-01-01', end='2026-09-24'):
    # End-exclusive store-local dates. Never label lifetime refunds as reversals.
    from datetime import date
    date.fromisoformat(start); date.fromisoformat(end)
    return f"""SELECT count(*) AS orders,
      count_if(fulfillment_status='FULFILLED') AS currently_fulfilled_orders,
      sum(gross_sales_snapshot) AS gross_sales_snapshot,
      sum(merchandise_discounts_snapshot) AS merchandise_discounts_snapshot,
      sum(merchandise_adjustment_snapshot) AS merchandise_adjustment_snapshot,
      sum(net_merchandise_snapshot) AS net_merchandise_snapshot,
      sum(shipping_and_other_charges_inferred) AS shipping_and_other_charges_inferred,
      sum(taxes_snapshot) AS taxes_snapshot,
      sum(total_sales_snapshot) AS total_sales_snapshot,
      sum(refunded_amount) AS lifetime_refunds_not_period_reversals,
      count_if(taxes_included) AS tax_inclusive_orders,
      count_if(gross_sales_snapshot IS NULL) AS missing_item_amounts,
      count_if(currency <> 'USD' OR currency IS NULL) AS non_usd_orders,
      sum(item_rows) AS item_rows, sum(units) AS units
      FROM {SILVER}.{SALES}
      WHERE NOT is_test AND order_date >= DATE '{start}' AND order_date < DATE '{end}'"""


def events_select():
    from financial_events import EVENTS
    return f"""WITH histories AS (
      SELECT DISTINCT e.brand_id, e.shop_domain, e.order_id, e.order_snapshot_id,
        e.order_updated_at, e.snapshot_captured_at, e.ingested_at
      FROM {DATABASE}.{EVENTS} e JOIN {DATABASE}.{BATCHES} p
        ON e.brand_id=p.brand_id AND e.shop_domain=p.shop_domain
        AND e.source_batch_id=p.source_batch_id AND e.source_manifest_key=p.source_manifest_key
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY brand_id,shop_domain,order_id
        ORDER BY order_updated_at DESC NULLS LAST, snapshot_captured_at DESC NULLS LAST,
          ingested_at DESC NULLS LAST, order_snapshot_id DESC) AS history_rank FROM histories
    ) SELECT e.*,
      CAST(at_timezone(with_timezone(e.happened_at,'UTC'),'America/Chicago') AS date) AS happened_date
      FROM {DATABASE}.{EVENTS} e JOIN ranked r
        ON e.brand_id=r.brand_id AND e.shop_domain=r.shop_domain
        AND e.order_id=r.order_id AND e.order_snapshot_id=r.order_snapshot_id
      WHERE r.history_rank=1"""


def reconciled_comparison_sql(start='2024-01-01', end='2026-09-24'):
    """Selected order-cohort reconciliation, NOT a general period event ledger.

Current merchandise reductions already account for item returns/cancellations.
Only signed ADJUSTMENT events supplement those amounts, avoiding double-counting
product/shipping return events. Missing later financial histories remain explicit.
Shipping is a residual; do not claim separate fees are known from these fields.
"""
    from datetime import date
    date.fromisoformat(start); date.fromisoformat(end)
    return f"""WITH cohort AS (
      SELECT * FROM {SILVER}.{SALES} WHERE NOT is_test
        AND order_date>=DATE '{start}' AND order_date<DATE '{end}'
    ), adjustments AS (
      SELECT coalesce(sum(e.total_amount-e.tax_amount), DECIMAL '0') AS merchandise_adjustments,
        coalesce(sum(e.total_amount), DECIMAL '0') AS total_adjustments,
        coalesce(sum(e.tax_amount), DECIMAL '0') AS adjustment_taxes,
        count(DISTINCT (e.shop_domain,e.order_id)) AS orders_with_adjustment_events
      FROM {SILVER}.{CURRENT_EVENTS} e JOIN cohort o
        ON e.brand_id=o.brand_id AND e.shop_domain=o.shop_domain AND e.order_id=o.order_id
        AND e.order_updated_at=o.updated_at
      WHERE e.line_type='ADJUSTMENT' AND e.currency='USD'
        AND e.happened_date>=DATE '{start}' AND e.happened_date<DATE '{end}'
    ), totals AS (
      SELECT count(*) AS orders, count_if(fulfillment_status='FULFILLED') AS currently_fulfilled_orders,
        sum(gross_sales_snapshot) AS gross_sales, sum(merchandise_discounts_snapshot) AS discounts,
        sum(merchandise_adjustment_snapshot) AS snapshot_merchandise_reductions,
        sum(net_merchandise_snapshot) AS snapshot_net_sales,
        sum(current_total-current_subtotal-current_tax) AS shipping_charges_inferred,
        sum(current_tax) AS snapshot_taxes, sum(current_total) AS snapshot_total_sales
      FROM cohort
    ), coverage AS (
      SELECT count(DISTINCT (o.shop_domain,o.order_id)) AS orders_with_matching_financial_history
      FROM cohort o JOIN {SILVER}.{CURRENT_EVENTS} e ON e.brand_id=o.brand_id
        AND e.shop_domain=o.shop_domain AND e.order_id=o.order_id AND e.order_updated_at=o.updated_at
    ) SELECT DATE '{start}' AS period_start, DATE '{end}' AS period_end_exclusive,
      'America/Chicago' AS report_timezone, 'USD' AS currency,
      t.orders, t.currently_fulfilled_orders, t.gross_sales, t.discounts,
      t.snapshot_merchandise_reductions+a.merchandise_adjustments AS sales_reversals_reconciled,
      t.snapshot_net_sales+a.merchandise_adjustments AS net_sales_reconciled,
      t.shipping_charges_inferred,
      t.snapshot_taxes+a.adjustment_taxes AS taxes_reconciled,
      t.snapshot_total_sales+a.total_adjustments AS total_sales_reconciled,
      a.total_adjustments AS supplemental_adjustment_events,
      c.orders_with_matching_financial_history,
      t.orders-c.orders_with_matching_financial_history AS orders_without_matching_financial_history,
      CAST(current_timestamp AS timestamp) AS compared_at
      FROM totals t CROSS JOIN adjustments a CROSS JOIN coverage c"""
