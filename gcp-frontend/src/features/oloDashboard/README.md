# OLO Dashboard

- Route: `/app/analytics/olo`
- Frontend: `src/features/oloDashboard/`
- Expected API: `/api/rusty/olo/*`
- Backend status: frontend API exists, but no matching Express route was found in `rusty.routes.ts`

## Current UI source status

- The frontend is not connected to the Athena Olo Bronze or Silver tables.
- The previously intended Neon `public.olo_orders` data is not treated as a
  validated source.
- Do not infer that the populated Athena Olo tables make this page functional.

## Athena data available for future work

- Standard Rusty Olo lands in
  `s3://gcp-lake-dev/raw/landing/olo/rusty_taco/`.
- `gcp_raw.olo_rusty_taco_orders_raw` feeds 16 separate
  `gcp_bronze.olo_*` Iceberg tables.
- Sixteen source-faithful `gcp_silver.olo_*_v1` tables preserve those entities
  without combining or reconciling them to Plum.
- Catering Olo lands in a separate
  `raw/landing/olo/rusty_taco_catering/` prefix and is not included in the
  cataloged Raw table.
- The Silver tables exist, but the daily Olo Silver Lambda/schedule was not
  deployed as of the 2026-08-05 audit.

## Notes

- Treat this feature as not fully wired until backend OLO routes are added.
- Treat Athena Olo Silver as exploration data, not a Plum/Olo match result.
- See [Rusty Taco Data Pipelines](../../../../docs/data-pipelines/rusty-taco.md)
  and the
  [Athena table catalog](../../../../docs/athena/rusty-taco-table-catalog.md).
