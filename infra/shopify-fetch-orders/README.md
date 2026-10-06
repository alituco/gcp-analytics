# Shopify raw orders — AWS setup handoff

## Scheduled capture batch splitting

Scheduled ingestion groups complete order pages into separate completion manifests
before reaching Bronze's existing bounds: 100 order/item raw files, 1,000 orders,
5,000 items, 1,000 financial continuation files, and 50 MB decompressed per batch.
Each order's line-item, financial and fulfillment continuations stay with its
parent page. A 501-order financial capture therefore produces two loadable
manifests, rather than publishing a rejected 101-file manifest.

All manifests use the existing completed prefix and existing schema. The result
includes aggregate counts plus `completionUris` and `batchCount` when split;
`completionUri` points to the last batch. The fetch checkpoint references that
last batch and advances only after **all** batches are saved. If a later batch
fails, earlier complete batches can be loaded, and retry replays the unchanged
window. Existing latest-snapshot selection deduplicates replayed orders. Manual
backfill/refresh callers retain their single-manifest contract; oversized chunks
now fail before publication and must be retried using smaller selected groups or
an operator-reviewed smaller date chunk. A single order-page group exceeding
these bounds fails closed without publishing or advancing progress.

Deploy the updated fetcher package (including `batch_writer.py`) using the
existing guarded deployment process. The deployed Bronze reader is already
compatible; no new AWS resources, table schemas, IAM grants, or schedule changes
are needed. The six-hourly UTC schedule and its retry policy stay unchanged.
Splitting adds S3 completion writes and, for large windows, additional normal
Bronze reconciliation queries; existing query scan guards still apply. Keep the
Bronze ten-manifest processing limit in mind when clearing a large backlog.
Rollback to the prior fetcher remains compatible with saved manifests but loses
the oversized-window protection. This change itself performs no deployment,
backfill, AWS query, or permission update.

Validation: `python3 -m unittest discover -s infra/shopify-fetch-orders/tests -q`.
The regression tests pass generated captures through the actual Bronze reader,
check 501-order splitting and nested line pagination, and verify that a later
completion failure leaves the checkpoint unchanged for retry.


## Scheduled financial history — October 4, 2026

`FINANCIAL_HISTORY_ENABLED=true` makes the existing scheduled fetcher collect
complete sales-agreement history alongside order/item snapshots. It reuses the
historical collector: the first agreement/sales page is embedded in the order
response and every continuation is listed in `financialObjects`. The completion
manifest records `financialHistoryVersion: 1`, `agreementCount`, and `saleCount`.
Orders with no agreements have explicit complete-empty history. Missing pages,
repeated IDs/cursors, changed parent versions, failed requests or exhausted
request/time budgets prevent completion publication and checkpoint advancement.

The flag defaults to false and is independent of `FULFILLMENT_HISTORY_ENABLED`.
When enabled it also enriches the existing rotating fulfillment-refresh captures
with financial history; this gradually checks older orders using the existing
schedule. It does not imply that historical coverage has been backfilled.
No new secret, table, IAM permission, Shopify scope or schedule is required.
Artifacts remain in the existing authorized landing/control prefixes. The order
batch size becomes five when financial capture is enabled to bound Shopify query
cost; existing request limits, retries and Lambda deadlines still apply.

Deploy compatible consumers and add existing-table columns before enabling
capture. See [financial rollout and rollback](../shopify-financial-rollout/README.md).
Disable only the financial gate to roll back capture; retain stored history and
the existing fulfillment feature. Extra API requests increase invocation time
and raw-object requests/storage; monitor the bounded rollout ledger and regular
CloudWatch execution durations. Local validation:

```bash
python3 -m unittest discover -s tests -q
```

For a standalone document to send to an administrator, use
[ADMIN_SETUP.md](ADMIN_SETUP.md). It includes both roles' complete trust and
permissions policies, the existing secret ARN, and the requested confirmation checklist.

## Fulfillment history — October 1, 2026 implementation

`FULFILLMENT_HISTORY_ENABLED=true` opts the existing fetcher into detailed
fulfillment capture. An absent/false flag preserves the deployed order/item
contract and makes no additional fulfillment API requests. Deploy compatible
Bronze and serving consumers first, deploy fetcher code with capture disabled,
then enable the flag after a small verified pilot. The existing orders tables
receive the complete fulfillment snapshot; no fulfillment-specific Glue tables,
S3 table prefixes, IAM grants, or secrets are required for this extraction.
For completed live deployment, backfill and exact raw-to-Neon validation results,
see the [October 1 rollout record](../shopify-fulfillment-rollout/README.md).
Retain the operator's detailed deployment/run audit outside the repository.

The collector reads the order's entire available fulfillment set, including
cancelled and split shipments; each fulfillment's status, status display,
creation/update/transit/delivery/estimated dates, quantity, and tracking list;
all fulfillment items with quantities and existing order-item IDs; and all
shipment events with status and occurrence/creation/estimated dates. It never
requests location details or fulfillment work assignments. Existing `read_orders`
and `read_all_orders` scopes cover this history. Both daily/incremental capture
and historical batches use the same collector.

`Order.fulfillments` is an array with a truncating `first` argument, not a cursor
connection. The collector reads up to 250 summaries and requires
`fulfillmentsCount.precision=EXACT` and an identical count. More than 250
fulfillments, a missing count, repeated IDs/cursors, changed order or fulfillment
versions, a failed request, or item quantities that disagree with the fulfillment
total stop publication. No truncated batch is marked complete. Fulfillment items
and shipment events are fully cursor-paginated; events use ID ordering. Summary
IDs/versions are re-read after collecting children. Shopify is not a transactional
snapshot API: later independent event changes are captured by the recurring
refresh, even when the parent order's timestamp stays unchanged. Missing dates
remain JSON null.

The existing `contractVersion: 1` and `objects` order/item artifacts stay intact.
An enriched completion manifest adds:

- `fulfillmentHistoryVersion: 1` and `fulfillmentObjects`.
- `fulfillmentOrderCount` (including orders with zero fulfillments),
  `fulfillmentCount`, `fulfillmentLineItemCount`, and `fulfillmentEventCount`.
- Each artifact descriptor contains the compressed byte length and SHA-256.

One extra gzip object per order is saved beside the existing pages as
`<run-id>-fulfillment-page-NNNN.json.gz`. Its `kind` is `fulfillment_history`,
`fulfillmentCaptureComplete` is true, and `response.data.order` contains the
complete fulfillment list, including explicitly empty lists. Child collections
use `{nodes: [...], pageInfo: {hasNextPage: false, endCursor: null}}`. These are
assembled snapshots, explicitly marked `responseFormat:
assembled_fulfillment_snapshot`, with `query: null` and `queryProvenance` recording
the summary, detail and continuation queries. They are not presented as one
literal GraphQL response. Capture time, shop, run/batch identity, API version and
order version accompany every artifact. New raw `capturedAt` values use UTC
millisecond precision to distinguish captures within the same second. Existing
whole-second captures remain valid; window, completion and checkpoint timestamps
keep their existing precision. No credentials or access tokens are saved.

