# ezCater Bronze order snapshots

## Incremental ingestion and weekly reconciliation (December 2026)

This release changes only the code of `gcp-ezcater-raw-to-bronze` in
`us-west-1`. The existing schedule remains daily at 05:30 America/Phoenix
with two retries and a one-hour event age. It needs no new resources, table
changes, IAM changes, bootstrap, or backfill. Webhook delivery and the
separate portal import continue independently.

For each brand the existing Lambda role lists S3 object metadata under
`raw/landing/ezcater/<brand>/received_date=` and
`raw/landing/ezcater/<brand>/order_details/received_date=` in
`gcp-lake-dev`. These prefixes are covered by the existing ListBucket policy.
A digest per UTC receipt date covers both file types, keys, ETags, sizes and
modification times. The runner stores only dates and digests from these
listings in the existing `operational/ezcater/bronze-ingestion/state.json`.
It never downloads raw order bodies for change detection.

- The first run and every seven UTC days after a successful full run use
  the original full-history queries. Missing inventory, an unrecognized
  partition, a listing failure, or more than 14 selected dates also trigger a
  full run. Inspect `full_scan_reason` in the Lambda logs for listing failures.
- Other days scan today, yesterday, changed or removed receipt dates, and
  dates with uploads at or after the previous run's two-minute safety cutoff.
  Dates always refer to receipt partitions, including old partitions with
  late arrivals. The physical scans use the bundled shared view definitions
  with brand and date predicates. Keep those definitions in sync with Glue.
- A failed scoped source validation retries against all history before any
  merge, covering lineage that spans receipt dates. The global notification
  check blocks cross-date duplicates. The existing insert-only merge never
  updates or deletes historical events. Overwrites or deletions of immutable
  source records may require investigation if reconciliation fails.
- The run freezes its scope and candidate inventory alongside saved SQL and
  query IDs. It advances a brand's checkpoint only after ingestion and all
  validation gates succeed. Resume timed-out runs in the same mode. Dry runs
  still check the full source and preserve the checkpoint.
- Each result reports `scope` and `receipt_dates`. On incremental runs the
  validation counts describe only the selected dates. A full run returns
  null dates. Check CloudWatch for failed brands and unexpected repeated
  full runs. A weekly full check remains the safety net for changes to
  historical Bronze data independent of the raw files.

### Verification and release

From this package, install the pinned test dependencies in a virtual
environment and run the following commands with an unused output directory.

```sh
python3 -m unittest discover -s tests -v
python3 -m py_compile handler.py receipt_dates.py incremental_sql.py deploy.py verify_incremental.py
python3 verify_incremental.py --profile dev --output /path/to/new-verification-directory
python3 deploy.py build --output /path/to/new-lambda.zip
python3 deploy.py deploy --profile dev --artifact /path/to/new-lambda.zip
```

The verifier submits aggregate Athena SELECTs using the latest successful
ingest cutoff for each brand. It compares the deployed Glue views with the
optimized projections and checks all inserted columns, order counts, financial
values, preflight, pending, reconciliation and customer checks. Financial
sums are latest per order within the receipt sample. Verification incurs
normal Athena and S3 charges. It never submits a write or prints customer
fields. The last command is a read-only plan. Use the guarded deployment and
rollback procedure below. Keep the original ZIP and revision metadata
outside Git. The deployment tool accepts the previous five-file release
for rollback. Never rewind the state file or deploy during active runs.

On December 16 the two-day comparison matched 62 snapshots across 31 orders,
including all 59 inserted fields. The four read stages across the three
brands used 16.55 MB of Athena runtime input versus 401.15 MB for the saved
full-history jobs. Runtime input is not a measure of billed requests.
Expect fewer projected hourly listings and fewer object reads. The metadata
listing still scales with object count. Compare at least seven complete days
of ListBucket and GetObject costs with the preceding normal week so both
daily and weekly processing are represented. Exclude rollout verification
queries from the baseline.

## Validation request reduction — October 19, 2026

The daily reconciliation now combines related checks into aggregate scans
instead of evaluating dozens of independent scalar subqueries. This reduces
repeated reads of the sanitized details view and its underlying historical
webhook partitions. It retains all 41 validation columns, their order and
meaning, including malformed input, caterer allowlists, duplicate key groups,
raw/Bronze event sets, exact source lineage, array counts, and monetary parsing.
Item and fee checks use independent BIGINT array reductions within the same
physical details scan. Empty inputs still return one aggregate row with zero
error counts and nullable informational aggregates.

