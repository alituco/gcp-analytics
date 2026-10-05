# Shopify to Neon serving sync

**Production enabled September 25, 2026, with explicit user approval.**
Applied migration 0050, provisioned a dedicated restricted PostgreSQL login,
loaded **18,635 orders / 26,537 items from 204 published batches**, verified
readback and zero-query replay, then enabled the daily schedule.
Order dates span January 1, 2024–September 25, 2026. These are source order/item
snapshots, not a claim that all Shopify financial-event metrics reconcile.
See [ADMIN_SETUP.md](ADMIN_SETUP.md) for roles.

| Resource | Configuration |
| --- | --- |
| Account / region | `377790490017` / `us-west-1` |
| Lambda | `shopify_serving_sync_neondb` |
| Runtime | Python 3.12, arm64, ZIP, `worker.handler`, 512 MB, 600 seconds |
| Execution role | `gcp-shopify-serving-sync-role` |
| Processing gate | `SYNC_ENABLED=true`; dedicated production `DATABASE_URL` configured |
| Schedule | `shopify_serving_layer_sync`, **ENABLED** |
| Expression | `cron(0 4 * * ? *)`, `America/Phoenix`, flexible window OFF |
| Target role | `gcp-shopify-serving-sync-scheduler-role` |
| Target input | `{"mode":"sync"}` |
| Delivery retry | 2 attempts, maximum event age 3,600 seconds |
| Lambda async retry | 1 retry, maximum event age 3,600 seconds |
| Logs | `/aws/lambda/shopify_serving_sync_neondb`, 30-day retention |
| Final ZIP SHA256/base64 | `V8FC55nNwlq8RfkZFB1nqR0jdEDLk5vU9Umq58McvzM=` |

No ECR, SQS, reserved concurrency, or VPC resources. No IAM changes. Existing
raw/Bronze jobs and schedules were not modified. No Git commit or push.

## Tests completed

- Live preflight: real role access to workgroup, Glue and S3 Iceberg metadata
  passed, with zero Athena queries. Reported `database_not_configured` correctly.
- Live disabled gate: `sync` failed with `SyncDisabled` before querying or
  connecting to Neon. This intentional error appears in Lambda metrics/logs.
- Live `source_test`: two SELECTs validated the latest single published batch:
  **46 orders / 60 items**, matching publication counts, unique keys, exact
  decimals, and item-to-order snapshot consistency. **6,713,208 actual bytes
  scanned** (6.71 MB decimal). No database writes. This is not billable bytes.
- Final preflight passed after adding the fail-closed Silver view contract
  check and pinning dependency versions; extraction SQL was unchanged.
- Readback confirmed Lambda Active, successful update, scheduler ENABLED,
  target/roles/timezone correct, no reserved concurrency, and a log stream.
- **32 serving tests + 49 fetch tests + 45 Bronze tests passed locally.**
- Real PostgreSQL tests passed using the restricted production login: no owner
  or unrelated-table access, concurrent-writer rejection, item replacement,
  zero-item replacement, exact four-decimal money, and forced SQL-error rollback
  of both data and checkpoint. All synthetic writes were rolled back.
- Scale regression: 19,000 synthetic orders / 27,000 items inserted with FK
  enforcement and rolled back; verified the FK lookup uses `shopify_orders_pkey`.
- Initial production sync succeeded; full-field bidirectional readback matched,
  zero item/order source-snapshot mismatches, all 204 batches checkpointed.
- Immediate replay returned `noop`: **zero Athena queries, zero bytes scanned**,
  unchanged serving counts. No synthetic orders remain.
- Scheduler configuration/enablement was read back. The next automatic scheduled
  execution has not yet occurred; manual Lambda execution was tested.

Athena query IDs:

- inventory: `1a980843-a940-4c72-b81e-0ceec96bb242`
- extraction: `746e764d-19be-4ea3-baea-c353296da682`

Production bootstrap (September 25):

