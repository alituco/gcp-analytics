# Rusty Taco Bronze Compatibility Checks

This guide covers the legacy combined-check views still read by backend reports
and the Rusty Bronze-to-Neon serving sync. For the current canonical/Silver
pipeline, use the [Athena table catalog](../rusty-taco-table-catalog.md). For
schedules and full data flow, see
[Rusty Taco Data Pipelines](../../data-pipelines/rusty-taco.md).

## Active compatibility objects

| Object                                                          | Role                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `gcp_bronze.rusty_checks_combined_latest`                       | Dynamically cuts from legacy detailed checks to current Plum packet checks |
| `gcp_bronze.rusty_checks_combined_latest_normalized`            | Pass-through compatibility name                                            |
| `gcp_bronze.rusty_checks_combined_latest_normalized_with_aloha` | Adds Aloha checks absent from the base key set                             |
| `gcp_bronze.rusty_checks_combined_latest_with_revcenter`        | Adds `rev_center_id` for the serving sync                                  |

The TypeScript Athena query builder reads
`rusty_checks_combined_latest_normalized_with_aloha`. The
`rusty_serving_sync_neondb` Lambda reads
`rusty_checks_combined_latest_with_revcenter`.

These views are not the active Silver source-selection contract. New
lineage-sensitive or validation work should use
`gcp_silver.rusty_checks_materialized_v1` and
`gcp_silver.rusty_items_materialized_v1`.

## Cutover and deduplication

`rusty_checks_combined_latest` calculates its cutover as the minimum Rusty
`busi_date` in `gcp_bronze.plum_checks_latest`:

- legacy detailed rows are included before that date
- current packet rows are included on or after that date

The cutover is dynamic; do not copy an old hard-coded end date into code or
documentation.

The Aloha extension builds a simplified key from store, business date, and
check number. It appends an Aloha row only when that key is absent from the
base. This is a compatibility rule, not the richer v3 store-day source
selection used by Silver.

## Key columns

| Column                  | Meaning                                                                     |
| ----------------------- | --------------------------------------------------------------------------- |
| `source_system`         | `historical`, `plum_webhook`, or `aloha_export`                             |
| `restaurant`            | Always filter to `rusty_taco`                                               |
| `store_id`              | Four-digit display ID, such as `0536`                                       |
| `store_id_num`          | Numeric store ID; useful when joining to numeric keys                       |
| `store_name`            | May be null for current packet rows                                         |
| `busi_date`             | Business date                                                               |
| `check_ts`              | Best-effort opened timestamp                                                |
| `check_id`              | Store/date/check/order identifier                                           |
| `order_type`            | POS order type                                                              |
| `rev_center_id`         | Present only in the final `with_revcenter` view and dependent on `raw_json` |
| `guest_count`           | Guest count                                                                 |
| `items_sold_count`      | Item array cardinality                                                      |
| `net_sales_cents`       | Net sales in integer cents                                                  |
| `gross_sales_cents`     | Gross sales in integer cents                                                |
| `taxes_cents`           | Tax in integer cents                                                        |
| `tips_cents`            | Nullable by source                                                          |
| `discounts_cents`       | Nullable by source                                                          |
| `service_charges_cents` | Nullable by source                                                          |
| `total_cents`           | Total in integer cents                                                      |
| `source_key`            | Source S3 path when available                                               |
| `yyyymm`                | Derived `YYYY-MM`; filter it on every bounded query                         |

## Query pattern

```sql
SELECT
  store_id_num,
  busi_date,
  count(*) AS check_count,
  sum(net_sales_cents) AS net_sales_cents
FROM gcp_bronze.rusty_checks_combined_latest_normalized_with_aloha
WHERE restaurant = 'rusty_taco'
  AND yyyymm IN ('2026-07', '2026-08')
  AND busi_date BETWEEN DATE '2026-07-01' AND DATE '2026-08-04'
GROUP BY 1, 2;
```

## Gotchas

- This is a view chain, not a physical table with its own S3 location.
- The source tables are shared with Dunn; retain the restaurant filter.
- `store_name` and several optional metrics vary by source.
- `with_revcenter` extracts from `raw_json`; legacy/Aloha rows without raw JSON
  can still have a null revenue center.
- Serving data sourced here does not automatically inherit Silver v6 repairs.
