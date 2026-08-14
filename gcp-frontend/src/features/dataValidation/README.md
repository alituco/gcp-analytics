# Data Validation

## Rusty Taco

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

## Dunn Brothers

- Detail route: `/admin/data-validation/dunn`
- API: `GET /api/admin/data-validation/dunn`
- Capability: `data_validation.admin`
- Brand access: `dunn_brothers`
- Backend: `dunnDataValidation.service.ts` and
  `dunnDataValidation.query.ts`

The Dunn report compares two independent sources by numeric store ID and
business date:

- Direct scrape reference: Neon `public.plum_daily_store_sales`, filtered to
  `brand_key = 'dunn_brothers'` and `source = 'plum_pos'`.
- AnyConnector webhook checks: Athena
  `gcp_bronze.dunn_checks_combined_latest`.

Comparable webhook sales retain raw closed-check sales for lineage and
subtract closed `GiftCardActivate`, `GiftCardAddValue`, and `BulkGiftCard`
amounts from `gcp_bronze.plum_items_latest`. Transactions are unchanged. The
API and UI expose raw sales, the gift-card exclusion, and adjusted sales.

The report does not use `public.dunn_daily_store_sales` because that serving
table can select webhook checks as a fallback and would make validation
circular. Closed webhook checks provide sales and transaction totals;
non-closed checks remain visible as a separate diagnostic. January 1-18, 2026
predates the available webhook feed and is excluded from accuracy while still
being reported as pre-webhook history.

The latest five business dates are shown first with expandable store detail.
The monthly view begins in January 2026 and is hidden under Overview. Data runs
through T-1 in `America/Los_Angeles`, treats T-1 as pending, and is cached by
the backend for six hours by default.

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
