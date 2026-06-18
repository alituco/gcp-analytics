# COGS Model

- Route: `/app/analytics/cogs-model`
- Frontend: `src/features/cogsModel/`
- API: `/api/:brand/cogs/*`
- Backend: `cogs.controller.ts`, `cogs.service.ts`, `cogs.repo.ts`

## Main Sources

- `serving.fact_store_day_item_sales`
- `serving.fact_store_day_item_cogs`
- `public.cogs_item`
- `public.cogs_item_cost`
- `public.cogs_pos_item_map`

## Supporting Tables

- `public.cogs_mapping_note`
- `public.cogs_attribution_exclusion`
- `public.cogs_combo_parent`
- `public.stores`

## Notes

- This is both a review UI and a mapping/cost editing UI.
- `fact_store_day_item_cogs.sales_cents` is item-level matched sales, not total store sales.
