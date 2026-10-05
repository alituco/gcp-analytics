# Shopify API raw to bronze

**September 24 historical load completed.** All 202 available order/item batches
are now published, and deduplicated silver views plus physical analysis/audit
tables are live. The selected January 1, 2024–September 23, 2026 sales figures
reconcile to the supplied screenshot after including saved financial adjustments.
See [SILVER.md](SILVER.md) for table names, exact counts/comparison, refresh behavior
and the remaining financial/fulfillment/customer-history limitations. The status
entries below document earlier milestones; their original “sample only” counts
are no longer the total contents of bronze.

## Financial history in existing order tables

The financial extension appends four nullable columns to the existing
`gcp_bronze.shopify_api_order_snapshots_v1` Iceberg table and exposes them through
the existing `gcp_silver.shopify_api_orders_current_v1` view:

| Column | Type | Meaning |
| --- | --- | --- |
| `financial_history_version` | `int` | `1` means the entire captured agreement/sale history passed validation. Null means unknown. |
| `financial_order_updated_at` | `timestamp` | UTC parent order version against which the history was captured. Compare with business `updated_at` to detect stale history. |
| `financial_captured_at` | `timestamp` | Latest UTC capture time across the complete financial page set. |
| `financial_history_json` | `string` | JSON v1 with `complete`, order/version/capture metadata, exact agreement/event counts and normalized signed dated events. |

Each JSON event retains agreement ID, sale ID, happened-at time, agreement reason,
action/line types, optional Shopify line-item ID and quantity, currency, signed
total, discounts before/after tax and tax. Monetary values are decimal strings;
the transform does not invert signs, subtract refunds again or calculate report
metrics. A completely fetched order with no agreements has explicit empty
`events`; an uncollected history stays null. No additional tables, runtime roles,
IAM policies, schedules or customer contact fields are introduced.

Completed raw manifests use the existing `financialHistoryVersion: 1`,
`financialObjects`, `agreementCount` and `saleCount` contract. Initial agreements
remain embedded in order pages; continuations use
`<batch-id>-financial-page-<number>.json.gz` under the existing raw prefix. The
worker verifies checksums, original cursor chains, all parent versions, final
agreement/sale pagination, signed amount precision/currency, duplicate IDs and
manifest counts **before creating batch processing state or submitting SQL**.
The ordinary order/item converter skips financial continuations. The existing
publication row remains the visibility gate after full-field readback.

`FINANCIAL_HISTORY_ENABLED` defaults to `false` independently of fulfillment.
Gate-off compatible code accepts both deployed order schemas and rejects
financial manifests. Gate-on code requires financial columns, supports financial
only or combined captures, and keeps original v2/v3 SQL for legacy retries.
Financial-only publications use `shopify-api-bronze-athena-v4-financial`; captures
with both complete histories use
`shopify-api-bronze-athena-v4-financial-fulfillments`. This lets serving reconcile
each capture family without assuming financial-only batches contain fulfillment
history. Published batch replay still issues zero Athena queries.

Silver independently selects the latest **whole complete financial history** by
parent order version first, capture time second, then ingestion/snapshot ID.
It joins only published batches and retains the existing business/fulfillment
selection. A newer order-only capture does not erase financial history; its
different `updated_at` makes the older financial capture visibly stale to the
consumer. The order-item and published-batch schemas remain unchanged.

Deployment order:

1. Deploy compatible Bronze and serving packages with financial gates off.
   Preserve existing enabled fulfillment flags. This must precede schema DDL.
2. Review `python3 financial_migration.py` locally. Apply the additive migration
   under the existing Bronze writer lock with `--apply --allow-athena
   --compatible-bronze-sha256 <reviewed-code-hash> --audit-dir /tmp/<fresh-dir>`.
   It alters only the existing orders table and refreshes existing order/item
   views. The tool checks the account, region, exact existing schema/location,
   compatible deployed code checksum and reviewed view definitions. An Athena
   canonical view hash may be supplied with `--reviewed-orders-view-sha256`
   **only after independently reviewing that exact stored SQL**.
