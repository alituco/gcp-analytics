# COGS Item Pricing

- Route: `/app/analytics/cogs-items`
- Access: admin-only Rusty Taco beta feature
- Frontend: `src/features/cogsItemPricing/`
- API: reuses `/api/:brand/cogs/*`
- Backend: `cogs.controller.ts`, `cogs.service.ts`, `cogs.repo.ts`

## Main Sources

- `serving.fact_store_day_item_sales`
- `public.cogs_item`
- `public.cogs_item_cost`
- `public.cogs_pos_item_map`

## Supporting Tables

- `public.cogs_attribution_exclusion`
- `public.cogs_combo_parent`
- `public.stores`

## Notes

- This feature focuses on item-level selling price vs configured COGS cost.
- Receipt examples are pulled from Athena using `COGS_ATHENA_ITEMS_TABLE`.
