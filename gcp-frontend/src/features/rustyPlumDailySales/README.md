# Rusty Plum Daily Sales

Daily Reports is available under **Admin tools** to platform admins only. This restriction includes direct links, previews and PDF downloads. Scheduled delivery runs independently.

- Canonical route: `/app/analytics/daily-reports?brand=rusty_taco`
- Compatibility route: `/app/analytics/rusty-plum-daily-sales-report`
- Frontend: `src/features/rustyPlumDailySales/`
- API: `/api/rusty/plum/daily-sales-report`, `/api/rusty/plum/daily-flash-pdf`, `/api/rusty/plum/daily-traffic-pdf`, `/api/rusty/plum/manual-send`
- Backend: `rustyPlumManualSend.service.ts`, `rustyPlumSettings.service.ts`, `rustyPlumDailyFlashHybrid.service.ts`

## Main Source

- `public.plum_daily_store_sales`

## Supporting Tables

- `public.stores`
- `public.store_royalty_rates`
- `public.report_delivery_configs`
- `public.report_delivery_selected_stores`
- `public.report_delivery_recipients`
- `public.report_delivery_runs`

## Notes

- This is the source used for the sent Rusty Plum daily reports.
- Live/manual scrape calls go through the Plum host service before data is stored.