3. Enable the Bronze gate, preflight a bounded financial capture, and publish
   that pilot. This commits a new data snapshot with the financial schema;
   ALTER alone does not make the older snapshot ready for serving time travel.
   Enable financial fetching and serving after their compatible schema checks.
4. Verify a small complete capture through raw → Bronze/Silver → Neon, including
   retry/replay and complete-empty behavior. Reuse saved history in a separate
   authorized repair; do not replay immutable already-published batches or
   change their original manifests. Full historical repair and changes to
   dashboard accounting are separate rollout steps.

The existing Bronze daily run remains **3:30 AM America/Phoenix**, with the same
retry and exclusive writer-lock behavior. Existing SQL chunk, compressed-file,
decompression and query-scan bounds still apply. Financial JSON increases storage
and SQL request size; oversized individual histories fail without truncation.
Normal processing uses existing partition-scoped VALUES MERGEs, with no Athena
scan of raw history. Record actual scanned bytes and billable per-query minima;
S3 requests/storage and Lambda execution also incur incremental charges. The
operator must maintain the user's total spending limit before further work.
Already-published replays run zero SQL. The legacy bulk/bootstrap tools reject
financial manifests because they cannot publish this contract safely.

Rollback: stop financial production first, finish pending financial manifests
using the compatible consumers, then turn financial gates off if needed. Leave
additive columns and complete histories intact and retain the compatible runtime.
Do not redeploy the older exact-schema runtime, remove history or reset raw
checkpoints/publication state. Resolve any uncertain query before releasing the
writer lock.

