# Momos Dashboard

- Route: `/app/analytics/momos`
- Frontend: `src/features/momosDashboard/`
- Expected API: `GET /api/rusty/momos/scorecard`
- Backend status: frontend API exists, but no matching Express route was found in `rusty.routes.ts`

## Main Source

- Intended Neon table: `public.momos_daily_ratings`

## Related Source

- `momos.service.ts` can fetch live Momos analytics from `https://us-api.momos.io`

## Notes

- Treat this feature as not fully wired until the backend route is added.
- Franchisee Score Card currently uses `momos.service.ts` directly for guest satisfaction metrics.
