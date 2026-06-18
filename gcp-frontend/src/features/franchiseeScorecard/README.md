# Franchisee Score Card

## Overview

Franchisee Score Card compares a selected Rusty Taco store against peer groups
across WTD, PTD, QTD, and YTD. It focuses on comp growth, net sales, labor,
COGS/invoice spend, catering/off-premise mix, and guest satisfaction.

## Route

- Frontend route: `/app/analytics/franchisee-score-card`
- Page file: `gcp-frontend/pages/app/analytics/franchisee-score-card.tsx`
- Feature folder: `gcp-frontend/src/features/franchiseeScorecard/`
- Registry: `gcp-frontend/src/config/analyticsRegistry.ts`

## User Workflow

- Pick a store.
- Pick WTD/PTD/QTD/YTD.
- Switch peer groups: system average, comp stores, similar sqft, net sales
  quartile, labor hours quartile, COGS peers.
- Review rank, peer average, benchmark range, and supporting operational cards.

## Frontend Structure

| Path                                          | Purpose                                            |
| --------------------------------------------- | -------------------------------------------------- |
| `components/FranchiseeScorecardDashboard.tsx` | Main UI, display helpers, benchmark visuals        |
| `hooks/useFranchiseeScorecard.ts`             | Date defaults, store selection, API prefetch/cache |
| `api/franchiseeScorecardApi.ts`               | Frontend API calls                                 |
| `api/types.ts`                                | API response types                                 |
| `index.ts`                                    | Feature export                                     |

## Backend Endpoints

| Endpoint                                 | Method | Backend Handler                                                                      |
| ---------------------------------------- | ------ | ------------------------------------------------------------------------------------ |
| `/api/rusty/franchisee-scorecard/stores` | `GET`  | `listFranchiseeScorecardStores` in `gcp-backend/src/controllers/rusty.controller.ts` |
| `/api/rusty/franchisee-scorecard`        | `GET`  | `getFranchiseeScorecard` in `gcp-backend/src/controllers/rusty.controller.ts`        |

Main backend service:

- `gcp-backend/src/services/rusty/rustyFranchiseeScorecard.service.ts`

## Data Sources

Live Neon schema was checked on 2026-06-18.

| Table                                   | Columns Used                                                                  | Purpose                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `public.plum_daily_store_sales`         | `brand_key`, `store_id`, `business_date`, `net_sales`, `no_data`              | Store and peer net sales, comp growth, net sales rank/range |
| `public.stores`                         | `id`, `brand_key`, `store_key`, `display_name`, `is_active`, `comp`           | Store lookup, selected-store validation, active Rusty scope |
| `public.store_site_profile`             | `store_id`, `area_sqft`                                                       | Similar-square-foot peer grouping                           |
| `public.plum_daily_store_labor`         | `store_id`, `business_date`, `labor_hours`, `labor_cost`                      | Labor hours peer grouping and labor percentage              |
| `public.plum_daily_store_invoice_items` | `store_id`, `business_date`, `cust_ing_catgry_name`, `total_price`, `no_data` | Food/beverage invoice spend and COGS peer grouping          |
| `serving.fact_store_day_channel`        | `store_id`, `business_date`, `rev_center_id`, `net_sales_cents`               | Catering/off-premise sales mix                              |
| `public.fiscal_periods`                 | `brand_key`, `start_date`, `end_date`, fiscal period fields                   | PTD/QTD/YTD window resolution                               |

Guest satisfaction comes from `getMomosRatingsMap()` in
`gcp-backend/src/services/momos/momos.service.ts`.

## Source-Of-Truth Notes

- Comp growth and net sales intentionally use `public.plum_daily_store_sales` so
  they match the Rusty Plum daily reports that are sent out.
- The service ignores rows where `plum_daily_store_sales.no_data = true`.
- `public.stores.id` is the internal store primary key. The visible store number
  is `public.stores.store_key` normalized to an integer.

## Metric Definitions

Comp growth:

```text
comp_growth = ((current_net_sales - ly_net_sales) / abs(ly_net_sales)) * 100
```

Current and LY windows must have enough comparable daily coverage. The service
currently requires LY to have at least 80% of the current period's day count
before showing comp growth.

Labor percentage:

```text
labor_pct = labor_cost / net_sales
```

COGS percentage:

```text
cogs_pct = food_bev_invoice_spend / net_sales
```

## Known Gotchas

- `serving.fact_store_day.net_sales_cents` may not match Plum report totals for
  the same store/date range.
- `serving.fact_store_day_item_cogs.sales_cents` is not total store net sales.
- COGS only includes the configured food/beverage invoice categories in the
  backend service.
- Some peer types fall back to the full selected scope if the quartile cohort is
  too small or does not include the selected store.

## Verification

Backend:

```bash
cd gcp-backend
npm run typecheck
npm run lint
```

Manual sanity check for the 3825 comp-growth regression:

```bash
cd gcp-backend
npx tsx -e "import { getRustyFranchiseeScorecard } from './src/services/rusty/rustyFranchiseeScorecard.service'; import { pool } from './src/config/db'; (async () => { const data = await getRustyFranchiseeScorecard({ asOf: '2026-06-17', selectedStoreIdNum: 3825, selectedPeriod: 'PTD', peerType: 'system_avg' }); console.log(data?.overview.storeCompPct); await pool.end(); })();"
```

Expected output is around `39.3`, not `1358.7`.
