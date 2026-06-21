# Weekly Sales

- Route: `/app/analytics/weekly-sales`
- Related route: `/app/analytics/store/[storeId]`
- Frontend: `src/features/weeklySales/`
- API: `/api/rusty/weekly-summary`, `/api/rusty/weekly-stores`, `/api/rusty/weekly-channel-mix`, `/api/rusty/store-weekly-history`
- Backend: weekly functions in `rusty.service.ts`

## Main Sources

- `serving.fact_store_day`
- `serving.fact_store_day_channel`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.catering_ezcater_orders_clean_v`

## Notes

- Weekly sales and traffic come from serving daily facts.
- Channel mix comes from `serving.fact_store_day_channel`.
- Catering fee cards reuse the catering API.