The October release retained full-history coverage and brand/capture-cutoff rules.
Late arrivals and backfills in old detail-date partitions continue to be
checked. The insert-only merge, customer projection/validation, source views,
Bronze schema, operational state format and retry/resume behavior retain their
deployed contracts. This change creates no AWS resources; it updates code for
`gcp-ezcater-raw-to-bronze` in account `377790490017`, `us-west-1` using its
existing execution role and permissions. The schedule remains daily at 05:30
America/Phoenix with its existing two retries and one-hour event age.

The runtime files in this directory were recovered from the saved multi-brand
source and verified byte-for-byte against the deployed Lambda before editing.
The October package was self-contained: `handler.py`, `customer_data.py`,
`caterer_map.py`, and SQL `006`/`007`. Other SQL files describe earlier catalog
setup and migrations; deploying this optimization does not execute them.

Run local checks before building or deploying:

```sh
python3 -m unittest discover -s infra/ezcater-bronze/tests -v
```

The parity suite also executes frozen deployed SQL and optimized SQL on
synthetic fixtures. Install `requirements-tests.txt` into a development virtual
environment, then run the same unittest command with that environment's Python.
Lambda has no additional dependencies.

`verify_validation.py` runs only aggregate SELECTs, comparing the frozen
deployed package with the candidate at each brand's last successful cutoff.
It verifies every output column, checks all error gates, and records existing
Athena execution plans/scan counts. It also asserts that generated pending,
merge and customer-validation statements have not changed. Verification
requires permission to submit/read Athena queries; it incurs normal query
and S3 request charges. It does not invoke ingestion or modify its state.

Keep downloaded deployed files, a read-only state snapshot, generated ZIPs and
verification reports outside the checkout:

```sh
python3 infra/ezcater-bronze/verify_validation.py \
  --baseline /path/to/downloaded/deployed \
  --state /path/to/saved-state.json \
  --output /path/to/new-verification-directory
python3 infra/ezcater-bronze/deploy.py build --output /path/to/new-lambda.zip
python3 infra/ezcater-bronze/deploy.py deploy --artifact /path/to/new-lambda.zip
```

The last command is a read-only deployment plan. A code deployment uses
`--apply --expected-sha256 <current-hash> --expected-revision <current-revision>
--backup-dir /path/to/new-rollback-directory` after explicit authorization.
The tool verifies the account/region, original code hash/revision, idle
ingestion state, terminal stored Athena queries, and schedule delivery/retry
window. It saves the original ZIP before updating only Lambda code, then
checks the deployed hash and configuration. Run serialized with every other
operator; state checks do not replace a distributed writer lock.

Rollback uses `deploy.py deploy --artifact /path/to/original-lambda.zip` with
`--apply`, the current hash/revision and a fresh backup directory, under the
same idle and schedule-window checks. Finish any running ingestion first. The existing
persisted exact SQL/query IDs remain compatible across either code version.
Do not restore an older operational state object: that could discard a run's
progress. No backfill or table migration is required for either deployment.

Expected savings concern ezCater S3 requests, especially repeated listings of
empty projected hourly prefixes. Confirm the physical scan reduction from
the recorded Athena plans, then compare subsequent daily Cost Explorer
`Amazon Simple Storage Service` / `ListBucket` charges. Execution-plan counts
are not an exact request bill; dollar savings depend on workload and other
S3 users. Source objects and historical coverage are retained.

Pre-deployment verification passed 37 local tests, including eight behavioral
SQL parity fixtures and five deployment-guard tests. All 41 output columns
matched in live preflight and post-merge validation comparisons for each of
Rusty, Dunn and MOOYAH at their October 19 successful cutoffs. Across those six
comparisons, scanned bytes fell from 719,465,768 to 119,165,209 (83.4%).
Webhook-table scans in the two rewritten stages fell from 43 to 8 per brand;
including unchanged pending/merge queries, a normal run with new snapshots
is expected to use 10 rather than 45 webhook scans (77.8% reduction).