Validation:

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile financial_snapshots.py financial_migration.py schema.py transform.py worker.py silver.py
```

## Fulfillment history in existing order tables

The fulfillment extension adds three nullable columns to the existing
`gcp_bronze.shopify_api_order_snapshots_v1` table:

| Column | Type | Meaning |
| --- | --- | --- |
| `fulfillment_history_version` | `int` | `1` means the entire history was collected and verified. Null means unavailable/not collected. |
| `fulfillment_captured_at` | `timestamp` | UTC time of this complete history capture. |
| `fulfillment_history_json` | `string` | Exact assembled order history as normalized JSON, including fulfillment records, tracking entries, items/quantities and shipment events. |

There are **no new tables, S3 prefixes, runtime grants, or IAM policy changes**.
The order-item and published-batch schemas are unchanged. The existing published
batch row remains the final atomic visibility gate after order JSON and order
items have both been written and reconciled. Existing order financial/status
fields retain their original meaning.

Raw manifests opt in with `fulfillmentHistoryVersion: 1`, four exact counts
(`fulfillmentOrderCount`, `fulfillmentCount`, `fulfillmentLineItemCount`,
`fulfillmentEventCount`) and `fulfillmentObjects`, containing one complete gzip
artifact per order under the existing raw prefix. Artifacts use
`<batch-id>-fulfillment-page-<number>.json.gz`, kind `fulfillment_history`, and
`fulfillmentCaptureComplete: true`. A captured order with zero fulfillments must
still have an artifact containing `fulfillments: []`; an absent history is never
converted to zero. Checksums, all parent IDs/versions, exact fulfillment counts,
finished item/event pagination, unique IDs, item links, quantities and required
fields are checked before publication. No customer contact fields are added.

The same raw validation and JSON transform run for scheduled and historical
loads through the existing worker. `load_backfills.py` invokes that enabled
Lambda consumer for historical manifests; it creates no staging tables.
`bulk_load.py` explicitly rejects enriched manifests because that older helper
creates per-run external staging tables. The old `create_and_test.py` bootstrap
also rejects enriched manifests.

The runtime flag `FULFILLMENT_HISTORY_ENABLED` defaults to `false`. With the flag
off, the new runtime accepts either the old or extended order schema and writes
only original columns; enriched manifests are rejected without publication.
With the flag on, all three new columns must exist. Legacy manifests still use
the original v2 SQL and replay fingerprints, including incomplete v2 retries;
enriched manifests use `shopify-api-bronze-athena-v3-fulfillments`. Retries never
replace published rows or reinterpret old captures as complete histories.

The existing `gcp_silver.shopify_api_orders_current_v1` view keeps its existing
business-order winner and attaches the newest complete fulfillment capture for
that same order independently. Fulfillment freshness ranks capture time first,
then order update time/ingestion time/snapshot ID. Thus newer order-only captures
do not erase fulfillment history, and shipment updates can become current even
if the parent order's update timestamp did not change. A newer complete empty
history replaces an older nonempty history. The existing item view is refreshed
after its parent view changes; no additional views are created.

Deployment order:

1. Deploy compatible serving and Bronze code with fulfillment flags off. The
   compatible Bronze code must be deployed **before** changing the order schema,
   because the previous deployment required the exact original schema.
2. Review `python3 fulfillment_migration.py` (local plan, no AWS calls). Apply
   with `--apply --allow-athena --compatible-bronze-sha256 <reviewed-code-hash>
   --audit-dir /tmp/<new-directory>`. This uses existing permissions, the existing
   Bronze writer lock, and exact schema/view checks to ALTER only the existing
   orders table and refresh the existing orders/items views. A permission denial
   stops migration; the tool does not request or modify policies. Review Athena's
   stored view SQL/hash before enabling the serving consumer; Athena may
   canonicalize the submitted SQL.
3. Enable the Bronze flag and its preflight, then enable enriched fetching and
   publish one bounded complete pilot through Bronze. Keep the serving gate off
   until this writes a new Iceberg data snapshot using the expanded schema:
   ALTER alone leaves the existing data snapshot associated with the old schema.
   Then enable serving and verify its pinned source reads.
4. Validate a small complete capture through the existing publication and serving
   paths, including a zero-fulfillment order, before running the historical
   backfill. Use a fresh raw backfill ID and bounded resumable batches, overlapping
   ongoing collection at the cutoff. Existing publications remain untouched.

The Bronze daily schedule remains **3:30 AM America/Phoenix**; its configured
retries and writer-lock behavior are unchanged. This package does not alter
schedules or fetch from Shopify. Additional raw/API work belongs to the fetcher.
Fulfillment JSON increases existing order snapshot storage and SQL request size.
Normal worker SQL is capped at 250 KB, and a single oversized order history
stops for operator review without truncating or publishing that batch. The
legacy bulk loader must not be used to bypass this bound during the fulfillment
rollout, because it creates staging tables. Existing per-object/decompression
and per-query scan bounds remain in force. A failed or uncertain query retains the usual recovery
state; never clear state or the writer lock without resolving the query.

Rollback: disable enriched producer first and finish pending enriched manifests
with the compatible consumer before turning its flag off. Leave added nullable
columns/data in place and retain this compatible runtime. Do not redeploy the
old exact-schema runtime or drop columns to roll back. A serving rollback must
likewise preserve stored complete history. The additive migration does not
change report metric definitions: period fulfillment metrics still require
explicit treatment of partial/cancelled fulfillment and store-local dates.

Validation:

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile schema.py transform.py fulfillments.py worker.py bulk_load.py fulfillment_migration.py silver.py
```


## Historical bulk loading

`bulk_load.py --apply --run-id <raw-backfill-id> [--run-id ...]
--include-incremental --audit-dir /tmp/<fresh-directory>` is an operator-only
path for the reviewed historical backlog. It uses the same source validation,
pure transform, snapshot keys, conditional writer lock and publication gate as
the deployed worker. It does not deploy code, alter IAM/schedules or call Shopify.
The operator must already have Athena, Glue table-creation and scoped S3 access;
permission failures stop the run, never trigger policy changes.

