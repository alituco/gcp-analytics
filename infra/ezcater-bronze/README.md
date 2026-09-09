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

The EventBridge Scheduler resource exists but is disabled, so new Raw snapshots
do not automatically enter Bronze yet.

## Scheduler

`gcp-ezcater-raw-to-bronze-daily` exists in the `default` Scheduler group in
`us-west-1`. It is configured for 5:30 AM daily in `America/Phoenix`
(`cron(30 5 * * ? *)`), flexible window off, payload `{"mode":"ingest"}`, a
one-hour maximum event age, and two retries. It
uses `arn:aws:iam::377790490017:role/eventbridge-scheduler-invoke-lambda` and has
no DLQ. Its state is intentionally `DISABLED`.

Before enabling it, the role's attached `LambdaInvokeForScheduler` policy must
allow `lambda:InvokeFunction` on:

```text
arn:aws:lambda:us-west-1:377790490017:function:gcp-ezcater-raw-to-bronze
```

The active policy version did not contain that ARN on September 9, 2026. The
schedule itself was created successfully, but enabling it in that state would
produce failed target invocations. After the policy is updated, run a one-time
scheduler-path test, verify Lambda logs and Bronze validation, then enable the
daily schedule. Because concurrency is not reserved, monitor runtimes and do
not manually invoke the function while a scheduled run is active.

Each current full-history run scans roughly 46 MB. Daily scheduling has a very
small Athena cost at current volume, but scan bytes will grow with history; replace
the full-history scan with a bounded incremental window before materially
increasing frequency or volume.

## Manual Lambda (September 9, 2026)

Created `gcp-ezcater-raw-to-bronze` in account `377790490017`, `us-west-1`,
using `gcp-ezcater-raw-to-bronze-role`, Python 3.12, handler
`handler.lambda_handler`, 256 MB memory, and a 600-second timeout.
IAM details are in `docs/ezcater-lambda-iam-request.md` at the repository root.
No IAM policy, scheduler, SQS queue, or DLQ was created by this deployment.

The function is intentionally manual and does not reserve concurrency. Invoke it
synchronously and allow one run to finish before starting another; Iceberg does
not enforce a unique-key constraint and overlapping writers are unsupported.
Before adding a scheduler, add an overlap-control mechanism such as a lease/lock
or reserved concurrency. Other manual writers must also remain stopped during runs.

Invoke synchronously with `{"mode":"dry_run"}` for source validation and pending
counts, or `{"mode":"ingest"}` for preflight, insert-only MERGE, and reconciliation.
Dry runs write operational state, but do not modify Bronze. No automatic retry
or schedule is configured by this package. A timed-out query remains recorded:
invoke again with the same mode to resume its query IDs instead of submitting
a duplicate write. A completed/failed run starts a fresh run on next invocation.

In dry-run results, the validation's `bronze_*` fields refer to a simulated
candidate dataset, not the actual target: use `pending_rows` to identify the
backlog. The live September 9 dry run validated 158 snapshots / 78 orders,
with 21 pending inserts and all error counters zero (35,037,081 bytes scanned).
The deployment was subsequently authorized for serialized manual ingestion
without reserved concurrency. Its first live ingest inserted all 21 pending
snapshots. Post-write validation reported 158 unique event snapshots across 78
orders with every error counter at zero. An immediate repeat run reported zero
pending and zero inserted rows, confirming rerun behavior without duplicates.

State lives at `s3://gcp-lake-dev/operational/ezcater/bronze-ingestion/state.json`.
The package is archived beneath the same prefix under `releases/initial/function.zip`.
Results include query IDs, scan bytes, candidate/insert counts, and validation
counters. Query results use the workgroup's managed-results configuration.

This low-volume first version scans all historical source dates, with a capture
cutoff two minutes before run start. It rejects malformed/duplicate records and
unexpected caterer names rather than assigning another brand to Rusty. This is
not a multi-brand ingestion implementation. Full-history scans cost more as
history grows; add bounded ingestion and periodic reconciliation before scaling.

Package `handler.py`, `sql/006_merge_new_snapshots.sql`, and
`sql/007_validate.sql` into a ZIP; verify CLI account and region before uploading
and updating the function. Keep ZIPs outside Git. Existing Glue objects/table
must be bootstrapped first. Run tests with:

```sh
python3 -m unittest discover -s infra/ezcater-bronze/tests -v
```

Before enabling, require a successful live dry run; then verify an ingest and
repeat invocation, matching source/target event sets and no duplicates. To roll
back runtime code, redeploy the previous ZIP and stop invoking the function.
Runtime rollback does not undo committed rows; investigate any data rollback
separately.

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

The ingestion Lambda uses scoped read/write permissions, including Glue
UpdateTable and operational state access, but does not create tables. A future
optimization should adapt ingestion to a small parameterized rolling date window;
the current merge scans all available dates. Invoking
one Athena write per webhook would produce unnecessary small files and race
concurrent Iceberg commits.

## Rollback

Dropping the Raw table or sanitized view only removes Glue catalog metadata.
Dropping the Iceberg table does not constitute a complete S3 cleanup. Treat any
physical-data removal as a separate, explicitly approved operation after
capturing the table metadata and exact S3 prefix.