The verified package was deployed October 19 with code SHA256
`WP3jajiJGOuBLOpz6uj9+7+SPI/RHOiqwdu0a5Q3f6o=` and revision
`40b8de27-206e-42f4-9c6f-4a64a5f0d28f`. The code-only deployment verified the
existing runtime configuration and enabled schedule were preserved. Local
aggregate verification reports and immutable rollback ZIPs are under
`scratch/ezcater-validation-cost/2026-10-19/` in this worktree; they are ignored
by Git.

The deployed Lambda then passed `{"mode":"dry_run"}` under its existing
execution role for all three brands, with zero validation errors and zero
inserted rows. It validated 1,293 Rusty, 315 Dunn and 975 MOOYAH source
snapshots; 98 pending snapshots remain for normal scheduled ingestion.

## Current shared deployment — September 10, 2026

The existing Bronze Lambda now runs against the shared `gcp_raw.ezcater_*`
objects for Rusty, Dunn and MOOYAH. Its existing role plus
`ezcater-bronze-multibrand-access` were verified. No further runtime-role changes
were required. The function includes `caterer_map.py` from `../ezcater-webhook/`.
Only checked-in caterer UUIDs mapped to the queried brand pass validation;
store-name text is no longer the brand validation criterion.

Each brand has its own cutoff, queries and results within the existing
`operational/ezcater/bronze-ingestion/state.json` object (`pipeline_version=2`).
No new operational folders/state objects were created. A brand failure is saved
and reported after the other brands have been attempted; retry resumes pending
queries and insert-only merges avoid duplicating completed snapshots. Finish a
running legacy-format run before upgrading. Existing schedule and input remain
daily 05:30 America/Phoenix with `{"mode":"ingest"}`. Run serialized; there is
still no reserved concurrency or distributed lock.

First shared ingest passed: Rusty run `e854a855-e7b7-423a-a54f-007c199319ef`
inserted 2 snapshots, reaching 179, with zero errors including customer validation.
Dunn run `2d978d0b-3c47-4b0f-8a75-5251f14730f0` and MOOYAH run
`927dbcde-5d13-415b-83ab-a9cd3b92d538` passed with zero source/target rows,
as expected with no subscriptions added. Local tests: 24 Bronze plus 6 webhook.

The neutral-storage cutover completed September 10. The final table
`gcp_bronze.ezcater_order_snapshots_v1` now points to
`s3://gcp-lake-dev/bronze/ezcater/order_snapshots_v1/`.
The candidate received 19 missing snapshots; full-column comparison of all 179
rows showed zero missing/extra rows and zero duplicate keys, preserving original
timestamps and customer fields. Validation query:
`b7b2fe01-722a-4598-a360-b87705edfd65`.

The original table was retained as
`gcp_bronze.ezcater_order_snapshots_legacy_20260910`, still at its old physical
location. No raw or old Bronze objects were deleted. The daily schedule was
paused during cutover and restored ENABLED with its original configuration.
Local guarded cutover and reports:
`/private/tmp/ezcater-shared-cutover.mG7O2D/`.
Rollback after new ingestion must reconcile newer snapshots first; do not simply
switch to a stale legacy copy. Serialize all writers and preserve source lineage.

The shared `/prod/ezcater` callback passed live signature verification and the
existing subscriber was moved to it, preserving all 360 Rusty subscriptions.
Dunn/MOOYAH subscriptions were authorized September 10; progress and final
reconciliation are recorded in the webhook README and local operator artifacts.

Post-cutover runtime verification passed under the existing Bronze role:
16 pending Rusty snapshots were inserted, reaching 195 snapshots / 95 orders.
All source/target, monetary, item, lineage and customer-field validation errors
were zero. A second invocation inserted zero rows and retained 195 snapshots,
zero duplicate keys and zero customer mismatches. Dunn/MOOYAH ran successfully
with zero source rows at verification time (no real events had arrived yet).
Reports: `/private/tmp/ezcater-subscriptions.a3oemz/bronze-after-cutover.json`
and `bronze-repeat.json`. The current schedule remains daily 05:30
America/Phoenix, enabled, with the original scheduler role and Lambda target.

The following sections retain the migration and original deployment history.

## Shared multi-brand preparation — September 10, 2026

The additive SQL in `shared-sql/` has been executed in account 377790490017,
us-west-1, using ETL_Workgroup. Created:

- `gcp_raw.ezcater_webhook_raw_v1`
- `gcp_raw.ezcater_order_details_raw_v1`
- `gcp_raw.ezcater_webhook_events_v1`
- `gcp_raw.ezcater_order_details_sanitized_v1`
- `gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1`