### Recurring child refresh on the existing schedule

When fulfillment capture is enabled, each successful existing `ingest_orders`
invocation also attempts **one** bounded fulfillment refresh batch. This uses the
same Lambda and existing four daily invocations; it creates no additional AWS
schedule. Normal steady state produces at most four ordinary completion
manifests plus four refresh manifests per day, below the existing Bronze
worker's ten-manifest daily batch limit. Retries, manual invocations and catch-up
can add manifests; monitor the Bronze backlog instead of treating eight as a
hard daily ceiling.

A refresh selects up to 15 orders from an independent rolling scan of the last
30 created days, 15 from the entire available created-order history (floor
2000-01-01), and 20 from the oldest checked unfinished-shipment watchlist.
Overlaps are deduplicated, yielding at most **50 orders per invocation**. The
watchlist includes newly captured unfinished shipments, and drops digital/nonshipping
and fully delivered orders. Cancelling an order suppresses only the fallback for
unfulfilled work: its existing physical shipments remain watched until those
fulfillments are delivered, cancelled or otherwise terminal. `displayStatus: DELIVERED` is
terminal even when Shopify supplies no `deliveredAt` timestamp; the stored date
stays null, and split orders remain watched if another shipment is unfinished. There is no age cutoff that
silently discards an open shipment. The refresh API instance has its own
300-attempt limit and always obeys the Lambda deadline. If fewer than 120 seconds
remain, newly observed watchlist seeds are saved, the refresh returns `deferred`,
and scan cursors do not advance.

These are rolling scans, **not a daily re-read of every historical order**.
At four invocations per day the historical lane advances at most 60 orders per
day; its sweep duration depends on the available order count, retries and
remaining execution time. Recently completed orders receive the additional
30-day scan, and selected unfinished shipments are refreshed first by oldest
check time. Historical backfill must establish initial coverage; monitor
`recentCycleComplete`, `historicalCycleComplete`, and each scan's
`cycleCompletedAt` rather than claiming an arbitrary daily/weekly full-history
refresh guarantee.

Progress lives only in the existing authorized control prefix at
`_control/fulfillment-refresh-state.json`. A pending order-ID selection and its
next cursors are retained before raw writes. A failed capture retries the same
selection; current cursors advance only after a complete raw manifest. Every
control write uses conditional creation or ETag compare-and-swap. The initial
watch-seed merge retries at most three times against freshly read state to
preserve concurrent operator seeds, pending selections and cursors. Later
selection/completion conflicts still fail without advancing progress, preventing a
stale invocation from overwriting another writer's progress. An overlapping
invocation or a failure after raw completion can retain another valid snapshot
before its final control update loses a race; downstream latest-capture
selection must make such replay harmless. The ordinary fetch watermark is not
read or changed by the refresh module.

If an order disappears or is inaccessible after discovery, the refresh records
`lastUnavailableOrderIds`, returns `complete_with_unavailable_orders`, and sets
`selectedCoverageComplete: false`. Missing selected IDs remain on the watchlist
with their attempt time rotated; a search omission never proves deletion or
silently discards a previously watched order. A completed discovery sweep alone therefore
does not prove every selected order was recovered. Unrequested or duplicate
orders abort before the batch can publish. A watchlist over 10,000 entries or
control state over 3 MB fails for operator review, rather than silently dropping
entries. Monitor `fulfillmentRefresh.status`, `watchOrders`, unavailable-order
counts, API/time failures, and ordinary/refresh manifest consumption together.

For a new fulfillment historical run, use a new backfill ID and
`run_lambda_backfill.py --fulfillment-history --skip-financial-history`.
Fulfillment runs default to **one local day per chunk**; `--chunk-days 1|7` can be
set explicitly. The event equivalents are `fulfillment_history: true`,
`financial_history: false`, and `chunk_days: 1`. These options are pinned in the
immutable run identity, so replaying an old financial run cannot be mistaken for
new fulfillment coverage. The legacy defaults still collect financial history
in seven-day chunks. The legacy request cap is 300; enabling the fulfillment gate defaults to a
1,200-attempt ceiling, configurable downward with `SHOPIFY_MAX_API_REQUESTS`.
The remaining-time guard always applies; large days fail closed for review. Dates as early as 2000 are accepted for a
separate pre-2024 boundary run, subject to the existing maximum ten-year range.

Use a fixed cutoff, begin ongoing capture, pilot recent completed/partial/split
and cancelled fulfillments, then backfill January 2024 through the cutoff and
inspect older orders that may have fulfillments inside the reporting period.
For the in-progress current store-local date use incremental/refresh capture;
manual historical chunks require fully elapsed local dates. Root and per-chunk
verifiers download fulfillment artifacts and recheck checksums, encryption,
counts, parent IDs/versions and explicit complete/zero captures. Completed chunks
are replayable; an ambiguous running claim requires explicit reconciliation.
The separate `backfill_orders.py` recent 60-day tool also accepts
`--fulfillment-history` and verifies these artifacts.

After a completed historical run, explicitly seed unfinished historical
shipments into the existing watchlist; otherwise they enter via the slower
historical scan. `seed_fulfillment_watchlist.py --profile dev --run-id <id>`
re-verifies the immutable root, every chunk and every raw artifact, then previews
candidate watchlist additions. Add `--apply` to perform the authorized control
update. `--root-manifest-key <key>` is equivalent; `--manifest-key <key>` accepts
a verified ordinary or selected/current-day completion manifest for cutover
seeding. No Shopify credentials or new AWS permissions are needed.

Seeding preserves pending selections, scan cursors and existing watch timestamps.
It conditionally adds missing candidates, retries ETag conflicts against freshly
read state, and records the source manifest hash. Replaying an already seeded
source makes no writes and cannot re-add a shipment that completed afterward.
Seed markers now carry `criteriaVersion: 2`, which keeps active physical
fulfillments even after their order is cancelled. Rerun the same verified source
with `--criteria-version 2 --apply` to upgrade a legacy marker: the source hash
must match, prior marker details remain in `priorCriteria`, and candidates are
added with the same CAS protection without replacing existing watch timestamps
or scan progress. Subsequent version-2 replays make no writes. An upgrade may
re-add an old candidate whose shipment completed since that capture; the next
refresh checks its current Shopify state before removing it again.
Capacity guards fail before writing instead of dropping candidates. Review the
preview if historical data lacks delivery confirmation for many completed orders;
a null delivery date with an unknown/in-transit display status can produce a
large candidate set, while explicit `DELIVERED` display statuses are excluded.
A fully completed `run_lambda_backfill.py` replay also re-verifies every artifact
and reuses its authoritative root manifest if identity, versions, batch references
and counts agree. Its new replay audit keeps current verification/checkpoint/code
observations separate from the original completion audit; conflicting roots are
never overwritten.

This adds roughly two summary calls per order, one detail call per fulfillment,
and any child continuation calls; budget additional Lambda runtime, S3 objects,
and Shopify query cost. API retry policy remains bounded exponential backoff on
409/429/transient 5xx/throttling for read-only GraphQL requests. Existing scheduling/timezones remain as configured;
no webhook installation is necessary. Historical API data reflects what Shopify
still exposes, rather than recovering deleted records or past snapshots that were
never captured. Order-count metrics must deduplicate split shipments and define
cancelled/partial status rules using the store timezone.

