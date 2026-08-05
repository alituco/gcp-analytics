# OLO Dashboard

- Route: `/app/analytics/olo`
- Frontend: `src/features/oloDashboard/`
- Expected API: `/api/rusty/olo/*`
- Backend status: frontend API exists, but no matching Express route was found in `rusty.routes.ts`

## Current Data Layer

- Direct Olo JSON lands in
  `s3://gcp-lake-dev/raw/landing/olo/rusty_taco/`.
- `gcp_raw.olo_rusty_taco_orders_raw` exposes the partitioned landing data.
- Sixteen `gcp_bronze.olo_*` Iceberg tables retain orders and each exploded
  child entity.
- Sixteen source-faithful `gcp_silver.olo_*_v1` Iceberg tables preserve those
  entities separately. No Olo entities are combined or classified in Silver.
- Secure customer, address, login-provider, and raw-payload objects remain in
  the `silver_secure/olo/` S3 prefix.

## Materialization

- Infrastructure and operating instructions:
  `infrastructure/olo-silver-materializer/README.md`
- The scheduled materializer runs after Bronze, refreshes touched orders, and
  verifies full source/target parity.
- The materializer does not read or write the legacy Neon Olo tables.

## Notes

- Treat this feature as not fully wired until backend OLO routes are added.
- The legacy `public.olo_orders` and `public.catering_olo_orders` tables are not
  validated sources and are intentionally unchanged.