The candidate stores Parquet/ZSTD Iceberg data and metadata under
`s3://gcp-lake-dev/bronze/ezcater/order_snapshots_v1/`. It is NOT yet the live
ingestion target. Raw tables project the three brand directories
`rusty_taco`, `dunn_brothers`, and `mooyah`, separately scoping webhook
date/hour paths and order-details date paths. No raw objects were moved.
Views are logical projections and create no duplicate S3 data.

Validation query `680947a5-be1d-42fb-8d11-71d140f54fc3` succeeded:
160 live rows, 160 candidate rows, zero missing/extra full rows, zero duplicate
candidate keys, and zero differences between legacy and shared Rusty sanitized
rows. This includes nested fields and original ingestion timestamps.
The copy scanned 97,601 bytes; the comparison scanned 4,500,442 bytes.
Normal Athena billing minimums apply; the candidate adds a small duplicate
storage footprint during migration.

Blocking IAM work is in `../../docs/ezcater-multibrand-boss-request.md`:
the new webhook execution role is absent and the existing Bronze role has not
received its shared-brand supplement. CLI DescribeSecret was denied; the AWS
administrator must confirm secret encryption/key-policy compatibility.
No secret values were read or changed.

At this initial shared-resource preparation stage, no new webhook Lambda, API
integration switch, ingestion code deployment, table rename, scheduler change,
or new subscription was made. The subsequent customer-field deployment below
updates the existing Rusty ingestion Lambda only.
Existing Rusty ingestion remains live with its existing daily schedule/retries.
No SQS, DLQ, operational folders, release archives, or S3 configuration were added.

After IAM is ready, implement/test brand routing and brand-aware ingestion before
cutover. Pause scheduled ingestion and verify no write query is active; catch up
the candidate using event keys and rerun full reconciliation before switching
the final table. The candidate can become stale while the old pipeline runs.
Do not rerun the one-time CTAS against an existing table/location. Keep the old
table/data for rollback; no old-resource cleanup is authorized by these scripts.
The current rollback is simply to leave all consumers on the unchanged old
resources. Dunn and MOOYAH subscriptions require separate approval.

Run local contracts with:

```sh
python3 -m unittest discover -s infra/ezcater-bronze/tests -v
```

The following sections describe the still-active Rusty pipeline.

This package catalogs the Rusty Taco ezCater GraphQL landing objects and
materializes an event-grain Bronze Iceberg table, including customer details.

## Data flow

