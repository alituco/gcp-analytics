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

- Rusty Taco sets the shared schedule. Dunn Brothers runs next, followed by MOOYAH.
- MOOYAH collects daily store sales (net, gross, tax, and transactions). Each run discovers restaurants from the MOOYAH Plum POS Dashboard. Its manual run covers the selected business date. Scheduled primary and refresh runs cover seven days ending yesterday. Scheduled dry runs write two days ending today.
- Access requires the selected brand’s Plum admin capability.
- Scrape source can be `plum_pos` or `altametrics`.
