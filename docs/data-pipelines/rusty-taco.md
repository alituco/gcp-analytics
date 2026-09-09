# Rusty Taco Data Pipelines

This is the system-level source of truth for Rusty Taco data movement. It
documents the deployed AWS resources, Athena/Glue layers, Neon destinations,
and application consumers. Table-by-table details are in the
[Rusty Taco Athena catalog](../athena/rusty-taco-table-catalog.md).

## Scope and validation

This document was checked on **2026-08-05** against:

- AWS account `377790490017`
- S3, Glue, Athena, Lambda, EventBridge Scheduler, and Lambda resource policies
- live Neon configuration and table freshness
- the current `dev` application and infrastructure source

The analytics lake is in `us-west-1`. Several public webhook Lambdas are in
`us-east-1` and write across regions to the `us-west-1` bucket. No resources
were changed while producing this inventory.

The Rusty system is not one linear pipeline. It has four independent data
paths:

1. POS packet landing and Athena Raw/Bronze processing
2. reconciled Athena Silver checks/items and validation facts
3. a legacy Bronze-to-Neon serving sync used by many dashboards
4. a separate Plum/Altametrics scrape directly into Neon

Olo is a fifth, separate path. It does not currently join to Plum. ezCater is
a sixth path: signed webhook metadata and GraphQL order snapshots land in S3,
with a sanitized event-grain Bronze table. Its recurring Bronze ingestion is
not deployed yet.

## System map

```mermaid
flowchart TD
  PlumPOS["Plum POS / AnyConnector"] --> PosApi["API Gateway + Rusty webhook\nus-east-1"]
  PosApi --> PosRaw["S3 Raw\nraw/landing/rusty_taco/"]
  PosRaw --> RawTable["gcp_raw.rusty_taco_landing_raw"]
  RawTable --> PacketJob["raw_to_bronze_packets"]
  PacketJob --> Packets["gcp_bronze.plum_packets"]
  Packets --> ExplodeJob["packets_to_bronze_checks_and_items"]
  ExplodeJob --> BronzeChecks["plum_checks_canonical / plum_checks_latest"]
  ExplodeJob --> BronzeItems["plum_items_canonical / plum_items_latest"]

  Historical["Historical Plum and Aloha sources"] --> Selection["Rusty source-selection and repair views"]
  BronzeChecks --> Selection
  BronzeItems --> Selection
  Selection --> CleanViews["gcp_silver.rusty_*_clean_v6"]
  CleanViews --> SilverJob["gcp-rusty-silver-materializer"]
  SilverJob --> SilverFacts["Materialized checks, items, store-day validation"]
  SilverFacts --> ValidationApi["Rusty data-validation API"]

  BronzeChecks --> LegacyViews["rusty_checks_combined_* compatibility views"]
  Historical --> LegacyViews
  LegacyViews --> ServingJob["rusty_serving_sync_neondb"]
  ServingJob --> Serving["Neon serving.fact_store_day / channel / hour"]
  Serving --> Dashboards["Rusty sales dashboards and APIs"]
  LegacyViews --> AthenaReports["Athena-backed Daily Flash reports"]

  PlumPortal["Plum / Altametrics web portal"] --> HostScraper["Plum host scraper"]
  HostScraper --> BackendScheduler["Express ingestion scheduler"]
  BackendScheduler --> PlumNeon["Neon plum_daily_store_* tables"]
  PlumNeon --> PlumReports["Plum reports, labor, scorecard, validation reference"]

  Olo["Olo webhooks"] --> OloApi["API Gateway + Olo webhooks\nus-east-1"]
  OloApi --> OloRaw["S3 Raw Olo prefixes"]
  OloRaw --> OloBronzeJob["rusty_taco_olo_raw_to_bronze"]
  OloBronzeJob --> OloBronze["16 gcp_bronze.olo_* tables"]
  OloBronze --> OloSilver["16 source-faithful gcp_silver.olo_*_v1 tables"]

  EzCater["ezCater webhook + GraphQL"] --> EzCaterApi["rusty_taco-ezcater-webhook\nus-east-1"]
  EzCaterApi --> EzCaterRaw["S3 Raw webhook events + order_details"]
  EzCaterRaw --> EzCaterRawViews["gcp_raw ezCater tables + sanitized view"]
  EzCaterRawViews --> EzCaterBronze["gcp_bronze.ezcater_order_snapshots_v1"]
```

