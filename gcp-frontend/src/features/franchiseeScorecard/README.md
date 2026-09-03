# Rusty Taco Franchisee Scorecard

- Route: `/app/analytics/franchisee-score-card`
- Frontend: `src/features/franchiseeScorecard/`
- APIs: `GET /api/rusty/franchisee-scorecard` and
  `GET /api/rusty/franchisee-scorecard/stores`
- Backend: `rustyFranchiseeScorecard.service.ts`

See
[ADR: Metric reliability and missing-data policy](../../../../docs/adr/metric-reliability-and-missing-data.md)
for the shared decision. The assumptions below are deliberately complete for
this page because they determine which values and ranks users can trust.

## Sources

- Sales: `public.plum_daily_store_sales`
- Labor: `public.plum_daily_store_labor`
- Invoice-purchase amount: `public.plum_daily_store_invoice_items`
- Invoice activity: distinct headers from `public.plum_daily_store_invoices`
- Channel mix: `serving.fact_store_day_channel`
- Supporting configuration: `public.stores`, `public.store_site_profile`,
  `public.fiscal_periods`, effective-dated metric source periods, and versioned
  metric-quality policies

## Independent metric eligibility

The main Above/In Line/Below classification remains a **sales performance**
result. Missing labor or invoice data does not penalize or improve it.

Labor and invoice purchases each return reliability evidence with separate
decisions for display, official use, peer benchmarking, and ranking. Peer
populations are metric-specific:

- Sales peers retain the existing sales rules.
- Labor peers contain only complete, fresh, labor-eligible stores.
- Invoice-purchase peers contain only complete, activity-qualified stores using
  the same evaluation cutoff.
- The page displays the eligible peer count for each metric. A single sales peer
  count must not be presented as the denominator for labor or purchases.
- At least five eligible peers are required for comparison and at least eight
  eligible stores are required for quartile cohorts.
- When the selected store's labor or purchase metric is ineligible, the UI
  disables that metric-based cohort.
- The backend also fails closed if an unavailable metric cohort is requested;
  it does not relabel the sales/open-comp cohort as labor or purchases.
- The existing sales status and sales calculations remain unchanged.

Missing, source no-data, unverified zero, verified zero, not connected, not
supported, and not applicable are separate states. No missing state becomes a
numeric zero. KPI cards, the confidence disclosure, and the all-periods table
show status, valid `n/N`, freshness, and metric-specific peer eligibility.

## Labor assumptions

- The interim expected-day proxy is a day with canonical POS activity or
  positive labor until an authoritative store calendar exists.
- `no_data=true` is invalid coverage and is not zero labor.
- Hours and cost must both be positive on an operating day unless an audited,
  bounded verified-zero attestation exists.
- All-zero or internally inconsistent labor is `suspect_zero` and cannot rank.
- Complete coverage begins at 95%; 80% through 94.99% is partial; lower
  coverage is insufficient.
- More than two consecutive invalid expected days or a freshness lag greater
  than two days prevents complete status.
- Labor percentage uses labor cost and sales from the same valid dates. Partial
  labor cost is never divided by full-period sales.
- The scorecard currently exposes numeric labor values only when they are
  official eligible. Partial matched-date totals remain internal diagnostic
  evidence and are never benchmarked or ranked.

## Invoice-purchase assumptions

- A qualifying invoice is a distinct active invoice header with
  `no_data=false`. Invoice item category is irrelevant to activity
  qualification.
- Every rolling inclusive 14-calendar-day window ending within the scorecard
  period must contain at least one qualifying invoice.
- Evaluation includes the 13 days before the scorecard start. WTD can therefore
  qualify using an invoice from the prior week.
- Successful extraction is operational evidence only. A successful extraction
  containing zero invoices does not satisfy the invoice-activity rule.
- The invoice-purchase period has a five-calendar-day finalization lag. Complete
  but provisional periods do not expose official numeric values or peer results.
- A latest failed extraction leaves business activity classification intact but
  blocks official, benchmark, and rank eligibility until a later success.
- Food/beverage category filtering applies only to the amount after activity
  completeness is established.
- Failed or malformed extraction cannot deactivate existing invoice history.
- Scheduled and manual refreshes re-read the trailing 14 days to capture late
  invoices and corrections.
- A store may meet the activity rule but have zero food/beverage purchase lines;
  those are independent facts.
- Missing/unverified/incomplete stores are excluded from peers and quartiles;
  they are never zero-filled.
- Selected store and peers must use the same freshness/certified cutoff.

The user-facing metric is **Food & beverage invoice purchases** and
**Purchases % of sales**. It is not accounting COGS. Beginning inventory,
ending inventory, and transfers are unavailable, so calling the value COGS
would overstate what is measured. Legacy `cogs*` and `invoiceSpend*` API fields
remain compatibility aliases while consumers migrate to
`invoicePurchases*` fields.

## Initial exceptions

- Dulles `3959`: Plum labor is expected through 2026-08-10; labor is not
  connected beginning 2026-08-11 unless a replacement source is configured.
  Its Toast sales remain valid.
- Ammon `3958` and Rexburg `3971`: all-zero labor is suspect, not a favorable
  0% labor result.
- Stores `3825`, `3852`, `3856`, and `3971`: invoice enrollment begins
  unverified until their expected source/activity is confirmed.

## Compatibility and failure behavior

- The frontend prefers `storeInvoicePurchases`, `peerAvgInvoicePurchases`,
  `invoicePurchasesRank`, and `invoicePurchasesPct*` and tolerates the legacy
  aliases during rollout.
- If reliability says a value is not eligible for official use, a legacy
  numeric alias must not cause it to reappear on the scorecard.
- If reliability says a value is not benchmark eligible, peer deltas, ranges,
  ranks, and metric-specific cohorts are withheld.
- Unknown source/policy configuration fails closed as unverified rather than
  reusing legacy behavior.
- Historical periods retain their effective source and policy version so the
  result can be reproduced.
