# Shopify Sales API

The frontend is named **Shopify Sales** at `/app/analytics/shopify-sales`. Existing
DBAC endpoint names remain unchanged for compatibility.

Authenticated, administrator-only `GET /dbac/sales` and `GET /dbac/orders` read
existing Neon `serving.shopify_orders` and `serving.shopify_order_items`. Access
also requires Dunn Brothers brand access and `analytics.read`. Shopify orders
are scoped to `dunn_brothers` / `dunn-brothers-coffee.myshopify.com`; cafe store
access is not a Shopify authorization mapping. There are no Athena queries,
new runtime permissions, database writes, refresh schedulers or sample records.

Both routes accept inclusive `start`/`end` dates, `comparison=prior|yoy`,
`source=all|shop|subscriptions`, and comma-separated `payments`. Omitted payment
filters include every status; an empty value selects none. Orders also accept
`page`, `pageSize` (maximum 100) and `q` (order ID/name, maximum 100 characters).
Dates use captured `order_date` in the shop's America/Chicago timezone.
Order rows include the captured subtotal, discounts, shipping, tax, total and
refunded amount for the detailed drawer and CSV export. No timestamp is
inferred from the stored order date. Unknown amounts remain null.

Net sales use `current_subtotal` directly: this already reflects discounts and
returned/removed quantities. Refunds are **not** subtracted again. AOV divides
this subtotal by the same eligible order count. Gross sales use
`original_subtotal + original_discount`; refunds are cumulative captured
`refunded_amount`, including tax/shipping where Shopify includes them. These
are latest snapshots of orders placed within the selected dates, not an
event-date Shopify accounting report. Tax-inclusive orders lack enough item
tax evidence for net sales and return `null`. Mixed/missing currency money is
also `null`. Tests and cancelled orders are excluded.

The monetary field definitions follow the [Shopify Order API](https://shopify.dev/docs/api/admin-graphql/latest/objects/Order).

Item identity uses variant ID, with product/SKU/title fallback for deleted or
custom variants. SKU alone is insufficient. Quantity uses `current_quantity`,
including zero, falling back only when null. Item **net sales are allocated**:
each order subtotal is split by current quantity times discounted unit price
(original unit price fallback), with exact integer remainder allocation.
This conserves cents but estimates item revenue rather than reproducing
item-level refund/discount events. Missing positive-quantity item prices make
the whole order's allocation unavailable.

Source metadata is usable only when `source_metadata_snapshot_id` equals the
current `order_snapshot_id`. Without any valid metadata, source filtering is
disabled. Web and Shop creation sources or a captured Shop / Online Store sales
channel map to Shop; Recharge source `294517`, `subscription_checkout`,
`subscription_contract`, `subscription_contract_checkout_one` or an exact
Subscription tag map to Subscriptions. Other app IDs without channel evidence
remain Other. Orders created through `shopify_draft_order` or `draft_order`
are real Shopify orders and remain eligible under the selected payment statuses.
Their creation source does not exclude them. Without separate Shop/Subscriptions
evidence they appear under Other in All. Missing/stale evidence remains unclassified,
and partial filtered results carry a count and warning.
Source comparisons return null when their comparison period has unclassified
orders, even if the selected current period's source metadata is complete.
Populate these fields using the [source enrichment guide](../dbacMetadata/README.md)
before enabling source-specific reporting.

Each source breakdown row includes order count, gross sales, discounts,
refunds, net sales, AOV, net-sales share and the comparison's net sales/share.
Its `series` uses the same dates, bins and comparison offsets as the Overview
chart, supporting current/comparison net-sales sparklines. Share values are
fractions of the eligible period's net sales, not percentages. Source
comparisons stay null when source filtering is unavailable, history is outside
coverage, or any eligible comparison-period order has unclassified metadata;
the all-orders comparison can still be available. The unclassified bucket
never receives a source comparison. A zero/missing net-sales denominator
returns null share rather than inventing a percentage.

The comparison uses an equal-length immediately preceding period or the
calendar period last year, clamping February 29 to February 28. Items always
compare against last year. Chart bins contain 1 day (up to 60 days), 7 days
(up to 366 days), or 30 days. Current and comparison ranges align by sequential
day offsets, so leap days never duplicate comparison revenue; the actual
comparison date is returned for tooltips. History bounds indicate captured
extent, not proven completeness; unavailable comparison periods return null.
The sales backfill starts January 2024. Selectively captured older orders were
included for fulfillment history and cannot establish pre-2024 comparisons.

All reads use one read-only repeatable-read transaction and a 15-second SQL
timeout. Requests are bounded to ten years, 100,000 orders and 300,000 lines,
with explicit shorter-range errors instead of truncation. Values are SQL
parameters; identifiers are internal allowlisted schema capabilities. Missing
serving tables return 503. The API exposes no customer addresses or other PII.

Run `node --import tsx --test src/services/dbacSales/*.test.ts` from the backend.
