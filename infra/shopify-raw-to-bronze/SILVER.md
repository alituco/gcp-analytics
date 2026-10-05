# Shopify silver and historical reconciliation

Verified September 24, 2026, account `377790490017`, region `us-west-1`.
No Lambda deployments, IAM edits, schedule changes, new Shopify extraction or
raw-checkpoint writes were needed for this load. Existing raw/bronze schedules
remain enabled. This is an Athena/S3 data publication, not a web-app deployment.

## What is live

| Database | Object | Type / purpose |
| --- | --- | --- |
| `gcp_bronze` | `shopify_api_order_snapshots_v1` | Existing Iceberg order captures, now fully backfilled |
| `gcp_bronze` | `shopify_api_order_item_snapshots_v1` | Existing Iceberg item captures, now fully backfilled |
| `gcp_bronze` | `shopify_api_published_batches_v1` | Publication gate for reconciled order/item batches |
| `gcp_bronze` | `shopify_api_sales_event_snapshots_v1` | New Iceberg signed financial events from the saved historical API responses |
| `gcp_silver` | `shopify_api_orders_current_v1` | Live deduplicated order view |
| `gcp_silver` | `shopify_api_order_items_current_v1` | Live items belonging to the selected order snapshot |
| `gcp_silver` | `shopify_api_sales_events_current_v1` | Latest available complete financial history per order, not necessarily current to the latest order version |
| `gcp_silver` | `shopify_api_order_sales_snapshot_v1` | Physical Iceberg order-level analysis snapshot, materialized September 24 |
| `gcp_silver` | `shopify_api_sales_reconciliation_v1` | Physical Iceberg audit result for January 1, 2024–September 23, 2026 |

All physical tables are Iceberg/Parquet with Snappy compression. The new financial
bronze location is `s3://gcp-lake-dev/bronze/shopify/api/sales_event_snapshots_v1/`.
The silver tables use unique run directories beneath
`s3://gcp-lake-dev/silver/shopify/api/order_sales_snapshot_v1/` and
`s3://gcp-lake-dev/silver/shopify/api/sales_reconciliation_v1/`.

The silver **views** follow new bronze publications automatically. The two
physical **snapshot/audit tables do not refresh automatically**. No silver
schedule was created. Financial events currently cover historical extraction
only; the deployed daily fetcher/bronze worker have not been extended to capture
and publish them. Do not treat this as a finished recurring financial ledger.

## Deduplication

1. Ignore unpublished bronze order/item batches.
2. Partition orders by brand, shop domain and Shopify order ID—not order name.
3. Pick the highest source `updated_at`, then capture time, ingestion time and
   snapshot ID as a deterministic tie-breaker. A later import of an older source
   version cannot replace a newer source version.
4. Select items from **that exact order snapshot**, not independently by item ID.
   This prevents retaining removed lines from older captures.
5. Select financial histories as whole order snapshots as well. Reconciliation
   uses them only when their source order update timestamp matches the selected
   order version; stale histories are not silently applied to newer orders.

API identity and source provenance remain available for a future CSV/source
merge. No CSV rows were loaded and no fabricated API IDs were assigned.

## Verified counts

- **202 published batches**, including all 196 manual chunks and 6 incremental
  manifests available at the start of the load.
- **19,023 order snapshots / 27,083 item snapshots** in bronze; both counts equal
  the sums recorded in publication records.
- **18,625 distinct orders / 26,514 item rows** across all captured dates in
  silver. The requested date selection contains **18,604 non-test orders**.
- **40,158 financial sale events** from **136 source batches / 17,567 orders**.
- Zero duplicate order-snapshot keys, item-snapshot keys or financial-event
  snapshot keys. Zero duplicate clean order keys or clean item keys.
- Every newly loaded field reconciled to normalized raw inputs using
  bidirectional `EXCEPT ALL`; no dropped rows, money rounding or forced balancing.
- **49 raw ingestion/backfill tests + 45 bronze/silver tests passed**.

The serial Lambda pilot published three historical batches. The remaining
197 unpublished batches were loaded in **10 Athena statements**, scanning
**39,591,580 actual bytes**, using the same conditional writer lock and transform.
Additional silver/event/validation statements scanned more data; this number is
only the bulk order/item load, not total job billing. Athena minimum query
billing still applies. Temporary external staging tables and gzip inputs are
retained for audit; they are not reporting sources and should not be summed.
The writer lock was confirmed idle at completion.

## January 1, 2024–September 23, 2026 comparison

America/Chicago calendar dates; end-exclusive boundary `2026-09-24`.

| Metric | User's Shopify screenshot | Silver reconciliation | Difference |
| --- | ---: | ---: | ---: |
| Orders | 18,604 | 18,604 | 0 |
| Gross sales | $2,012,830.14 | $2,012,830.14 | $0.00 |
| Discounts | -$485,831.88 | -$485,831.88 | $0.00 |
| Sales reversals | -$35,885.48 | -$35,885.48 | $0.00 |
| Net sales | $1,491,112.78 | $1,491,112.78 | $0.00 |
| Shipping charges | $22,818.46 | $22,818.46 | $0.00 |
| Taxes | $1,094.51 | $1,094.51 | $0.00 |
| Total sales | $1,515,025.75 | $1,515,025.75 | $0.00 |

This is an exact numeric reconciliation for **this selection**, not proof of a
general event-date sales-reporting implementation for arbitrary months.

### Why the financial supplement matters