## Region and service ownership

| Resource area                                             | Region                  | Notes                                                                       |
| --------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `gcp-lake-dev` S3 bucket                                  | `us-west-1`             | Raw, Bronze, Silver, secure data, and Athena-managed data                   |
| Glue databases and Athena workgroup                       | `us-west-1`             | `gcp_raw`, `gcp_bronze`, `gcp_silver`; `ETL_Workgroup` uses managed results |
| POS/Olo/eZcater webhook Lambdas                           | `us-east-1`             | Invoked by API Gateway; write to the west-region bucket                     |
| POS Raw-to-Bronze, explosion, Silver, and serving Lambdas | `us-west-1`             | Athena transformations and the Neon serving sync                            |
| Olo Raw-to-Bronze Lambda                                  | `us-east-1`             | Runs Athena in `us-west-1` using `ATHENA_REGION=us-west-1`                  |
| Express backend and Plum host service                     | application environment | Own the direct-to-Neon scrape and report workflows                          |

## Pipeline 1: POS webhook to shared Bronze

### Landing

API Gateway invokes `rusty-taco-anyconnector-webhook` in `us-east-1`. The
Lambda verifies the AnyConnector HMAC, rejects stale timestamps, preserves a
gzip body when supplied, and uses the message ID as the idempotency key. It
writes objects to:

```text
s3://gcp-lake-dev/raw/landing/rusty_taco/<UTC-date>/<message-id>.json[.gz]
```

Glue exposes the object body as `raw_line` and the folder date as the `dt`
partition in `gcp_raw.rusty_taco_landing_raw`. The view
`gcp_raw.plum_landing_all` unions this table with Dunn and adds the
`restaurant` discriminator. The downstream packet jobs are shared by both
brands; every Rusty query must retain the `restaurant = 'rusty_taco'` filter.

### Packet normalization

`raw_to_bronze_packets` inserts the target `dt` from
`gcp_raw.plum_landing_all` into `gcp_bronze.plum_packets`. It extracts packet
metadata, stores the original JSON, counts checks/punches/timeslips, and
deduplicates on `(source_key, dt, restaurant)`.

The normal function uses a deterministic Athena client token for a date. The
retry function, `raw_to_bronze_packets_v2`, accepts `force=true` and adds a run
ID to the token so Athena actually re-executes after late files arrive. The SQL
is otherwise the same.

### Check and item explosion

`packets_to_bronze_checks_and_items` reads `POSTRANS` packets and writes:

- `gcp_bronze.plum_checks_canonical`: one typed check row
- `gcp_bronze.plum_items_canonical`: one row per item nested in a check

Both are Iceberg tables. Source-file deduplication makes inserts rerun-safe.
`plum_checks_latest` then chooses one winning check for a restaurant, store,
business date, check number, and order number. `plum_items_latest` retains only
items from that winning check's exact source file.

The `_v2` retry Lambda uses the same transformations but forces a fresh Athena
execution. It does not represent a new table schema.

## Pipeline 2: multi-source reconciliation and Silver

This path unifies four historical/current source families behind one check and
item contract:

| Source dataset                      | Priority | Intended use                                                      |
| ----------------------------------- | -------: | ----------------------------------------------------------------- |
| `plum_current_packets`              |      400 | Current packet data from `plum_*_latest`, from 2025-09-23 forward |
| `plum_historical_backfill` complete |      300 | Historical Plum API backfill with complete state                  |
| `plum_legacy_plus_aloha`            |      250 | Complementary pre-cutover legacy sources                          |
| `plum_legacy_detailed_export`       |      200 | Legacy detailed Plum export fallback                              |
| `aloha_export`                      |      175 | Aloha fallback                                                    |
| incomplete historical Plum state    |      100 | Retained but marked for review when it is the only candidate      |

`gcp_bronze.rusty_store_day_source_selection_v3` ranks those candidates once
per store/business-date. The selected source feeds
`rusty_checks_canonical_v3`; items must join a selected canonical check before
entering `rusty_items_canonical_v3`.

The first Silver views apply core quality rules:

- require a store in the static `rusty_store_registry_v1` snapshot
- remove open checks from the accepted dataset
- require items to belong to an accepted check
- quarantine unknown stores, open checks, and a known March 2025 late-item
  clone pattern

