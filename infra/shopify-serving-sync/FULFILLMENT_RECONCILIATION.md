# Fulfillment report reconciliation

The existing Shopify app can read the actual fulfillment analytics report.
A read-only request on October 1, 2026 confirmed `read_reports`, the shop's
`America/Chicago` timezone, and successful `shopifyqlQuery` access through
Admin GraphQL API `2026-07`. No app reinstall, scope change, IAM change, or new
table is required for this report read.

The API documents `read_reports` and Level 2 protected customer data access as
prerequisites. Only aggregate counts were requested in this check.
[Shopify API reference](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/shopifyqlQuery).

Use this ShopifyQL query for the reconciliation baseline:

```sql
FROM fulfillments
SHOW orders_fulfilled, orders_shipped, orders_delivered
TIMESERIES month WITH TOTALS, TIMEZONE 'America/Chicago'
SINCE 2024-01-01 UNTIL 2026-09-30
ORDER BY month ASC
```

Send it as the `query` variable in this GraphQL read:

```graphql
query FulfillmentReport($query: String!) {
  shopifyqlQuery(query: $query) {
    tableData {
      columns { name dataType displayName }
      rows
    }
    parseErrors
  }
}
```

The `fulfillments` dataset groups by fulfillment event dates, and its fulfilled
order count deduplicates an order with multiple fulfillment events.
[Dataset and metric definitions](https://shopify.dev/docs/api/shopifyql/latest/schemas/orders/fulfillments).
Both date endpoints above are inclusive, and the explicit timezone determines
date boundaries. The matching PostgreSQL interval ends exclusively at Chicago
midnight on October 1.
[Date syntax](https://shopify.dev/docs/api/shopifyql/latest/syntax/since-until-during),
[timezone modifier](https://shopify.dev/docs/api/shopifyql/latest/syntax/with).

The live response had no parse errors and returned all 33 months. Its totals
were **18,566 orders fulfilled, 17,317 shipped, and 16,412 delivered**. September
2026 alone returned **589, 569, and 533**, respectively. These are Shopify's
reported values observed on October 1; later source corrections can change them.
The final report read after historical extraction returned the same values.
The returned monthly fulfilled counts sum to 18,576 while the full-period total
is 18,566. Shipped and delivered monthly sums also exceed their period totals.
This observed distinction requires deduplicating an order across the selected
period rather than summing monthly distinct counts.

A second live report read grouped the 18,566 fulfilled orders by current report
status: **18,552 fulfilled, 10 partial, 3 unfulfilled/cancelled, and 1
restocked/cancelled**. Read-only order summaries confirmed that each of those
four cancelled orders retains one `CANCELLED` / `LABEL_VOIDED` fulfillment with
a positive quantity and creation date inside the period. Consequently, excluding
all cancelled fulfillments or requiring current `FULFILLED` status would miss
real entries in this store's historical Shopify report. This is observed source
behavior, not a general claim about every status combination.

An August comparison also found a delivery-attribution difference: Shopify's
report counted one order as delivered on both August 27 and September 2, while
the retained data and a fresh API read agreed on September 2 as `deliveredAt`
and the sole `DELIVERED` event. The August 27 event was `ATTEMPTED_DELIVERY`.
The relevant dates and event contents matched; this was not a byte-for-byte
whole-JSON comparison. Shopify's historical analytics attribution therefore
cannot be assumed to equal today's API dates or event set. Preserve the source
statuses and investigate/report such differences; do not relabel attempted
delivery as completed delivery to force a match.

## Completed October 1 comparison

The full backfill and publication are complete. All **19,558 expected order
histories exactly match their retained raw JSON in Neon**; none rely on the
verifier's weaker newer-capture allowance. The 18,757-order created-date cohort
also matches an independent exact Shopify source count. Those capture checks
establish retention accuracy, separately from report-metric equivalence.

| Retained-data rule | Candidate | Shopify report | Difference |
| --- | ---: | ---: | ---: |
| Positive quantity, `SUCCESS`, fulfillment creation date | 18,562 | 18,566 fulfilled | -4 |
| Positive quantity, `SUCCESS` or `CANCELLED`, fulfillment creation date | 18,566 | 18,566 fulfilled | 0 |
| Positive quantity, `SUCCESS`, `inTransitAt` | 17,298 | 17,317 shipped | -19 |
| Positive quantity, `SUCCESS`, `deliveredAt` | 17,464 | 16,412 delivered | +1,052 |

The successful-or-cancelled fulfillment-creation rule matches **every one of
the 33 monthly fulfilled-order counts**, as well as the independently computed
whole-period total. This confirms the observed four-cancelled-order explanation
for the successful-only candidate's difference in this store and interval.

The shipment and delivery candidates remain unreconciled with Shopify's
analytics. The earlier August example proves one attribution difference; it
does not explain every row of the aggregate deltas above. Do not use these two
date candidates as Shopify-equivalent report metrics without further
reconciliation. No existing dashboard metric was replaced by these diagnostics,
and the source dates/statuses/events are retained unchanged.

## Compare the retained details after the backfill

Run [fulfillment_reconciliation.sql](fulfillment_reconciliation.sql) as a
read-only diagnostic against the existing `serving.shopify_orders`. It first
reports complete, empty, and unknown capture counts. Its remaining SELECT
returns monthly counts and independently deduplicated full-period totals.
Do not sum monthly distinct counts to obtain a full-period count.

The candidate metrics intentionally state their rules:

- Only captured, non-test orders qualify. The successful-fulfillment candidate
  requires positive quantity and `SUCCESS`; a separate success-or-cancelled
  candidate also includes `CANCELLED`, reflecting the observed report evidence
  above. An all-status positive-quantity candidate helps investigate remaining
  differences without silently treating pending/errored records as fulfilled.
- A successful partial fulfillment qualifies for the any-success metric.
  Separate first-success, latest-success, and currently-fulfilled variants help
  investigate split shipments and completion timing.
- An order cancelled later remains in the event metric if its retained
  fulfillment is still successful. A separate cancellation subset makes this
  choice visible.
- Shipment and delivery candidates use `inTransitAt` and `deliveredAt`; they do
  not assume that fulfillment creation implies shipment or delivery.
- The created-order/current-fulfilled-status cohort is shown separately. It
  answers a different question from orders fulfilled during a date interval.

These are diagnostic definitions. Shopify's public report definition alone
does not establish that `Fulfillment.createdAt`, first/last successful creation,
or present-day cancellation/status exactly reproduces its analytics event
attribution. Retained current snapshots also cannot reconstruct deleted
fulfillments or every earlier state transition. Resolve mismatches by month,
then inspect split/cancelled/boundary orders before adopting a reporting metric.

Wait for the historical and older-order boundary captures to publish and reach
Neon before treating a difference as a defect. Compare the same timezone, date
range, test-order policy, and channels. Keep the actual ShopifyQL response as
the baseline evidence; no table or view is created by this procedure.
