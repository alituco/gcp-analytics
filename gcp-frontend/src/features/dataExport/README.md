# Data Export

- Route: `/app/analytics/export-data`
- Frontend: `src/features/dataExport/`
- API: `GET /api/rusty/export/daily-sales-traffic/stores`, `POST /api/rusty/export/daily-sales-traffic`, `GET /api/dunn/export/lto-daily-frequency/readiness`, `POST /api/dunn/export/lto-daily-frequency`
- Backend: `rustyDataExport.service.ts`, `dunnLtoExport.service.ts`, `dunnLtoReadiness.service.ts`

## Main Source

- `public.plum_daily_store_sales`

## Supporting Tables

- `public.stores`
- `public.franchisees`

## Notes

- This export intentionally uses the Plum daily table for sales and traffic.
- Output columns are defined in `rustyDataExport.service.ts`.
- The capability-gated Dunn LTO export caps its end date at the latest complete
  business date. Readiness requires at least 90% of normal same-weekday store
  coverage and 50% of normal same-weekday checks/items volume, using the prior
  eight matching weekdays as its baseline.