The `v2` through `v6` views layer targeted historical repairs without
rewriting the earlier views. `v6` is the active logical source. It applies the
latest v3 Plum validation repair over v5 for store-days whose decision is
`replace`.

### Physical Silver facts

`gcp-rusty-silver-materializer` reads `rusty_checks_clean_v6` and
`rusty_items_clean_v6`, omits the large `raw_json` column, retains S3 and record
lineage, and writes month-partitioned Iceberg tables:

- `rusty_checks_materialized_v1`
- `rusty_items_materialized_v1`
- one configured `rusty_validation_store_day_v*` aggregate

The daily incremental run merges a rolling 35-day window. Checks and items run
in parallel, followed by the store-day aggregate. Stable merge keys are:

- checks: `(brand_key, store_id, business_date, check_key)`
- items: `(brand_key, store_id, business_date, item_key)`
- aggregate: `(brand_key, store_id, business_date)`

See the [materializer operations guide](../../infra/rusty-silver-materialization/README.md)
for bootstrap, backfill, IAM, and validation behavior.

## Pipeline 3: legacy Bronze to Neon serving

This remains an active and separate compatibility path. The
`rusty_serving_sync_neondb` Lambda reads
`gcp_bronze.rusty_checks_combined_latest_with_revcenter`, aggregates checks by
store/day, channel, and hour, resolves numeric POS store IDs against
`public.stores.store_key`, and upserts:

- `serving.fact_store_day`
- `serving.fact_store_day_channel`
- `serving.fact_store_hour`
- `serving.store_comp_day`

It reads **legacy Bronze views, not the materialized Silver facts**. Therefore
changing Silver source-selection or repair logic does not automatically change
the sales dashboards backed by the serving schema.

The compatibility chain uses the first current Plum business date as a dynamic
cutover: legacy detailed rows before the cutover, current packet rows on or
after it, and Aloha rows only when their simplified check key is absent from
the base. Backend Athena Daily Flash queries also use this compatibility
dataset directly.

## Pipeline 4: Plum/Altametrics scraper directly to Neon

This pipeline does not use S3, Glue, or Athena. The Express process owns an
in-memory timer based on `public.plum_ingestion_configs`. It calls the Plum host
scraper, then upserts:

- `public.plum_daily_store_sales`
- `public.plum_daily_store_labor`
- `public.plum_daily_store_invoices`
- `public.plum_daily_store_invoice_items`

It also records runs, raw Altametrics responses, and closed-store sales
anomalies. Scheduled sales/labor targets the previous Los Angeles business
date. Invoice ingestion begins after sales/labor, with a default five-minute
delay, and re-reads the trailing 14 calendar days so late entries and source
corrections are represented. Successful authoritative responses soft-deactivate
invoice headers/items no longer returned in the requested range; failures and
malformed responses never deactivate stored facts. Manual invoice refreshes use
the same 14-day range. Manual and dry-run entry points use the same run/audit
tables.

Per-store extraction outcomes are normalized in
`public.metric_ingestion_store_observations`. These outcomes explain source
health but do not by themselves satisfy invoice completeness. Scorecard and
validation consumers require at least one active, non-`no_data` invoice header
in every rolling 14-calendar-day window. The complete policy is in
[the metric reliability ADR](../adr/metric-reliability-and-missing-data.md).

As of the audit, the live config is enabled in `America/Los_Angeles`, with
primary ingestion at 02:00 and refresh ingestion at 03:00. Dry-run times are
database-configured and may be changed through the admin UI.

This is the canonical source for the sent Rusty Plum reports and for the Neon
side of the historical-vs-Plum validation. It is intentionally independent of
the POS packet lake pipeline.

## Pipeline 5: Olo

### Landing and Bronze

Two API Gateway/Lambda paths exist:

- `rusty_taco-olo-webhook` writes standard Olo to
  `raw/landing/olo/rusty_taco/`
- `rusty_taco_catering-olo-webhook` writes catering Olo to
  `raw/landing/olo/rusty_taco_catering/`

The cataloged Raw table `gcp_raw.olo_rusty_taco_orders_raw` points only at the
standard prefix. Consequently, the deployed
`rusty_taco_olo_raw_to_bronze` transformation currently processes the standard
prefix only. It explodes each payload into 16 separate Bronze Iceberg tables,
including orders, items, modifiers, payments, coupons, fees, donations,
customer/security entities, the store/vendor map, and raw payload lineage.