```text
ezCater webhook
  -> s3://gcp-lake-dev/raw/landing/ezcater/rusty_taco/
  -> GraphQL order snapshot under order_details/received_date=YYYY-MM-DD/
  -> gcp_raw.rusty_ezcater_webhook_raw_v1
  -> gcp_raw.rusty_ezcater_order_details_raw_v1
  -> exact source-key lineage join
  -> gcp_raw.rusty_ezcater_order_details_sanitized_v1
  -> join original Raw details by exact S3 path and payload hash for customer fields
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

## Customer data (September 10, 2026)

Applied and verified in both the live table and multi-brand candidate: 160
existing snapshots backfilled in each, zero customer-field mismatches, zero
duplicate/missing source joins, and no changes to any of the 51 original
columns or original row counts. Original Iceberg snapshot IDs were
`5846154037279994923` (live) and `3732289663068358340` (candidate).

Evidence:

- Synthetic Athena projection test (populated, null, empty, repeated item UUIDs,
  leading-zero postal codes): `f265638d-0d5b-4110-b087-ae0e64b7e5e8` passed.
- Candidate backfill: `b9eb3d9e-d30d-475f-8207-04e6cc24d457`, updated 160.
- Candidate customer validation: `ae2e9c65-9a60-4692-b8e5-d768495e1cae`, all zero.
- Candidate original-column parity: `25bafa9e-04d5-4ae5-be52-74c7f62b6d84`, all zero differences.
- Live backfill: `8544bb5a-fd65-479d-9853-c472ba8c2c28`, updated 160.
- Live customer validation: `4ee1e244-e205-442b-8144-4e11f619a5de`, all zero.
- Live original-column parity: `62595732-85a3-4586-b0a7-c56b1bec9db2`, all zero differences.
- Athena EXPLAIN of exact runtime MERGE: `8dbc7f61-f04a-48c6-8227-768d8ab3e20c`, succeeded.
- Deployed Lambda revision: `27e03764-329d-4fa9-b99f-fb10440fdf85`, update successful.
- Lambda dry run: `7e116bed-a804-4ead-864c-69b05bdaf60d`, succeeded under the
  existing role; 177 valid source snapshots / 87 orders, 17 pending, zero errors.

Local tests: 22 passed. After CLI reauthentication, both live ingestion tests
passed under the existing execution role:

- Run `90d07c99-e19b-4a3c-9847-805b32c4abb8` inserted all 17 pending snapshots.
  Live Bronze now contains 177 snapshots / 87 distinct orders. MERGE query:
  `b38bac85-95da-435d-b2e5-c74c93ceea81`; customer validation:
  `6b2b8cd3-0e17-43a6-b2bf-98ba865ae26f`. All validation error counters were zero.
- Repeat run `6bd3d4bd-7c87-4412-87f8-6c05615cfb8f` found zero pending and
  inserted zero rows. All validation counters remained zero, including customer
  field equality and duplicate checks. Customer validation query:
  `fd0a3716-576e-44b0-8027-fb7d19477360`.
- Aggregate coverage query `3a46d9f8-68ae-43d4-b538-6011f24cd360`: 16 snapshots
  have customer full names, 165 have event-contact names/phones, 161 have delivery
  street addresses, 177 have tax street addresses, 114 have nonempty delivery
  instructions, and 18 have nonempty item labels/notes/instructions. These are
  snapshot counts, not unique customers. Missing optional values match Raw;
  a populated projection version does not imply every optional field is present.

The daily 05:30 America/Phoenix schedule remains enabled and uses the deployed
customer-aware implementation. No IAM change was needed for this extension.
The migration candidate remains at 160 snapshots; it is not a live ingestion
target and still needs its planned catch-up before the shared-pipeline cutover.
Local rollback ZIP, SQL and aggregate reports are under
`/private/tmp/ezcater-customer-backfill.UtL6bM/`. No customer values were returned
in test results. The saved ingest/repeat results document successful new-event
insertion, customer validation under the role, and rerun behavior.

The GraphQL response contains customer names, phone numbers, delivery and tax
addresses, delivery instructions, and free-text item instructions. Following
the approved requirements change, Bronze now retains these fields in structured
columns alongside the existing financial and item columns.

| Bronze column | Saved GraphQL source |
| --- | --- |
| `customer` | `orderCustomer`: first, full, and last names |
| `event_contact` | `event.contact`: contact name and phone |
| `delivery_address` | `event.address`: address/name, postal code, delivery instructions |
| `taxable_address` | `taxableAddress`: address/name, postal code, delivery instructions |
| `customer_provided_event_name` | `event.customerProvidedName` |
| `item_instructions` | Ordered array of item UUID, labelFor, noteToCaterer, specialInstructions |
| `tableware_special_instructions` | `catererCart.tableware.specialInstructions` |
| `customer_data_version` | `1` once this projection has populated the snapshot |

Optional missing fields remain NULL and empty strings/lists remain empty. Version
1 distinguishes a processed snapshot with absent optional values from a row
awaiting backfill. Phone numbers/postal codes are strings to preserve formatting
and leading zeroes. Item notes preserve the original array order, including
repeated or absent item UUIDs. Existing `order_items` financial fields are unchanged.
No customer email/customer ID is invented; those fields were not in the saved query.

Both existing sanitized Raw views continue to exclude customer fields. The
ingestion code joins the existing Raw table directly by source-file path, SHA256,
notification ID, and order ID. This prevents backfilling an old snapshot from a
different event or today's order state and uses the role's existing Raw access.
Views are not IAM security boundaries: readers with Bronze access can now read
the added customer columns. No grants are broadened by this change. A sanitized
Silver projection for general reporting remains separate future work.

`customer_data.py` is the shared projection for bootstrap, insert-only ingestion,
backfill, and null-safe comparison. The one-time backfill updates only these
eight columns on existing snapshots with a NULL version; it never inserts events
or changes original timestamps, hashes, IDs, items, or financial amounts. Routine
ingestion remains insert-only. Raw payloads stay intact, and no ezCater API
requests, subscriptions, or new S3 prefixes are needed for this backfill.

Customer validation returns only aggregate counters, never customer values.
Each ingest fails validation if any eligible Bronze row lacks a matching Raw
source, has an unpopulated version, differs from the saved customer fields, or
has a duplicate source join. Full-source scans increase Athena scan bytes as
history grows; these sources remain small at current volume.

## Bootstrap and catch-up

Run these statements in order:

1. `sql/001_create_webhook_raw_table.sql`
2. `sql/002_create_order_details_raw_table.sql`
3. `sql/003_create_webhook_events_view.sql`
4. `sql/004_create_sanitized_view.sql`
5. Render the bootstrap with `python3 infra/ezcater-bronze/customer_data.py bootstrap`.
6. Render the merge with `python3 infra/ezcater-bronze/customer_data.py merge`.
7. `sql/007_validate.sql`
8. Render customer validation with `python3 infra/ezcater-bronze/customer_data.py validate`.

Execute the rendered SQL through ETL_Workgroup. The files `005` and `006` are
base templates; running them directly omits the customer extension. For the
shared source and neutral location, render with `--shared`; candidate operations
also take `--target gcp_bronze.ezcater_order_snapshots_multibrand_candidate_v1`.

For existing tables, save original Iceberg snapshot IDs and the Lambda ZIP
locally, ensure no ingestion is active, then run the `alter`, `backfill`, and
`validate` rendered operations. Apply/verify on the candidate first, then live.
Skip existing columns when reapplying ALTER (the `alter_sql` helper accepts the
current column names). Backfill is rerun-safe. Compare all original columns to
their pre-migration Iceberg snapshots and require unchanged counts/values before
deploying. Keep original metadata/data for rollback; do not expire snapshots
during this validation period. Rolling back the Lambda alone does not remove
the customer fields/data; coordinate any data reversal separately.

The bootstrap is a CTAS operation and must only be run when the target table
and S3 location do not exist. The merge is intentionally rerun-safe and catches
objects that arrived while the CTAS was running. Run the merge again until the
validation query reports matching source and Bronze event counts.

EventBridge Scheduler runs the Raw-to-Bronze ingestion daily.

## Scheduler

`gcp-ezcater-raw-to-bronze-daily` exists in the `default` Scheduler group in
`us-west-1`. It is configured for 5:30 AM daily in `America/Phoenix`
(`cron(30 5 * * ? *)`), flexible window off, payload `{"mode":"ingest"}`, a
one-hour maximum event age, and two retries. It uses the dedicated execution
role `gcp-ezcater-raw-to-bronze-scheduler-role` and has no DLQ. Its state is
`ENABLED`.

The scheduler role was verified through a one-time EventBridge Scheduler test
on September 9, 2026. The Lambda completed successfully with 158 distinct event
snapshots, 78 orders, zero pending inserts, zero duplicates, and all validation
error counters at zero. Because concurrency is not reserved, do not manually
invoke the function while the daily run is active.

The schedule triggers both the daily incremental check and the weekly full
check. The per-brand checkpoint determines which one runs.

## Ingestion Lambda (September 9, 2026)

Created `gcp-ezcater-raw-to-bronze` in account `377790490017`, `us-west-1`,
using `gcp-ezcater-raw-to-bronze-role`, Python 3.12, handler
`handler.lambda_handler`, 256 MB memory, and a 600-second timeout.
IAM details are in `docs/ezcater-lambda-iam-request.md` at the repository root.
No SQS queue or DLQ is configured.

The function does not reserve concurrency. Manual invocations must be synchronous,
must finish before another run begins, and must not overlap the daily schedule;
Iceberg does not enforce a unique-key constraint and overlapping writers are
unsupported. Other manual writers must also remain stopped during runs.

Invoke synchronously with `{"mode":"dry_run"}` for source validation and pending
counts, or `{"mode":"ingest"}` for preflight, insert-only MERGE, and reconciliation.
Dry runs write operational state, but do not modify Bronze. Scheduler retries
are described above; the runner does not create schedules. A timed-out query remains recorded:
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

Use the current `deploy.py build` command above for the complete runtime
package. Keep ZIPs outside Git. Existing Glue objects and tables must be
bootstrapped first. Run tests with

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
- customer fields match the exact original Raw snapshot, with no missing
  customer projection versions or duplicate customer-source joins.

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
