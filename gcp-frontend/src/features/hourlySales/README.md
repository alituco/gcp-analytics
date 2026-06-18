# Hourly Sales

- Route: `/app/analytics/hourly-sales`
- Frontend: `src/features/hourlySales/`
- API: `GET /api/rusty/hourly-sales`, `GET /api/rusty/stores`
- Backend: `getRustyHourlySales()` in `rusty.service.ts`

## Main Source

- `serving.fact_store_hour`

## Supporting Tables

- `public.stores`
- `public.fiscal_periods`

## Notes

- Money is stored as cents.
- Store filters use normalized `public.stores.store_key`.
