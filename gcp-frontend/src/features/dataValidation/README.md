# Rusty Data Validation

- Route: `/admin/data-validation`
- Frontend: `src/features/dataValidation/`
- API: `GET /api/admin/data-validation/rusty`
- Capability: `data_validation.admin`
- Backend: `dataValidation.controller.ts` and
  `rustyDataValidation.service.ts`

## Sources

- Historical checks/items aggregate:
  `gcp_silver.rusty_validation_store_day_v2`
- Reference sales/transactions: Neon `public.plum_daily_store_sales`
- Store mapping: Neon `public.stores`

The Athena aggregate is derived from
`rusty_checks_materialized_v1` and `rusty_items_materialized_v1`. The Neon
reference is the separate Plum scraper pipeline, not an Athena serving table.

## Metrics

- Check coverage requires a positive materialized check count for a Neon
  store-day.
- Item coverage requires at least one represented check in the materialized
  item facts.
- Reconciled item sales use check net sales only for checks represented in the
  item fact.
- Gift cards (`pos_id` 2569 and 2571) and dispatch tips (`pos_id` 2247 and 9999993) are excluded from adjusted comparisons.
- Exact and within-1% store-day rates are calculated against the Neon reference.
- The report runs through yesterday in `America/Los_Angeles` and caches results
  for six hours by default.

## Operational warning

The checked-in and backend contract uses validation aggregate v2, but the
deployed daily materializer was still configured for v1 during the 2026-08-05
audit. Verify `max(business_date)` and `max(materialized_at)` in v2 before
interpreting recent-day validation.

See [Rusty Taco Data Pipelines](../../../../docs/data-pipelines/rusty-taco.md)
for the full flow and
[Rusty Taco Athena Table Catalog](../../../../docs/athena/rusty-taco-table-catalog.md)
for schemas and dependencies.

## Olo Pipeline Validation

- Detail route: `/admin/data-validation/olo`
- API: `GET /api/admin/data-validation/olo`
- Capability: `data_validation.admin`
- Backend: `oloPipelineValidation.service.ts`

The main validation page shows a compact Olo status entry. The detail page
compares a bounded 35-day window from
`gcp_raw.olo_rusty_taco_orders_raw` with the canonical Olo Bronze order, item,
modifier, payment, and store/vendor-map tables. Each Bronze order is compared
with the exact Raw object recorded in its `source_file_path`; repeated webhook
events are displayed as superseded events rather than treated as duplicates in
Bronze.

Unmatched Raw orders from the current or immediately preceding landing date
are `pending`, allowing for the daily Bronze schedule. Older differences are
`review`. This is pipeline completeness validation, not an independent
sales-accuracy comparison. Future Olo-to-ezCater reconciliation belongs in a
separate source-reconciliation section on the detail page.
