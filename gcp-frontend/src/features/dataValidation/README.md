# Data Validation

Each brand page has three views, in order: **Checks**, **Items**, and
**Operational**. The page has two independent responsibilities:

1. Reconcile sales/check/item pipelines against their control source.
2. Explain whether labor and invoice-purchase values are complete enough to be
   displayed, benchmarked, or ranked elsewhere in the application.

The Operational view lazy-loads labor and invoice coverage the first time it is
opened, keeps that result while the user switches views, and owns its refresh
and error state. Failure of metric-coverage evaluation does not hide the sales
validation in Checks or Items.

The canonical cross-page policy is recorded in
[ADR: Metric reliability and missing-data policy](../../../../docs/adr/metric-reliability-and-missing-data.md).
The page-specific assumptions are restated below intentionally so maintainers do
not need to infer product behavior from the ADR.

## Routes and APIs

| Brand/section              | Route                         | API                                                                          |
| -------------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| Rusty Taco                 | `/admin/data-validation`      | `GET /api/admin/data-validation/rusty`                                       |
| Dunn Brothers              | `/admin/data-validation/dunn` | `GET /api/admin/data-validation/dunn`                                        |
| Dunn item reconciliation   | Dunn page, Items tab          | `GET /api/admin/data-validation/dunn/items`                                  |
| Labor and invoice coverage | Both pages, Operational tab   | `GET /api/admin/data-validation/metric-coverage?brandKey=&asOf=&windowDays=` |
| Olo pipeline               | `/admin/data-validation/olo`  | `GET /api/admin/data-validation/olo`                                         |

- Capability: `data_validation.admin`
- Frontend: `src/features/dataValidation/`
- Coverage UI window: trailing 28 calendar days through the latest completed
  Los Angeles business date; the API response range is authoritative
- API defaults: `asOf` is the latest completed Los Angeles business date and
  `windowDays` is 28; callers may request 1 through 366 days and cannot request
  a future/incomplete business date

## Metric-reliability contract

Raw facts do not define completeness by themselves. Effective-dated
store/metric configuration says whether labor or invoice purchases are
`expected`, `unverified`, `not_connected`, `not_supported`, or
`not_applicable`. The reliability service combines that expectation with source
evidence.

The UI keeps these outcomes distinct:

- `complete`
- `partial`
- `insufficient`
- `missing`
- `stale`
- `suspect_zero`
- `unverified`
- `not_connected`
- `not_supported`
- `not_applicable`

Every metric carries separate `displayEligible`, `officialEligible`,
`benchmarkEligible`, and `rankEligible` decisions. A diagnostic value can be
visible while still being excluded from peer comparisons. Missing, source
no-data, and unsupported values are never rendered or aggregated as numeric
zero.

The coverage table starts from every active brand store, rather than only stores
that already have source-period configuration. A missing effective-dated source
record appears explicitly as `unverified`; it cannot silently disappear from
the fleet count. The table shows expected source, valid `n/N`, freshness,
reason, invoice activity evidence, and whether the metric can be used in
scorecard peer benchmarks. Complete stores appear first and unavailable stores
appear last. Unsupported integrations are not counted as missing stores.

## Labor assumptions

- The interim expected-day proxy is a day with canonical POS activity or
  positive labor. An authoritative operating calendar should replace this
  proxy when available.
- `no_data=true` is not a valid labor day and is not zero labor.
- Both labor hours and labor cost must be positive on an operating day unless a
  bounded, audited verified-zero attestation exists.
- All-zero or internally inconsistent labor on an operating day is
  `suspect_zero`, not favorable performance.
- Complete coverage begins at 95%. Coverage from 80% through 94.99% is partial;
  lower coverage is insufficient.
- More than two consecutive invalid expected days or a freshness lag greater
  than two days prevents complete status.
- Labor percentage must use labor cost and sales from the same valid dates.
  Partial labor cost must never be divided by full-period sales.
- Partial values may be useful for diagnosis but cannot enter benchmarks or
  ranks.
- At least five eligible peers are required for a labor comparison and at least
  eight eligible stores are required for a quartile cohort.

## Invoice-purchase assumptions

Invoice extraction health and business completeness are separate:

- A successful request proves that the source responded. It does not by itself
  prove invoice-purchase completeness.
- A qualifying invoice is one distinct invoice header that has
  `no_data=false` and is active once invoice versioning is enabled.
- Item category does not affect whether an invoice satisfies the activity rule.
  Food/beverage filtering applies only when calculating the purchase amount.
- Every rolling inclusive 14-calendar-day window ending inside the report
  period must contain at least one qualifying invoice.
- Evaluation includes up to 13 calendar days before the report start. A short
  period such as WTD can therefore qualify because of an invoice from the prior
  week.
- A successful empty extraction does not satisfy the activity rule. It remains
  operational evidence that is distinct from invoice activity.
- Invoice-purchase finality lags the period end by five calendar days. A store
  can show complete business activity while still being provisional and
  ineligible for scorecard/benchmark use.
- A latest failed extraction does not rewrite business activity as missing, but
  it blocks official, benchmark, and rank eligibility until a later successful
  attempt.
