# AI Copilot

- Route: `/app/analytics/ai-copilot`
- Frontend: `src/features/aiCopilot/`
- API: `/api/rusty/copilot/*`
- Backend: `rustyCopilot.controller.ts`, `rustyCopilot.service.ts`, `aiCopilot.repo.ts`

## Main Source

- Queryable analytics tables are allowlisted in `rustyCopilot.service.ts`.
- Canonical sales source: `public.plum_daily_store_sales`
- Canonical labor source: `public.plum_daily_store_labor`
- Invoice source: `public.plum_daily_store_invoices`, `public.plum_daily_store_invoice_items`
- COGS source: `serving.fact_store_day_item_cogs`

## Saved Chat Tables

- `public.ai_copilot_session`
- `public.ai_copilot_turn`
- `public.ai_copilot_sql_log`

## Notes

- Store scope is restricted by user access and the Rusty Plum checklist.
- The AI provider generates SQL, but SQL execution is limited to the allowlisted tables.
