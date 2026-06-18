# Plum Ingestion Settings

- Route: `/app/analytics/plum-ingestion-settings`
- Related route: `/app/analytics/plum-dry-runs`
- Frontend: `src/features/plumIngestionSettings/`
- API: `/api/rusty/plum/ingestion-settings`, `/api/rusty/plum/ingestion-runs`, `/api/rusty/plum/manual-ingestion`
- Backend: `rustyPlumIngestion.service.ts`, `plumIngestionScheduler.service.ts`, `plumIngestionExecutor.service.ts`

## Main Tables

- `public.plum_ingestion_configs`
- `public.plum_ingestion_runs`
- `public.plum_invoice_ingestion_runs`

## Tables Written By Ingestion

- `public.plum_daily_store_sales`
- `public.plum_daily_store_labor`
- `public.plum_daily_store_invoices`
- `public.plum_daily_store_invoice_items`

## Notes

- This is an admin feature.
- Scrape source can be `plum_pos` or `altametrics`.
