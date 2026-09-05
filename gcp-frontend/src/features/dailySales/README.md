# Daily Sales

- Route: `/app/analytics/daily-sales`
- Frontend: `src/features/dailySales/`
- API: `/api/rusty/dashboard`, `/api/rusty/kpis`, `/api/rusty/daily-trend`, plus related Rusty dashboard endpoints
- Backend: `rusty.controller.ts`, `rusty.service.ts`

## Main Sources

- `public.plum_daily_store_sales`
- `serving.fact_store_day`
- `serving.fact_store_day_channel`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.fiscal_periods`

## Notes

- Rusty Key Metrics, Purchase Activity, Time Horizon Comparison, and the
  leaderboard use the scraper-populated `public.plum_daily_store_sales` table.
- Rusty Total System Sales follows the emailed report: current sales use the
  active report checklist, while LY variance includes every authorized store
  with valid Plum data in the corresponding historical period. Comp Sales
  remains scoped to comp-eligible checklist stores.
- Access-limited franchisee users see Average Momos Rating in place of Total
  System Sales. Admin users see that replacement after selecting a franchisee
  or store. The rating is weighted by review count for the selected scope.
- Average Check uses only the selected franchisee/store's Plum net sales and
  transaction counts for both current and LY periods.
- Total Checks follows the emailed traffic report's Comp Summary: corporate
  plus comp-eligible checklist stores for both current and LY, including the
  report's serving-layer fallback when Plum reports zero transactions.
- In a franchisee/store/tag-scoped view, Total Checks and Comp Sales instead
  use exactly the selected or tag-filtered stores for both current and LY. The
  system-level comp rules apply only to the unfiltered system view; the scoped
  sales card is labeled Selected Sales to avoid implying a comp-only
  population.
- Other Rusty breakdowns that need check-, hour-, or channel-level detail use
  the serving-layer tables. Dunn dashboard data continues to use its serving
  layer.
- Daypart Sales uses brand-owned code profiles from
  `gcp-backend/src/services/dayparts/daypartProfiles.ts` and hourly data from
  `serving.fact_store_hour`. Dunn uses Breakfast 5–11am, Lunch 11am–2pm,
  Afternoon 2–5pm, and Closing 5–7pm. Dunn activity before 5am or at/after 7pm
  is intentionally excluded from the daypart card; its mix percentages use
  only sales inside those four configured windows.
- Daypart boundaries are whole hours. Historical and last-year values are
  classified at read time with the selected brand's current code profile; no
  daypart backfill is required when a profile changes.
- Money in `public.plum_daily_store_sales` is dollars.
- Money in serving tables is cents.
