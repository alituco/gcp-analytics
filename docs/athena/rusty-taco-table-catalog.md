# Rusty Taco Athena Table Catalog

This catalog explains the Rusty-related tables and views in the live Glue
catalog. It is organized by role rather than alphabetically so dependencies are
visible. The end-to-end flow, schedules, and non-Athena pipelines are documented
in [Rusty Taco Data Pipelines](../data-pipelines/rusty-taco.md).

Validated against Glue in `us-west-1` on **2026-08-05**. The ezCater additions
were separately validated on **2026-09-09**.

## Conventions

- Raw preserves incoming or historical source structures.
- Bronze contains typed physical facts plus views that normalize and select
  sources.
- Silver applies the Rusty quality contract and materializes stable facts.
- `store_id` is normally a four-digit, zero-padded string in the standardized
  Rusty views. `registry_store_pk` is the Neon `public.stores.id` snapshot value.
- POS monetary fields ending in `_cents` are integer cents.
- Olo monetary fields retain the Bronze source types and are not reconciled to
  POS sales.
- `source_s3_uri` and `source_record_key` are the preferred lineage fields.

## Active POS chain

| Layer  | Object                                           | Kind                       | Direct input                              | Primary use                                     |
| ------ | ------------------------------------------------ | -------------------------- | ----------------------------------------- | ----------------------------------------------- |
| Raw    | `gcp_raw.rusty_taco_landing_raw`                 | external JSON-lines table  | `raw/landing/rusty_taco/`                 | Live Rusty POS packets                          |
| Raw    | `gcp_raw.plum_landing_all`                       | view                       | Rusty and Dunn landing tables             | Shared brand-aware packet input                 |
| Bronze | `gcp_bronze.plum_packets`                        | partitioned external table | `plum_landing_all`                        | Packet metadata and original JSON               |
| Bronze | `gcp_bronze.plum_checks_canonical`               | Iceberg                    | `plum_packets`                            | Typed check explosion                           |
| Bronze | `gcp_bronze.plum_items_canonical`                | Iceberg                    | `plum_packets`                            | Typed item explosion                            |
| Bronze | `gcp_bronze.plum_checks_latest`                  | view                       | `plum_checks_canonical`                   | Latest check by natural key                     |
| Bronze | `gcp_bronze.plum_items_latest`                   | view                       | items plus winning latest check           | Items from the winning check payload            |
| Bronze | `gcp_bronze.rusty_checks_plum_current_source_v2` | view                       | `plum_checks_latest`                      | Standard Rusty check contract                   |
| Bronze | `gcp_bronze.rusty_items_plum_current_source_v2`  | view                       | `plum_items_latest`                       | Standard Rusty item contract                    |
| Bronze | `gcp_bronze.rusty_store_day_source_selection_v3` | view                       | all current/historical source metrics     | One source choice per store/day                 |
| Bronze | `gcp_bronze.rusty_checks_canonical_v3`           | view                       | selected check source                     | Canonical reconciled checks                     |
| Bronze | `gcp_bronze.rusty_items_canonical_v3`            | view                       | selected items joined to canonical checks | Canonical reconciled items                      |
| Silver | `gcp_silver.rusty_checks_clean_v6`               | view                       | canonical checks plus repairs             | Active logical check fact                       |
| Silver | `gcp_silver.rusty_items_clean_v6`                | view                       | canonical items plus repairs              | Active logical item fact                        |
| Silver | `gcp_silver.rusty_checks_materialized_v1`        | Iceberg                    | checks clean v6                           | Physical check fact                             |
| Silver | `gcp_silver.rusty_items_materialized_v1`         | Iceberg                    | items clean v6                            | Physical item fact                              |
| Silver | `gcp_silver.rusty_validation_store_day_v1`       | Iceberg                    | materialized facts                        | Active validation aggregate (extended in place) |
| Silver | `gcp_silver.rusty_validation_store_day_v2`       | Iceberg                    | materialized facts                        | Desired versioned validation aggregate          |

## Raw catalog

### Live landing