Normalized gzip JSON inputs are retained beneath
`bronze/shopify/api/_control/bulk/<load-id>/`, with three uniquely named Glue
external staging tables in `gcp_bronze`. Those are audit inputs, not reporting
tables. The final bronze tables remain Iceberg/Parquet. The loader performs a
publication inventory query and three stages of create/MERGE/full-field
reconciliation (about ten Athena statements), instead of per-batch VALUES
queries. All IDs, decimals, nulls and timestamps are checked using bidirectional
`EXCEPT ALL` before publishing. Existing publications are skipped; overlapping
orders remain separate bronze snapshots for silver to deduplicate.

Bounded to 50,000 order snapshots / 150,000 item snapshots per load, with the
existing 100 MB best-effort per-query scan guard. There is no schedule or automatic
retry. Terminal failures retain source/staging/control state for inspection;
unconfirmed queries retain the writer lock. Never delete or reset state to retry.
Incomplete batches can be resumed with the existing worker after confirmed query
termination, preserving their recorded ingestion timestamp. A completed bulk run
is safely skipped on rerun. Retained staging tables/files incur small storage
costs; cleanup or destructive rollback requires explicit approval.

`load_backfills.py` is the slower sequential Lambda-invocation alternative and
also skips already-published batches. Never run either operator tool concurrently
with another writer. Both leave the raw checkpoint and daily schedules alone.

For the administrator handoff, use [ADMIN_SETUP.md](ADMIN_SETUP.md): the two
execution roles, exact trust/inline policies, operator PassRole grants, and
**ZIP deployment** prerequisites. No ECR, SQS or reserved concurrency.
The local runtime now uses **Athena SQL**, not a direct PyIceberg writer.
The proposed role starts/stops queries and reads results in `ETL_Workgroup`;
result access is workgroup-wide, not restricted by the three table names.
The policy also grants list/read/write and multipart-upload access to the shared
`s3://gcp-lake-dev/athena_results/` prefix, matching ezCater at the user's request.
That prefix may contain other pipelines' results. This IAM addition does not
switch the worker or workgroup away from managed results. The existing live
runtime role includes this access; deployment did not change IAM.
**The worker is deployed and live-tested; the daily schedule is ENABLED.**
It runs at 3:30 AM America/Phoenix and processes incremental manifests only.

## Runtime smoke test and enablement — September 24, 2026

With user approval, the deployed runtime processed one new batch:
`4781e9cb09624ab1886fd27f7c6ab009` (**61 orders / 83 items**).
All mapped fields/counts reconciled before the publication row was committed.
Seven Athena statements succeeded, with **22,418 actual bytes scanned** total;
Athena minimum billable scan sizes still apply. Reinvoking the same manifest
returned zero new publications and zero bytes scanned without issuing SQL.
The writer lock was confirmed idle afterward.

| Stage | Query ID |
| --- | --- |
| Existing publication | `0f78f297-0076-4fdc-954b-686eb9fe4234` |
| Orders MERGE | `58ca1cb6-2ad0-4d9d-ab63-d4fafbee7b79` |
| Orders verification | `4bccb67d-9f7b-4395-90ee-f00a779cba07` |
| Items MERGE | `9995a0ad-6b00-4d93-8207-7eb5d76fcff9` |
| Items verification | `23fb86a6-efac-46d4-9070-612210911479` |
| Publication MERGE | `505b3422-9b15-4951-bdcb-025f3b8db28c` |
| Publication verification | `486530ac-09e4-4902-b3f7-44ee96f389c7` |

Orders snapshot: `4405315777875165856`; items snapshot: `8867963369086557355`.
The schedule was enabled only after this test and read back as **ENABLED**:
`gcp-shopify-raw-to-bronze-daily`, `cron(30 3 * * ? *)`, `America/Phoenix`.
No historical 60-day backfill was processed, and no raw-ingestion settings or
checkpoint were changed. The first scheduled execution has not yet been observed.
31 local tests pass; failure/staleness notifications still require operational setup.