- Failed or malformed source requests cannot remove previously valid invoices.
- Scheduled and manual refreshes re-read the trailing 14 calendar days so late
  postings and corrections can be captured.
- A store can satisfy the invoice-activity rule while having no food/beverage
  lines. Activity completeness and the purchase amount are evaluated
  independently.
- Missing, unverified, and incomplete stores are excluded from purchase
  benchmarks and are never placed into a zero-purchase quartile.
- At least five eligible peers are required for comparison and at least eight
  eligible stores are required for quartiles.

The invoice-based financial metric is **Food & beverage invoice purchases** or
**Purchases % of sales**. It is not true accounting COGS because beginning
inventory, ending inventory, and transfers are not available.

## Initial source decisions

- Rusty Dulles `3959`: Plum labor is expected through 2026-08-10 and labor is
  not connected beginning 2026-08-11 unless another labor integration is
  configured. Toast sales remain valid independently.
- Rusty Ammon `3958` and Rexburg `3971`: all-zero labor is suspect and is not
  benchmark eligible without a verified-zero attestation.
- Rusty `3825`, `3852`, `3856`, and `3971`: invoice enrollment begins
  unverified because qualifying activity has not been confirmed.
- Dunn labor expectations are seeded from its enabled Plum ingestion roster.
- Dunn invoice purchases are not supported. They must not appear as a fleet of
  missing stores.

## Rusty sales validation

### Sources

- Historical checks/items aggregate:
  `gcp_silver.rusty_validation_store_day_v1`
- Comparable reference sales/transactions: Neon
  `public.plum_daily_store_sales`, limited to `plum_pos` and `altametrics`
- Store mapping: Neon `public.stores`

The Athena aggregate is derived from `rusty_checks_materialized_v1` and
`rusty_items_materialized_v1`. Toast-only store-days remain in operational and
fleet reporting but are outside this independent validation comparison.

### Metrics

- Check coverage requires a positive materialized check count for a comparable
  store-day.
- Item coverage requires at least one represented check in materialized item
  facts.
- Reconciled item sales use check net sales only for represented checks.
- Gift cards (`pos_id` 2569 and 2571) and dispatch tips (`pos_id` 2247 and 9999993) are excluded from adjusted comparisons.
- Exact and within-1% rates are calculated against the comparable Neon
  reference.
- The report runs through yesterday in `America/Los_Angeles` and is cached for
  six hours by default.

### Missing, partial, and stale sales comparisons

The Rusty API reports `availability` independently from numeric totals for both
checks and items: `complete`, `partial`, `unavailable`, or `no_reference`.
`expectedStoreDays` counts reference days with nonzero sales or transactions;
`coveredPositiveStoreDays` is the matched count from that required set, and
`missingStoreDays` is their difference. `comparableStoreDays` also includes
observed sources on inactive reference days and can exceed the required count.
A valid source with zero adjusted sales remains `$0.00`;
missing check/item facts return nullable sales and appear as **Unavailable**.
An aggregate row for the other dataset does not establish source availability.

Partial daily, monthly, and overall totals are labelled **Partial total** with
`N / M active store-days matched`. Inactive reference days without source facts
do not create coverage gaps; periods with no required activity say **No activity
expected**, while absent facts remain unavailable rather than observed zeros.
Actual source observations on inactive days still contribute to totals and
can reveal unexpected activity. Full-reference sales difference, accuracy, and
exact/within-1% rates are unavailable until comparison coverage is complete.
Historical periods without an independent reference retain their observed
historical totals and omit comparison metrics. Store breakdowns list unavailable
sources for active reference stores separately; they never infer sales or transaction shortfalls for those
stores. Measured shortfalls use matched source records only.

The publication notice always shows the last publication time, target date,
and **latest fully covered date** for both datasets. That date is not a claim
that every earlier date is complete. The recent missing-store-day count covers
the latest five reported comparison dates and counts an active store/day once if either
checks or items are unavailable. The notice remains stale when those recent
comparisons are missing or the latest fully covered date precedes the target.
Refreshing reloads published data; it does not run the materialization job.

Deploy the backend availability/freshness contract before this frontend. Verify
presentation rules and rendered availability notices with:

```bash
cd gcp-frontend
npm run test:data-validation
npm run typecheck
```

## Dunn sales validation

The Dunn report reads `gcp_silver.dunn_check_validation_store_day_v1`. Source
authority is effective-dated:

- QU before each store's Plum start date.
- Historical Plum TLOG from handoff through 2026-01-18.
- AnyConnector webhook checks beginning 2026-01-19.

Missing required sources stay missing; the report does not silently use a
lower-priority fallback. Gift-card issuance and reload activity are excluded
from canonical report sales. T-1 in `America/Los_Angeles` is the target, and a
Silver lag is disclosed as stale rather than treated as valid zero activity.

## Olo pipeline validation

The Olo page compares a bounded 35-day Raw window with canonical Bronze orders,
items, modifiers, payments, and mappings. Recent unmatched events can be
pending; older differences require review. This is pipeline completeness, not
an independent sales-accuracy comparison.
