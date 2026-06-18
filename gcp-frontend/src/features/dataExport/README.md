# Data Export

- Route: `/app/analytics/export-data`
- Frontend: `src/features/dataExport/`
- API: `GET /api/rusty/export/daily-sales-traffic/stores`, `POST /api/rusty/export/daily-sales-traffic`
- Backend: `rustyDataExport.service.ts`

## Main Source

- `public.plum_daily_store_sales`

## Supporting Tables

- `public.stores`
- `public.franchisees`

## Notes

- This export intentionally uses the Plum daily table for sales and traffic.
- Output columns are defined in `rustyDataExport.service.ts`.