## Deployment status — September 24, 2026

- Created Lambda `gcp-shopify-raw-to-bronze` in `us-west-1`, Python 3.12/arm64,
  `worker.handler`, 1,024 MB, 300 seconds, no reserved concurrency.
- Created its CloudWatch log group with 30-day retention; set Lambda async
  retries to 2 and maximum event age to 3,600 seconds.
- Created `gcp-shopify-raw-to-bronze-daily` **DISABLED**, 3:30 AM
  `America/Phoenix`, using the existing scheduler role (3 delivery retries,
  maximum event age 3,600 seconds).
- Existing roles/policies were inspected, not modified. Local policies now
  match the runtime role's omission of unused `GetQueryResultsStream`.
- Deployed ZIP: 10,455 bytes; SHA256/base64
  `rLIVH0GdrR3jF3WD20xhOvSHIhkmjG+QI47ccpixu2Y=`.
- Live `preflight` returned success: 5 incremental completion manifests in the
  inventory; the selected earlier sample validated 35 orders / 43 item rows.
  This checks SDK support, raw access/parsing and Glue/workgroup reads—not
  Athena write permissions or end-to-end ingestion. It runs no SQL or S3 writes.
- Initial deployment passed 29 local bronze tests and left SQL gated pending
  approval. The later approved live test and enablement are recorded above.
  Historical `_backfills` remain outside the scheduled discovery scope.

## Live validation — September 24, 2026

All three tables were created successfully in `us-west-1/gcp_bronze` and contain
one real completed API batch, `083fd760482d460e8540ca6ee5f607e7`: **35 order
snapshots, 43 item snapshots and 1 published-batch record**. Both data tables'
Iceberg metadata reported format version 2. Full-field readback matched the raw
source, and replaying insert-only MERGEs into all three tables produced no
duplicates. That was the original one-off test, not validation of this worker.

The initial verifier compared timestamp strings too strictly (three versus six
fractional digits); it stopped before item insertion/publication. Timestamp
comparison now normalizes equivalent precision. Rerunning successfully reused
the already-created tables and inserted orders without duplicating them.

There were **16 successful Athena statements**, including creation and that
initial attempt, totaling **45,286 actual bytes scanned**. This is scanned data,
not billable bytes: Athena minimum-query billing still applies.

Creation query IDs:

- Orders: `8eaa31b7-7094-43e8-8874-4b41a4020fb2`
- Items: `e9e9d684-5b17-4d6b-ac49-2b754d936fc0`
- Published batches: `fd00154f-dc89-417c-a771-a4062bea17d5`

Final replay verification query IDs:

- Orders: `aaf84c46-ab48-4428-82b1-fd34cac6ff47`
- Items: `e96cf4df-bc2f-48c2-9b38-12ab8d426a77`
- Published batches: `0b125c01-cc88-4eac-9806-40e6e659c4eb`

No full backfill, automated bronze processing, IAM changes or schedule changes
were performed. These are retained real sample rows, not a complete bronze load.

## Scope

AWS account `377790490017`, region `us-west-1`, existing Glue database
`gcp_bronze`, bucket `gcp-lake-dev`. This package currently provisions and tests
the three bronze tables and supplies the Lambda implementation/build tools.
`deploy.py --apply` creates the Lambda and disabled schedule without running
Athena SQL. Processing state is created only by ingestion, not preflight. No historical CSV
ingestion or reserved concurrency is configured; ECR and SQS are excluded.

| Table | Location under `s3://gcp-lake-dev/bronze/shopify/api/` |
| --- | --- |
| `shopify_api_order_snapshots_v1` | `order_snapshots_v1/` |
| `shopify_api_order_item_snapshots_v1` | `order_item_snapshots_v1/` |
| `shopify_api_published_batches_v1` | `published_batches_v1/` |

