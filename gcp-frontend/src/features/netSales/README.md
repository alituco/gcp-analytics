# Net Sales

- Route: `/app/analytics/net-sales`
- Frontend: `src/features/netSales/`
- API: `GET /api/dunn/dashboard`, `GET /api/dunn/stores`
- Backend: `dunn.controller.ts`, `dunn.service.ts`

## Main Source

- `serving.fact_store_day`

## Supporting Tables

- `public.stores`

## Notes

- This feature is currently wired to Dunn Brothers endpoints.
- Money in serving tables is cents.
