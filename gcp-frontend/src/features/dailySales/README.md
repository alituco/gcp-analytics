# Daily Sales

- Route: `/app/analytics/daily-sales`
- Frontend: `src/features/dailySales/`
- API: `/api/rusty/dashboard`, `/api/rusty/kpis`, `/api/rusty/daily-trend`, plus related Rusty dashboard endpoints
- Backend: `rusty.controller.ts`, `rusty.service.ts`

## Main Sources

- Rusty daily totals: the shared authoritative report/export resolver over
  `public.pos_daily_store_sales_canonical`,
  `public.rusty_daily_store_sales_overrides`, and the verified serving traffic
  fallback
- Dunn daily totals: `public.dunn_daily_store_sales`, whose materialized
  source selection prefers direct daily scrapes and retains audited
  overrides/fallbacks
- `serving.fact_store_day`
- `serving.fact_store_day_channel`
- `serving.fact_store_hour`
- `public.toast_hourly_store_metrics`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.fiscal_periods`

## Time Horizon Comparison

The Daily Sales PTD, QTD and YTD rows always sum all reported sales and traffic in the selected fiscal window. For MOOYAH, Rusty Taco and Dunn, the percentage compares summed sales for the same authorized stores on paired business dates 52 weeks apart. A day can contribute to sales and traffic even if it cannot contribute to the percentage. This can produce a different percentage from a daily email that compares whole-period totals.

The [store comparison calendar](../../../../gcp-backend/src/services/sales/comparableHorizons.ts) accepts a brand and store number, without leading zeroes. Use `comparableFrom` for the first **current-year** comparison date, normally 364 days after the first day of service. Use `closedDates` for individually confirmed closure dates in either year. Document the evidence beside each entry. The calendar currently sets MOOYAH #359 to April 6, 2026. Stores without a cutoff use all eligible pairs.

- A reported zero or verified closure counts as zero. A sales record takes precedence over a closure.
- A missing report on either side removes that pair from the percentage. For a single store whose comparison starts partway through a period, the table shows the start date (for example, “Since Apr 6”). Day counts stay internal.
- Days before the cutoff or outside prior-year access are excluded from the eligible count. The percentage is unavailable if there are no matching days or if matched prior sales total zero.
- This calculation is separate from the Comp Sales checkbox, weekly and hourly reports, and emailed reports. No sales records are created or modified.

## MOOYAH Comp Sales

The dollar amount includes all reported sales for the selected COMP stores. The year-over-year percentage compares the summed sales of stores with complete paired reports for the selected range, 52 weeks apart. “9/10 matched” means nine of the ten selected COMP stores qualified for that comparison. A reported zero counts as data. If no stores match or their prior sales total zero, the card leaves the percentage unavailable.

## Notes

- Rusty Key Metrics, Purchase Activity, Time Horizon Comparison, and Store
  Performance use the same authoritative daily sales/traffic resolver as the
  emailed reports and CSV export.
- Dunn Key Metrics, Purchase Activity, Time Horizon Comparison, Store
  Performance, and Sales Quartiles use `public.dunn_daily_store_sales`.
- Dunn Comp Sales uses only stores marked `comp=true`, matching the Comp Sales
  population in the emailed daily report.
- Dunn's unfiltered System metrics and Purchase Activity retain all authorized
  historical Dunn stores, matching the emailed report's System rows. Store
  Performance and Comp Sales use the configured daily-report checklist. An
  explicit store, franchisee, or tag filter narrows both populations to the
  selected stores.
- Rusty Total System Sales and Purchase Activity include every authorized store
  with valid authoritative data in the selected period, for both current year
  and LY. Closed or unchecked stores retain their earlier sales in System
  totals across daily, WTD, PTD, QTD, and YTD. Store Performance and Comp Sales
  retain the report checklist; comp rules are unchanged. Explicit store,
  franchisee, and tag filters narrow both years to the selected population.
  The same System rule applies to the emailed and downloaded sales/traffic
  reports. Store-day CSV exports already retain historical stores within the
  user's export selection.
- Rusty summary requests send `systemScope=authorized` for the unfiltered
  view and `systemScope=selected` for an explicit store/franchisee/tag filter.
  This distinguishes actual filters from the default checklist even when the
  store IDs are identical. The report setup page sends `authorized` for PDF
  downloads and manual email: unsaved checklist edits change detail/comp
  rows while preserving System history. The server always enforces the
  caller's store permissions.
- Access-limited franchisee users see Average Momos Rating in place of Total
  System Sales. Admin users see that replacement after selecting a franchisee
  or store. The rating is weighted by review count for the selected scope.
- Unfiltered Average Check is derived from the emailed report's current and LY
  System Sales/Traffic populations. A franchisee/store/tag-scoped view uses
  only the selected stores for both periods.
- Total Checks follows the emailed traffic report's Comp Summary: corporate
  plus comp-eligible checklist stores for both current and LY, including the
  report/export resolver's audited overrides and verified traffic fallback.
- In a franchisee/store/tag-scoped view, Total Checks and Comp Sales instead
  use exactly the selected or tag-filtered stores for both current and LY. The
  system-level comp rules apply only to the unfiltered system view; the scoped
  sales card is labeled Selected Sales to avoid implying a comp-only
  population.
- Purchase Activity queries the same live finalized rows as the report. It is
  intentionally not cached, so a new scrape or approved historical correction
  cannot leave the chart behind the emailed report.
- Comparisons with a zero LY denominator display `N/A`; they are not presented
  as a mathematically misleading `+100%` change.
- Channel and other dimensional breakdowns continue to use their serving-layer
  detail. Rusty hourly views additionally source-route Toast stores by effective
  POS period. Dunn uses the finalized daily table for daily totals and serving
  detail for channel/hour dimensions.
- Daypart Sales uses brand-owned code profiles from
  `gcp-backend/src/services/dayparts/daypartProfiles.ts`. Dunn reads
  `serving.fact_store_hour`; Rusty source-routes between serving and Toast
  hourly rows. Dunn uses Breakfast 5–11am, Lunch 11am–2pm, Afternoon 2–5pm,
  and Closing 5–7pm. Dunn activity before 5am or at/after 7pm is intentionally
  excluded from the daypart card; its mix percentages use only sales inside
  those four configured windows.
- Daypart boundaries are whole hours. Historical and last-year values are
  classified at read time with the selected brand's current code profile; no
  daypart backfill is required when a profile changes.
- Rusty hourly rows follow `public.pos_store_source_periods`: serving detail
  is used by default and direct Toast hourly rows replace it on Toast-routed
  store-days. This currently preserves Dulles dayparts across its August 11,
  2026 Toast cutover without double counting.
- The Daypart Sales header displays an information indicator whenever a
  selected store has positive daily sales but no usable hourly rows for one or
  more current-period sales days. The tooltip names each affected store and
  reports the first and latest missing date. It does not claim to validate that
  every intraday hour or the LY comparison period is complete.
- Money in `public.plum_daily_store_sales` is dollars.
- Money in `public.dunn_daily_store_sales` and the Rusty authoritative resolver
  is dollars at the repository boundary.
- Money in serving tables is cents.
