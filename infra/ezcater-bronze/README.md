# ezCater Bronze order snapshots

This package catalogs the Rusty Taco ezCater GraphQL landing objects and
materializes a sanitized, event-grain Bronze Iceberg table.

## Data flow

```text
ezCater webhook
  -> s3://gcp-lake-dev/raw/landing/ezcater/rusty_taco/
  -> GraphQL order snapshot under order_details/received_date=YYYY-MM-DD/
  -> gcp_raw.rusty_ezcater_webhook_raw_v1
  -> gcp_raw.rusty_ezcater_order_details_raw_v1
  -> exact source-key lineage join
  -> gcp_raw.rusty_ezcater_order_details_sanitized_v1
  -> gcp_bronze.ezcater_order_snapshots_v1
```

The physical Bronze table is stored at:

```text
s3://gcp-lake-dev/bronze/ezcater/rusty_taco/order_snapshots_v1/
```

Athena and Glue are in `us-west-1`. Run all statements through
`ETL_Workgroup`, which uses Athena managed query results and engine version 3.

## Grain and identity

The table contains one immutable row per `(brand_key, notification_id)`.
Multiple rows can represent the same `order_id` because ezCater sends separate
submitted, accepted, rejected, cancelled, and other lifecycle notifications.
Iceberg does not enforce a primary key, so incremental ingestion uses an
insert-only `MERGE` on the event identity. This depends on the landing
contract: an event ID is immutable because the writer creates its object with
`If-None-Match: *`. A corrected payload must receive a new event ID; Bronze
will intentionally not replace an existing event snapshot.

Historical backfill snapshots require special care: `webhook_event_key` and
`webhook_occurred_at_utc` are recovered from the original webhook object by an
exact `source_s3_key` join. The backfilled envelope's timestamp was only a
date-level placeholder and is retained solely as a labeled fallback.
`lifecycle_current_at_capture` is the order state returned by GraphQL when the
snapshot was captured. It must not be used to reconstruct the historical
lifecycle state for a backfilled event.

## Privacy boundary

The GraphQL response contains customer names, phone numbers, delivery and tax
addresses, delivery instructions, and free-text order instructions. Those
values stay in the existing Raw S3 object and are not copied into ordinary
Bronze.

The sanitized Raw view and Bronze table omit:

- customer and event-contact objects;
- delivery and taxable addresses;
- customer-provided labels;
- item notes and special instructions;
- tableware special instructions;
- the full GraphQL response.

Items, customizations, fees/discounts, and tableware choices are retained as
typed nested columns after the unsafe free-text fields are removed. Exact money
values use ezCater's `subunitsV2` field and are stored as signed `BIGINT` cents.
The lossless Raw object remains reachable through the lineage columns when an
authorized investigation needs it. The sanitized view is a transformation aid,
not an authorization boundary; ordinary analytical readers should receive
access to Bronze without receiving access to the underlying Raw S3 prefix.

## Bootstrap and catch-up

Run these statements in order:

1. `sql/001_create_webhook_raw_table.sql`
2. `sql/002_create_order_details_raw_table.sql`
3. `sql/003_create_webhook_events_view.sql`
4. `sql/004_create_sanitized_view.sql`
5. `sql/005_bootstrap_bronze.sql`
6. `sql/006_merge_new_snapshots.sql`
7. `sql/007_validate.sql`

The bootstrap is a CTAS operation and must only be run when the target table
and S3 location do not exist. The merge is intentionally rerun-safe and catches
objects that arrived while the CTAS was running. Run the merge again until the
validation query reports matching source and Bronze event counts.

There is no schedule in this package yet. Until a recurring ingestion Lambda is
approved and deployed, new Raw snapshots do not automatically enter Bronze.

## Validation gates

The validation statement must report:

- Raw rows equal Raw distinct notification IDs;
- Bronze rows equal Bronze distinct notification IDs;
- Raw and Bronze notification ID sets match;
- no missing required IDs or timestamps;
- request order ID equals returned order ID;
- physical webhook rows equal recognized webhook events;
- the physical order-detail count equals the recognized/sanitized source count;
- malformed JSON, unsupported schema versions, and missing event IDs are zero;
- every Bronze timestamp and event key has exact original-webhook lineage;
- all canonical `subunitsV2` order, item, and fee values parse as `BIGINT`
  when present;
- the received-date partition agrees with the source object path;
- no duplicate Bronze event keys.

Order totals must not be summed across the entire Bronze table for reporting,
because one order can appear in several event snapshots. A future Silver
current-order table will select one latest snapshot per `order_id` before
aggregation.

## IAM requirements

The bootstrap operator needs permission to:

- run and inspect queries in `ETL_Workgroup`;
- read and create tables/views in `gcp_raw` and `gcp_bronze`;
- read both `raw/landing/ezcater/rusty_taco/received_date=*/hour=*/*` and
  `raw/landing/ezcater/rusty_taco/order_details/*`;
- read and write `bronze/ezcater/rusty_taco/order_snapshots_v1/*`.

The future ingestion Lambda should receive only these scoped permissions. It
should serialize Iceberg writers and adapt `006_merge_new_snapshots.sql` to a
small parameterized rolling date window; the manual bootstrap merge currently
scans all available dates so that it can close the CTAS race safely. Invoking
one Athena write per webhook would produce unnecessary small files and race
concurrent Iceberg commits.

## Rollback

Dropping the Raw table or sanitized view only removes Glue catalog metadata.
Dropping the Iceberg table does not constitute a complete S3 cleanup. Treat any
physical-data removal as a separate, explicitly approved operation after
capturing the table metadata and exact S3 prefix.
