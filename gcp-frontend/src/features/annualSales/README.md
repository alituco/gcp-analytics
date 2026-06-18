# Annual Sales

- Route: `/app/analytics/annual-sales`
- Frontend: `src/features/annualSales/`
- API: `GET /api/rusty/annual`
- Backend: `getRustyAnnual()` in `rusty.service.ts`

## Main Source

- `serving.fact_store_day`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`

## Notes

- Money in `serving.fact_store_day` is stored as cents.
- Store numbers come from `public.stores.store_key`, not `public.stores.id`.
