# Store Profiles

- Route: `/app/analytics/store-profiles`
- Frontend: `src/features/storeProfiles/`
- API:
  - `GET /api/store-site-profiles`
  - `PUT /api/store-site-profiles/:storeId`
  - `PUT /api/store-site-profiles/:storeId/tags`
- Backend: `storeSiteProfiles.controller.ts`, `stores.repo.ts`

## Main Sources

- `public.stores`
- `public.store_site_profile`

## Supporting Tables

- `public.store_site_profile_history`
- `public.store_royalty_rates`

## Notes

- Store profile details and financial rates remain admin-only. The full-profile
  endpoint requires `store_profiles.edit`.
- View accounts can create, assign, and remove freeform tags for stores they are
  authorized to access. Tag saves use the dedicated tags endpoint and never
  submit profile details or financial rates.
- The list response exposes `canEdit` and `canEditTags` independently so the UI
  keeps site fields disabled while leaving the tag editor available.
- Store profile and tag edits write to `public.store_site_profile`.
- Store numbers shown in the UI come from `public.stores.store_key`.
- Drive-through availability uses the nullable boolean
  `public.store_site_profile.has_drive_through`. The initial Dunn backfill marks
  stores whose existing notes mention drive-thru/drive-through as `Yes` and,
  per the approved business rule, every other active Dunn store as `No`.
- Dunn displays Drive Through in place of the legacy service/bar selector.
  `service_bar_model` remains available in the API and database and is still
  displayed for Rusty Taco store profiles.
