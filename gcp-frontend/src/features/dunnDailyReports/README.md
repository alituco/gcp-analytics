# Dunn Daily Reports

Daily Reports is available under **Admin tools** to platform admins only. This restriction includes direct links, previews and PDF downloads. Scheduled delivery runs independently.

- Route: `/app/analytics/dunn-daily-reports`
- Frontend: `src/features/dunnDailyReports/`
- APIs: `/api/dunn/plum/report-settings`,
  `/api/dunn/plum/report-readiness`, `/api/dunn/plum/manual-send`, and the
  `/api/dunn/plum/*-pdf` download endpoints
- Backend: `dunnDailyReport.controller.ts`,
  `dunnDailyReportDelivery.service.ts`, `dunnDailyFlash.service.ts`,
  `dailyFlash.template.ts`, and `dunnWtdSummary.template.ts`

## Main Sources

- `public.dunn_daily_store_sales`
- `public.stores`
- `public.dunn_daily_report_store_groups`

## Delivery Tables

- `public.report_delivery_configs`
- `public.report_delivery_selected_stores`
- `public.report_delivery_recipients`
- `public.report_delivery_runs`
- `public.fiscal_periods`

## Reports

Each scheduled or manual email includes four PDFs for the selected business
date:

- Daily Sales
- Daily Traffic
- Daily Comparison
- WTD Summary

The Daily Comparison and WTD Summary use the same three-panel renderer for
Revenue, Traffic, and Check Average. Their result cells are centered, and
aggregate rows such as Corporate, Comp Total, and Total Sales are bold. Daily
Sales and Daily Traffic use the separate reference-workbook layout.

## Readiness and Verification

- A send fails closed when any selected store/day is missing or a selected
  store has no report group and display order.
- Manual downloads and emailed attachments use the same renderers.
- Run `npm exec -- tsx --test src/services/reports/dunnWtdSummary.test.ts` from
  `gcp-backend` after changing comparison or WTD rendering.
- Visually verify that the Corporate aggregate values are bold and all
  comparison/WTD result values are centered in their cells.