Rollback: first disable the fulfillment gate, then restore the verified prior
Lambda ZIP if needed. Leave completed immutable raw artifacts and additive
consumer columns in place. Do not restore old ingestion checkpoints or reuse a
backfill ID with different feature options. Validate with:

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
python3 -m py_compile infra/shopify-fetch-orders/src/*.py infra/shopify-fetch-orders/*.py
```

## Current status — September 23, 2026

### Manual historical Lambda backfill (September 24 update)

`handler.lambda_handler` now accepts the explicitly confirmed `backfill_orders`
mode in addition to the unchanged scheduled `ingest_orders` and `manual_api_test`
modes. Shopify's installed app has granted `read_orders` and `read_all_orders`;
the 60-day interval of the earlier script was not this app's access limit.

The historical request is **January 1, 2024 through July 22, 2026 inclusive** in
`America/Chicago`, matching the export's store-local dates. Its UTC interval is
`[2024-01-01T06:00:00Z, 2026-07-23T05:00:00Z)`. Canonical seven-local-day chunks
respect daylight saving time. One chunk runs per invocation, with the existing
300-second timeout and 300-request safety limit; very large chunks fail closed
for operator review rather than silently dropping rows.

`run_lambda_backfill.py` deploys **code only**, preserving the function's role,
environment, timeout, memory, incremental anchor, checkpoint and enabled schedule.
It saves a verified rollback ZIP outside the repo, publishes a numbered Lambda
version, and pins manual calls to it. It invokes the existing manual API smoke
test, drives chunks serially by default (or at most three concurrently with
`--workers 3`) and downloads every completed chunk to verify
checksums, AES256 encryption, range, unique order/line/sale IDs and counts. No
Athena queries, new AWS resources, IAM changes, scheduler writes, SQS or ECR.

Raw files and completion manifests are under the existing authorized
`raw/landing/shopify/dbac/_backfills/<backfill-id>/` prefix. Isolated run/chunk
state is under `_control/backfills/<backfill-id>/`, where the role already has
read/write/list access. Neither the regular `_control/fetch-state.json` nor the
regular `_control/completed/` prefix is written by backfill code. Bronze's daily
discovery ignores this manual backfill; loading it into bronze is a separate step.

Each chunk claims its state with `IfNoneMatch`, then marks success using `IfMatch`.
Replaying a completed chunk issues **no Shopify queries or raw writes**. An
incomplete or ambiguous claim is never stolen or automatically retried. Inspect
its raw manifest and Lambda logs before any explicit recovery. The run identity
prevents reusing a run ID with different dates; canonical chunk boundaries prevent
overlap within a run. A root `manifest.json` is published only after all chunks
are verified. On interruption resume the same ID; already completed chunks are
read back, not extracted again. A completed root manifest must not be overwritten.

Historical order pages additionally include dated sales agreements and their
product/shipping/adjustment amounts, tax/discount allocations and refund IDs,
creation/processing dates and totals. All agreements, sales and line-item
connections are paginated with duplicate/cursor and parent-version checks.
Financial continuation pages are referenced separately in `financialObjects`;
the existing `objects` list remains order/item-only for bronze compatibility.
As of October 4, the financial-enabled Bronze consumer validates these fields
and stores the whole history on existing order rows. Scheduled ingestion opts
into the same extraction with `FINANCIAL_HISTORY_ENABLED=true`; financial
capture is no longer restricted to manual backfills. Existing published legacy
batches are immutable and need a newly identified enrichment capture for reuse.
No separate financial-event table is required for this inline path. Capturing
events does not itself change dashboard accounting or establish report parity.
These are current snapshots and the API's available event history, not a guarantee
of an exact analytics match or visibility into deleted historical orders.

Example (generated audit directory must stay untracked):

```bash
python infra/shopify-fetch-orders/run_lambda_backfill.py --apply --deploy \
  --expected-code-sha256 CURRENT_LAMBDA_HASH \
  --start-date 2024-01-01 --end-date 2026-07-22 \
  --backfill-id A_NEW_32_CHARACTER_HEX_ID --audit-dir /tmp/shopify-history-audit \
  --max-chunks 1
# Resume after the verified pilot: omit --deploy/--max-chunks, supply the new
# code hash and same backfill ID, and use a fresh audit directory.
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -q
python3 -m unittest discover -s infra/shopify-raw-to-bronze/tests -q
```

Costs are Lambda runtime and S3 reads/writes/storage, plus Shopify API rate-limit
usage. No Athena scanning. A schedule that naturally runs during a long backfill
may advance the incremental checkpoint independently; the operator records this
instead of overwriting or restoring the checkpoint. Rollback is a code-only
deployment of the saved ZIP under the usual revision checks; incomplete backfill
data can remain isolated. Any deletion or manual claim reset requires approval.

#### Verified historical run — September 24, 2026

The authorized deployment and all 134 chunks completed successfully. Every raw
object was read back and verified; every chunk's order and item counts also match
the corresponding dates in `orders_export_1.csv` plus `orders_export_2.csv`.

| Field | Result |
| --- | --- |
| Backfill ID | `f9a5185052e34f57a14a6c5ebe542dfe` |
| Local dates, inclusive | January 1, 2024–July 22, 2026 (`America/Chicago`) |
| Orders / line items | 17,405 / 24,590 |
| Dated agreements / sales records | 17,716 / 39,706 |
| Verified chunks / compressed raw files | 134 / 4,347 |
| Compressed raw bytes | 11,531,771 |
| Shopify GraphQL requests / query cost units | 4,481 / 141,227 (not dollar costs) |
| Published Lambda version | `1` |
| Deployed code SHA-256 (base64) | `EiK1DMNXori/7S4DKUpO4T0HxJ75YclFE4HpAmqDczU=` |
| Root manifest | `s3://gcp-lake-dev/raw/landing/shopify/dbac/_backfills/f9a5185052e34f57a14a6c5ebe542dfe/manifest.json` |
| Completed at UTC | September 24, 2026, 22:44:40 |

The incremental checkpoint was byte-for-byte unchanged. Its enabled schedule,
environment, role, timeout and memory were preserved. Comparing the rollback ZIP
to this package confirmed identical scheduled order/line queries, date-window
logic, storage implementation and incremental entry point. The existing shared
`collect_batch` refactor is covered by incremental regression tests. All **49 raw
ingestion/backfill tests and 31 bronze tests** pass. The live manual API smoke
test succeeded, and an actual historical chunk passed the existing bronze parser
locally with 112 orders / 163 items. Replaying the first completed chunk made no
Shopify extraction calls and wrote no duplicate raw objects.

No Athena queries or bronze database writes were performed. This history is
verified **raw S3 data**, not yet published into bronze or silver.

#### Verified July remainder — September 24, 2026

An additional authorized run covers **July 23–31, 2026 inclusive**, in
`America/Chicago`: `[2026-07-23T05:00:00Z, 2026-08-01T05:00:00Z)`.
Run `235498ae102b416185a2ffa09652bd5d` used the same deployed Lambda version `1`
without redeployment. Both chunks were read back and verified:

- **162 orders / 261 line items**, matching the CSV counts for both chunks.
- **164 dated agreements / 452 sales records**.
- **44 compressed raw files / 113,797 compressed bytes**.
- **46 Shopify GraphQL requests / 1,378 query cost units** (not dollar costs).
- Completed at **2026-09-24 23:01:53 UTC**.
- Root manifest:
  `s3://gcp-lake-dev/raw/landing/shopify/dbac/_backfills/235498ae102b416185a2ffa09652bd5d/manifest.json`.

This extends the historical extraction continuously through July 31 and closes
the gap before the earlier 60-day pull, which begins July 26 UTC (July 25 evening
Central). Overlapping orders between manual runs are intentional snapshots;
downstream consumers must deduplicate rather than sum both runs indiscriminately.
The regular checkpoint remained byte-for-byte unchanged; the schedule and
Lambda environment were unchanged. All 49 ingestion/backfill and 31 bronze tests
passed again. No Athena queries or bronze writes were performed.

### Separate manual 60-day backfill

`backfill_orders.py --apply` runs locally with boto3 and the operator's configured
AWS profile. It reads the deployed Lambda configuration and existing Secrets
Manager credential; it does not deploy code, change IAM, modify schedules, or
write the regular ingestion checkpoint. Account, shop, bucket and region are
validated before extraction. No Athena queries are used.

With explicit user authorization, `--credentials-env scratch/shopify/.env`
uses only the local Shopify client ID and secret instead of Secrets Manager.
This option requires `python-dotenv`, disables variable interpolation, and does
not load AWS credentials or configuration from that file. Both the standard
`SHOPIFY_CLIENT_SECRET` and the existing local `SHOPIDY_SECRET` spelling are
supported. Secret values never appear in logs or S3 artifacts.

The fixed interval is `[start time minus 60 days, start time)` in UTC, selected by
Shopify `createdAt`, not `updatedAt`. It retains the same order/line fields as
incremental ingestion, including cancelled/test orders with their flags and
aggregate refund amounts, not separate refund or payout transactions. Order
values are current snapshots, not historic values as of the order date.

Data is isolated under:

```text
s3://gcp-lake-dev/raw/landing/shopify/dbac/_backfills/<run-id>/
  received_date=YYYY-MM-DD/<batch-id>-page-NNNN.json.gz
  completed/<batch-id>.json
  manifest.json
```

Each of 60 contiguous daily chunks uses created-at sorting with full order and
line-item pagination, existing bounded API retries and a 300-attempt daily cap.
Every saved page is downloaded and checked for its hash, encryption, identity,
created-at bounds, duplicate IDs and counts. The root manifest is written only
after all chunks verify, and is itself read back. A failure leaves partial files
without a root manifest: consumers must ignore those runs. Reruns use new UUIDs;
there is no automatic resume. Deduplicate against regular ingestion by shop,
order ID and update timestamp before downstream use. Do not recursively ingest
backfill files as regular incremental batches.

Use a Python environment with `boto3` (and `botocore[crt]` for AWS login-session
profiles), then run:

```bash
python infra/shopify-fetch-orders/backfill_orders.py --apply --profile default
# Only when explicitly authorized to use the local Shopify credentials:
python infra/shopify-fetch-orders/backfill_orders.py --apply --credentials-env scratch/shopify/.env
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -q
```

Existing operator access must permit Lambda configuration reads, the configured
secret read, S3 bucket-location/control reads and isolated backfill Put/GetObject.
Permission denial stops execution; this script never grants permissions. Costs
are Shopify API usage and S3 storage/PUT/GET, not Athena scanning or Lambda compute.
Rollback is to exclude the run's root manifest from downstream processing;
deletion of its exact prefix requires separate approval. Existing progress and
other ingestion runs are unaffected. The 60-day interval is this script's chosen
range, not the installed app's access limit: `read_all_orders` is now confirmed.
Oldest chunks run first, with both endpoints fixed when the script starts.

The initial attempted run stopped at Secrets Manager with `AccessDeniedException`
for the operator's configured identity, before any Shopify request or backfill
S3 write. No checkpoint or schedule was changed. The Lambda runtime's secret
access does not grant secret access to the local operator. Completing this path
requires an administrator to grant the operator scoped access to the existing
secret, or a separately approved authentication/execution path. The user then
explicitly authorized using the existing local Shopify credentials file; this
does not change AWS permissions or the deployed Lambda.

The authorized local-credential run completed and verified successfully:

| Field | Verified result |
| --- | --- |
| Run | `9dfc7047954d43aeb3066af8e6c849ca` |
| Created-at UTC interval | `2026-07-26T00:07:56Z` inclusive through `2026-09-24T00:07:56Z` exclusive |
| Orders / line items | 1,166 / 1,842 |
| Daily chunks / raw files | 60 / 146 |
| Compressed raw bytes | 404,203 |
| GraphQL requests / query cost units | 146 / 2,675 (not dollar costs) |
| Regular checkpoint | Read back unchanged; no backfill checkpoint writes |
| Manifest | `s3://gcp-lake-dev/raw/landing/shopify/dbac/_backfills/9dfc7047954d43aeb3066af8e6c849ca/manifest.json` |

Every raw file and completion manifest was read back and verified. No Lambda
deployment, schedule mutation, IAM change, database import, or Athena query was
performed. The backfill's code and tests are local source changes only.

### Scheduling setup — waiting on operator PassRole permission

The scheduler role and its scoped Lambda invoke permission were verified. The
operator attempted to create a **disabled** six-hour recurring schedule, but
AWS rejected `CreateSchedule` because user `Ali-Altaraif` lacks `iam:PassRole`
on `gcp-shopify-fetch-orders-scheduler-role`. No schedule was created, enabled,
or tested. No IAM permissions were changed to work around the denial.

Successfully configured before that denial:

- Lambda asynchronous execution: two function-error retries, maximum event age
  3,600 seconds. This applies separately from Scheduler delivery retries.
- Function-scoped CloudWatch alarms for `Errors`, `Throttles`, and
  `AsyncEventsDropped`: Sum >= 1 over five minutes, missing data not breaching.
- `InvocationDroppedCount` alarm for Scheduler's `default` group. AWS exposes
  this metric per group, so this alarm also includes other schedules in that
  group. Its name and description explicitly identify that scope.

These are console alarms with no email/SNS actions. No DLQ or failure
destination has been configured. Exhausted invocation retries are visible in
logs/metrics; the next successful ingestion resumes the persisted checkpoint.
An outage longer than a day needs successive catch-up invocations, as described
below. Alarms incur normal CloudWatch charges.

An administrator must attach the scoped permission in
[iam/operator-pass-scheduler-role.json](iam/operator-pass-scheduler-role.json)
to the **operator user or its group**, not the runtime/scheduler role. It permits
passing only this role and only to `scheduler.amazonaws.com`. The failed AWS
request named this specific missing permission. Other scheduler management
permissions will be evaluated again on retry; no broader IAM access is requested.

`configure_schedule.py` implements separate phases:

```bash
python3 infra/shopify-fetch-orders/configure_schedule.py prepare
python3 infra/shopify-fetch-orders/configure_schedule.py test
# Observe the one-time scheduled run in CloudWatch and locate its new S3 manifest.
python3 infra/shopify-fetch-orders/configure_schedule.py enable \
  --verified-completion-key 'raw/landing/shopify/dbac/_control/completed/<scheduled-test-run>.json'
```

`prepare` validates the account, function, destination, and scheduler trust/invoke
policy; configures retries/alarms; then creates the recurring schedule disabled.
It refuses to overwrite an existing recurring schedule. Rerun after the PassRole
grant to complete the interrupted setup. `test` creates a one-time invocation
roughly two minutes ahead with automatic schedule deletion after completion.
Keep the recurring schedule disabled until the one-time run has been correlated
with a new successful ingestion in CloudWatch/S3. `enable` reruns the S3 verifier
against the supplied manifest and refuses unexpected schedule configuration.
The operator remains responsible for establishing that the supplied manifest
came from the scheduled test, not an earlier manual run.

Planned recurring name: `gcp-shopify-fetch-orders-six-hourly`, group `default`,
region `us-west-1`, expression `cron(0 0,6,12,18 * * ? *)`, timezone UTC, flexible
window OFF. Target input is `{"mode":"ingest_orders"}`. Delivery has three
retries and a one-hour event-age limit. The existing `manual_ingestion` environment
value is the handler's ingestion gate; it accepts this explicit target payload
regardless of whether the caller is an operator or Scheduler. No code change is
required to use the role-backed schedule.

Rollback: use `configure_schedule.py disable` to stop the recurring schedule.
Check for any pending one-time test schedule before considering all triggers
stopped. Keep the Lambda role, checkpoint, and data. This script never creates
IAM grants or edits other schedules. CloudWatch logs remain at 30-day retention.

AWS references: [asynchronous Lambda retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html)
and [Scheduler metrics](https://docs.aws.amazon.com/scheduler/latest/UserGuide/monitoring-cloudwatch.html).

### Manual S3 ingestion

The fetcher now supports `{"mode":"ingest_orders"}` when
`DEPLOYMENT_STAGE=manual_ingestion`. Automatic scheduling is not configured or
enabled. A plain scheduled event is rejected. This section supersedes the
earlier bootstrap and API-only test descriptions below.

Live validation succeeded on September 23, 2026:

| Check | Result |
| --- | --- |
| Initial window (UTC) | Sep 22 23:33:37 through Sep 23 23:31:45, upper bound excluded |
| Initial batch | `76a4f265937541509460772ff8ccc6d7` |
| Initial data | 77 updated orders, 109 line items, 8 gzip JSON files, 24,171 compressed bytes |
| Initial execution | 7.56 seconds, 106 MB used, 8 GraphQL requests, 172 query-cost points |
| S3 verification | Every object hash/size/encoding/encryption checked; counts and checkpoint matched |
| Resume batch | `31837036fa524fdb920a38e292b4a704` |
| Resume behavior | Started at previous checkpoint minus 10 minutes; 2 order snapshots / 2 line items / 1 raw file; conditional checkpoint update succeeded |

The resume batch overlaps the initial capture intentionally; its two orders must
not be added to the initial count as new sales. Counts refer to updated orders,
not orders placed within those dates. Local tests exercise nested line-item
pagination; no live order in these two batches needed an extra line-item page.
The source/durability tests total 26 passing checks. The scheduler remains off.

Source responsibilities:

- `src/handler.py`: explicit invocation modes and sanitized diagnostics.
- `src/shopify_api.py`: existing Secrets Manager credentials and HTTP transport.
- `src/ingestion.py`: GraphQL pagination, raw uploads, completion, checkpoint.
- `deploy_ingestion.py`: account/region/revision-checked deployment and optional
  single synchronous ingestion.
- `verify_ingestion.py`: read-only verification of the actual S3 files.

The first deployment anchors `SHOPIFY_INITIAL_START_UTC` to the previous 24
hours. This timestamp is retained across retries and deployments. Subsequent
runs start at the last completed checkpoint minus ten minutes, never before
the initial anchor, and stop two minutes behind the current time. Each run
advances at most 24 hours; a backlog needs successive invocations. This is
incremental capture from the configured start, not a historical backfill.

Orders are selected by `updated_at` with a fixed inclusive lower/exclusive upper
bound and sorted by `UPDATED_AT`. Every order page and remaining line-item page
is fetched. Each original GraphQL response, query, variables, shop, API version,
run ID, capture time, and window is stored in a gzip JSON envelope under:

```text
raw/landing/shopify/dbac/received_date=YYYY-MM-DD/<run-id>-page-NNNN.json.gz
raw/landing/shopify/dbac/_control/completed/<run-id>.json
raw/landing/shopify/dbac/_control/fetch-state.json
```

Contract v1 selects order identifiers, creation/update/processing/cancellation
timestamps, test/status fields, currencies, original/current totals, subtotal,
discount/tax/shipping/refunded totals, and line identifiers, SKU/title, quantities,
prices, and product/variant references. It excludes customer contact/address
fields. These are raw responses for the selected fields, not every possible
Shopify field. Individual refund transactions and payouts are not ingested.
GraphQL `totalRefundedSet` is an aggregate on the order only. The stored contract
version must change if downstream meaning or selected coverage changes.

The completion record lists each raw object's key, compressed size, SHA-256,
and type, plus order/line/page counts. It is written only after all pages succeed;
only then is the checkpoint advanced. A failed run's files remain for diagnosis
and are ignored by consumers unless a completion record exists. Unique keys and
`If-None-Match` prevent overwriting raw/completion files. Checkpoint updates use
the previously read ETag (`If-Match`), or `If-None-Match` for the first run.
Competing runs can produce duplicate valid batches, but cannot blindly overwrite
progress. Downstream processing must deduplicate by shop, order ID and update
timestamp, attaching extra line pages from the same batch. A checkpoint conflict
fails the invocation; it does not invalidate an already complete manifest.

Missing checkpoints are checked using a permitted control-prefix listing.
AccessDenied is never treated as missing state. A corrupt or mismatched
checkpoint fails closed. An order changing during nested pagination fails the
batch for retry. Shopify is a live API, not a transactionally frozen snapshot;
the overlap captures late updates, but unusually late indexing or permissions
that hide old orders require operational review/replay. Order history visibility
remains subject to the installed app's Shopify scopes.

Read-only GraphQL HTTP 409 conflicts, throttling/server/network errors and
retryable GraphQL errors get up to three bounded retries, waiting 2, 4, then 8
seconds. Every attempt still consumes the request budget and checks remaining
Lambda time. This conflict retry applies only to the ingestion query client;
authentication and S3 conditional writes are unchanged. A persistent conflict
fails without publishing a completed batch or advancing its checkpoint.
Shopify documents 409 as a request/resource conflict, not a guarantee of a
temporary failure; bounded retry here is appropriate because these queries
only read data. The precise cause of a particular 409 still requires investigation.
[Shopify response codes](https://shopify.dev/docs/api/usage/response-codes).
Access failures, other GraphQL errors, partial data,
invalid cursors, search warnings, API-version drift, and duplicate nodes fail.
The job stops before the Lambda deadline or after 300 GraphQL attempts, leaving
progress unchanged. Exhausting those limits repeatedly means the window/page
strategy needs adjustment; it must not skip forward.

Deployment increases this function to 256 MB and a 300-second timeout, sets
only ingestion-related environment values while preserving others, and keeps
the dedicated execution role. No IAM, secret, schedule, bucket policy, Athena,
or database change is needed. Cost is bounded Lambda runtime, Secrets Manager,
S3 requests/storage, and CloudWatch logs. The log group has 30-day retention;
raw data has no new lifecycle/deletion policy.

Validate and deploy only with authorization:

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
python3 -m py_compile infra/shopify-fetch-orders/src/*.py infra/shopify-fetch-orders/deploy_ingestion.py infra/shopify-fetch-orders/verify_ingestion.py
python3 infra/shopify-fetch-orders/deploy_ingestion.py \
  --expected-code-sha256 '<inspected current hash>' --invoke
python3 infra/shopify-fetch-orders/verify_ingestion.py \
  --completion-key 'raw/landing/shopify/dbac/_control/completed/<run-id>.json'
```

The verifier downloads only that manifest, its raw objects, and the checkpoint;
it verifies hashes, compression/encryption metadata, parent references, counts,
and the checkpoint link without printing raw payloads. Verification uses the
operator's authorized read access; the Lambda's role still only needs raw writes
and control-prefix reads/writes. The temporary local downloads are removed when
verification exits.

For rollback, first stop manual invocations and set `DEPLOYMENT_STAGE=bootstrap`
while preserving other environment values. Redeploy the prior source if needed.
Retain raw files, manifests, and checkpoint. Do not remove or move a checkpoint
to force a retry; successful batches may already be consumed. Scheduler retries,
monitoring, failure destinations, and activation are a separate next step.

References: [Shopify orders](https://shopify.dev/docs/api/admin-graphql/latest/queries/orders),
[line items](https://shopify.dev/docs/api/admin-graphql/latest/objects/LineItem),
[S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html).

### Manual API test follow-up

The dedicated runtime role now exists and has been attached to the Lambda. Its
inline policy matches the scoped template. The log group has been created for
the manual test with 30-day retention. The bootstrap inventory and handoff below describe the original
setup; this section records the follow-up work.

The deployed manual test succeeded on September 23, 2026 (request
`f68faf94-237c-4654-b259-5a2f4da1759f`): five orders returned, all paid and
fulfilled, totaling USD 245.30. Both requested and served API versions were
`2026-07`. Query cost was 6 points; Shopify reported 3,994 of 4,000 available
points and a restore rate of 200 points/second. Lambda execution took 6.43
seconds and used 95 MB of its configured 128 MB. CloudWatch received the safe
success/count summary. The first two attempts stopped before Shopify while
diagnosing the existing secret format; the final attempt succeeded after the
reader was adapted. Sixteen local tests passed. S3 access was not exercised.

`src/handler.py` now supports only an explicitly requested `manual_api_test` when
`DEPLOYMENT_STAGE=manual_test`. It reads the existing secret from us-east-1,
exchanges the app credentials for a Shopify token, and requests the five most
recently updated orders. The response includes order IDs/numbers, timestamps,
financial/fulfillment statuses, original and current totals, API version, and
query cost. It excludes customer fields and never logs credentials, tokens,
or order payloads. GraphQL errors, including partial responses, fail the test.

The reader supports both the documented `SHOPIFY_CLIENT_ID` /
`SHOPIFY_CLIENT_SECRET` JSON fields and the existing administrator-created
single-field format where a 32-character hexadecimal client ID is the key and
the client secret is its value. No secret edits or rotation are required.

The test performs no S3 writes, checkpoint changes, backfill, or scheduler work.
`hasMoreOrders` explicitly indicates that this is a sample, not a complete batch.
The existing DBAC landing paths and IAM grants remain in place. A multi-brand
prefix redesign has not been deployed. Scheduled events still fail closed.

Validate locally before deployment:

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
python3 -m py_compile infra/shopify-fetch-orders/src/handler.py infra/shopify-fetch-orders/test_manual_api.py
```

With explicit authorization to deploy/invoke the test, inspect the function's
`CodeSha256` and run:

```bash
python3 infra/shopify-fetch-orders/test_manual_api.py \
  --expected-code-sha256 '<inspected Lambda CodeSha256>'
```

The script checks the AWS account, exact runtime role, shop, current code hash,
and update status; preserves existing environment settings; adds the secret ARN
and explicit secret region; deploys the tested handler; and synchronously invokes
one sample request. Revision IDs protect configuration/code updates against
concurrent modification. AWS failures stop the script. A returned `ok: false`
also fails the script, even though Lambda itself completed the invocation.

Expected incremental costs are one secret read, one short Lambda invocation,
and its logs. There are no Athena queries or recurring jobs. This validates
Secrets Manager and Shopify API access only; S3 writes and full ingestion still
need separate tests. Shopify authentication follows the
[client credentials grant](https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant).

To disable the manual test, set `DEPLOYMENT_STAGE=bootstrap`, preserving the
other environment settings. For code rollback, redeploy the prior bootstrap
handler from Git. Keep the dedicated role and log group; do not restore the
shared AnyConnector role or remove existing data.

### Original bootstrap status

The Lambda **has been created**, but **ingestion is not implemented or enabled**.
This is intentionally a bootstrap placeholder, not a working data pipeline.
It raises `SHOPIFY_INGESTION_NOT_CONFIGURED` if invoked. The user has now supplied
an existing secret ARN in us-east-1; its contents and runtime access have not been
verified. No orders were fetched by Lambda, and no schedule or API
Gateway was created. A separate local read-only Shopify sample fetch succeeded;
that did not write to S3 or activate ingestion.

| Setting | Value |
| --- | --- |
| Account | `377790490017` |
| Region | `us-west-1` (same as the landing bucket) |
| Function | `gcp-shopify-fetch-orders` |
| Function ARN | `arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-fetch-orders` |
| Runtime / handler | Python 3.12, arm64 / `handler.lambda_handler` |
| Bootstrap memory / timeout | 128 MB / 30 seconds |
| Initial brand | `dbac` — Dunn Brothers Alternative Channels |
| Shop | `dunn-brothers-coffee.myshopify.com` |
| Raw destination | `s3://gcp-lake-dev/raw/landing/shopify/dbac/` |
| Planned checkpoint | `s3://gcp-lake-dev/raw/landing/shopify/dbac/_control/fetch-state.json` |
| API version configuration | `2026-07` |

[Open the Lambda console](https://us-west-1.console.aws.amazon.com/lambda/home?region=us-west-1#/functions/gcp-shopify-fetch-orders)

## Updated layout — all ingestion files under Shopify / DBAC

The following is the agreed target layout, **not populated infrastructure**.
Only the Lambda placeholder and existing landing prefix have been created.
The policy/configuration changes below are local source changes, not an AWS deployment.

```text
s3://gcp-lake-dev/raw/landing/shopify/
  dbac/
    received_date=2026-09-23/
      <run-id>-page-0001.json.gz
      <run-id>-page-0002.json.gz
    received_date=2026-09-24/
      <run-id>-page-0001.json.gz
    _control/
      fetch-state.json
      completed/
        <run-id>.json
```

- `received_date` is the UTC ingestion date, not the original order date. Store
  the original Shopify creation/update timestamps inside each response snapshot.
- Each unique run/page file preserves a raw API response. Do not overwrite older
  captures. Pagination may produce multiple files; overlapping fetches intentionally
  capture repeated order snapshots.
- `_control/fetch-state.json` holds the last successfully completed fetch window.
- `_control/completed/<run-id>.json` records the window and exact raw object keys
  for a fully saved batch. Write it only after all pages succeed, then advance the
  checkpoint. Incomplete batches must not advance progress or be processed as complete.
- The future Bronze transformer should use completion records to discover complete
  batches, read only their raw response files, and never parse `_control/` JSON as
  order data. It must reconcile snapshots by shop/order ID and update timestamp.
- There is no separate top-level control prefix. No order/item/product subfolders
  are required for this initial order feed; items remain nested in order responses.

### Resource inventory

| Resource | Name / location | Status |
| --- | --- | --- |
| Fetch Lambda | `gcp-shopify-fetch-orders`, `us-west-1` | Created; placeholder only |
| Dedicated runtime role | `gcp-shopify-fetch-orders-role` | Not created; IAM permission blocked |
| Runtime inline policy | `ShopifyDBACRawIngestion` | Local template; not attached |
| Scheduler execution role | `gcp-shopify-fetch-orders-scheduler-role` | Trust/invoke policy files prepared; not deployed |
| App secret | `shopify/dunn-brothers/client-credentials`, `us-east-1` | ARN supplied by user; values and runtime access not verified |
| Log group | `/aws/lambda/gcp-shopify-fetch-orders`, `us-west-1` | Dedicated log setup pending |
| Landing data and progress | Tree above | No ingestion or checkpoint writes yet |
| Fetch schedule | Every six hours, UTC | Not created; enable only after implementation/testing |
| Raw-to-Bronze transformer | Separate future job | Not created; outside this bootstrap |

The role's trust policy is unchanged. Credentials stay in Secrets Manager, not
S3. Logs stay in CloudWatch. The Shopify folder restriction applies to S3 ingestion
files, including all checkpoint and completion metadata.

### Temporary role — replace before using the function

The existing role below was passed to Lambda solely to allow creation:

`arn:aws:iam::377790490017:role/service-role/anyconnector-webhook-role-w22jojve`

Its policies were inspected before use: it has no inline policies and one
attached logging-only policy. That policy is scoped to **us-east-1**, including
the existing AnyConnector log group. It does **not** permit S3, Secrets Manager,
or logging for the new function in us-west-1. Nothing on that shared role was
changed. **Do not add Shopify permissions to it.** Replace it with the dedicated
role below; do not delete or modify the old role, which may serve another function.

Ali's current identity was denied `iam:CreateRole` and
`secretsmanager:CreateSecret` (also `secretsmanager:DescribeSecret`). Creating
Lambda with the existing limited role was permitted. Those denied operations
did not create a role or a secret.

## Administrator checklist

Perform these steps in account **377790490017**. Lambda, logs, and the landing bucket
are in **us-west-1**; the supplied secret is in **us-east-1**. Commands below assume this package directory is the working directory
and an administrator-authorized AWS CLI session. Check `aws sts get-caller-identity`
first. IAM roles are account-global, not regional.

### 1. Create the dedicated Lambda execution role

Name: **`gcp-shopify-fetch-orders-role`**.

Use [iam/trust-policy.json](iam/trust-policy.json); it allows only the Lambda
service principal to assume the role.

```bash
aws iam create-role \
  --role-name gcp-shopify-fetch-orders-role \
  --assume-role-policy-document file://iam/trust-policy.json \
  --query 'Role.Arn' --output text
```

Expected ARN: `arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role`.

### 2. Use the supplied secret — do not create a duplicate

The user supplied this secret ARN:

```text
arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7
```

Use this secret in **us-east-1**. Do not create the previously proposed
`gcp/shopify/dbac` secret. Its values have not been read or validated. The expected
JSON keys for the future fetcher remain:

```json
{
  "SHOPIFY_CLIENT_ID": "<existing app client ID>",
  "SHOPIFY_CLIENT_SECRET": "<existing app client secret>"
}
```

Ali has the values locally in `scratch/shopify/.env`. That local file currently
spells the secret key `SHOPIDY_SECRET`; copy its **value** into the correctly named
`SHOPIFY_CLIENT_SECRET` key above. Do not commit credentials, include them in
this document, paste them into CLI arguments, or email them back.

The future fetcher must explicitly configure its Secrets Manager client for
`SHOPIFY_SECRET_REGION=us-east-1`, using `SHOPIFY_SECRET_ARN` as the secret ID.
It must not inherit the Lambda's us-west-1 region for this client. S3 and logs
remain in us-west-1. Do not return secret values in chat/email. If a customer-managed
KMS key encrypts this secret, review decrypt access to that key in us-east-1.

### 3. Create the function's log group

```bash
aws logs create-log-group --region us-west-1 \
  --log-group-name /aws/lambda/gcp-shopify-fetch-orders
aws logs put-retention-policy --region us-west-1 \
  --log-group-name /aws/lambda/gcp-shopify-fetch-orders \
  --retention-in-days 30
```

If the group already exists, skip creation and set retention. The runtime policy
does not grant log-group creation; this is deliberately an administrator step.

### 4. Attach the scoped runtime policy

The [runtime policy](iam/runtime-policy.template.json) now contains the exact
supplied secret ARN (no secret-ARN substitution is needed). Apply:

```bash
aws iam put-role-policy \
  --role-name gcp-shopify-fetch-orders-role \
  --policy-name ShopifyDBACRawIngestion \
  --policy-document file://iam/runtime-policy.template.json
```

The policy grants only:

- Write logs to this function's log group.
- Read this one secret; no ability to create or modify secrets.
- Write raw objects under `raw/landing/shopify/dbac/`; no delete permission.
- Read/write checkpoint and completion metadata under
  `raw/landing/shopify/dbac/_control/`, with listing restricted to that prefix.
  The fetcher should explicitly list that prefix when checking for initial state;
  an access-denied error must never be treated as a missing checkpoint.

No Athena, Bronze, other-brand data, or general S3 access is included.
If the bucket or secret uses a customer-managed KMS key, have the key owner add
the necessary key-specific permissions and key-policy authorization (secret
decryption; S3 data-key generation and decryption as applicable). Do not add
wildcard KMS access. Check bucket policies for any additional encryption requirements.

### 5. Replace the temporary execution role

```bash
aws lambda update-function-configuration --region us-west-1 \
  --function-name gcp-shopify-fetch-orders \
  --role arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role
aws lambda wait function-updated-v2 --region us-west-1 \
  --function-name gcp-shopify-fetch-orders
```

This requires `lambda:UpdateFunctionConfiguration` on this function and
`iam:PassRole` on the dedicated role. The latter can be limited with
`iam:PassedToService = lambda.amazonaws.com`. Do not grant Ali general IAM
administration just for this setup; the administrator can perform these steps.

In Lambda configuration, **add** `SHOPIFY_SECRET_ARN` with the ARN from step 2
and `SHOPIFY_SECRET_REGION=us-east-1`,
preserving all existing non-secret environment settings. Do not store the actual
client secret or access token in Lambda environment variables.

Also add these planned path settings without replacing the existing settings:

```text
CHECKPOINT_KEY=raw/landing/shopify/dbac/_control/fetch-state.json
COMPLETION_PREFIX=raw/landing/shopify/dbac/_control/completed/
```

`LANDING_BUCKET=gcp-lake-dev` and `LANDING_PREFIX=raw/landing/shopify/dbac/`
remain unchanged. The local creation script now includes the new path settings,
but does not update the already-created function. The actual fetcher must implement
their behavior before invocation or scheduling.

### 6. Send this completion note to Ali

```text
Account: 377790490017
Region: us-west-1
Role ARN: arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role
Secret ARN: arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7
Secret region: us-east-1
Runtime policy attached: yes/no
Dedicated role attached to Lambda: yes/no
Log group created and retention set: yes/no
SHOPIFY_SECRET_ARN and SHOPIFY_SECRET_REGION added, other environment settings preserved: yes/no
Any customer-managed KMS key requirements: <none, or key ARN/details>
```

## Remaining engineering work — after administrator setup

IAM and the secret alone will **not** activate ingestion. The deployed handler
is still a placeholder. Next steps:

1. Implement/deploy the actual GraphQL fetcher. Read the secret at runtime using
   an explicitly us-east-1 Secrets Manager client;
   obtain store-specific access tokens without logging them. Define and validate
   the order-field contract (GraphQL returns selected fields, not every field).
2. Fetch orders by `updated_at`, initially covering the previous 24 hours with
   a fixed upper bound. Paginate all orders and selected nested connections
   such as line items. Handle API throttling and GraphQL errors, including errors
   returned with HTTP 200. Do not treat partial responses as successful batches.
3. Preserve raw response pages under `raw/landing/shopify/dbac/received_date=YYYY-MM-DD/`
   with unique run/page keys. Record batch completion under the same DBAC root's
   `_control/completed/` prefix, separate from the response payloads. Advance the checkpoint
   only after the full batch is durable; overlap windows and catch up from the
   last successful checkpoint after outages. Bronze must later deduplicate snapshots.
4. Test pagination, time windows, retries, incomplete runs, checkpoint safety,
   and replay. Increase timeout/memory for the real fetcher as needed; configure
   concurrency control before overlapping executions can update one checkpoint.
5. Run one limited manual ingestion, verify S3 output and checkpoint, and check
   logs contain no tokens or customer payloads. No historical backfill is included
   in this bootstrap. Any backfill needs a separately approved window and runbook.
6. Only after validation, create an EventBridge Scheduler schedule for every six
   hours (proposed UTC 00:00, 06:00, 12:00, 18:00). Give its **separate** execution
   role only `lambda:InvokeFunction` on this function. Use the `default` schedule
   group in us-west-1, matching [the scheduler trust policy](iam/scheduler-trust-policy.json).
   Its [invocation policy](iam/scheduler-invoke-policy.json) grants no data access.
   These files are prepared only; no scheduler role or schedule was deployed.
   Agree retry/event-age limits,
   failed-invocation handling, and alerts before enabling. API Gateway is not needed.

No Scheduler retry policy, Lambda async failure destination, or alarms have been
configured at bootstrap. The placeholder deliberately fails if invoked; do not
attach automatic invokers yet. A later Bronze transformer is outside this setup
and has not been created. New brands can reuse the implementation later but need
explicit shop/secret/prefix configuration and appropriately extended IAM scopes;
tokens must not be reused across shops.

## Source, validation, recreation, and rollback

Source is isolated on branch `ali/shopify-fetch-orders-bootstrap`. No existing
application or ingestion function was modified. No PR or merge is part of this task.

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile src/handler.py create_bootstrap.py
```

The bootstrap test verifies that every invocation fails closed and does not echo
its input. Layout tests ensure configured progress paths and S3 object permissions
stay under the Shopify/DBAC landing root. They do **not** test Shopify ingestion
because none is implemented yet.

`create_bootstrap.py` requires the AWS CLI and standard-library Python only. It
checks the account and bucket region, packages the handler in a temporary directory,
creates the function and waits for Active. It never changes existing functions,
IAM policies, secrets, or schedules. If the function already exists, creation fails
rather than overwriting it. Only use it if recreating a missing bootstrap:

```bash
python3 create_bootstrap.py \
  --role-arn arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role
```

Verify AWS status without invoking the placeholder:

```bash
aws lambda get-function-configuration --region us-west-1 \
  --function-name gcp-shopify-fetch-orders \
  --query '{Name:FunctionName,State:State,Role:Role,LastUpdateStatus:LastUpdateStatus}'
```

For rollback, leave the bootstrap unscheduled. If removal is requested, remove only
this new Lambda after confirming no invokers were added; never delete the temporary
shared role or existing landing data. After actual ingestion is enabled, disable
its schedule first and retain raw data/checkpoints for investigation before rolling
back code. Deployment archives and credentials must not be committed.

Without invocations, this bootstrap creates no ingestion/storage workload.
Later costs include Secrets Manager storage/API use, Lambda execution, S3
requests/storage, logs, and Scheduler. Monitor page counts/runtime and storage
growth before expanding to more shops or historical data.

AWS reference: [Lambda execution roles](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html).
# Channel enrichment rollout (September 25, 2026)

The order query now requests `sourceName` and
`channelInformation.channelDefinition.channelName`. Both daily ingestion and
historical backfills use this query. No customer fields, extra Shopify scopes,
IAM changes, checkpoint changes, or schedule changes are needed for fetching.
Historical raw must be fetched again; use fresh backfill IDs, not completed old
IDs. `run_lambda_backfill.py --newest-first --workers 1` processes the same
resumable seven-day windows in reverse order. September 2026 is the initial
pilot, followed by older history through January 2024. Only completed local
days are included. Historical captures reflect current API state, not the state
as of the historical order date. Never overwrite previous raw/completion files.
See `../shopify-raw-to-bronze/CHANNEL_ROLLOUT.md` for migration and validation.

## Customer capture deployment companion

The existing function also supports an independently scheduled
`sync_customer_data` mode. See [customer capture](../shopify-customer-capture/README.md)
for its storage, schedule, restricted Neon writer, tests, backfill and rollback.
Deployments must include that package and its pinned Python dependencies; older
source-only ZIP builders do not include this mode's dependencies. The customer
rollout builder preserves the deployed order/financial/fulfillment modules.