The function has a three-day default lookback, deletes touched order IDs before
reinserting their current rows, and rebuilds the store/vendor map from
2026-04-01 forward. Its EventBridge Scheduler is enabled in `us-east-1`; the
current IAM identity can list it but cannot read its exact cron expression.

### Source-faithful Silver

Sixteen `gcp_silver.olo_*_v1` Iceberg tables preserve every Bronze column and
add only `silvered_at`. Customer, address, login-provider, and raw-payload data
stay under `silver_secure/`; other entities stay under `silver/`.

The Silver design intentionally performs no Olo/Plum reconciliation,
classification, or Neon write. Incremental refreshes are designed to replace
all rows for touched order IDs and validate exact source/target row and lineage
hash parity.

As of 2026-08-05, the Silver tables exist and are populated, but neither a
`gcp-olo-silver-materializer` Lambda nor its daily EventBridge schedule exists
in `us-west-1` or `us-east-1`. The tables were last populated manually and will
not remain current without deployment of that job.

The `/app/analytics/olo` page is not a consumer of these Athena Silver tables;
its frontend expects backend routes that do not currently exist.

## Pipeline 6: ezCater order enrichment

The `rusty_taco-ezcater-webhook` Lambda preserves each signed webhook under
`raw/landing/ezcater/rusty_taco/` and synchronously retrieves the associated
order from ezCater GraphQL. Event-level snapshots are written beneath the
`order_details/received_date=YYYY-MM-DD/` child prefix.

Separate partition-projected Raw tables catalog the original webhook objects
and only the enriched `order_details/` child prefix. A safe event view joins the
enriched envelope back to its exact original S3 key so historical timestamps do
not rely on the backfill placeholder. The sanitized order-detail view then
removes customer/contact/address fields and free-text instructions before
`gcp_bronze.ezcater_order_snapshots_v1` stores one typed Iceberg row per webhook
notification. Exact money fields use integer subunits, and nested
item/customization/fee/tableware data is retained without unsafe free text. See
[`infra/ezcater-bronze/README.md`](../../infra/ezcater-bronze/README.md) for the
grain, privacy boundary, bootstrap, validation, and future incremental plan.

No recurring Raw-to-Bronze schedule exists yet. The initial CTAS and insert-only
catch-up merge are manual until the incremental Lambda is approved.

## Schedules and ordering

| Step                           | Deployed schedule                | Target date/window          | Important behavior                        |
| ------------------------------ | -------------------------------- | --------------------------- | ----------------------------------------- |
| POS Raw → packets primary      | 05:15 `America/Phoenix`          | current LA `dt`             | Deterministic query token                 |
| Packets → checks/items primary | 05:40 `America/Phoenix`          | current LA `dt`             | Checks then items                         |
| Rusty Silver materializer      | 06:00 `America/Los_Angeles`      | rolling 35 days             | Facts in parallel, aggregate after        |
| POS Raw → packets retry        | 08:45 `America/Phoenix`          | current LA `dt`             | `force=true`                              |
| Packets → checks/items retry   | 08:55 `America/Phoenix`          | current LA `dt`             | `force=true`                              |
| Rusty serving sync             | 10:00 `America/Phoenix`          | rolling 7 days              | Reads legacy Bronze and upserts Neon      |
| Plum scraper primary           | 02:00 `America/Los_Angeles`      | yesterday                   | Live Neon configuration                   |
| Plum scraper refresh           | 03:00 `America/Los_Angeles`      | yesterday                   | Live Neon configuration                   |
| Olo Raw → Bronze               | enabled; exact cron not readable | rolling 3 landing days      | Cross-region Lambda; standard prefix only |
| Olo Bronze → Silver            | **not deployed**                 | designed for rolling 7 days | Existing tables require manual refresh    |

Phoenix does not observe daylight saving time. The Phoenix schedules currently
match Los Angeles during daylight time, but run one hour earlier relative to
Los Angeles during standard time.

The 06:00 Silver run occurs before the 08:45/08:55 late-data retries. Those
retries do not trigger a second Silver run. Late Bronze changes are picked up by
the next day's 35-day Silver merge unless the materializer is invoked manually.

## Application consumers

