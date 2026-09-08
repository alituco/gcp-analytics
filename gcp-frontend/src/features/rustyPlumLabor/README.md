# Plum Labor Report

- Routes: `/app/analytics/rusty-plum-labor-report` and
  `/app/analytics/dunn-plum-labor-report`
- Frontend: `src/features/rustyPlumLabor/`
- APIs: mirrored `POST /api/{rusty|dunn}/plum/daily-labor-report`,
  `POST /api/{rusty|dunn}/plum/labor-trends`, and compatibility
  `GET /api/{rusty|dunn}/plum/labor-trend`
- Backend: shared labor report service, brand-scoped controllers,
  `plumIngestion.repo.ts`, and Plum host proxy services
- Main fact: `public.plum_daily_store_labor`
- Sales denominator: Rusty uses its existing direct Plum sales source; Dunn
  uses `public.dunn_daily_store_sales` so overrides and fallback days agree
  with Dunn's finalized reports
- Store population/configuration: `public.stores` and effective-dated metric
  source periods

See
[ADR: Metric reliability and missing-data policy](../../../../docs/adr/metric-reliability-and-missing-data.md).
The full page assumptions are repeated below because they directly control the
display and aggregation behavior.

## Brand routing and access

Both routes render one brand-configurable dashboard; the Dunn page is not a
copy of the Rusty implementation. The analytics registry selects the route for
the user's active brand. Each route also supplies a strict brand override, so a
Rusty-only user cannot open the Dunn URL and a Dunn-only user cannot open the
Rusty URL. Backend authorization remains authoritative for the submitted store
IDs; frontend filtering is presentation only.

## Population and statuses

The report renders every accessible expected store, not only stores that
returned a labor row. A missing row must remain visible.

Each store is classified as complete/valid, partial, insufficient, missing,
stale, zero-needs-review (`suspect_zero` internally), unverified, not
connected, not supported, or not
applicable. Missing, source no-data, unsupported, and genuine zero are distinct.
The page must never display one of those missing states as `0.00` hours, cost,
or labor percentage.

The summary shows expected, valid, missing/incomplete, zero-needs-review, and
unsupported/not-connected/not-applicable populations. Unsupported,
not-connected, and not-applicable stores are not counted as missing and do not
contribute zeros.

## Display behavior

- The page shows skeleton cards, table rows, and chart structure until the
  selected date's labor response is available. Prior-date rows are never
  relabeled as missing while a newer request is in flight.
- The store table is ordered by data quality: complete stores first, followed
  by partial/stale/insufficient/suspect/missing and unavailable populations.
  Store number is the stable secondary sort within each status. The store
  filter remains in store-number order so options do not jump around as data
  quality changes.
- Table search matches store name or store number without changing KPI or trend
  scope. Sortable Store and metric headings order raw values within quality
  groups, keep missing values last, and retain complete stores above
  limited/unavailable stores.
- Validation is intentionally compact in the table. Hovering or keyboard
  focusing a quality status reveals the reason, expected source, freshness,
  coverage, finality, and official-use eligibility.
- Rows without complete data display dashes rather than synthetic zero values
  and receive only a subtle visual treatment; status color is not the sole
  carrier of meaning.

## Labor assumptions

- Expected days use canonical POS activity or positive labor as an interim
  proxy until an authoritative operating calendar exists.
- `no_data=true` is invalid source coverage and is not zero labor.
- Both labor hours and labor cost must be positive on an operating day unless a
  bounded, audited verified-zero attestation exists.
- All-zero or internally inconsistent labor on an operating day is shown as
  **Zero needs review** (`suspect_zero` internally). It is unverified—not
  confirmed zero labor—and is excluded from aggregate labor values and trends
  until confirmed.
- Complete period coverage begins at 95%. Coverage from 80% through 94.99% is
  partial; lower coverage is insufficient.
- More than two consecutive invalid expected days or a freshness lag greater
  than two days prevents complete status.
- Period labor percentage uses labor cost and sales from the same valid dates.
  Partial labor cost must never be divided by full-period sales.
- **Sales / Labor Hr** is authoritative net sales for the selected store-day
  divided by labor hours. It follows the same reliability gate as the other
  displayed labor values; missing, incomplete, and zero-needs-review rows show
  a dash. The source-provided guest-per-labor-hour value remains available in
  the API for compatibility but is not shown in the detail table.
- Only complete, fresh stores are benchmark/rank eligible. A minimum of five
  eligible peers is required for a comparison and eight eligible stores for a
  quartile cohort.

The server-provided weighted labor percentage is the preferred fleet aggregate:
total valid labor cost divided by total matching valid sales. If an older API
does not provide that value, the UI explicitly labels its fallback as the
arithmetic **Avg Valid Store Labor %**; it does not mislabel that fallback as a
weighted system percentage.

## Trend assumptions

- The dashboard loads all selected stores through one authorized batch request;
  it does not issue one HTTP request per store. The single-store endpoint is
  retained for compatibility.
- Missing, no-data, and zero-needs-review observations remain chart gaps. They
  are not interpolated or converted to zero.
- The UI reports the minimum and maximum valid contributors `n/N` across the
  visible points.
- Historical trends remain available for a store even when the selected day's
  observation is unavailable.
- The all-store line is labeled **Available-data average**. It excludes invalid
  and zero-suspect points, may include the valid days of an incomplete store,
  and discloses both contributor counts and excluded stores/reasons. It is a
  diagnostic trend, not an official fleet benchmark.
- The chart is diagnostic; official scorecard eligibility continues to come
  from the shared reliability service.

## Initial source assumptions

- Dulles `3959`: Plum labor is expected through 2026-08-10. Labor is not
  connected beginning 2026-08-11 unless another source is added; Toast sales do
  not imply Toast labor exists.
- Ammon `3958` and Rexburg `3971`: all-zero labor is suspect until verified.
- Source transitions are effective-dated. The availability state in force at
  the report end controls eligibility, so a period ending after a disconnection
  fails closed rather than being truncated to the last connected day. A
  historical period ending before the transition retains its prior source.

## Staging and backfill safety

- `npm run dev:staging` loads `gcp-backend/staging.env` directly and does not
  preload the ordinary backend `.env`.
- The Dunn labor archive backfill has no implicit database default. Callers
  must pass `--env-file gcp-backend/staging.env` for staging; ambient
  `DATABASE_URL` values do not override that explicit file.
- Backfill dry-run mode reads the selected database population but writes no
  labor rows. `--apply` is always required for writes.

## Invoice policy shared with linked pages

This page does not display invoices, but the application-wide rule is recorded
here to prevent this feature from documenting a contradictory completeness
model:

- A qualifying invoice is a distinct active, non-no-data invoice header.
- Every rolling inclusive 14-calendar-day window ending within a report period
  requires at least one qualifying invoice.
- Evaluation includes the 13 days before the period start, so WTD can qualify
  from a prior-week invoice.
- Successful extraction is operational evidence, not invoice business
  completeness.
- Invoice purchases use a five-day finalization lag; a latest failed extraction
  blocks official/peer use without changing the underlying activity result.
- Food/beverage filtering affects purchase amount, not invoice activity.
- The invoice metric is food/beverage invoice purchases, not true COGS.