- Successful run: `5323956b-3762-40f0-93e7-55324a6fdf8a`.
- Successful inventory/extraction query IDs:
  `95c5bf7d-846b-4109-b703-195f48710311`,
  `754af90a-d7f3-4e0b-9771-896164aadeb7`.
- Zero-query replay: `62de2561-c919-4346-a239-b034e4329ba2`.
- Three preceding attempts timed out and rolled back without publishing data.
  One socket timeout left an audit row subsequently marked `abandoned`; two
  others are recorded `failed` with SQLSTATE 57014. Their query IDs/bytes remain
  in `query_log`; the abandoned row's top-level scanned_bytes was not finalized.
- The first load had empty-target statistics: FK checks chose a scan (including
  an unsuitable date-index scan). Forcing index/custom plans did not fix it.
  The final worker ANALYZEs the orders target after upserting, before inserting
  items. No FK was removed, and no global planner settings were changed.
- Four load attempts, two SELECTs each: **29,210,804 actual bytes scanned**
  (29.21 MB), including the unsuccessful attempts. Together with the earlier
  source test: **35,924,012 bytes** (35.92 MB). Actual scanned bytes are not
  billable bytes; Athena per-query minimums/rounding can differ.

The administrator policy includes `athena:GetQueryResults` and S3
list/read/write/abort access to `gcp-lake-dev/athena_results/`, matching the live
Dunn serving-sync policy after a read-only comparison. S3 result access is
included for consistency at the user's request; managed results remain the
intended configuration. The shared prefix can expose other jobs' results.
Source-table data stays read-only. No deployed policies were changed.

## Data flow

The Python ZIP Lambda in `us-west-1` uses Shopify's published Silver selection
contract through `ETL_Workgroup` to sync to the selected Neon database.
Keep order/item detail, preserving brand/shop/order identity and source snapshot
lineage. Build application summaries in Neon, without querying Athena per page.

The worker checks hashes of the reviewed Silver view definitions, then executes
their equivalent ranking/join logic over **explicitly versioned Bronze tables**.
Views cannot be time-travelled directly. Pin publication metadata first, then
data snapshots, and limit all reads to that frozen publication set. This relies
on the append-only Bronze publication contract. A changed Silver definition
fails closed until the equivalent selection is reviewed.

Applied migration: `gcp-backend/src/migrations/0050_shopify_serving_sync.sql`
creates `serving.shopify_orders`, `serving.shopify_order_items`,
`public.shopify_sync_runs`, and `public.shopify_sync_state`.
The complete current order/item column sets are retained, with numeric(20,4)
money, UTC timestamps, and Silver's America/Chicago order date.

Production database is `neondb` at
`ep-patient-haze-ad4bd8tz-pooler.c-2.us-east-1.aws.neon.tech`.
The dedicated `shopify_serving_sync` login has schema USAGE, database CONNECT/TEMP,
DML on only these four tables, and MAINTAIN on `serving.shopify_orders` for ANALYZE.
It has no ownership, superuser, database/role creation, or unrelated-table grants.
Credentials are generated in memory and stored in Lambda configuration, never
in Git/artifacts/log output. Normal application migration credentials performed
bootstrap; no other pipeline's runtime credentials were reused.

Process newly published source batches, not just orders placed in the last seven
days. Rank full source history for affected orders so a later backfill cannot
replace a newer source version. Select items from the same winning order
snapshot and replace the entire affected item set, including removed lines.
Pin the source publication set/snapshots consistently across reads. Validate and
commit orders, items, and successful progress together. Prevent overlap, and
keep the previous successful data/checkpoint on failure.

A per-brand/shop transaction advisory lock prevents overlap. Full-field
bidirectional EXCEPT ALL validates the Neon write before committing. Audit/query
intent records use a separate logging connection; interrupted runs are marked
abandoned by the next lock owner. TLS certificates are verified. No customer
records or credentials are logged. Publication mutation/removal fails closed.

An unchanged publication snapshot skips Athena entirely. Otherwise the worker
runs inventory plus one combined extraction for up to 1,000 pending batches;
larger backlogs retain progress for the next run. Source age over 36 hours is
reported as stale; no alert delivery is configured yet.

