# Rusty Taco Silver Materialization

This package preserves the existing logical transformation views and
materializes their cleaned output into physical Athena Iceberg tables.

For the complete upstream/downstream map and the live deployment audit, see
[Rusty Taco Data Pipelines](../../docs/data-pipelines/rusty-taco.md). For table
definitions and dependency families, see the
[Rusty Taco Athena catalog](../../docs/athena/rusty-taco-table-catalog.md).

## Deployed-state warning

The checked-in configuration targets `rusty_validation_store_day_v2`. During
the 2026-08-05 read-only audit, the deployed `us-west-1` Lambda still had
`TARGET_AGGREGATE_TABLE=gcp_silver.rusty_validation_store_day_v1` and the v1 S3
location. The backend validation service also reads v1 by default. V1 was
current through 2026-08-04, while v2 was current only through 2026-08-03.

The November 11, 2026 repair explicitly retained the deployed v1 target and
location. Its code-only deployment does not promote the checked-in v2
configuration. This README describes that desired configuration except where
it explicitly labels a live-state finding; use `deploy-code.sh` to preserve
the existing configuration when repairing the deployed writer.

## November 2026 refresh repair

The November 11 investigation confirmed the deployed Lambda and application
both use the v1 aggregate. Checks were current through November 10; items and
the validation aggregate stopped at November 2. Daily `merge_items` executions
from November 4 through November 11 failed with `INTERNAL_ERROR_QUERY_ENGINE`
during roughly 180 seconds of planning and zero bytes scanned. The preflight
passed. A differential distributed EXPLAIN reproduced the failure with the
receipt-context self-join and planned successfully with context disabled.

The November 11 production repair added the nullable `item_context_snapshot_id`
column and deployed the writer as a code-only update. Core reconciliation and
aggregate publication no longer resolve parent context. A separate bounded
enrichment mode uses one source branch and receipt
arrays instead of repeating the nested source view through a self-join.
No webhook endpoint, schedule, IAM policy, secret, source view, or aggregate
target was changed. Future deployments must verify the nullable string column
is present before deploying this writer.

### Native acceptance evidence — November 11, 2026

Native acceptance used isolated Iceberg copies. No
production table, Lambda, schedule, IAM policy or application was changed.

| Check                                                      | Result                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Reproduce deployed item MERGE planner failure              | Failed before scanning, matching the daily incident                               |
| Repaired normal rolling-window plan, October 7–November 11 | Succeeded in 99.9 seconds, zero bytes scanned                                     |
| November 3–10 source preflight                             | 109,325 rows preserved; unique normalized keys; complete receipt snapshots        |
| Eight-day check refresh and verification                   | 21,197 checks; every persisted core field matches the existing current check fact |
| Independent store/date check comparison                    | All 167 store-days match source counts, unique keys and sales                     |
| Eight-day item refresh and verification                    | 109,325 items; exact keys, counts, sales and quantity of 147,232                  |
| Aggregate publication and verification                     | All eight validation flags pass across 167 store-days                             |
| November 3 enrichment                                      | 7,234 linked, 5,933 standalone, one unknown; core checksum unchanged              |
| Repeat core refresh over existing enriched rows            | Exact parent-context and snapshot checksum preserved                              |
| Seven-day enrichment, November 4–10                        | 96,157 rows; 83.6 seconds; core checksum and freshness unchanged                  |

Key query IDs are `dc782e13-cec0-44c5-919a-152547bd7078` (eight-day item
MERGE), `3ed3ffb5-d7d1-45a2-b4f3-90bc1d768d4f` (item validation),
`dc6520ff-8131-4632-935a-766e2fa29216` (aggregate validation), and
`f3a7229f-524f-40ee-8fd1-48479fba9067` (seven-day enrichment).

The tested core query stages sum to approximately 583 seconds along the
handler's sequential/parallel dependency path, before SDK/polling overhead.
This is a component timing estimate, not a measured production Lambda
invocation. The seven-day enrichment adds about 88 seconds of query time.
The full 35-day query was planned, not executed during isolated acceptance;
confirm its actual runtime against the existing 900-second limit during rollout.

