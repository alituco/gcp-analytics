# Architecture

This is the first-pass map of the app. The goal is to explain the mental model:
where data enters, how it is shaped, and how the web app reads it.

Use this file as the living source for Mermaid diagrams. If a prettier version is
needed, copy a Mermaid block into Mermaid Live, Lucidchart, Miro, or Eraser.

## Validation Status

Validated from live Neon and current backend code:

- The app-facing serving tables exist and are populated: `serving.fact_store_day`,
  `serving.fact_store_day_channel`, `serving.fact_store_hour`,
  `serving.fact_store_day_item_sales`, `serving.fact_store_day_item_cogs`, and
  `serving.store_comp_day`.
- The Plum app/reporting tables exist and are populated:
  `public.plum_daily_store_sales`, `public.plum_daily_store_labor`,
  `public.plum_daily_store_invoices`, `public.plum_daily_store_invoice_items`,
  `public.plum_ingestion_runs`, and `public.plum_ingestion_configs`.
- Athena has the bronze views used by the backend:
  `gcp_bronze.rusty_checks_combined_latest_normalized`,
  `gcp_bronze.rusty_checks_combined_latest_normalized_with_aloha`,
  `gcp_bronze.dunn_checks_combined_latest`, and `gcp_bronze.plum_items_latest`.
- The Rusty reconciled Silver layer exists and is populated:
  `gcp_silver.rusty_checks_materialized_v1`,
  `gcp_silver.rusty_items_materialized_v1`, and both validation aggregate
  generations.
- Rusty AWS resources, schedules, regions, table dependencies, and application
  consumers were audited on 2026-08-05. See
  [Rusty Taco Data Pipelines](data-pipelines/rusty-taco.md).

Needs AWS-side confirmation outside the audited Rusty scope:

- Dunn Lambda/API/schedule details should be confirmed separately when the Dunn
  documentation pass begins.
- A legacy backend script references `gcp_raw.dunn_brothers_checks_raw`; Athena
  did not show that table, so it is not treated as current architecture here.

## How To Preview

- GitHub renders Mermaid blocks in markdown.
- VS Code can preview them with a Mermaid markdown extension.
- Mermaid Live works well for quick edits: `https://mermaid.live/`

## Whole App

```mermaid
flowchart LR
  User["User"] --> Frontend["Next.js frontend"]
  Frontend --> ApiClient["Feature API clients"]
  ApiClient --> Backend["Express backend"]

  Backend --> Neon["Neon Postgres"]
  Backend --> Athena["AWS Athena"]
  Backend --> PlumHost["Plum host scraper service"]
  Backend --> Momos["Momos API"]
  Backend --> OpenAI["OpenAI API"]
  Backend --> Email["Email/report delivery"]

  AltametricsWebhooks["Altametrics webhooks"] --> LambdaApi["AWS Lambda and API endpoint"]
  LambdaApi -->|"writes raw webhook payloads"| S3Raw
  S3Raw["S3 raw data"] --> BronzeTransforms["Scheduled Lambda bronze transforms"]
  BronzeTransforms --> S3Bronze["Structured bronze tables"]
  S3Bronze --> Athena
  S3Bronze --> DailyServingSync["Daily serving sync"]
  DailyServingSync --> Neon

  PlumHost --> PlumPortal["Plum/Altametrics"]
  PlumHost --> Backend
```

## AWS And Serving Data Flow

This is the general analytics lake path. Raw payloads land in S3 first. Scheduled
Lambda jobs shape those payloads into bronze tables, then the daily sync updates
the serving layer used by the app.

