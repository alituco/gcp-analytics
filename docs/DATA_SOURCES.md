# Data Sources

This page documents the main data sources used by dashboard and report features.
The daily/hourly source paths were last checked against live Neon on 2026-09-07.

## Canonical Rusty Sources

For pipeline ownership, Athena source selection, schedules, and the boundary
between the lake and direct Plum scraper data, see
[Rusty Taco Data Pipelines](data-pipelines/rusty-taco.md).

| Metric Area                   | Canonical Source                                                                            | Notes                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rusty daily net sales         | Active audited override, then `public.pos_daily_store_sales_canonical.net_sales`            | Shared by sent reports, CSV exports, and the Daily Sales key metrics, trend, time horizons, and Store Performance.                                                 |
| Rusty daily traffic           | Active audited override, canonical `trans_count`, then `serving.fact_store_day.check_count` | Shared by reports, exports, and the same Daily Sales components; other POS sources are never overwritten.                                                          |
| Rusty Plum analytics          | `public.plum_daily_store_sales`                                                             | Direct-Plum source retained for Plum-specific labor, validation, and Copilot queries; it is not the core Daily Sales source.                                       |
| Serving-layer store-day sales | `serving.fact_store_day.net_sales_cents`                                                    | Used where serving-layer detail is still required, including Rusty quartiles and weekly/annual views. Values are cents.                                            |
| Serving-layer channel mix     | `serving.fact_store_day_channel`                                                            | Used for sales channel, catering/off-premise mix, and rev-center grouping.                                                                                         |
| Rusty hourly/dayparts         | Source-routed `serving.fact_store_hour` and `public.toast_hourly_store_metrics`             | Toast hourly detail replaces serving rows only during effective Toast source periods, preventing double counting; missing selected-source detail remains explicit. |
| Plum labor                    | `public.plum_daily_store_labor`                                                             | Labor hours, labor cost, and labor-derived metrics.                                                                                                                |
| Plum invoice activity         | `public.plum_daily_store_invoices`                                                          | Active, non-`no_data` invoice headers determine rolling 14-day business coverage.                                                                                  |
| Food/beverage purchases       | `public.plum_daily_store_invoice_items`                                                     | Invoice-item purchase amount. This is not true accounting COGS.                                                                                                    |
| Metric source expectations    | `public.store_metric_source_periods`                                                        | Effective-dated labor/invoice availability and expected source by store.                                                                                           |
| Metric quality policy         | `public.metric_quality_policies`                                                            | Versioned thresholds, freshness, peer minimums, and invoice activity-window rule.                                                                                  |
| Metric extraction evidence    | `public.metric_ingestion_store_observations`                                                | Per-store request result; extraction success is separate from invoice activity.                                                                                    |
| Store metadata                | `public.stores`                                                                             | Store key, display name, brand, franchisee, active flag, comp flag.                                                                                                |
| Store profile                 | `public.store_site_profile`                                                                 | Area sqft, location profile fields, royalty/ad fund profile values.                                                                                                |
| Fiscal periods                | `public.fiscal_periods`                                                                     | PTD/QTD/YTD windows via `getDailyFlashFiscalBounds`.                                                                                                               |
| Historical validation checks  | `gcp_silver.rusty_checks_materialized_v1`                                                   | Reconciled multi-source check fact used through the store-day validation aggregate.                                                                                |
| Historical validation items   | `gcp_silver.rusty_items_materialized_v1`                                                    | Reconciled multi-source item fact; preserves item/check coverage and source lineage.                                                                               |
| Rusty Olo exploration         | `gcp_silver.olo_*_v1`                                                                       | Source-faithful separate entities only; not reconciled to Plum and not currently connected to the Olo page.                                                        |

## Important Convention

`public.stores.id` is the internal store primary key. User-facing store numbers
come from `public.stores.store_key`, usually normalized by stripping leading
zeroes.

Rusty Total System Sales includes all valid, non-`no_data` authoritative sales
in each period, for both current year and LY. Removing a store from the report
checklist or closing it does not remove sales it previously generated. The
checklist controls detail rows and comp eligibility; it does not control System
totals. This applies to daily, WTD, PTD, QTD, and YTD sales and traffic summaries.
Page and on-demand report queries remain bounded by the user's authorized
store universe, and explicit store/franchisee/tag filters narrow both years.
Scheduled reports use the full Rusty brand population for System totals.
The store-day CSV export already includes authorized historical stores unless
the user narrows its export selection.

Example:

```sql
coalesce(nullif(ltrim(s.store_key, '0'), ''), '0')::int
```

## Live-Checked Columns

### `public.plum_daily_store_sales`

- `brand_key`
- `store_id`
- `business_date`
- `trans_count`
- `net_sales`
- `gross_sales`
- `tax`
- `no_data`
- `source`
- scrape/create/update timestamps

### `serving.fact_store_day`

- `brand_key`
- `business_date`
- `store_id`
- `check_count`
- `guest_count`
- `net_sales_cents`
- `gross_sales_cents`
- `taxes_cents`
- `discounts_cents`
- `tips_cents`
- `total_cents`
- check timestamps and `loaded_at`

### `serving.fact_store_day_channel`

- same daily sales/count fields as `serving.fact_store_day`
- `order_type`
- `rev_center_id`

### `public.plum_daily_store_labor`

- `brand_key`
- `store_id`
- `business_date`
- `labor_hours`
- `labor_cost`
- `labor_pct_net_sales`
- `guest_per_labor_hour`
- `orders_per_labor_hour`
- `no_data`
- `source`

### `public.plum_daily_store_invoice_items`

- `brand_key`
- `store_id`
- `business_date`
- invoice identifiers
- item/category fields including `cust_ing_catgry_name`
- quantity fields
- price/cost fields including `total_price`
- `no_data`
- `source`
- `source_active`
- `last_seen_invoice_run_id`
- `source_removed_at`

### Reliability conventions

- Missing, source no-data, unverified zero, not connected, unsupported, and
  genuine zero are not interchangeable.
- Labor percentages align labor cost and sales to the same valid dates. Rusty
  labor uses direct Plum sales; Dunn labor uses the finalized
  `public.dunn_daily_store_sales` denominator so report overrides and check
  fallbacks are honored.
- A qualifying invoice is a distinct active invoice header with
  `no_data=false`; category is irrelevant to activity coverage.
- Every rolling inclusive 14-calendar-day window ending in the report range
  must contain a qualifying invoice. Queries include the 13 preceding days so
  short report periods can qualify from prior-week activity.
- Food/beverage category filtering affects purchase amount only.
- Invoice purchases are not true COGS because inventory and transfers are not
  included.

The authoritative decision record is
[Metric reliability and missing-data policy](adr/metric-reliability-and-missing-data.md).

## Gotchas

- Do not use `serving.fact_store_day_item_cogs.sales_cents` as total store net
  sales. It is item-level matched sales only.
- Do not assume markdown schema snapshots are current. Query Neon directly when
  source accuracy matters.
- If a metric appears in a sent report and a dashboard, prefer the report's data
  source unless there is an explicit product decision to diverge.
- Do not use extraction success as proof of invoice business completeness.