| Object                      | Location                                       | Shape and role                                                     |
| --------------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| `rusty_taco_landing_raw`    | `s3://gcp-lake-dev/raw/landing/rusty_taco`     | `raw_line` plus `dt` partition; live AnyConnector POS payloads     |
| `plum_landing_all`          | view                                           | Adds `restaurant` and unions Rusty and Dunn landing data           |
| `olo_rusty_taco_orders_raw` | `s3://gcp-lake-dev/raw/landing/olo/rusty_taco` | Typed Olo payload with `landing_date` partition; standard Olo only |
| `rusty_ezcater_webhook_raw_v1` | `s3://gcp-lake-dev/raw/landing/ezcater/rusty_taco/` | Original webhook JSON lines projected by receipt date/hour |
| `rusty_ezcater_order_details_raw_v1` | `s3://gcp-lake-dev/raw/landing/ezcater/rusty_taco/order_details/` | Enriched GraphQL envelopes projected by detail date |
| `rusty_ezcater_webhook_events_v1` | view | Safe webhook ID, event, timestamp, and exact S3 lineage |
| `rusty_ezcater_order_details_sanitized_v1` | view | Non-PII typed projection and exact webhook-source join |

### Legacy and historical POS sources

| Object/family                                           | Role                                                                          |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `rusty_taco_checks_raw`                                 | Original historical Rusty detailed-check data                                 |
| `rusty_taco_aloha_checks_raw`                           | Original Aloha historical data                                                |
| `rusty_plum_tlog_historical_raw`                        | Original line-oriented Plum historical payloads                               |
| `rusty_plum_checks_historical`                          | Parsed historical Plum check fact                                             |
| `rusty_plum_items_historical`                           | Parsed historical Plum item fact                                              |
| `rusty_plum_store_day_state_historical_v1`              | Per-store/day completeness state: expected, API, completed, and failed checks |
| `rusty_plum_checks_historical_repair_v1` / `items_*_v1` | First coverage repair source                                                  |
| `rusty_plum_checks_historical_repair_v2` / `items_*_v2` | Targeted validation repair source                                             |
| `rusty_plum_checks_historical_repair_v3` / `items_*_v3` | Current targeted validation repair source                                     |
| `rusty_plum_validation_repair_manifest_v2` / `v3`       | Repair request/coverage manifests                                             |
| `rusty_plum_validation_repair_state_v2` / `v3`          | Repair execution state used by decision views                                 |
| `rusty_aloha_check_viewer_responses_historical_v1`      | Raw Aloha Check Viewer responses                                              |
| `rusty_aloha_check_viewer_checks_landing_v1`            | Parsed Aloha repair checks before Parquet conversion                          |
| `rusty_aloha_check_viewer_items_landing_v1`             | Parsed Aloha repair items before Parquet conversion                           |
| `rusty_aloha_check_viewer_store_day_state_v1`           | Aloha repair store/day state                                                  |
| `rusty_aloha_checks_historical_repair_v1`               | Physical Aloha repair check fact                                              |
| `rusty_aloha_items_historical_repair_v1`                | Physical Aloha repair item fact                                               |

These historical tables are inputs to views and are not written by the active
daily POS packet Lambdas. Treat repair manifests/state and older repair versions
as lineage/control data, not as the default reporting source.

## Bronze catalog

### Shared packet physical tables

The `plum_*` physical tables contain both Rusty and Dunn. Their important keys
are:

- `plum_packets`: `(restaurant, dt, source_key)`
- `plum_checks_canonical`: restaurant, site, business date, check/order, and
  source file
- `plum_items_canonical`: the parent check identifiers plus item identifiers
- `plum_checks_latest`: latest check payload by restaurant/store/date/check/order
- `plum_items_latest`: only item rows whose source file matches the winning
  latest check

Older physical generations still exist:

- `plum_packets_v2`
- `plum_checks`, `plum_checks_v2`, `plum_checks_v3`, `plum_checks_v4`
- `plum_check_items`
- `plum_check_payments`
- `plum_punches`, `plum_punches_canonical`
- `plum_timeslips`

The current scheduled Lambdas write `plum_packets`, `plum_checks_canonical`, and
`plum_items_canonical`. The other generations should not be selected for new
work without an explicit dependency check.