## Invocation modes

- `{}` or `{"mode":"preflight"}`: metadata only, no Athena queries or Neon access.
- `{"mode":"source_test"}`: explicit manual diagnostic, two SELECTs for the
  latest single batch; independent of Neon configuration. Returns counts/IDs.
- `{"mode":"preview"}`: configured/enabled sync required; reads source data and
  records a run, without changing serving data or checkpoint.
- `{"mode":"sync"}`: configured/enabled sync and applied migration required.

Do not use the static September reconciliation table as an automatically current
feed. Financial-event ingestion is not yet recurring; sales-event serving is
outside this initial role and worker scope.

## Costs, tests, and operations

- Batch queries, never one Athena query per order. Publication filtering alone
  does not guarantee partition pruning; measure actual scans in an approved test.
- The current shared workgroup cutoff is 1,099,511,627,776,000 bytes, not a useful
  small-job budget. Do not change shared settings without approval. The worker's
  separate scan guard uses polling/cancellation and can
  overshoot, so do not describe that as a hard billing cap.
- The bounded source test and production bootstrap above were authorized.
  Do not run additional paid diagnostics without authorization.
- Runtime queries have a 100 MB cumulative best-effort scan guard, 240-second
  query deadline and row/response limits. Unconfirmed cancellations retain their
  query IDs for inspection. Every query is SELECT-only.
- Enabled daily schedule: 04:00 America/Phoenix, following Bronze at 03:30.
  Migration, source-readiness, replay and rollback tests passed before enabling.
- Deployment resources: one Lambda, its log group, execution role, and
  one Scheduler schedule/role. No ECR, SQS, or reserved concurrency.
- Rollback plan: disable the schedule with approval, stop new work, and restore a
  previously validated ZIP/configuration. Preserve source data and Neon tables;
  destructive data rollback requires a separate plan and approval.

## Build and bootstrap tools

```bash
python3 -m unittest discover -s infra/shopify-serving-sync/tests -v
python3 infra/shopify-serving-sync/build_zip.py --output /tmp/UNIQUE-shopify-serving.zip
python3 infra/shopify-serving-sync/deploy.py --zip /tmp/UNIQUE-shopify-serving.zip --apply
```

Use a fresh filename. The ZIP contains pinned pure-Python pg8000 dependencies;
boto3 comes from Lambda. Deployment checks account/roles and refuses to overwrite
a different existing function/schedule. Updates require a separately reviewed,
revision-guarded operation. Deployment creates no roles, executes no SQL, and
never enables schedules.

For an authorized code update to the existing Lambda, save its current ZIP for
rollback and use the current reviewed code SHA256 with the guarded updater:

```bash
python3 infra/shopify-serving-sync/update_runtime.py \
  --zip /tmp/UNIQUE-shopify-serving.zip \
  --expected-sha256 <reviewed-current-CodeSha256> --apply
```

The updater verifies the AWS account, function identity, execution role,
runtime and architecture, rejects an unexpected deployed code hash, and passes
the current revision ID to the code update. Its readback verifies the new ZIP
hash and unchanged function configuration. It does not alter IAM, database
schema, schedules, environment variables or retry settings.

`configure_database.py --env-file <migration-env-file> --expected-host <approved-host>
--apply --allow-production` bootstraps an unconfigured environment. It refuses
existing tables, a pre-existing writer role, or a configured Lambda; do not rerun
against this completed production deployment. The runtime does not migrate.

`test_database_live.py --allow-production` uses the configured restricted login
for explicitly approved rolled-back integration tests, without Athena queries.
It performs ANALYZE, which can refresh planner statistics even though test data
is rolled back; the runtime refreshes statistics again on the next publication.

`enable_schedule.py --apply --allow-production` requires a successful load
followed by a zero-scan replay, a complete checkpoint, and source age below 36h.
It verifies the exact reviewed disabled schedule before enabling it. It refuses
the already-enabled schedule rather than silently changing live configuration.