Athena-created Iceberg v2, Snappy Parquet. Orders/items partition by brand,
shop domain and ingestion month. Publication records are unpartitioned at this
volume. Monetary values are decimal(20,4); UTC timestamps retain milliseconds.
Shopify numeric identifier components are stored as strings, not floating-point
numbers. Original and current API fields remain distinct. Missing values stay
null. No customer contact fields are collected by this transformer.

`schema.py` is the versioned schema and DDL source. Snapshot identity is SHA256
of shop domain, source batch ID and order ID. A line belongs to that exact
snapshot, keyed additionally by the Shopify line-item ID. Overlapping source
batches deliberately preserve distinct captures; do not sum every snapshot as
sales. Future source merging belongs in a separate layer with explicit source
precedence. Historical CSV rows are not treated as API line-item identifiers.

## Authorized small Athena test

Requires boto3 (plus botocore[crt] for AWS login-session credentials). Use the
configured `default` AWS profile. No Shopify credentials are required.

```bash
python3 -m unittest discover -s infra/shopify-raw-to-bronze/tests -v
python infra/shopify-raw-to-bronze/create_and_test.py --apply \
  --manifest-key raw/landing/shopify/dbac/_control/completed/083fd760482d460e8540ca6ee5f607e7.json
```

The caller explicitly authorizes paid Athena queries with `--apply`. The script:

1. Verifies account, region, engine, completion manifest, raw SHA256 hashes,
   source identity and counts. Input is capped at 50 orders, 100 lines, 12 files.
2. Creates the three tables if absent; validates existing schemas/locations.
3. Inserts real source rows with insert-only `MERGE INTO ... WHEN NOT MATCHED`.
   SQL input is a small typed VALUES relation, not a scan of the raw lake.
4. Reads all inserted fields back and compares to the source, including money,
   IDs, nulls, timestamps and parent links, before publishing the batch.
5. Records both committed Iceberg snapshot IDs in the publication row.
6. Replays inserts for all three tables and verifies identical rows/counts.

Expected initial test: 14 Athena statements including 3 DDL statements. Only
these small bronze tables are scanned. Each query has a 180-second wait budget
and a best-effort 100 MB scanned-byte stop check. This does not alter the shared
workgroup's scan cutoff. Query IDs and actual scanned bytes are reported.
S3, Glue, Athena minimum query billing, and retained Iceberg files/metadata may
incur charges even when actual scan bytes are very small.

## Permissions and failure behavior

The operator needs scoped Glue database/table read/create/update access,
Athena start/status/results/stop access in `ETL_Workgroup`, raw S3 reads and
bronze S3 read/write access. Query results use the workgroup's existing managed
results configuration. Lake Formation permissions may additionally apply.
No IAM permissions are changed; any denied operation stops execution.

`create_and_test.py` is a single-operator test, **not the scheduled worker**.
Iceberg has no unique-key constraint. MERGE replay testing alone does not prove
concurrent duplicate protection. Never run this script concurrently with the
worker: only `worker.handler` participates in the conditional writer lock.
Orders/items are not committed atomically together: readers must join on
shop domain + source batch ID to published batches. A failure before publication
can leave unpublished rows for recovery. No reporting views are created here.

Real test rows remain in bronze after verification. Raw objects, incremental
checkpoint, schedules, deployed extraction Lambda and API backfill are unchanged.
Rollback would remove this exact test batch from each bronze table, or remove
new empty tables; destructive SQL/deletion requires separate user approval.
Do not drop tables or recursively delete locations automatically.

## Athena Lambda implementation

| File | Responsibility |
| --- | --- |
| `worker.py` | Completed-manifest discovery, source integrity, writer lock, batch progress and publication |
| `athena_runtime.py` | Query submission, durable request tokens, polling, cancellation and paginated readback |
| `transform.py` | Pure raw-to-row mapping shared with the original test |
| `schema.py` | Existing schemas and bounded, partition-scoped insert-only SQL |
| `build_zip.py` | Local code-only ZIP; does not deploy or upload |
| `deploy.py` | Account-guarded creation of Lambda/log group and disabled schedule; no IAM edits or SQL |
| `enable_schedule.py` | Explicitly enables only the approved schedule after verified runtime publication and an idle lock |

