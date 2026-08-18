# Weekly Sales

- Route: `/app/analytics/weekly-sales`
- Related route: `/app/analytics/store/[storeId]`
- Frontend: `src/features/weeklySales/`
- APIs: the same weekly endpoint names under both `/api/rusty` and `/api/dunn`
- Backend: Rusty weekly functions plus `dunnWeeklySales.service.ts`

## Main Sources

- `serving.fact_store_day`
- `serving.fact_store_day_channel`
- `public.dunn_daily_store_sales` for Dunn Brothers report-aligned totals

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.catering_ezcater_orders_clean_v`

## Notes

- Rusty Taco weekly sales and traffic come from serving daily facts.
- Dunn weekly sales and traffic come from the final table used by Dunn reports.
- Channel mix comes from `serving.fact_store_day_channel`.
- Catering fee cards are Rusty-only and reuse the catering API.