Still outstanding operational work: choose failure/staleness alert recipients
and observe the first automatic run. No alerts were created or recipients assumed.

## Local validation

Run `python3 -m unittest discover -s infra/shopify-serving-sync/tests -v`.
These cover policies, model validation, source selection, query pagination/limits,
and mocked database publication. The separate live test script covers real
PostgreSQL permissions, constraints, replacement, rollback and concurrency.
# Channel projection compatibility update (September 25, 2026)

The serving verifier now accepts both the original Silver order-view hash and
the reviewed additive `source_name`/`sales_channel` projection. All other view
changes still fail closed. Deploy this compatible ZIP **before** changing
Silver. That compatibility deployment left the Neon schema and serving column
projection unchanged; channel fields were not synced in that phase. Source
metadata now follows the extension below. No IAM changes are required.
See `../shopify-raw-to-bronze/CHANNEL_ROLLOUT.md` for rollout status.

## Source metadata synchronization

The serving order contract now includes `source_name`, `sales_channel`,
`order_tags`, `source_metadata_snapshot_id` and `source_metadata_captured_at`.
Migration `0052_dbac_shopify_source_metadata.sql` from the Shopify Sales
application must already be applied to the existing `serving.shopify_orders`
table before deploying this worker. The runtime does not migrate, and the older
fresh-environment bootstrap does not yet install that application migration.
This extension updates the existing Lambda ZIP only; existing table-level DML
grants cover these columns. It creates no tables, IAM permissions or schedules.
The daily 04:00 America/Phoenix schedule and both retry configurations remain
unchanged.

The existing combined Athena extraction reads `source_name` and `sales_channel`
from the winning business-order snapshot in the same pinned Bronze orders
table. It derives the metadata snapshot ID and capture time from that exact
row. Source metadata does not follow the independently selected fulfillment
capture. Validation rejects mismatched snapshot/capture markers. A null source
or channel stays null, so missing evidence is never inferred from another
snapshot. The pinned data snapshot must contain both channel columns as strings;
the metadata-only preflight checks that schema before querying Athena.

The upstream order capture currently omits tags, so extraction emits
`order_tags=NULL`, never a verified-empty array. Each affected order upsert
replaces all source metadata together, clearing any older tags rather than
making them appear current under a new snapshot marker. The existing transaction
and full-field readback cover these values along with orders, items, fulfillment
history and checkpoint. The dashboard continues requiring a metadata snapshot
ID equal to the current business-order snapshot ID.

Deploy after verifying the five existing destination column types and source
schema. Use a revision/code-hash guarded ZIP update that preserves Lambda
configuration. Run the package unit suite and compile checks, the authorized
rolled-back database tests, and a bounded source test. Then validate an actual
new publication sync: compare the source fields and both markers to the exact
winning raw snapshot and verify uncaptured tags are null. Confirm order/item
integrity and independent fulfillment selection, then replay the unchanged
publication and verify zero Athena queries. Offline tests execute the generated
selection SQL against competing published, unpublished and legacy snapshots;
local validation alone is not production verification.

The focused live writer check is `python3
infra/shopify-serving-sync/test_database_live.py --allow-production
--source-metadata-only`. It uses the configured restricted login and rolls back
all synthetic rows; as with the existing live tests, ANALYZE may refresh planner
statistics. It issues no Athena queries.

Previously processed snapshots are not replayed just because the ZIP changes.
The unchanged-publication fast path stays intact. Repair any existing metadata
marker mismatches once with the Shopify Sales application's bounded
`sync_dbac_source_metadata.ts` task after deploying the worker. That tool reads
the exact raw objects and updates only source metadata, with zero Athena calls;
run it with the operator's existing access, because the Lambda role deliberately
has no raw-payload read permission. Do not reset publication checkpoints or
replay financial/fulfillment history for this metadata repair.

