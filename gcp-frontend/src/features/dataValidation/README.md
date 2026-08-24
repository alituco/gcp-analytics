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

The Dunn report reads the physical Athena table
`gcp_silver.dunn_check_validation_store_day_v1`. Each row contains the direct
Plum control total and the canonical check total selected by the audited
per-store source handoff:

- QU is authoritative before each store's Plum start date.
- Historical Plum TLOG is authoritative from the store's handoff through
  January 18, 2026.
- AnyConnector webhook checks are authoritative from January 19, 2026 onward.

Canonical report sales retain raw check sales for lineage and exclude gift-card
issuance and reload activity. Transactions use report-eligible canonical
checks. Missing required sources remain missing; the page does not fall back to
a lower-priority source or query a serving table that may already contain a
fallback.

The latest five materialized business dates are shown first with expandable
store detail. The monthly view begins in January 2025 and is hidden under
Overview. T-1 in `America/Los_Angeles` is the target and remains pending. If
Silver is behind T-1, the page stops at the latest materialized date and shows a
staleness warning. API responses are cached by the backend for six hours by
default.

### Dunn webhook item/check reconciliation

- API: `GET /api/admin/data-validation/dunn/items`
- Requested range: January 1, 2026 through the latest complete webhook date
- Checks: closed Dunn rows from the canonical latest webhook check source
- Items: `gcp_bronze.plum_items_latest`, restricted to the same winning check
  packet

The Dunn page lazy-loads this report only after an administrator opens Item
Reconciliation. Its loading, refresh, and error state are independent of the
existing canonical-check report.

The report keeps coverage and arithmetic separate. Check coverage shows which
eligible webhook checks have item rows. Financial coverage shows how much
webhook check net sales those represented checks contain. Item arithmetic sums
item amount less ticket and item discounts, then compares it only with the net
sales of represented checks. This prevents a missing item check from being
misreported as an item-calculation error. Status still requires review when a
nonzero-sales check (including a negative refund check) has no items, a discount
cannot be parsed, or represented-check item arithmetic differs.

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
