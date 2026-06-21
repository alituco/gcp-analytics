# Catering Dashboard

- Route: `/app/analytics/catering`
- Frontend: `src/features/cateringDashboard/`
- API: `/api/rusty/catering/*`
- Backend: `rustyCatering.service.ts`

## Main Sources

- `public.catering_customers`
- `public.catering_ezcater_orders_clean_v`
- `public.catering_olo_orders`

## Supporting Tables

- `public.stores`

## Notes

- EzCater metrics come from `catering_ezcater_orders_clean_v`.
- OLO matching and website-direct catering flow come from `catering_olo_orders`.
- Customer retention/cohort views come from `catering_customers`.