The worker downloads only the objects listed in each completed manifest, checks
SHA256/byte counts and converts them locally. It submits typed `VALUES` rows
to Athena in chunks of at most 100 rows / 250,000 SQL bytes. **There is no Athena
scan of the raw lake, no per-order query, and no direct Python Iceberg writer.**
Athena reads/writes bronze Parquet and commits its Iceberg metadata through Glue.

Each batch follows this order:

1. Acquire the S3 writer lock using `IfNoneMatch`/`IfMatch`. No overlapping writer.
2. Persist the manifest hash, transform version and a stable ingestion timestamp.
3. Check for a matching publication, including the earlier manually tested batch.
4. MERGE order/item chunks, saving successful chunk hashes after each query.
5. Read back **every mapped field and count** from both tables and compare.
6. Save both Iceberg snapshot IDs; MERGE and verify the publication record last.
7. Mark the batch published in bronze control state. Future polls skip it
   without Athena queries. Raw objects and the raw checkpoint are never modified.

Static predicates constrain data-table reads/MERGEs by brand, shop, batch and
the original ingestion month. The stable timestamp survives retries across
month boundaries. The small, unpartitioned publication table is still scanned
for publication checks; do not describe the entire process as scan-free.

### Inputs and bounds

Scheduled input (incremental manifests only): `{"mode":"process_pending"}`.
Read-only validation: `{"mode":"preflight"}`; optionally provide a
`manifest_key` to validate raw checksums and parsing. Preflight acquires no
writer lock and never submits Athena SQL or writes S3 objects.
Manual single-batch input:

```json
{
  "mode": "process_manifest",
  "manifest_key": "raw/landing/shopify/dbac/_control/completed/083fd760482d460e8540ca6ee5f607e7.json"
}
```

A manual batch may also point to a daily completion manifest beneath
`raw/landing/shopify/dbac/_backfills/<run-id>/completed/<batch-id>.json`.
The historical root `manifest.json` is **not** a batch. Read its `batches` list
to select daily completion keys; historical backfills are never auto-discovered.
This implementation does not authorize running a historical backfill.

Bounds: 1,000 orders, 5,000 lines, 100 raw files and 50 MB decompressed per batch;
10 MB compressed / 20 MB decompressed per file. The daily worker publishes at
most 10 new batches per invocation and lists at most 10,000 incremental
manifests. Larger batches fail explicitly without dropping data. If volume
outgrows these limits, revise the design before enabling a larger workload.

One typical nonempty batch with <=100 orders and <=100 lines uses **7 queries**:
one existing-publication check, two data MERGEs, two full-field checks, one
publication MERGE and its readback. Glue snapshot reads need no extra SQL query.
Larger inputs add one query per additional MERGE chunk.
Already-marked published batches use zero queries. (The publication check is
saved across retries; data readback is repeated.)

Each query logs its ID/state/scanned bytes. Polling requests cancellation above
100 MB scanned, after 150 seconds, or near the Lambda deadline. **This is a
best-effort guard, not a hard billing cap**: a query may finish scanning before
the poll observes it. A hard per-query cutoff must be configured in an Athena
workgroup with separate approval. This code does not alter the shared workgroup.
Athena minimum-query billing, S3, Glue and Lambda costs still apply.

### Retry and lock recovery

Normal, confirmed terminal failures release the global lock. Retrying uses
saved progress and insert-only MERGEs; no publication is exposed until both data
tables reconcile. A failed state write after a successful MERGE is safe to retry
sequentially because the row identities and ingestion timestamp are unchanged.

The lock `bronze/shopify/api/_control/writer.json` **never expires automatically**.
A hard Lambda timeout, lost submission response, or unconfirmed cancellation
keeps the lock held. Automated invocations fail visibly rather than risk a second
writer while Athena may still be committing. Monitor Lambda Errors and stale
publications; alarms/notifications are deployment work, not created here.

