# SiteZeus

- Route: `/app/analytics/site-zeus`
- Frontend: `src/features/siteZeus/`
- API: authenticated `GET /api/rusty/site-zeus`
- Backend: `gcp-backend/src/controllers/siteZeus.controller.ts`

## Main Source

- Server-only generated data: `gcp-backend/src/services/siteZeus/siteZeusData.ts`
- Frontend `data/siteZeusData.ts` contains erased TypeScript types only. Never place source records in frontend imports, public assets, or build-time props.

## Related Neon Tables

- `public.store_zeustimate`
- `public.store_traffic_heatmap`

## Notes

- The API serves the existing generated dataset, not the Neon SiteZeus tables, after brand/module authorization. It includes prospective sites, so it is a corporate brand entitlement and is not offered to franchisees.
- Responses are private/no-store; changing context disposes the previous page. At rollout, replace the former frontend build and remove old public build artifacts/CDN copies: previously published client bundles cannot be made confidential retrospectively.
- Franchisee Dashboard reads the Neon SiteZeus tables.
