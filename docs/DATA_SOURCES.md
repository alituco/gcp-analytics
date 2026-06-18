# Data Sources

This page documents the main data sources used by dashboard and report features.
It was checked against the live Neon schema on 2026-06-18.

## Canonical Rusty Sources

| Metric Area                       | Canonical Source                            | Notes                                                                                                                                  |
| --------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Rusty Plum net sales              | `public.plum_daily_store_sales.net_sales`   | Source used by sent Plum daily sales/flash reports. Use this for Rusty scorecard comp growth and other Plum-aligned net sales metrics. |
| Rusty Plum traffic/checks         | `public.plum_daily_store_sales.trans_count` | Canonical for Plum daily reports and Copilot guidance.                                                                                 |
| Serving-layer dashboard net sales | `serving.fact_store_day.net_sales_cents`    | Used by the main Rusty daily dashboard endpoints today. Values are cents.                                                              |
| Serving-layer channel mix         | `serving.fact_store_day_channel`            | Used for sales channel, catering/off-premise mix, and rev-center grouping.                                                             |
| Plum labor                        | `public.plum_daily_store_labor`             | Labor hours, labor cost, and labor derived metrics.                                                                                    |
| Plum invoice/COGS                 | `public.plum_daily_store_invoice_items`     | Used for food/beverage invoice spend and COGS-style peer comparisons.                                                                  |
| Store metadata                    | `public.stores`                             | Store key, display name, brand, franchisee, active flag, comp flag.                                                                    |
| Store profile                     | `public.store_site_profile`                 | Area sqft, location profile fields, royalty/ad fund profile values.                                                                    |
| Fiscal periods                    | `public.fiscal_periods`                     | PTD/QTD/YTD windows via `getDailyFlashFiscalBounds`.                                                                                   |

## Important Convention

`public.stores.id` is the internal store primary key. User-facing store numbers
come from `public.stores.store_key`, usually normalized by stripping leading
zeroes.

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

## Gotchas

- Do not use `serving.fact_store_day_item_cogs.sales_cents` as total store net
  sales. It is item-level matched sales only.
- Do not assume markdown schema snapshots are current. Query Neon directly when
  source accuracy matters.
- If a metric appears in a sent report and a dashboard, prefer the report's data
  source unless there is an explicit product decision to diverge.