```mermaid
flowchart TD
  RawFiles["Raw POS/check files"] --> S3Raw["S3 raw zone"]
  AltametricsWebhooks["Altametrics webhooks"] --> LambdaApi["AWS Lambda and API endpoint"]
  LambdaApi -->|"loads webhook data into bucket"| S3Raw
  S3Raw --> BronzeBuild["Scheduled Lambda bronze transforms"]
  BronzeBuild --> S3Bronze["S3 bronze zone"]
  S3Bronze --> BronzeTables["Athena bronze tables"]

  BronzeTables --> BackendAthena["Backend Athena queries"]
  BronzeTables --> SyncJobs["Daily serving sync"]
  SyncJobs --> ServingTables["Neon serving schema"]

  ServingTables --> FactDay["serving.fact_store_day"]
  ServingTables --> FactChannel["serving.fact_store_day_channel"]
  ServingTables --> FactHour["serving.fact_store_hour"]
  ServingTables --> FactItemSales["serving.fact_store_day_item_sales"]
  ServingTables --> FactItemCogs["serving.fact_store_day_item_cogs"]

  FactDay --> Dashboards["Dashboards and APIs"]
  FactChannel --> Dashboards
  FactHour --> Dashboards
  FactItemSales --> Cogs["COGS features"]
  FactItemCogs --> Cogs
```

## Rusty Athena Bronze

This diagram shows only the legacy compatibility path. The current reconciled
Silver pipeline, Olo pipeline, schedules, and deployed-state gaps are documented
in [Rusty Taco Data Pipelines](data-pipelines/rusty-taco.md), with table details
in the [Rusty Athena Catalog](athena/rusty-taco-table-catalog.md).

```mermaid
flowchart LR
  Historical["Historical scraped check JSON"] --> Combined["gcp_bronze.rusty_checks_combined_latest_normalized"]
  Webhook["Plum webhook checks"] --> Combined
  Aloha["Aloha source"] --> CombinedAloha["gcp_bronze.rusty_checks_combined_latest_normalized_with_aloha"]
  Combined --> CombinedAloha

  CombinedAloha --> AthenaQueries["Backend Athena SQL builders"]
  AthenaQueries --> DailyFlash["Daily flash report"]
  AthenaQueries --> CogsSync["COGS item sales sync"]
  AthenaQueries --> ServingSync["Serving/backfill paths"]
```

Key repo files:

- `docs/athena/bronze/rusty.md`
- `gcp-backend/src/services/athena/athena.service.ts`
- `gcp-backend/src/services/athena/queries/rusty.sql.ts`
- `gcp-backend/src/services/reports/dailyFlash.service.ts`
- `gcp-backend/src/scripts/sync_cogs_item_sales.ts`

## Plum Scraper And Neon Flow

```mermaid
flowchart TD
  Schedule["Scheduler or manual trigger"] --> BackendIngestion["Backend Plum ingestion service"]
  BackendIngestion --> RunRow["public.plum_ingestion_runs"]
  BackendIngestion --> PlumHost["Plum host service"]
  PlumHost --> Login["Login to Plum/Altametrics"]
  Login --> ScrapeSales["Scrape daily sales"]
  Login --> ScrapeLabor["Scrape daily labor"]
  Login --> ScrapeInvoices["Scrape invoices/items"]
  ToastIngestion["Toast ingestion"] --> ToastDaily["public.toast_daily_store_metrics"]
  ToastIngestion --> ToastHourly["public.toast_hourly_store_metrics"]

  ScrapeSales --> SalesTable["public.plum_daily_store_sales"]
  ScrapeLabor --> LaborTable["public.plum_daily_store_labor"]
  ScrapeInvoices --> InvoiceTable["public.plum_daily_store_invoices"]
  ScrapeInvoices --> InvoiceItems["public.plum_daily_store_invoice_items"]

  BackendIngestion --> StoreObservations["public.metric_ingestion_store_observations"]
  MetricSources["public.store_metric_source_periods"] --> Reliability["Shared metric reliability service"]
  MetricPolicies["public.metric_quality_policies"] --> Reliability
  StoreObservations --> Reliability
  SalesTable --> Reliability
  LaborTable --> Reliability
  InvoiceTable --> Reliability

  SalesTable --> CanonicalDaily["public.pos_daily_store_sales_canonical"]
  ToastDaily --> CanonicalDaily
  CanonicalDaily --> AuthoritativeDaily["Rusty authoritative daily resolver"]
  Overrides["public.rusty_daily_store_sales_overrides"] --> AuthoritativeDaily
  ServingTraffic["serving.fact_store_day traffic fallback"] --> AuthoritativeDaily
  AuthoritativeDaily --> SentReports["Sent Plum daily reports"]
  AuthoritativeDaily --> DailySalesCore["Daily Sales core metrics"]
  ServingHourly["serving.fact_store_hour"] --> HourlyViews["Hourly and daypart detail"]
  ToastHourly --> HourlyViews["Hourly and daypart detail"]
  SourcePeriods["public.pos_store_source_periods"] --> HourlyViews
  SalesTable --> Scorecard["Franchisee Score Card comp growth"]
  Reliability --> Validation["Data Validation coverage"]
  Reliability --> LaborReport["Rusty Plum Labor report"]
  Reliability --> Scorecard
  InvoiceItems --> Purchases["Food and beverage invoice purchases"]
  Purchases --> Scorecard
```

