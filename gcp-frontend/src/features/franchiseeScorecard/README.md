# Franchisee Score Card

- Route: `/app/analytics/franchisee-score-card`
- Frontend: `src/features/franchiseeScorecard/`
- API: `GET /api/rusty/franchisee-scorecard`, `GET /api/rusty/franchisee-scorecard/stores`
- Backend: `rustyFranchiseeScorecard.service.ts`

## Main Sources

- `public.plum_daily_store_sales`
- `public.plum_daily_store_labor`
- `public.plum_daily_store_invoice_items`
- `serving.fact_store_day_channel`

## Supporting Tables

- `public.stores`
- `public.store_site_profile`
- `public.fiscal_periods`

## Notes

- Comp growth and net sales use `public.plum_daily_store_sales` to match sent Plum reports.
- Rows with `no_data = true` are ignored.
- Store `3825` PTD comp on `2026-06-17` should be around `39.3%`, not `1358.7%`.