| Consumer                            | Actual source                                                                                                                    |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Admin Rusty data validation         | `gcp_silver.rusty_validation_store_day_v1` plus comparable POS rows from Neon                                                    |
| Athena Daily Flash PDF/data builder | `gcp_bronze.rusty_checks_combined_latest_normalized_with_aloha`                                                                  |
| Daily/weekly/annual sales APIs      | primarily Neon `serving.fact_store_day`, channel, and hour tables                                                                |
| Rusty daily sales/traffic reports   | Neon `public.pos_daily_store_sales_canonical`; sales-bearing Plum traffic gaps fall back to `serving.fact_store_day.check_count` |
| Rusty Plum labor report             | Neon `public.plum_daily_store_labor`                                                                                             |
| Franchisee scorecard                | Neon Plum sales/labor/invoice tables plus serving channel data                                                                   |
| COGS item sales sync                | shared `gcp_bronze.plum_items_latest`, filtered by restaurant, then Neon serving/COGS tables                                     |
| Olo dashboard                       | frontend stub; not connected to Athena Olo Silver                                                                                |

For Admin validation, comparable POS rows are Plum/Altametrics rows from Neon
`public.plum_daily_store_sales`. Other POS sources are disclosed separately but
excluded from accuracy calculations.

## Freshness snapshot

These values are an audit snapshot, not an SLA:

| Dataset                       |       Rows | First date | Last date  | Last materialization/ingestion |
| ----------------------------- | ---------: | ---------- | ---------- | ------------------------------ |
| Silver checks v1              |  3,587,845 | 2024-01-19 | 2026-08-04 | 2026-08-05 13:00 UTC           |
| Silver items v1               | 22,179,937 | 2024-01-19 | 2026-08-04 | 2026-08-05 13:00 UTC           |
| Validation store-day v1       |     24,415 | 2024-01-19 | 2026-08-04 | 2026-08-05 13:02 UTC           |
| Validation store-day v2       |     24,391 | 2024-01-19 | 2026-08-03 | 2026-08-04 21:47 UTC           |
| Olo Bronze orders             |     54,491 | 2026-04-21 | 2026-08-05 | 2026-08-05 20:13 UTC           |
| Olo Silver orders v1          |     53,942 | 2026-04-21 | 2026-08-04 | 2026-08-05 18:59 UTC           |
| Olo Bronze items              |    164,611 | 2026-04-21 | 2026-08-05 | 2026-08-05 20:14 UTC           |
| Olo Silver items v1           |    163,082 | 2026-04-21 | 2026-08-04 | 2026-08-05 18:59 UTC           |
| Neon `serving.fact_store_day` |     23,781 | 2024-01-19 | 2026-08-04 | daily serving sync             |
| Neon `plum_daily_store_sales` |     17,461 | 2025-01-01 | 2026-08-05 | live scraper runs              |

## Known operational gaps

1. **Validation aggregate drift:** repository materializer infrastructure
   targets `rusty_validation_store_day_v2`, but the active backend and deployed
   daily Lambda use v1. V1 is the current application contract; v2 is not the
   active, current validation source.
2. **Olo Silver is not scheduled:** the tables exist but the designed Lambda
   and EventBridge schedule are absent.
3. **Catering Olo is not cataloged by the active Raw table:** it lands in a
   sibling S3 prefix outside `olo_rusty_taco_orders_raw`.
4. **Serving bypasses Silver:** dashboards using `serving.*` do not receive the
   v6 Silver repair/quality contract automatically.
5. **Static store registry:** `rusty_store_registry_v1` is an inline snapshot
   dated 2026-07-28, not a live join to Neon.
6. **Timezone mismatch:** four POS schedules use Phoenix time while business
   logic uses Los Angeles time.

These are documentation findings only; this branch does not modify deployed
resources or data.

## Operational verification

Use read-only checks before assuming a pipeline is current:

```bash
aws scheduler get-schedule \
  --region us-west-1 \
  --name gcp-rusty-silver-materializer-daily

aws lambda get-function-configuration \
  --region us-west-1 \
  --function-name gcp-rusty-silver-materializer

aws glue get-table \
  --region us-west-1 \
  --database-name gcp_silver \
  --name rusty_checks_materialized_v1
```

For Athena freshness, query `max(business_date)` and
`max(materialized_at)` on the materialized facts and aggregate. For the direct
Plum pipeline, inspect `public.plum_ingestion_runs` and the maximum business
date in `public.plum_daily_store_sales`.
