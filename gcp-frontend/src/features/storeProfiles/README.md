# Store Profiles

- Route: `/app/analytics/store-profiles`
- Frontend: `src/features/storeProfiles/`
- API: `GET /api/store-site-profiles`, `PUT /api/store-site-profiles/:storeId`
- Backend: `storeSiteProfiles.controller.ts`, `stores.repo.ts`

## Main Sources

- `public.stores`
- `public.store_site_profile`

## Supporting Tables

- `public.store_site_profile_history`
- `public.store_royalty_rates`

## Notes

- Store profile edits write to `public.store_site_profile`.
- Store numbers shown in the UI come from `public.stores.store_key`.