One unchanged, single-date check validation query exhausted Athena resources
in 356 seconds. The same validation over the intended eight-day recovery range
passed twice (76.7 and 69.8 seconds); an independent store/date comparison also
passed for every day, including November 3. No validation guard was weakened.
The available engine evidence does not distinguish a query-shape issue from
transient resource allocation. Preserve this diagnostic limitation when
reviewing production canary results.

Recovered data still has actual POS comparison differences: November 9 is
$720.00 below POS and November 10 is $1,528.60 below POS. The recovered checks
match their incoming source; this repair does not invent records or alter
amounts to force those independent systems to agree. Historical item coverage
gaps also remain. The existing application reads the v1 aggregate and will pick
up refreshed data after its caches refresh or expire. The acceptance evidence
covers the materializer; no frontend or backend changes or application
deployment are included.

All 61 materializer tests pass, along with Python compilation, shell syntax and
workflow format/syntax checks. Final review added best-effort cancellation after polling
errors; `query_cancellation_requested` and `query_cancellation_failed` distinguish
successful cancellation requests from cleanup failures without hiding the
original error. The three temporary Iceberg tables, report view and all 108
remaining S3 object versions/delete markers were removed and absence verified.

### Production verification — November 11, 2026

[PR #343](https://github.com/alituco/gcp-analytics/pull/343) was squash-merged
into `dev` as `0cb5c9eb3c45672e7387a82819d6079da2f20acc`. The deployed Lambda
code hash is `/Q9799VHBbWLRhnxOTvJSTXFdbTQ7XqClXyPika5oJQ=`. The schema update
added only the nullable string column; all three Iceberg data snapshots were
unchanged by that schema operation. The code update preserved the environment,
v1 targets, IAM role, Python 3.12 runtime, memory and 900-second timeout.
Application code, deployment workflows and the `prod` branch were unchanged.

The November 3–10 recovery completed in 588.604 seconds. All 24 validation
guards passed across seven successful queries, restoring eight dates,
167 store-days, 21,197 checks and 109,325 items (quantity 147,232). The unchanged
application service read the recovered v1 aggregate: its November historical
totals increased by exactly the published counts and $445,505.03 in adjusted
sales, while every earlier monthly payload and all reference totals stayed
unchanged. Recent five-day coverage is 100%; the POS differences above remain.

The normal incremental canary covered October 7–November 11 inclusive. Its core
publication passed all 24 guards in 598.779 seconds, validating 90,192 checks,
477,215 items and quantity 634,165. This is measured production execution,
separate from the earlier isolated planning-only result. Optional November 4–10
context enrichment succeeded in 97.805 seconds, and the complete invocation
finished in 696.584 seconds (203 seconds below the timeout). Independent
before/after fingerprint reads confirmed all core fields unchanged across
96,157 rows, with no missing snapshot IDs; context coverage was 51,453 linked,
44,691 standalone and 13 unknown.

Four serialized context-only batches then completed for October 7–13, 14–20,
21–27 and October 28–November 3 in 107.859, 107.860, 107.857 and 99.723 seconds.
Every batch preserved its complete core fingerprint, including financial fields
and `materialized_at`. Together with the automatic recent batch, all 477,215
rows across October 7–November 10 have snapshot provenance: 258,424 linked,
218,730 standalone and 61 unknown. Unknown context was retained where the
source does not establish a unique link.

The normal window also recovered four additional November 2 checks and 82 item
rows, adding $2,188.00 in adjusted sales compared with the pre-rollout Iceberg
snapshot. November 1 and November 3–10 financial totals were unchanged by this
second refresh. The final November adjusted total is $527,666.25 versus
$529,914.85 POS; the $2,248.60 difference is confined to the November 9–10
comparisons described above. Earlier monthly payloads remain unchanged.

The backfill's client connection timed out after AWS completed the invocation.
Its exact request, successful terminal logs and all seven Athena executions
were independently checked; the backfill was not reinvoked. For long
synchronous calls, verify AWS completion before retrying after a client
timeout, and never overlap manual refreshes. Later calls used process-local
TCP keepalive without changing system or AWS profile settings.

The existing scheduler remains enabled at 06:00 `America/Los_Angeles`, targeting
the unqualified Lambda function (`$LATEST`) with its existing retry policy.
The next scheduled run is November 12 at 14:00 UTC (07:00 Phoenix). The manual
canary verifies the scheduled code path; it does not establish that this future
scheduled invocation has succeeded. The serving browser's existing refresh
action or cache expiry is still needed to replace a previously cached report.

### Production rollout order for this repair

Production rollout and backfills require the approval described in
[Infrastructure Agent Guidance](../AGENTS.md).

1. Record the current deployed code hash and Iceberg snapshots; rerun the schema
   inspection. The November 11 inspection found only `item_context_snapshot_id`
   missing. Preserve the deployed v1 aggregate and existing configuration.
2. Apply the single nullable item column, then use `deploy-code.sh` with the
   freshly reviewed `EXPECTED_CODE_SHA256`. Do not substitute `deploy.sh`, which
   targets the separate desired-v2 setup.
3. Run the tested November 3–10 recovery range without overlapping scheduled
   work. Require every source, fact and aggregate gate to pass; inspect the
   actual Lambda duration and optional-work status. Reassess the missing-date
   range if rollout occurs after November 11.
4. Enrich recovery dates in explicit batches of at most seven inclusive dates.
   Confirm core fingerprints remain unchanged. Check the normal rolling refresh
   separately; previously enriched rows without the new snapshot ID become
   unknown when first refreshed and need enrichment after that initialization.
   Incremental runs automatically attempt the latest seven completed dates;
   older corrected dates need explicit enrichment.
5. Refresh the existing application's caches or allow cached results to expire,
   then verify the serving page reads the updated v1 aggregate and shows the
   recovered dates and remaining genuine comparisons. No application release
   is required. Check the next normal refresh's publication and runtime.

The previous Lambda writer is known to reproduce the planner failure; prefer
forward correction as described below.

## Data flow

```text
Raw/Bronze -> Silver v6 views -> physical Silver Iceberg facts
                                           -> physical store-day aggregate
                                           -> data-validation API
```

Existing source views are not modified:

- `gcp_silver.rusty_checks_clean_v6`
- `gcp_silver.rusty_items_clean_v6`

New physical tables:

- `gcp_silver.rusty_checks_materialized_v1`
- `gcp_silver.rusty_items_materialized_v1`
- `gcp_silver.rusty_validation_store_day_v2`

The v2 validation aggregate formalizes `reconciled_item_sales_cents` while
leaving the original item-line total in `item_sales_cents`. The reconciled
measure sums check net sales only for checks represented in the materialized
item fact. This makes the item comparison accounting-consistent without hiding
missing item coverage. The deployed v1 table was extended with the same column,
and the current backend relies on it; v2 remains the checked-in desired target.

S3 data is written only below:

```text
s3://gcp-lake-dev/silver/rusty_taco/materialized/
```

The physical facts omit `raw_json`. They retain `source_s3_uri` and
`source_record_key`, so the original payload remains traceable without being
duplicated into Parquet.

## Receipt context for item exports

The item fact carries three nullable receipt-context outputs and one core
provenance column:

| Column                     | Meaning                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `combo_context_status`     | `linked`, `standalone`, or `unknown`; legacy NULL means unknown                                                                  |
| `parent_item_id`           | Immediate parent's observed POS ID, populated only for `linked`                                                                  |
| `parent_item_name`         | Immediate parent's exact source label, populated only for `linked`                                                               |
| `item_context_snapshot_id` | SHA-256 fingerprint of every source item and raw parent/sibling claim in the complete check; written only by core reconciliation |

This describes the receipt relationship. It is not a canonical product alias,
a business classification of every parent as a combo, or a recipe conversion.
For example, a tortilla modifier can link to its taco, while that taco links
to a combo. The export uses the immediate parent, not the highest ancestor.
No child quantities are multiplied by pack size, and no combo revenue is
allocated to zero-dollar children.

Only the verified `plum_current_packets` item-object format is resolved. Its
`pjn` refers to the parent's **native `jn`**, not the item's array position.
An inspected Bold6 packet has the pack at array index 0 with `jn=1`, a churro
at index 1 with `jn=5`, and a Crispy Chicken item at index 2 with `jn=2,pjn=1`.
Current-packet parent `cjn` lists supply corroborating child references.

Resolution requires matching raw and selected item identity/name, a known
source URI, positive unique child/parent native JNs, a single parent in the
same check and source snapshot, and consistent `cjn` when supplied. Competing
`cjn` claims, deleted parents, duplicate references, malformed/null `pjn`,
missing referenced parents, or inconsistent metadata produce `unknown`.
Only positive backward references (`pjn < jn`) are supported; forward-reference
formats and cycles remain unknown rather than being treated as valid ancestry.
An absent `pjn` establishes `standalone` only in the supported object structure
and when no parent `cjn` claims that child. Merely missing enrichment is never
evidence of a standalone sale. Unsupported historical formats stay unknown.

The existing original-JSON occurrence ordering and item-key suffix are
unchanged. Core refresh computes an order-independent whole-check snapshot ID:
each row's original source fields and raw JSON are hashed with explicit null
and field boundaries, then the sorted row hashes (including duplicates) are
hashed together. `materialized_at` and enrichment outputs are excluded. Raw
JSON is not retained in the physical table.

Core bootstrap and refresh do not resolve parents. An existing row retains its
three context outputs only when its previous whole-check snapshot ID matches.
Any parent, sibling, identity, amount, lineage, raw claim, or item multiplicity
change invalidates context for the entire affected check. New rows and old rows
without a snapshot ID become `unknown` with null parent fields until enriched.
A child whose own financial row is unchanged is still invalidated when a parent
or sibling changes. Context resolution remains one row per original occurrence
and does not change quantities, amounts, discounts, or validation definitions.

### Additive rollout and context-only historical enrichment

No new Lambda, IAM permissions, schedule, source view, Neon table or credentials
are required. All writes remain in the existing materialized item Iceberg
table and its existing S3 prefix. The scheduled writer **never auto-migrates**
schema; it fails before refreshing checks if context columns are missing.

Apply the nullable schema before deploying the repaired writer:

```bash
AWS_PROFILE=dev python3 migrate-context-schema.py
AWS_PROFILE=dev python3 migrate-context-schema.py --apply
AWS_PROFILE=dev EXPECTED_CODE_SHA256="<reviewed deployed hash>" ./deploy-code.sh
```

The first command is read-only and reports missing columns; the second requires
the explicit `--apply` flag and adds only missing string columns. For the
November 3 writer schema, only `item_context_snapshot_id` is missing. Both verify
the existing Iceberg table, AWS account `377790490017`, and region `us-west-1`.
Existing compatible columns are a no-op; unexpected types fail closed. The
code-only deploy requires the reviewed deployed hash, an Active/Successful
Lambda, and a ready item schema before mutation. It preserves the deployed
aggregate target, roles, environment, timeout, and schedule. Existing readers
continue to work with the additive schema; no reader deployment is part of this
repair.

Run enrichment only after a validated core refresh has initialized the snapshot
ID for the requested dates. Old rows with a null snapshot ID are intentionally
skipped. The separate optional mode is:

```bash
aws lambda invoke \
  --profile dev --region us-west-1 --cli-read-timeout 900 \
  --function-name gcp-rusty-silver-materializer \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"enrich_context","start_date":"2026-10-28","end_date":"2026-10-28"}' \
  /tmp/rusty-context-enrichment.json
```

This mode requires explicit dates and accepts at most **7 inclusive days** per
invocation. Start with one date. It reads supported current packets once in the
logical query, groups candidate parent metadata into receipt arrays, and filters
those arrays without a source self-join or permanent staging table. The source
snapshot hash and every guarded core item field must match the target inside
the MERGE. A source correction or concurrent core refresh makes old enrichment
ineligible, including an otherwise unchanged child whose parent changed.

Only the three context outputs are updated. Enrichment cannot insert/delete
items, mutate snapshot provenance or `materialized_at`, refresh checks, or
publish aggregates. Before/after fingerprints cover all source fields, snapshot
provenance, freshness, row count and unique keys. A mismatch fails manual
enrichment; an optional post-publication attempt records a separate failure.
Coverage logs report linked, standalone, unknown and missing-snapshot item
counts; an unknown item can be unsupported, ambiguous, or awaiting enrichment.
Do not overlap manual enrichment and core refresh. Athena transaction conflicts
must be investigated/retried as separate invocations, not bypassed.

Core scheduling remains at its existing cadence. After all core and aggregate
validations pass, incremental runs emit `core_materialization_succeeded`, then
optionally enrich the last seven **completed Los Angeles business dates**,
clamped to the core refresh range. The attempt starts only with at least 240
seconds of Lambda time remaining. Its separate 180-second budget preserves at
least 60 seconds of real execution time; the existing 20-second cancellation
guard applies inside that smaller budget, and no new optional query starts
after the guard is reached.

Optional query failures, cancellation and insufficient time do not turn a
committed successful core run into a reported failure. The response includes
`optional_enrichment.status` (`succeeded`, `failed`, or `skipped`) and the
`optional_context_enrichment` log records its dates, budget and failure/skip
reason. Monitor this event separately from Lambda Errors, which continues to
expose core failures. The core-success event precedes optional work even if an
AWS API stall subsequently exhausts the overall Lambda runtime; query budget
checks do not replace the SDK's transport timeout behavior.

There is no new schedule or permission. Explicit backfills and manual
`enrich_context` calls retain their existing behavior; after a backfill, use
separate enrichment chunks of at most seven days. Corrections older than the
automatic window, failed attempts and skipped dates can remain Unknown until
enriched. Repeating successful enrichment is idempotent. Query logs report scan
bytes and duration against the existing 900-second limit. Per-receipt arrays
add memory and comparison work, so large receipts may require smaller runs.

The following is historical evidence for the earlier writer, not validation of
the repaired query:

The November 3, 2026 (Phoenix) rollout applied the additive columns and updated
the existing Lambda code while preserving its runtime configuration and v1
aggregate target. Context-only enrichment of September 29–November 2 completed
in 198.841 seconds; its MERGE scanned 5.44 GB. All 477,591 original item records
across 730 store-days retained their core checksums, and check/aggregate
snapshots did not change. The resulting contexts were 259,621 linked,
217,914 standalone and 56 unknown. Older dates were not enriched by this run.
The October 26–November 1 Crispy Chicken export preserved Denton's 145 units /
$470.31 and Maple Grove's 83 units / $324.47, matching the prior Altametrics
comparison. Application website promotion is separate from this AWS rollout.

Retain all additive nullable columns during rollback. The November 3 writer is
known to fail the core MERGE planner and should not be restored as a recovery
step. An older writer also does not maintain the new whole-check fingerprint;
restoring it can leave stale context visible after core changes. Prefer a
forward correction, preserving the deployed v1 aggregate and matching code/data
contract. Keep the reviewed ZIP backup, Iceberg snapshot IDs and financial
checksums. Do not restore financial tables merely to undo optional context.

## Refresh behavior

- EventBridge Scheduler invokes the Lambda at 6:00 AM
  `America/Los_Angeles`.
- The default incremental run merges the most recent 35 days.
- Checks refresh first. Item preflight then verifies the selected source
  snapshots agree with those materialized checks before items are reconciled.
- Every refresh validates fact row counts, unique keys and sales amounts before
  publishing the store-day aggregate, then validates the published aggregate.
- Incremental runs can perform bounded recent context enrichment only after
  successful aggregate publication; its status is reported independently.
- Query IDs, bytes scanned, execution time, and date ranges are emitted as
  structured CloudWatch logs.

The refresh is idempotent by stable keys:

- Checks: brand, store, business date, and `check_key`
- Items: brand, store, business date, and `item_key`. Current Plum packet keys
  include a deterministic occurrence suffix; native `uniqueID` and `jn` alone
  are not unique within a check.
- Aggregate: brand, store, and business date

Current-packet item reconciliation preserves every source occurrence, including
equal JSON entries. It numbers occurrences within the native item key using
original JSON and source lineage, because array ordinality is not exposed by
the existing source views. It does not deduplicate legitimate item rows.

An atomic Iceberg MERGE inserts/updates desired item occurrences and deletes
obsolete item identities only for complete current-packet check snapshots.
Completeness requires the exact source URI, an integral nonnegative original
item-array length (`item_count`), equal candidate item cardinality and a single
matching materialized check. Explicit zero-item arrays are supported; missing
or partial snapshots fail closed. Historical source families retain their
existing keys and do not authorize this snapshot deletion.

Complete-snapshot checks also gate the atomic mutation to guard changes between
queries. A failed preflight, a source/target validation mismatch, or an Athena
failure stops publication and emits structured `materialization_failed`
diagnostics. The Lambda remains failed so AWS/Lambda `Errors` monitoring sees
the problem. This does not publish check totals using stale item exclusions.

The Silver run is independent of the later 08:45/08:55 Phoenix-time POS retry
jobs. A late Bronze correction is normally picked up by the next day's 35-day
merge unless this Lambda is invoked again manually.

## Manual AWS setup

This package does not use CloudFormation. The setup script calls Lambda and
EventBridge Scheduler directly through the AWS CLI. The two IAM roles are
created separately and treated as deployment prerequisites.

The AWS identity running it needs the temporary setup policy in
`iam/manual-deployer-policy.json`.

```bash
cd infra/rusty-silver-materialization
AWS_PROFILE=gcp-org ./deploy.sh
```

The script refuses to run outside AWS account `377790490017` in `us-west-1`.
It directly:

1. Verifies the Lambda runtime and Scheduler invocation roles exist.
2. Packages and uploads one Lambda function.
3. Creates or updates one timezone-aware daily EventBridge schedule.

There is no infrastructure stack, artifact bucket, maintenance schedule,
alerting topic, or custom CloudWatch setup. Lambda still writes its standard
execution logs through `AWSLambdaBasicExecutionRole`.

## Initial bootstrap

Bootstrap scans the existing views once, creates missing physical tables,
and validates source versus target row counts, distinct keys, and sales.
It begins at January 1, 2024; the current source data begins January 19, 2024.
The deploy script runs checks, items, aggregate, and validation as four
resumable Lambda invocations so the full build is not constrained to one
15-minute execution.

```bash
cd infra/rusty-silver-materialization
AWS_PROFILE=gcp-org BOOTSTRAP=true ./deploy.sh
```

You can also invoke the stages separately:

```bash
for stage in checks items aggregate validate; do
  aws lambda invoke \
    --profile gcp-org \
    --region us-west-1 \
    --cli-read-timeout 900 \
    --function-name gcp-rusty-silver-materializer \
    --cli-binary-format raw-in-base64-out \
    --payload "{\"mode\":\"bootstrap\",\"stage\":\"${stage}\"}" \
    "/tmp/rusty-silver-bootstrap-${stage}.json"
done
```

When introducing a new aggregate version while the facts already exist, run
bootstrap with `stage=aggregate`, followed by `stage=validate`. No Raw,
Bronze, check-fact, or item-fact data is rewritten.

If a long bootstrap reaches the Lambda timeout, Athena queries are stopped
before termination. Reinvoke bootstrap; it skips tables that already exist.

## Backfill a date range

```bash
aws lambda invoke \
  --profile gcp-org \
  --region us-west-1 \
  --cli-read-timeout 900 \
  --function-name gcp-rusty-silver-materializer \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"backfill","start_date":"2025-06-01","end_date":"2025-07-31"}' \
  /tmp/rusty-silver-backfill.json
```

The October 2026 repair includes October 12, the day containing the original
item-key collision, through October 15. A subsequent normal rolling refresh
also checks the configured 35-day window. Repeating the repair must preserve
the same item counts, quantities and amounts; timestamps may advance.

### Existing-production code repair

Use the code-only deployment helper when retaining the deployed v1 aggregate:

```bash
AWS_PROFILE=dev EXPECTED_CODE_SHA256="<reviewed deployed hash>" ./deploy-code.sh
```

It checks account `377790490017` and region `us-west-1`, runs tests, backs up
the existing Lambda ZIP/configuration to a private temporary directory, and
requires `EXPECTED_CODE_SHA256` to match the reviewed live release, verifies the
backup checksum and required item columns, and uses the existing revision ID to
protect against concurrent deployments. It updates code only and verifies the environment, roles and runtime configuration
are unchanged. It does not alter Scheduler, target table versions, IAM or source
views. The older `deploy.sh` is the full desired-v2 deployment workflow and
must not be substituted for this repair.

The repair creates no permanent Athena/Glue tables and changes no Neon data.
Its writes remain confined to the three configured Silver Iceberg targets and
their existing S3 locations. Existing runtime permissions suffice: MERGE
already uses the table read/write permissions. Complete-snapshot reconciliation
adds DELETE clauses within that same atomic MERGE, not bucket-wide deletion.

Each refresh performs source preflight and fact/aggregate validation scans in
addition to the existing transformations. Structured query logs include actual
scan bytes and timing. The Lambda retains its 15-minute timeout; outstanding
queries are stopped before that timeout. Investigate a failed stage rather
than invoking overlapping repair runs.

For a visible failure alarm without external notifications:

```bash
AWS_PROFILE=dev ./monitor-failures.sh
```

This creates/updates `gcp-rusty-silver-materializer-errors` in CloudWatch,
watching the existing Lambda Errors metric for any failed invocation. It adds
no SNS subscriptions, email actions or runtime IAM permissions. Missing
invocations are not considered errors by this alarm; check the aggregate's
`materialized_at` for freshness. Lambda failure logs and alarm state are the
operational review surfaces. Application caches may delay visibility after a
successful refresh; no application deployment is part of this repair.

Before production mutation, record the current Iceberg snapshot IDs and keep
the deployment ZIP backup. Raw/Bronze input packets remain unchanged and can
be replayed. For rollback, first stop issuing manual refreshes, inspect the
saved item/aggregate snapshots using Athena time travel, and prepare a bounded
restore of matching item identities and aggregate values. Reverting code alone
is unsafe after identities change: the old implementation can reintroduce the
collision and obsolete rows. Prefer correcting forward with the saved source
and preservation checks; any data restore must retain a matching code/data
contract and the existing production aggregate version.

After successful publication, the existing application reads the updated v1
aggregate after cached results refresh or expire. Normal requests may use the
report cache and the separate Athena query cache. Use the existing UI Refresh
action (`GET /api/admin/data-validation/rusty?refresh=true`) or allow cached
results to expire, then verify the serving response. Refresh does not invoke
ingestion. Cache is per backend process, so verify the serving workers when
applicable. This repair requires no backend or frontend deployment or
cache-contract change.

## Application reader

After the physical tables exist, attach the permissions in
`iam/express-reader-policy.json` to the IAM identity used by the production
backend. The application then needs only materialized Silver access; it does
not need Glue access to Raw or Bronze.

Before switching the Lambda and application from the v1 aggregate to v2,
apply the checked-in `iam/runtime-policy.json` and
`iam/express-reader-policy.json` updates. Both policies retain v1 access and
add only the v2 aggregate table ARN.

## Local tests

The `rusty-silver-materialization` GitHub CI job runs the same regression suite
and syntax checks on pull requests and dev/prod pushes. Fixtures include the
repeated native ID from October 12, distinct and identical occurrences,
changed/empty/partial snapshots, snapshot source changes, and quantity-only
mismatches. Context fixtures execute the generated SQL with offline SQL/JSON/array
primitive adapters: native-JN versus array positions, nested parents, duplicate
references, contradictory child lists, missing/null/malformed references,
unsupported formats, and cycles all have explicit expectations. Tests also
cover additive migration idempotency, the deployment schema gate, unchanged
receipt preservation, parent-only raw changes, sibling deletion, occurrence
multiplicity, captured-stale enrichment races, guarded context-only mutations,
core fingerprint failures, Los Angeles date boundaries, optional-work budgets,
query cancellation and successful core outcomes after enrichment failures.
The suite does not access AWS. A native Athena read-only
fixture check remains part of deployment verification for engine-specific JSON
and regexp behavior.

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile src/materialization_sql.py src/handler.py migrate-context-schema.py
```