Operator recovery, with explicit approval:

1. Stop further invocations and confirm the previous Lambda has ended (at least
   its configured timeout since invocation; do not rely solely on lock age).
2. Inspect the lock's last query intent: SQL, token and query ID if received.
   Confirm that query is terminal. If the start response was lost, recovering
   the ID requires replaying **the exact request** with its saved token and the
   same workgroup/context/reuse settings. This may start a previously unsubmitted
   query, so treat recovery as a paid-query/write operation requiring approval.
3. Stop/wait for any running query. Only after terminal status is verified,
   conditionally change the lock to `idle` using its current ETag. Do not delete
   control state or change stored ingestion timestamps.
4. Retry the same manifest and verify publication/readback. Resume scheduling
   only after success. Never run the original test or another writer in parallel.

Keep control state backed up. Loss of progress for an unpublished batch needs
manual reconciliation, not a fresh ingestion timestamp. Existing published
sample rows are adopted only when manifest hash and counts match.

### Build, deployment and rollback

```bash
python3 -m unittest discover -s infra/shopify-raw-to-bronze/tests -v
python3 infra/shopify-raw-to-bronze/build_zip.py --output /tmp/shopify-bronze.zip
```

The builder refuses to overwrite an existing artifact. The ZIP contains four
Python files; handler `worker.handler`, Python 3.12, 1,024 MB, 300 seconds.
It uses the runtime's boto3 and standard library only. Smoke-test the runtime
SDK's conditional S3 parameters before rollout; no native dependency build.
Local validation on September 24: **27 bronze tests and 33 existing raw-fetcher
tests passed**, all worker modules compiled, and imports directly from the ZIP
succeeded. The measured artifact was **10,183 compressed / 27,459 uncompressed
bytes**. These are local checks, not a Linux/Lambda or live Athena validation.

Deployment order: update the approved runtime policy (Athena Start/Stop and
multipart-parts listing), precreate the log group, deploy the ZIP, invoke a
single approved manifest and test failure/replay behavior under that role,
process the approved initial backlog, then configure/enable the daily schedule.
Existing tables and the raw fetcher need no migration. Proposed schedule:
`gcp-shopify-raw-to-bronze-daily`, `us-west-1`, `cron(30 3 * * ? *)`,
`America/Phoenix`, initially disabled. Retry settings are in ADMIN_SETUP.

`deploy.py --apply` refuses to overwrite an existing Lambda with different code
or settings and refuses to replace a different existing schedule. It never
enables schedules. Subsequent code updates require separately reviewed deployment.

After an explicitly approved live test, enable with:

```bash
python infra/shopify-raw-to-bronze/enable_schedule.py --apply \
  --verified-manifest-key raw/landing/shopify/dbac/_control/completed/4781e9cb09624ab1886fd27f7c6ab009.json
```

The enable script checks account, published runtime-test state, idle writer lock,
deployed code checksum, role, exact schedule/target and enabled-state readback.
It does not issue Athena queries or modify IAM.

Rollback: disable only the bronze schedule, resolve any running Athena query,
and retain raw/bronze/control data for investigation. Do not roll back by dropping
tables, deleting snapshots or resetting the raw checkpoint. See the deployment
status above for the current AWS state and completed live validation.
# Additive sales-channel rollout

`source_name` and nullable `sales_channel` are appended to order snapshots and
exposed by the current-order Silver view. Existing raw payloads yield nulls;
source-only orders are not assigned inferred channel names. Items, money,
snapshot identity and winner selection are unchanged. Transformation version is
`shopify-api-bronze-athena-v2-channels`. An unfinished v1 batch must be reconciled
before upgrading; already published v1 batches remain immutable.

See [CHANNEL_ROLLOUT.md](CHANNEL_ROLLOUT.md) for deployment order, approved
backfill scope, operational safeguards, costs, and rollback.
