# Daily Sales

## Overview

Daily Sales is the main Rusty Taco operating dashboard. It shows current sales,
traffic, average check, comp sales, sales trend, time horizons, leaderboard,
segments, channels, quartiles, and daypart sales.

## Route

- Frontend route: `/app/analytics/daily-sales`
- Page file: `gcp-frontend/pages/app/analytics/daily-sales.tsx`
- Feature folder: `gcp-frontend/src/features/dailySales/`
- Registry: `gcp-frontend/src/config/analyticsRegistry.ts`

## User Workflow

- Select an as-of date.
- Filter by franchisee, tag, and store scope.
- Compare sales/traffic across periods.
- Review leaderboard, channel, segment, quartile, and daypart cards.

## Frontend Structure

| Path                                 | Purpose                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------- |
| `components/DailySalesDashboard.tsx` | Main page component and feature orchestration                           |
| `components/*.tsx`                   | KPI cards, trend chart, segment table, leaderboard, channel chart, etc. |
| `data/revCenterMapping.json`         | Local revenue-center grouping labels                                    |
| `types.ts`                           | Feature UI types                                                        |
| `index.ts`                           | Feature export                                                          |

This feature currently uses shared Rusty API helpers from
`gcp-frontend/src/lib/api/rusty.ts` instead of a local `api/` folder.

## Backend Endpoints

| Endpoint                    | Method | Backend Handler                                                     |
| --------------------------- | ------ | ------------------------------------------------------------------- |
| `/api/rusty/dashboard`      | `GET`  | `getDashboard` in `gcp-backend/src/controllers/rusty.controller.ts` |
| `/api/rusty/kpis`           | `GET`  | `getKpis`                                                           |
| `/api/rusty/daily-trend`    | `GET`  | `getDailyTrend`                                                     |
| `/api/rusty/time-horizons`  | `GET`  | `getTimeHorizons`                                                   |
| `/api/rusty/leaderboard`    | `GET`  | `getLeaderboard`                                                    |
| `/api/rusty/sales-channels` | `GET`  | `getSalesChannels`                                                  |
| `/api/rusty/daypart-sales`  | `GET`  | `getDaypartSales`                                                   |
| `/api/rusty/quartiles`      | `GET`  | `getQuartiles`                                                      |
| `/api/rusty/segments`       | `GET`  | `getSegments`                                                       |
| `/api/rusty/stores`         | `GET`  | `listStores`                                                        |

Main backend service:

- `gcp-backend/src/services/rusty/rusty.service.ts`

## Data Sources

Live Neon schema was checked on 2026-06-18.

| Table                            | Columns Used                                                                                                                                                     | Purpose                                                                                                          |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `serving.fact_store_day`         | `business_date`, `store_id`, `check_count`, `guest_count`, `net_sales_cents`, `gross_sales_cents`, `taxes_cents`, `tips_cents`, `discounts_cents`, `total_cents` | Primary source for the dashboard KPI, trend, time horizon, leaderboard, quartile, and daypart sales calculations |
| `serving.fact_store_day_channel` | `business_date`, `store_id`, `rev_center_id`, `check_count`, `guest_count`, `net_sales_cents`, `gross_sales_cents`                                               | Channel and revenue-center views                                                                                 |
| `public.stores`                  | `id`, `brand_key`, `store_key`, `display_name`, `owner_franchisee_id`, `is_active`, `comp`                                                                       | Store metadata, store-id normalization, comp-store filtering                                                     |
| `public.store_site_profile`      | profile fields such as `address`, `area_sqft`, `tags`, `lat`, `lng`                                                                                              | Store profile enrichment used by related views                                                                   |
| `public.fiscal_periods`          | `brand_key`, `fiscal_year`, `period_number`, `quarter_number`, `start_date`, `end_date`                                                                          | PTD/QTD/YTD fiscal windows                                                                                       |

## Source-Of-Truth Notes

- This dashboard currently reads the serving-layer daily fact tables.
- Sent Rusty Plum daily reports use `public.plum_daily_store_sales.net_sales`.
- If a Daily Sales metric must match the sent Plum report exactly, confirm
  whether this feature should move that metric to `plum_daily_store_sales`.

## Metric Notes

Comp-style percentages use current period vs prior-year aligned period:

```text
change_pct = ((current - prior_year) / abs(prior_year)) * 100
```

Store scoping is applied server-side from the authenticated user.

## Known Gotchas

- Serving tables store money as integer cents.
- Store IDs shown in the UI are normalized from `public.stores.store_key`, not
  `public.stores.id`.
- Revenue-center labels are partially local to the frontend mapping files.

## Verification

Frontend:

```bash
cd gcp-frontend
npm run typecheck
npm run lint
```

Backend:

```bash
cd gcp-backend
npm run typecheck
npm run lint
```
