# Rusty Plum Labor

- Route: `/app/analytics/rusty-plum-labor-report`
- Frontend: `src/features/rustyPlumLabor/`
- API: `POST /api/rusty/plum/daily-labor-report`, `GET /api/rusty/plum/labor-trend`
- Backend: `rusty.controller.ts`, `plumIngestion.repo.ts`, Plum host proxy services

## Main Source

- `public.plum_daily_store_labor`

## Supporting Tables

- `public.plum_daily_store_sales`
- `public.stores`

## Notes

- The report can trigger a live Plum labor scrape.
- Labor trend reads stored rows from `public.plum_daily_store_labor`.
