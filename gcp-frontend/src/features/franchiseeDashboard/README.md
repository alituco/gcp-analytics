# Franchisee Dashboard

- Route: `/app/analytics/franchisee`
- Frontend: `src/features/franchiseeDashboard/`
- API: `GET /api/rusty/franchisee-dashboard`, `GET /api/rusty/franchisee-traffic`
- Backend: `getRustyFranchiseeDashboard()` and `getRustyFranchiseeTraffic()` in `rusty.service.ts`

## Main Sources

- `serving.fact_store_day`
- `public.store_zeustimate`
- `public.store_traffic_heatmap`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`

## Notes

- Sales KPIs come from the serving daily fact table.
- Site intelligence panels use Zeustimate and traffic heatmap tables.