### Standardized source adapters

Each adapter emits the same check or item contract while retaining its source
identity:

| Source family        | Check views                                                 | Item views                                                 |
| -------------------- | ----------------------------------------------------------- | ---------------------------------------------------------- |
| Current packets      | `rusty_checks_plum_current_source_v1`, `v2`                 | `rusty_items_plum_current_source_v1`, `v2`                 |
| Historical Plum      | `rusty_checks_plum_historical_source_v1`, `v2`              | `rusty_items_plum_historical_source_v1`, `v2`              |
| Legacy detailed Plum | `rusty_checks_plum_legacy_source_v1`, `v2`                  | `rusty_items_plum_legacy_source_v1`, `v2`                  |
| Aloha export         | `rusty_checks_aloha_source_v1`, `v2`                        | `rusty_items_aloha_source_v1`, `v2`                        |
| Plum repair          | `rusty_checks_plum_historical_repair_source_v1`, `v2`, `v3` | `rusty_items_plum_historical_repair_source_v1`, `v2`, `v3` |
| Aloha repair         | `rusty_checks_aloha_historical_repair_source_v1`            | `rusty_items_aloha_historical_repair_source_v1`, `v2`      |

`rusty_checks_all_sources_v2` and `rusty_items_all_sources_v2` union the v2
adapters. The v1 unions remain for lineage.

### Selection, repair, and canonical views

| Object                                            | Purpose                                              |
| ------------------------------------------------- | ---------------------------------------------------- |
| `rusty_store_day_source_selection_v1`, `v2`, `v3` | Versioned source ranking; v3 is current              |
| `rusty_checks_plum_legacy_aloha_composite_v3`     | Combines complementary legacy Plum and Aloha checks  |
| `rusty_checks_canonical_v1`, `v2`, `v3`           | Versioned selected check fact; v3 is current         |
| `rusty_items_canonical_v1`, `v2`, `v3`            | Versioned selected item fact; v3 is current          |
| `rusty_aloha_repair_store_day_decisions_v2`       | Decides replace/composite behavior for Aloha repairs |
| `rusty_plum_validation_repair_decisions_v2`, `v3` | Decides store-days replaced by targeted Plum repairs |

### Legacy application compatibility chain

This chain predates the standardized Silver contract and remains active for
Athena reports and the serving sync:

| Object                                               | Dependency and behavior                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `rusty_taco_historical_checks_stage`                 | Physical legacy detailed checks                                                          |
| `rusty_checks_combined_latest`                       | Legacy rows before the first current packet date, current `plum_checks_latest` afterward |
| `rusty_checks_combined_latest_normalized`            | Pass-through compatibility name                                                          |
| `rusty_aloha_checks` / `plum_aloha_checks`           | Physical normalized Aloha dataset; two catalog names point to the same location          |
| `rusty_checks_combined_latest_normalized_with_aloha` | Adds Aloha checks missing from the simplified base check key                             |
| `rusty_checks_combined_latest_with_revcenter`        | Adds `rev_center_id` from `raw_json` for the serving sync                                |

The backend query builder reads
`rusty_checks_combined_latest_normalized_with_aloha`; the serving Lambda reads
`rusty_checks_combined_latest_with_revcenter`.

## Silver catalog

### Registry and quality views

| Object                                           | Purpose                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------- |
| `rusty_store_registry_v1`                        | Inline snapshot of 36 Neon stores dated 2026-07-28                    |
| `rusty_checks_clean_v1`                          | Registry join and open-check exclusion                                |
| `rusty_items_clean_v1`                           | Accepted-check join and known late-clone exclusion                    |
| `rusty_checks_quarantine_v1`                     | Unknown-store and open-check rows                                     |
| `rusty_items_quarantine_v1`                      | Unknown-store, open-check, and known late-clone rows                  |
| `rusty_checks_clean_v2` / `rusty_items_clean_v2` | Complete historical coverage repair                                   |
| `rusty_checks_clean_v3` / `rusty_items_clean_v3` | Aloha replace/composite repair                                        |
| `rusty_checks_clean_v4` / `rusty_items_clean_v4` | Corrected Aloha item repair generation                                |
| `rusty_checks_clean_v5` / `rusty_items_clean_v5` | Plum validation repair v2                                             |
| `rusty_checks_clean_v6` / `rusty_items_clean_v6` | Plum validation repair v3; active logical source                      |
| `rusty_checks_sales_adjusted_experimental_v1`    | Experimental check sales adjustment; not an active materializer input |

