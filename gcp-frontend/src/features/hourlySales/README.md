# Hourly Sales

- Route: `/app/analytics/hourly-sales`
- Frontend: `src/features/hourlySales/`
- APIs: `GET /api/rusty/hourly-sales`, `GET /api/dunn/hourly-sales`
- Backend: brand-specific hourly services backed by the shared serving facts

## Main Source

- `serving.fact_store_hour`

## Supporting Tables

- `public.stores`
- `public.fiscal_periods`

## Notes

- Money is stored as cents.
- Store filters use normalized `public.stores.store_key`.
- Dunn Brothers is available from January 1, 2025.
