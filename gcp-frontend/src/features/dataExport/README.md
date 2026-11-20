# Data Export

- Route: `/app/analytics/export-data`
- Frontend: `src/features/dataExport/`
- API: `GET|POST /api/{rusty|dunn}/export/daily-sales-traffic[/stores]`, `GET /api/dunn/export/lto-campaigns`, `GET /api/dunn/export/lto-daily-frequency/readiness`, `POST /api/dunn/export/lto-daily-frequency`
- Backend: `rustyDataExport.service.ts`, `dunnDataExport.service.ts`, `dunnLtoExport.service.ts`, `dunnLtoCampaign.service.ts`, `dunnLtoReadiness.service.ts`

## Main Source

- Rusty daily sales: `public.pos_daily_store_sales_canonical`
- Rusty daily traffic: canonical POS `trans_count`, with
  `serving.fact_store_day.check_count` filling verified sales-bearing Plum gaps
- Dunn daily sales and traffic: `public.dunn_daily_store_sales`

## Supporting Tables

- `public.stores`
- `public.franchisees`

## Notes

- Rusty exports use the same authoritative sales/traffic resolver as the Rusty
  PDF reports. Dunn exports use the same authoritative metric repository as the
  Dunn daily sales and traffic reports, including audited historical overrides.
- Both brands expose the same daily sales and traffic CSV columns.
- The Dunn LTO export caps its end date at the latest complete
  business date. Readiness requires at least 75% of normal same-weekday store
  coverage and 50% of normal same-weekday checks/items volume, using the prior
  eight matching weekdays as its baseline.
- The Dunn LTO POST body includes the key returned by
  `GET /api/dunn/export/lto-campaigns`. A missing campaign still defaults to
  `summer_2026` for backward compatibility. Published LTO campaign downloads use
  the same Dunn Export Data access as the daily sales and traffic CSV.
- Published Dunn campaign revisions are the runtime source of truth. The
  database migration seeds Summer with its 14 existing approved pairs and Fall
  with 30 workbook items: 24 approved exact pairs cover 20 IDs, while ten
  unobserved IDs remain pending and cannot enter the export join.
- Every export joins on the exact source item ID and exact raw button name.
  Approved aliases can roll up to one workbook output name; there is no ID-only,
  normalized-name, or fuzzy fallback. Export runs record the revision and
  content hash used.
- Summer exports start no earlier than June 1, 2026. Fall exports start no
  earlier than August 1, 2026, so older Pumpkin Muffin activity is not labeled
  as part of the Fall campaign.

## Dunn LTO Campaign Manager

- Route: `/app/analytics/dunn-lto-campaigns`
- Capability: `dunn.lto.manage` (Dunn-scoped admins only)
- Workflow: create or clone a draft, discover exact POS aliases from closed
  Dunn webhook checks, approve or reject each pair, save, preflight, and publish.
- Published revisions are immutable. Pending workbook items remain visible for
  later review but are never included in an export.
