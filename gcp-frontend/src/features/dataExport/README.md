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
  business date. Readiness requires at least 75% of normal same-weekday store
  coverage and 50% of normal same-weekday checks/items volume, using the prior
  eight matching weekdays as its baseline.
- The Dunn LTO POST body includes `campaign: "summer_2026" | "fall_2026"`.
  Missing campaign values default to Summer for backward compatibility. Both
  options use the existing `dunn.lto.export` capability.
- Summer retains its 14 exact item ID/button-name pairs. Fall uses 24 approved
  exact pairs covering 20 workbook IDs; ten workbook IDs with no observed POS
  button name remain pending and are intentionally excluded. Approved aliases
  roll up to the same workbook item name.
- Summer exports start no earlier than June 1, 2026. Fall exports start no
  earlier than August 1, 2026, so older Pumpkin Muffin activity is not labeled
  as part of the Fall campaign.
