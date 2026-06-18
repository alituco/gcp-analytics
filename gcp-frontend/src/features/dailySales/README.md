# Daily Sales

- Route: `/app/analytics/daily-sales`
- Frontend: `src/features/dailySales/`
- API: `/api/rusty/dashboard`, `/api/rusty/kpis`, `/api/rusty/daily-trend`, plus related Rusty dashboard endpoints
- Backend: `rusty.controller.ts`, `rusty.service.ts`

## Main Sources

- `serving.fact_store_day`
- `serving.fact_store_day_channel`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.fiscal_periods`

## Notes

- This dashboard currently uses the serving-layer tables.
- Money in serving tables is cents.
- Sent Rusty Plum reports use `public.plum_daily_store_sales`, so confirm source if a dashboard number must match the sent report exactly.