### Materialized check schema

`rusty_checks_materialized_v1` contains:

- identity: `brand_key`, `store_id`, `business_date`, `check_key`
- source: `source_system`, `source_dataset`, `ingestion_mode`,
  `source_check_id`
- POS identifiers: `check_num`, `order_num`
- time/channel: `opened_at`, `closed_at`, `order_type`,
  `revenue_center_id`, `revenue_center_name`
- employee/status: `employee_id`, `employee_name`, `check_status`,
  `is_refund`, `is_void`, `is_deleted`
- counts: `guest_count`, `item_count`
- cents: `net_sales_cents`, `gross_sales_cents`, `taxes_cents`, `tips_cents`,
  `discounts_cents`, `service_charges_cents`, `total_cents`
- lineage: `source_record_updated_at`, `ingested_at`, `source_s3_uri`,
  `source_record_key`
- selection/quality: `selected_source_priority`, `source_quality`,
  `source_needs_review`, `selection_reason`, `silver_quality_status`
- store snapshot: `registry_store_pk`, `store_display_name`,
  `registry_snapshot_date`
- physical refresh: `materialized_at`

It intentionally omits `raw_json`.

### Materialized item schema

`rusty_items_materialized_v1` contains:

- parent identity: `brand_key`, `store_id`, `business_date`, `check_key`
- source: `source_system`, `source_dataset`, `ingestion_mode`,
  `source_check_id`
- item identity: `item_key`, `source_item_id`, `item_sequence`, `item_array`,
  `item_id`, `pos_id`
- item facts: `item_name`, `quantity`, `price_cents`, `amount_cents`,
  `item_discount_cents`, `ticket_discount_cents`
- status/time: `is_deleted`, `is_edited`, `item_created_at`,
  `source_record_updated_at`, `ingested_at`
- the same lineage, selection, registry, quality, and `materialized_at` fields
  as checks

It also intentionally omits `raw_json`.

### Validation aggregate schemas

Both deployed store-day tables key on `(brand_key, store_id, business_date)` and
include check count/sales, item row/check counts, item sales,
`reconciled_item_sales_cents`, excluded gift-card cents, excluded dispatch-tip
cents, source refresh timestamps, and `materialized_at`.

V2 introduced `reconciled_item_sales_cents` as a versioned contract, but the
active v1 table was extended with the same column and the application currently
relies on it. The measure is check net sales summed only for checks represented
in the item fact. Gift-card POS IDs are `2569` and `2571`; dispatch-tip POS IDs
are `2247` and `9999993`.

## Olo Bronze and Silver catalog

Every Olo Silver table preserves its paired Bronze schema and adds only
`silvered_at`.

