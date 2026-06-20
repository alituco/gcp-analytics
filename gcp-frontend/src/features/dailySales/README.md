# Daily Sales

- Route: `/app/analytics/daily-sales`
- Frontend: `src/features/dailySales/`
- API: `/api/rusty/dashboard`, `/api/rusty/kpis`, `/api/rusty/daily-trend`, plus related Rusty dashboard endpoints
- Backend: `rusty.controller.ts`, `rusty.service.ts`

## Main Sources

- `public.plum_daily_store_sales`
- `serving.fact_store_day`
- `serving.fact_store_day_channel`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.fiscal_periods`

## Notes

- Rusty Key Metrics, Purchase Activity, Time Horizon Comparison, and the
  leaderboard use the scraper-populated `public.plum_daily_store_sales` table.
- Other Rusty breakdowns that need check-, hour-, or channel-level detail use
  the serving-layer tables. Dunn dashboard data continues to use its serving
  layer.
- Money in `public.plum_daily_store_sales` is dollars.
- Money in serving tables is cents.