No extra runtime queries are introduced. The two projected source strings can
increase scanned bytes, so retain the existing limits and inspect actual query
usage from the bounded validation. The polling scan guard remains a best-effort
limit, not a guaranteed billing cap. Rollback restores the saved compatible ZIP
while retaining all additive destination columns and source data. An old worker
will again leave source metadata stale when it advances an order snapshot; the
dashboard then treats those labels as unavailable. Repair only mismatched
metadata after re-deploying the corrected worker.

### October 2 production rollout

Updated only `shopify_serving_sync_neondb` code after verifying the existing five
destination columns and permissions. Deployment used the reviewed previous
code hash and Lambda revision; runtime, environment, role, memory, timeout and
04:00 America/Phoenix schedule were preserved. Deployed ZIP SHA256/base64:
`KFaZpRCPNOAIGVyTcaRosNp34B7xwQbnrIgSnjhPfL4=`.

- 76 unit tests, Python compilation and diff checks passed.
- Real PostgreSQL tests passed with the existing restricted writer: metadata
  replacement, uncaptured tag clearing, null sources, retained fulfillment,
  disabled fulfillment gate, transaction visibility and failures both before
  and after checkpoint writes. All synthetic data was rolled back.
- Live preflight passed without Athena. The bounded one-batch source test
  validated 50 orders, 96 items and 50 fulfillment histories, using two queries
  and **18,477,962 actual scanned bytes**. Query IDs:
  `3b73dd36-515b-4060-9640-1275a1585571` and
  `c972a9d1-f0d3-4da1-885d-01875d17f1f4`.
- The raw repair updated 250 affected orders from 30 objects / 103,058 bytes in
  2 seconds, with zero Athena queries. The dry run read the same amount. All
  19,634 orders then had current markers and non-null source names. Exact
  checksums confirmed all non-metadata order fields (including fulfillment)
  and all 27,896 item rows were unchanged; 545 processed batches were retained.
- Manual production sync `4fd44da9-7df3-40d2-9b11-c9e0aecb714f` returned `noop`
  with zero Athena queries/scan bytes. Existing publications had already been
  served, so this verifies replay, not a new-publication production write.

The next automatic run with new publications is scheduled for **October 3 at
04:00 America/Phoenix** and has not yet been observed. The bounded source test
and rolled-back writer test validate those components separately. No IAM,
schema, shared workgroup, scheduler, fetcher or Bronze changes were made for
this rollout. Preserve the saved pre-update ZIP for rollback; restoring it can
make source labels stale again after subsequent syncs.

## Fulfillment history extension (October 1, 2026)

The extension uses **only the existing lake tables, Neon order table, IAM role,
and schedules**. It adds three nullable columns to `serving.shopify_orders`:

| Column | Meaning |
| --- | --- |
| `fulfillment_history_version` | `1` means a complete capture passed validation; null means details were not collected. |
| `fulfillment_captured_at` | UTC time of the independent fulfillment capture. |
| `fulfillment_history` | JSONB order fulfillment snapshot containing fulfillment IDs/status/dates/tracking, all fulfilled item IDs/quantities, and all shipment event IDs/status/dates. |

A versioned snapshot with `fulfillments: []` is a verified empty collection.
A legacy null is unknown. Complete snapshots replace the entire JSON value,
including removed items/events and zero fulfillments; array entries are not
appended on each retry. Fulfillment items retain their parent order-line GIDs.
Existing order/item projections and their financial values are unchanged.

The runtime uses the **same three version-pinned Bronze tables**. For each
affected order it independently selects the newest complete fulfillment capture
by fulfillment capture time, source order update time, ingestion time and snapshot
ID. A newer order snapshot without these fields cannot erase an earlier complete
capture, and a new event is eligible even if the parent order update time is
unchanged. Orders, order items, embedded history and checkpoint commit together.
The database additionally preserves retained history when an older/null capture
arrives. Full-field readback includes the new JSON and timestamps.