The order snapshots alone produced net sales of $1,491,481.57 and total sales of
$1,515,394.54—both $368.79 too high. Saved signed `ADJUSTMENT` events sum to
**-$368.79 across 14 orders with a nonzero net adjustment**. These are actual API
amounts, not the target difference inserted into a formula. The raw adjustment
events can contain offsetting positive and negative entries; preserve and sum
their signs, rather than discarding positive entries or deduplicating by refund ID.

The reconciliation calculation is explicit in `silver.reconciled_comparison_sql`:

- Gross: sum original line totals from each selected order snapshot.
- Merchandise discounts: original subtotal minus item gross.
- Snapshot merchandise reductions: current subtotal minus original subtotal.
- Reconciled reversals: those reductions plus the available, in-range, signed
  non-tax financial adjustments. Do **not** subtract all product-return events
  again; those reductions are already reflected in the current subtotal.
- Net sales: current subtotal plus those same financial adjustments.
- Shipping: current total minus current subtotal minus current tax. This is a
  **residual/inferred charge**, not independently verified shipping-line detail;
  additional fees would need to be separated if present.
- Taxes: current taxes plus available adjustment-event taxes (zero here).
- Total: current total plus the signed financial adjustments.

All selected orders are USD and tax-exclusive, with complete item amounts.
Separate return fees were **not independently measured**; the screenshot shows
$0.00, and the available components reconcile, but that does not establish a
reusable fee-specific calculation.

### Remaining coverage limits

- **1,037 selected orders lack a matching financial-history capture**. Available
  dated histories cover orders created through July 31; August/September order
  snapshots are present, but their complete financial events were not extracted.
  The report records this missing-history count explicitly.
- Current fields include edits/returns as of extraction, not a complete ledger
  as of any arbitrary historic date. Cross-period adjustments, orders created
  before the cohort, future modifications and new custom refunds require more
  complete event-date reporting. Never promise future ranges will match solely
  because this range does.
- **Orders fulfilled:** screenshot 18,420 versus 18,252 currently marked
  `FULFILLED` in silver (8 `PARTIALLY_FULFILLED`, 344 `UNFULFILLED`). These do not
  reconcile; fulfillment event history is not in the extracted contract. Do not
  present current fulfillment status as the equivalent of that dashboard metric.
- **Returning customer rate:** screenshot 53.58%; not computed. Customer identity
  and prior-order history required for a defensible calculation are not present
  in these bronze/silver schemas.

Shopify documents event-date reversals and the distinction between sales and
payments in its [sales-report definitions](https://help.shopify.com/en/manual/reports-and-analytics/shopify-reports/report-types/default-reports/sales-report).

## Operator workflow and recovery

1. `bulk_load.py --apply`: publish the selected verified raw manifests, using the
   existing writer lock. See README for bounds and resume behavior.
2. `create_silver.py --apply --audit-dir ...`: create the two current views and
   order-level snapshot. Refuses existing names; never silently replaces tables.
3. `load_financial_events.py --apply --run-id ... --audit-dir ...`: validate all
   historical order/financial pages, signed events, parent versions, checksums,
   source publication hashes and manifest counts, then create the event table.
   Initial creation only; refuses an existing table. Does not modify runtime IAM.
4. `publish_reconciliation.py --apply --audit-dir ...`: create the current event
   view and date-scoped reconciliation table. Initial creation only, no scheduler.

Future refreshes need an explicit reviewed workflow; do not drop live tables to
rerun these bootstrap commands. Preserve any incomplete run's query journals and
lock. Permission failures require operator approval, not automatic policy edits.
Terminal failures retain staging/data for inspection; unknown query status keeps
the writer lock. No source data is removed. Removing newly created tables or
staging files is a separate destructive operation requiring approval.

Audit artifacts from this run:

- `/tmp/shopify-bronze-load.aFDPZS/` — serial pilot (stopped launching more calls;
  its last Lambda finished normally before bulk loading acquired the idle lock).
- `/tmp/shopify-bronze-bulk.OBOhKr/` — bulk manifests, queries, counts.
- `/tmp/shopify-silver.ytK64x/` — clean views/table, initial comparison.
- `/tmp/shopify-financial-bronze.VlVyyV/` — complete financial-event validation.
- `/tmp/shopify-reconciliation.udEkY7/` — final comparison and quality results.

These temporary local audit directories are not durable backups. The source
manifests, raw pages, bronze/silver tables and bulk staging objects remain in S3.
Changes are local and uncommitted; no PR was opened by this operation.


## Optional fulfillment columns on the existing orders view

The additive financial extension is also available through
`silver.orders_select(include_fulfillments=True, include_financials=True)`.
It exposes four nullable financial-history fields from the existing orders table,
selecting the latest complete whole history independently by parent order version
then capture time. Histories from unpublished batches remain invisible. Compare
`financial_order_updated_at` with the selected business `updated_at` to distinguish
current from stale captures; absent history is unknown. This projection preserves
the original business and fulfillment winner selections and does not redefine any
sales metric. See [the financial rollout](README.md#financial-history-in-existing-order-tables).

`silver.orders_select(include_fulfillments=True)` adds the three nullable history
columns to **the existing** `shopify_api_orders_current_v1` view. It preserves the
original business-order ranking while independently selecting the latest fully
captured fulfillment JSON from published snapshots of the same order. Selection
uses `fulfillment_captured_at` first; a later order-only snapshot cannot clear
history, and a verified empty history can clear previous fulfilled records.
`shopify_api_order_items_current_v1` continues joining the business-order snapshot.
No new fulfillment views or tables are created. See the [rollout instructions](README.md#fulfillment-history-in-existing-order-tables)
and additive `fulfillment_migration.py` helper. Enabling these columns does not
by itself redefine `currently_fulfilled_orders` as a period fulfillment measure.
