# ADR: Metric reliability and missing-data policy

- Status: Accepted for implementation
- Date: 2026-08-31
- Owners: Analytics Engineering, with Finance ownership of invoice-purchase
  interpretation and Operations ownership of labor interpretation

## Context

Labor and invoice-purchase facts do not have the same availability as sales.
Some stores are not connected, some source requests fail, some sources return
explicit no-data responses, and some stores genuinely have no activity. Treating
all of those states as numeric zero makes incomplete stores look artificially
efficient and contaminates peer benchmarks.

Sales source routing cannot be reused as the metric contract. A store can use
Toast for sales while labor still comes from Plum or is not connected at all.

## Decision

The application separates four layers:

1. Raw sales, labor, invoice, and invoice-item facts remain source evidence.
2. Effective-dated store/metric source periods state what was expected.
3. Per-store ingestion observations record success, valid empty responses, and
   failures without treating extraction success as business activity.
4. A shared reliability service derives whether a value is safe to display,
   call official, benchmark, or rank.

Missing, source no-data, unverified zero, verified zero, not connected, not
supported, and not applicable are distinct states. No consumer may convert an
unknown or missing value to numeric zero.

## Labor assumptions

- An expected labor day is currently a day with positive brand-authoritative
  store operating activity. Rusty uses its canonical POS row; Dunn uses
  `public.dunn_daily_store_sales`, including audited overrides and check
  fallbacks. This is a proxy until an authoritative operating calendar exists.
- `no_data=true` is invalid coverage.
- Both labor hours and cost must be positive on an operating day unless a
  bounded, audited verified-zero attestation exists.
- A zero or internally inconsistent labor row is suspect, not favorable.
- Complete coverage starts at 95%; partial coverage starts at 80%.
- More than two consecutive invalid operating days or more than a two-day
  freshness lag prevents complete status.
- Labor percentage uses labor cost and sales from the same valid dates. Partial
  labor is never divided by full-period sales.
- Only complete stores enter labor peer comparisons or ranks.

## Invoice-purchase assumptions

- A qualifying invoice is one distinct active invoice header with
  `no_data=false`. Its item category does not affect activity completeness.
- Food/beverage category filtering applies only to the purchase amount.
- Every rolling inclusive 14-calendar-day window ending within the requested
  report range must contain at least one qualifying invoice.
- Evaluation queries include the 13 days preceding the report start. Therefore,
  a short period such as WTD can qualify from a prior-week invoice.
- A successful extraction with no invoices proves that the request worked; it
  does not satisfy the invoice-activity rule.
- Invoice periods have a five-calendar-day finalization lag. Business activity
  can be complete while the value remains provisional and ineligible for
  official reporting or peer use.
- A latest failed extraction remains separate from business activity status,
  but it blocks official, benchmark, and rank eligibility until a later
  successful attempt.
- Failed and malformed extractions cannot remove or deactivate existing facts.
- Scheduled and manual invoice refreshes re-read the trailing 14 calendar days
  to capture late postings and corrections.
- Invoice activity and purchase amount are evaluated separately. A store may
  have a qualifying invoice but zero food/beverage purchase lines.
- Missing or unverified stores are excluded from purchase benchmarks and are
  never placed into a zero-spend quartile.

## Naming

The current invoice-based metric is named **Food & beverage invoice purchases**
or **Purchases % of sales**. It is not true accounting COGS because beginning
inventory, ending inventory, and transfers are not available. Legacy `cogs`
API fields may remain as deprecated aliases for one compatibility release.

## Initial source decisions

- Rusty Dulles `3959`: Plum labor is expected through 2026-08-10; labor is not
  connected beginning 2026-08-11 unless a replacement integration is added.
- Rusty Ammon `3958` and Rexburg `3971`: all-zero labor is suspect and cannot be
  benchmarked without a verified-zero attestation.
- Rusty `3825`, `3852`, `3856`, and `3971`: invoice enrollment starts
  unverified because no qualifying invoice activity was found.
- Dunn labor expectations come from its enabled Plum ingestion roster.
- A returned Dunn labor row containing zero hours and zero cost is source
  evidence, not `no_data`. It remains an unverified zero until Operations
  provides a bounded attestation.
- Dunn invoice purchases are not supported and must not be counted as missing.

## Peer assumptions

- Each metric has its own eligible peer population and displays eligible `n/N`.
- At least five eligible peer stores are required for a comparison.
- At least eight eligible stores are required for quartile cohorts.
- A metric-based cohort that cannot be built is explicitly unavailable; the
  backend does not silently fall back to a different cohort.
- Existing sales calculations and sales performance status remain unchanged.
- Peer averages are withheld below five eligible peer stores. Metric-based
  quartile cohorts are not formed below eight eligible stores and never fall
  back to a sales-based cohort under a misleading label.

## Consequences

- Some labor and purchase values that previously appeared numeric will become
  unavailable or incomplete. This is an intentional correction.
- Data Validation becomes the operational explanation for why a consumer value
  or rank was withheld.
- Policy and source-period changes are audited and effective-dated, allowing
  historical results to be reproduced.
- An eventual authoritative store operating calendar and true inventory-based
  COGS remain separate future work.