| Bronze source                   | Silver target                      | Row grain / purpose                                                      | Storage class |
| ------------------------------- | ---------------------------------- | ------------------------------------------------------------------------ | ------------- |
| `olo_orders_clean`              | `olo_orders_v1`                    | One clean order version with totals, timing, store, platform, and counts | standard      |
| `olo_order_items`               | `olo_order_items_v1`               | One item in an order                                                     | standard      |
| `olo_order_modifiers`           | `olo_order_modifiers_v1`           | One nested modifier path                                                 | standard      |
| `olo_payments`                  | `olo_payments_v1`                  | One payment                                                              | standard      |
| `olo_order_coupons`             | `olo_order_coupons_v1`             | One coupon                                                               | standard      |
| `olo_order_custom_fees`         | `olo_order_custom_fees_v1`         | One custom fee                                                           | standard      |
| `olo_order_custom_fields`       | `olo_order_custom_fields_v1`       | One order custom field                                                   | standard      |
| `olo_order_donations`           | `olo_order_donations_v1`           | One donation                                                             | standard      |
| `olo_order_replacements`        | `olo_order_replacements_v1`        | Replacement relationship/status                                          | standard      |
| `olo_item_custom_values`        | `olo_item_custom_values_v1`        | One item custom value                                                    | standard      |
| `olo_modifier_custom_fields`    | `olo_modifier_custom_fields_v1`    | One modifier custom field                                                | standard      |
| `olo_store_vendor_map`          | `olo_store_vendor_map_v1`          | One observed store/vendor mapping                                        | standard      |
| `olo_customers_secure`          | `olo_customers_secure_v1`          | Customer PII and normalized/hash fields                                  | secure        |
| `olo_delivery_addresses_secure` | `olo_delivery_addresses_secure_v1` | Delivery address PII and hash                                            | secure        |
| `olo_customer_login_providers`  | `olo_customer_login_providers_v1`  | One customer login provider                                              | secure        |
| `olo_order_raw_payloads`        | `olo_order_raw_payloads_secure_v1` | Source-faithful raw order fields and lineage                             | secure        |

All Olo entity rows retain:

- order identifiers: normally `order_id`, `order_id_string`, and `olo_id`
- deterministic entity keys/indexes appropriate to the child grain
- `source_table`, `source_file_path`, and `raw_row_hash`
- `ingested_at` and `landing_date`

Raw payload fragments are retained in entity-specific `raw_*_payload` fields.
The secure tables live under `bronze_secure/` and `silver_secure/`; access should
be narrower than for standard analytics facts.

## ezCater Bronze catalog

`gcp_bronze.ezcater_order_snapshots_v1` is a ZSTD-compressed Iceberg table at
`s3://gcp-lake-dev/bronze/ezcater/rusty_taco/order_snapshots_v1`, hidden-
partitioned by month of webhook receipt date. Its grain is one immutable row
per `(brand_key, notification_id)`; repeated notifications for an order remain
separate snapshots.

It contains typed order, store, event, lifecycle-at-capture, exact integer-cent
totals, and nested item/customization/fee/tableware data. Customer/contact/
address objects, customer-provided labels, free-text instructions, and the full
GraphQL payload remain exclusively in Raw. Historical event type and time come
from an exact join to the original webhook S3 key rather than the backfill's
date-only placeholder.

As of 2026-09-09, the one-time bootstrap and catch-up merge populated 137 event
snapshots for 68 orders with exact Raw/Bronze event parity. No recurring Bronze
ingestion schedule is deployed yet.

## Neon destinations related to the Athena paths

These are not Athena objects, but they complete the dependency map:

| Neon table                          | Writer                      | Athena input                                            |
| ----------------------------------- | --------------------------- | ------------------------------------------------------- |
| `serving.fact_store_day`            | `rusty_serving_sync_neondb` | legacy combined checks                                  |
| `serving.fact_store_day_channel`    | `rusty_serving_sync_neondb` | legacy combined checks with order type/revenue center   |
| `serving.fact_store_hour`           | `rusty_serving_sync_neondb` | legacy combined checks with timestamp                   |
| `serving.store_comp_day`            | `rusty_serving_sync_neondb` | none; expands Neon store comp state over the sync range |
| `serving.fact_store_day_item_sales` | COGS item sync              | shared `plum_items_latest`, filtered by brand           |

The direct Plum tables (`public.plum_daily_store_sales`, labor, invoices, and
invoice items) are written by the scraper pipeline and do not descend from
Athena.

## Choosing a source

- Use materialized Silver checks/items for new historical validation or
  lineage-sensitive analysis.
- Use `rusty_validation_store_day_v1` for the current application validation
  contract. V2 is the checked-in desired materializer target but is not the
  active, current source.
- Use serving tables when matching existing dashboard behavior.
- Use the compatibility Bronze chain only when maintaining existing Athena
  Daily Flash or serving-sync behavior.
- Use Olo Silver only for source-faithful Olo exploration. Do not treat it as
  reconciled to Plum or as automatically current until its scheduler is
  deployed.