Labor and invoice-purchase consumers do not infer availability from fact rows.
The effective-dated source table says whether the metric is expected, the
observation table says whether extraction succeeded, and the reliability
service decides whether the value may be displayed, benchmarked, or ranked.
Invoice business completeness additionally requires an active invoice header in
every rolling 14-calendar-day window; extraction success alone is insufficient.
See [the metric reliability ADR](adr/metric-reliability-and-missing-data.md).

Key repo files:

- `plum_scraping/scripts/rusty_plum_host_service.py`
- `gcp-backend/src/services/rusty/plumIngestionScheduler.service.ts`
- `gcp-backend/src/services/rusty/plumIngestionExecutor.service.ts`
- `gcp-backend/src/repositories/plumIngestion.repo.ts`
- `gcp-backend/src/services/reports/rustyPlumDailyFlashHybrid.service.ts`

## Web Request Flow

```mermaid
sequenceDiagram
  participant User
  participant Page as Next.js page
  participant Feature as Frontend feature
  participant Api as Frontend API client
  participant Route as Express route
  participant Controller
  participant Service
  participant DB as Neon or Athena

  User->>Page: Open analytics route
  Page->>Feature: Render dashboard
  Feature->>Api: Fetch data
  Api->>Route: /api/... request
  Route->>Controller: Validate auth and params
  Controller->>Service: Request dashboard data
  Service->>DB: Query source tables
  DB-->>Service: Rows
  Service-->>Controller: Shaped response
  Controller-->>Api: JSON or file
  Api-->>Feature: Typed data
  Feature-->>User: Dashboard UI
```

## Main Feature Sources

| Feature               | Main source                                                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daily Sales           | Rusty report/export authoritative daily resolver and Dunn `public.dunn_daily_store_sales` for daily totals; serving/channel/hourly facts plus source-routed Toast hourly data for detailed breakdowns |
| Weekly Sales          | `serving.fact_store_day`, `serving.fact_store_day_channel`                                                                                                                                            |
| Hourly Sales          | Dunn uses `serving.fact_store_hour`; Rusty source-routes between that table and `public.toast_hourly_store_metrics` by effective POS period                                                           |
| Annual Sales          | `serving.fact_store_day`                                                                                                                                                                              |
| Franchisee Score Card | Plum sales/labor/invoice facts qualified by `public.store_metric_source_periods`, `public.metric_quality_policies`, and the shared reliability service                                                |
| Rusty Daily Reports   | Active audited overrides over `public.pos_daily_store_sales_canonical`; remaining verified sales-bearing Plum traffic gaps fall back to `serving.fact_store_day.check_count`                          |
| Plum Labor            | Shared Rusty/Dunn labor service over `public.plum_daily_store_labor`, qualified by reliability; Dunn percentages use `public.dunn_daily_store_sales`                                                  |
| COGS Model            | `serving.fact_store_day_item_sales`, `serving.fact_store_day_item_cogs`, `public.cogs_*`                                                                                                              |
| Catering              | `public.catering_customers`, `public.catering_ezcater_orders_clean_v`, `public.catering_olo_orders`                                                                                                   |
| Store Profiles        | `public.stores`, `public.store_site_profile`                                                                                                                                                          |
| AI Copilot            | allowlisted Plum, invoice, COGS, store, and fiscal tables                                                                                                                                             |

See `docs/DATA_SOURCES.md` and `docs/features/README.md` for more detail.