`FULFILLMENT_HISTORY_ENABLED` defaults to false. Disabled runs omit fulfillment
columns and leave retained history intact; source metadata columns remain
required regardless of this gate. On enable/re-enable, previously processed batches are rechecked in
chunks of up to 1,000 batches / 2,000 published source orders so gate-off
ingestion cannot permanently skip enrichment. Whole batches are retained; a
single batch above 2,000 orders fails for operator review instead of looping.
Newly published batches are processed before replaying already-served historical
batches, with stable sorting inside each group. This keeps current order updates
moving while the gate-enablement catchup spans multiple runs. The same batch and
2,000-order bounds apply to the combined selection.
Catchup progress and the reviewed projection version use the existing
`shopify_sync_state.source_versions` JSON. No state table or new state columns
are introduced. Normal no-change runs still issue zero Athena queries; once
catchup completes, changed runs retain the two-query inventory/extraction flow.
Source controls reconcile enriched publication order counts with complete
fulfillment capture rows. Detailed validation rejects truncated pages, duplicate
IDs, quantity/count mismatches, invalid timestamps and cross-order data.

Item extraction joins the base business-order winners directly. Independent
fulfillment enrichment is attached only to the order output, so the item branch
does not repeat the fulfillment-ranking/join dependency. Publication filters,
source count controls, winner ordering, and the 2,000-order bound remain the
same. This removes unnecessary logical query work; actual Athena scan savings
have not been benchmarked, and optimizer behavior can affect the result.
Unchanged publication snapshots already skip Athena even when unpublished
order/item appends create newer data snapshots. Keep this zero-query path.
During long backfills, process published backlogs near the 2,000-source-order
limit while publication continues; defer small tails until publication finishes
to avoid repeated small extractions. Final raw-to-Neon validation uses S3 and
Neon, without Athena.
The existing managed-results workgroup does not support Athena result reuse;
no caching, workgroup, IAM, table, or schedule changes are introduced.
[Athena managed-results limitations](https://docs.aws.amazon.com/athena/latest/ug/managed-results.html).

### Rollout, backfill and rollback

1. Apply additive migration `0051_shopify_fulfillment_history.sql` after 0050.
   No backfill or rewrite is performed by this migration. Existing table grants
   already cover the columns; no AWS IAM or PostgreSQL grant changes are needed.
2. Deploy the compatible serving worker while its new gate remains false.
   Then add the three Bronze order columns and compatible existing Silver view
   using the Bronze package's reviewed rollout.
3. Enable the updated fetcher and Bronze processing, then **publish a bounded
   enriched pilot to Bronze before enabling serving**. An Iceberg `ALTER TABLE`
   changes the current schema but may leave its current data snapshot on the old
   schema. Serving pins data snapshots, so the first enriched Bronze MERGE must
   commit a snapshot whose `schema-id` includes the new columns. Read that
   metadata back, then enable the serving gate and run `source_test` followed by
   preview/sync/readback. The enabled pin preflight fails with
   `FulfillmentSnapshotSchemaNotReady` before any Athena query if the data
   snapshot still has the old schema; it never falls back to an unversioned read.
   Validate complete empty, split, cancelled, replay and updated-event captures.
4. Run the approved resumable historical backfill with fresh batch IDs and
   deliberately overlap ongoing capture. Source publication, rather than a
   date filter, drives the serving catchup. Keep the existing daily 04:00
   America/Phoenix schedule and retry configuration.
5. Roll back by disabling the new gate and restoring the compatible ZIP. Keep
   the additive columns and retained JSON; dropping columns loses the recovered
   history and is not part of rollback. An older worker also leaves new columns
   intact because its UPDATE projection is explicit. Re-enable automatically
   rechecks batches processed while the projection was disabled.

`upgrade_fulfillment_schema.py --env-file <migration-env> --expected-host
<approved-host> --profile dev` previews the existing target columns. Add
`--apply --allow-production` only for an authorized migration. It verifies the
AWS account and exact DB host, uses a short DDL lock timeout and certificate-
verified TLS, changes only three existing-order columns, verifies types and
commits once. It never modifies roles, secrets, Lambda configuration or schedules.
The fresh-environment `configure_database.py` now applies both 0050 and 0051;
its existing production guard still refuses rerunning bootstrap.

The larger JSON increases row/storage and Athena result sizes; existing scan,
row, response-size and execution-time guards remain. Enabled extraction limits
each run to at most 2,000 source order snapshots using publication counts; the
19,000-order historical catchup therefore needs multiple runs. This bounds
normal result sizes without blindly increasing the 100 MB result guard.
Individually large captures can still exceed it. Full-history ranking can read
older files each run, so confirm actual Athena scanned bytes with the pilot;
the order-count limit is not a scan/billing cap. A large backlog may need
multiple scheduled/manual runs. Do not increase shared workgroup limits or
change schedules implicitly. A successful API capture covers what Shopify still
exposes, not deleted historical events. Fulfillment `createdAt`, `inTransitAt`
and `deliveredAt` support different metrics; use the store timezone and explicit
partial/cancelled fulfillment rules. Do not treat current order status as the
number of orders fulfilled during a period or claim exact Shopify analytics
parity without reconciliation.

The existing app's read-only ShopifyQL report access was verified on October 1.
See [fulfillment report reconciliation](FULFILLMENT_RECONCILIATION.md) for the
actual report query, observed baseline totals, and diagnostic SELECTs over the
existing order table. Reconcile after historical publication and serving catchup;
the baseline report alone does not establish pipeline metric parity.

Validation: run the package unit suite, `python3 -m py_compile
infra/shopify-serving-sync/*.py`, and build to a fresh path outside the repo.
The extension was deployed on October 1, 2026. The pilot's 23 complete histories
matched the raw captures in Neon, including one empty history. Historical
extraction, publication and serving catchup remain in progress; see the
[rollout status](../shopify-fulfillment-rollout/README.md) before claiming full
coverage or report reconciliation. Live evidence is separate from offline tests.

After an authorized migration, `test_database_live.py --allow-production
--fulfillment-only` uses the configured restricted writer for seven real
PostgreSQL cases: legacy null preservation, older capture preservation, new
event with unchanged parent update time, complete zero replacement, cancellation,
replay and the disabled gate. Each case forces a SQL failure after publication
and verifies data/checkpoint rollback. It does not query Athena or persist test
rows; ANALYZE can update existing order-table statistics. All seven scenarios
passed in the October 1 live validation without retaining synthetic data.

## Complete financial history in the existing orders table

`FINANCIAL_HISTORY_ENABLED=true` independently enables signed, dated Shopify
sales-agreement history. Keep the existing `FULFILLMENT_HISTORY_ENABLED` value;
financial history neither replaces nor depends on fulfillment history. The
existing order/item/publication tables, restricted database login, AWS execution
role, and daily 04:00 America/Phoenix schedule remain the same. No IAM policies,
PostgreSQL grants, secrets, or schedule changes are required.

Migration [0053](../../gcp-backend/src/migrations/0053_shopify_financial_history.sql)
adds nullable columns to `serving.shopify_orders`:

| Column | Type | Meaning |
| --- | --- | --- |
| `financial_history_version` | integer | `1` means a validated complete capture; null means uncaptured. |
| `financial_order_updated_at` | timestamptz | Parent order version associated with the capture. |
| `financial_captured_at` | timestamptz | When the whole ledger was captured. |
| `financial_history` | jsonb | Complete normalized agreement/sale events with stable IDs, dates, signed decimal amounts, discounts and taxes. |
| `financial_first_event_date` | date | Earliest financial event date in America/Chicago. |
| `financial_last_event_date` | date | Latest financial event date in America/Chicago. |

The migration also adds an index on brand, shop and event-date bounds within the
existing order table. The date bounds support later activity lookups for orders
created before a reporting period. They are derived from validated event dates
in Python, without an additional Athena scan or timezone-dependent PostgreSQL
session calculation. No dashboard calculations are changed by this extension.

Each enabled extraction independently selects the complete financial capture
with the newest parent version, then the newest capture time. Business row
ranking, source labels, and item-set selection retain their existing rules.
Only published source snapshots can contribute history. A late capture of an
older parent cannot displace a newer ledger. A complete earlier capture is
retained when a newer legacy order has no financial history; its original
`financial_order_updated_at` exposes staleness. Readers must compare that
instant with the current order's `updated_at` before treating history as fresh.
A verified zero-event ledger replaces prior history; missing data stays null.

The source contract validates completeness, counts, identities, timestamps,
unique sale IDs, currencies and signed decimal strings. The database transaction
preserves each complete ledger and its provenance/date bounds together, verifies
all selected fields through bidirectional readback, and only then advances the
publication checkpoint. Failures roll back orders, items and checkpoint together.

Deployment order for an explicitly authorized rollout:

1. Deploy compatible serving code with the financial gate disabled. Preserve
   the existing fulfillment and sync gates and all other Lambda settings.
2. Apply the additive Neon migration using
   `upgrade_financial_schema.py --env-file <migration-env> --expected-host
   <approved-host> --profile dev --apply --allow-production`. Without `--apply`,
   the helper previews existing columns. It verifies the AWS account, exact
   database host, existing table and types, uses short DDL lock/statement timeouts,
   and commits only after schema verification. It does not change permissions.
3. Add the four financial columns to the existing Bronze orders table and
   update the reviewed existing Silver view through the Bronze rollout helper.
   Keep the financial capture gate disabled until those schemas are ready.
4. Enable capture/publishing, then publish a bounded enriched pilot. An Iceberg
   schema ALTER alone may leave the current data snapshot on its old schema.
   Enabled serving fails with `FinancialSnapshotSchemaNotReady` before running
   an Athena query until a committed data snapshot includes the new columns.
5. Review the generated/live Silver definition and its pinned hash, enable the
   independent serving gate, then run preflight, `source_test`, sync, readback and
   a replay. Gate enablement reads a small publication-only financial scope and
   replays only financial-enriched publications. Already served legacy batches
   with null financial history are not replayed. Original publication audit
   fingerprints are unchanged. New pending publications retain priority.
6. If authorized later, historical captures can be published through the same
   paths. Full historical recovery and financial dashboard changes are separate
   work; this release does not claim complete financial coverage or Shopify
   report parity.

Initial gate catchup uses one extra SELECT over publication metadata per catchup
invocation; Athena's per-query minimum still applies. Extraction retains the
existing cumulative 100 MB scanned-byte guard, 100 MB result guard, and bounded
2,000 source-order limit. These guards are operational limits, not a strict
billing cap: cancellation can arrive after bytes have been scanned. Record every
query's final statistics, minimum/rounding and Lambda/S3 costs in the rollout's
budget journal before invoking additional work. The current approved rollout
budget is at most $2 incremental AWS spend; broad historical backfill is paused.
Normal financial JSON increases stored bytes and response sizes, so validate the
bounded pilot before estimating long-term storage or runtime costs.

Rollback disables only `FINANCIAL_HISTORY_ENABLED` and restores compatible code.
Retain the additive columns and saved history. Disabled workers use explicit
projections, leaving these columns intact. Re-enabling the gate independently
rechecks relevant financial-enriched publications without forcing a fulfillment
replay. Do not drop recovered history or silently reset it to zero.

Offline validation: `python3 -m unittest discover -s
infra/shopify-serving-sync/tests -v`, `python3 -m py_compile
infra/shopify-serving-sync/*.py`, and a fresh ZIP outside the repository.
For an explicitly authorized migrated database, `test_database_live.py
--allow-production --financial-only` verifies the restricted writer's existing
column permissions and seven real transaction cases: null/stale parent retention,
older-parent capture arriving later, older capture, new financial event with an
unchanged parent timestamp, complete zero, replay, and the disabled gate. Each
case forces a real PostgreSQL error and checks prior-state rollback and isolation.
It persists no synthetic orders/checkpoints and runs no Athena queries; ANALYZE
may update existing order-table statistics. Live deployment and validation status
must be recorded separately from these offline tests.
