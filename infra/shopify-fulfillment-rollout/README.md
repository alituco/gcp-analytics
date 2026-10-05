# Shopify fulfillment history rollout

**Live status, October 1, 2026: deployed, backfilled and verified end to end.**
All three existing Lambdas have fulfillment processing enabled. The January
2024–September 2026 run completed all 144 weekly batches: **18,757 orders,
18,567 fulfillments, 26,044 fulfillment items and 298,277 shipment events**.
Its order count matches a fresh independent exact Shopify count.

Final verification checked 165 retained batches and **19,558 distinct order
histories** across the main history, older candidates, supplemental captures,
cutover day and ordinary refreshes. Every complete JSON history exactly matched
Neon: zero missing, invalid, older, changed-at-equal-time or unmatched-newer
captures. This includes 366 explicitly empty histories. All 198 publication
manifests were accounted for (162 newly published, 36 already published), and
serving finished with zero pending batches. An ordinary Bronze replay wrote no
batches and scanned zero bytes; the final serving no-op issued zero Athena
queries. Final verification itself used only S3 and Neon, not Athena.

One other legacy order from 2017 remains outside the verified cohort with null
history. Its cached boundary summary has only a fulfillment created in 2017,
updated in 2018, and no transit/delivery dates, so the historical selector did
not select it. Null history is not treated as a verified empty collection.

The latest ordinary fetch captured 34 updated orders through
`2026-10-01T19:44:11Z` and independently refreshed 50 orders, with none
unavailable. Seven real PostgreSQL replacement/rollback scenarios passed without
retaining synthetic data, and all **280 offline tests** pass.

No IAM policies, database grants, secrets, tables or schedules were created or
changed by this rollout, apart from adding three columns to each existing order
table and updating existing views. The earlier proposed additional-table IAM
requests were denied and were abandoned. The historical run covers January
2024 through September 2026; the separate older-order audit inspected 24,984
orders and selected 749 for full capture, plus three conservative cancelled-order
supplements. The historical run ID is `994ef8e01b8349a7b4f2818820242026`.

The successful-or-cancelled positive-quantity fulfillment-date candidate matches
Shopify's **18,566 fulfilled orders**, both for the whole period and all 33
individual months. Shipment and delivery date candidates still differ from
Shopify's reports; they are diagnostics, not adopted equivalent metrics. See
[the reconciliation results](../shopify-serving-sync/FULFILLMENT_RECONCILIATION.md).

## Scope

Use the three existing Lambdas in account `377790490017`, region `us-west-1`:

- `gcp-shopify-fetch-orders`
- `gcp-shopify-raw-to-bronze`
- `shopify_serving_sync_neondb`

Add three nullable columns to the existing order tables:

| Meaning | Existing Bronze orders table | Existing Neon `serving.shopify_orders` |
| --- | --- | --- |
| Complete capture version | `fulfillment_history_version` (`int`) | `fulfillment_history_version` (`integer`) |
| Capture time | `fulfillment_captured_at` (`timestamp`, UTC) | `fulfillment_captured_at` (`timestamptz`) |
| Complete history | `fulfillment_history_json` (`string`) | `fulfillment_history` (`jsonb`) |

Version `1` means the complete snapshot was validated. Null means details have
not been collected. A complete JSON payload with `fulfillments: []` means there
are zero fulfillments. The JSON contains fulfillment status/dates, tracking
entries, fulfilled line-item IDs/quantities, and shipment events. The existing
order-item and publication tables remain the same.

The existing Silver orders view and serving extraction independently choose the
newest complete fulfillment capture. A later order-only snapshot cannot erase
history; a newer complete empty snapshot can replace an older nonempty one.
Ordinary business-order status and financial fields keep their existing winner.

**No new tables, IAM policy edits, PostgreSQL grant changes, administrator work,
secret changes, app reinstallation, or additional AWS schedules are required.**
Use existing credentials and table permissions. A permission failure stops the
operation for investigation; these helpers do not modify access policies.

## Deploy downstream support first

Run commands from the repository root with the intended AWS profile selected.
Keep credentials in existing ignored environment files; do not paste secrets
into commands, this document, or generated audit reports. Store ZIPs, rollback
packages and audit output outside the repository.

1. Build and test all three packages. The fetch runner's `package()` function,
   Bronze `build_zip.py`, and serving `build_zip.py` build their respective ZIPs.
   Record the old deployed code hashes and preserve rollback packages.
2. Add the three Neon columns using existing migration
   `gcp-backend/src/migrations/0051_shopify_fulfillment_history.sql` after `0050`.
   `infra/shopify-serving-sync/upgrade_fulfillment_schema.py --env-file
   '<existing-migration-env>' --expected-host '<approved-database-host>' --profile
   dev` previews the target; add `--apply --allow-production` to apply the
   authorized additive migration. It checks account/host, verifies the existing
   table and column types, and commits once without changing grants.
3. Deploy compatible serving and Bronze code with their fulfillment gates off
   using `update_existing_lambda.py`. The old Bronze deployment insists on the
   exact old schema, so compatible gate-off code must be deployed **before** the
   Bronze ALTER. The helper checks the current code hash and revision, preserves
   other environment values, and leaves role/schedule settings unchanged.

   ```bash
   python3 infra/shopify-fulfillment-rollout/update_existing_lambda.py \
     --function gcp-shopify-raw-to-bronze \
     --expected-code-sha256 '<current-bronze-code-hash>' \
     --zip '/tmp/<reviewed-bronze-package>.zip' --gate false --profile dev --apply
   ```

   Repeat with `shopify_serving_sync_neondb` and its reviewed package/hash.
4. Preview `python3 infra/shopify-raw-to-bronze/fulfillment_migration.py` locally.
   Apply the existing-table migration with the compatible Bronze code hash:

   ```bash
   AWS_PROFILE=dev python3 infra/shopify-raw-to-bronze/fulfillment_migration.py \
     --apply --allow-athena \
     --compatible-bronze-sha256 '<new-compatible-bronze-code-hash>' \
     --audit-dir '/tmp/<fresh-fulfillment-schema-audit>'
   ```

   This holds the existing Bronze writer lock, adds only the three order
   columns, and refreshes the existing orders/items views. It verifies exact
   reviewed schemas and view definitions. The October 1 reviewed Athena orders
   view hash is `4d320632830cb4878eb7068bab589f536b2921cd21b0d5fea98f569499a0bf3a`;
   the existing item view hash remains
   `af124acf9b0e9276ffc829b7f81ac15ad9564c68f463a74300fbf9b882ddcc47`.
   These are whitespace-normalized SQL hashes, not file-byte hashes. Unknown
   definitions fail for review; do not bypass the checks.
5. Enable `FULFILLMENT_HISTORY_ENABLED=true` on Bronze using the same
   existing-Lambda helper with `--gate true` and its exact current hash. Run its
   preflight and verify the expanded schema. Keep the serving gate off until the
   first enriched Bronze batch has committed a new data snapshot. An ALTER alone
   updates Iceberg's current schema but does not update the schema associated
   with its existing data snapshot; serving's pinned reads would fail closed.
6. Deploy compatible fetch code, enable its gate, and record the UTC cutoff and
   current ordinary fetch watermark. The existing four daily fetch invocations
   continue collecting orders and now attempt a bounded independent fulfillment
   refresh. The ordinary fetch watermark is not reset.
7. Publish a bounded enriched pilot through Bronze, verify its current data
   snapshot references the expanded schema, and only then enable the serving
   gate. Run serving preflight/source validation followed by a normal sync and
   verify fulfillment JSON in the intended Neon database.

## Historical pilot and backfill

Start with a **new 32-character hexadecimal backfill ID**. Do not reuse an old
order-only run ID or mark its completed chunks as enriched. Use seven store-local
days per chunk, one worker, and skip rereading financial agreements. The latest
completed local date is the historical end date; date boundaries use
`America/Chicago` and the end date is inclusive.

Example for a rollout on October 1, 2026:

```bash
AWS_PROFILE=dev python3 infra/shopify-fetch-orders/run_lambda_backfill.py \
  --apply --deploy --expected-code-sha256 '<current-fetch-code-hash>' \
  --start-date 2024-01-01 --end-date 2026-09-30 \
  --backfill-id '<new-32-character-hex-id>' \
  --audit-dir '/tmp/<fulfillment-raw-backfill-audit>' \
  --fulfillment-history --skip-financial-history --chunk-days 7 \
  --workers 1 --newest-first --max-chunks 1
```

The first `--deploy` publishes an immutable version of the reviewed local
fetch package; the runner invokes that version. The separate code-update helper
does not publish a version automatically. Once the pilot succeeds, resume the
same run ID/dates/options and audit directory, omit `--deploy` and `--max-chunks`,
and supply the actual deployed code hash. Completed chunks are verified and
skipped. Do not change chunk size on an existing run. If a seven-day chunk exceeds
execution/API bounds, inspect its retained claim before choosing a separate
reviewed one-day run; never delete an ambiguous claim to force a retry.

Before completing the historical run, process the pilot's completed manifest
with Bronze `process_manifest`, run the existing serving worker in its normal
sync mode, and verify real retained fulfillment JSON in Neon. Reinvoke the same
manifest and confirm it is already published and has no duplicate effects.
Include complete-empty, partial/split, cancelled, and updated-event examples in
the validation; synthetic database tests are separate from real pipeline proof.

After the raw root manifest is complete and verified, publish historical chunks
**sequentially using the existing Bronze Lambda**:

```bash
AWS_PROFILE=dev python3 infra/shopify-raw-to-bronze/load_backfills.py \
  --apply --run-id '<same-backfill-id>' \
  --expected-code-sha256 '<enabled-bronze-code-hash>' \
  --audit-dir '/tmp/<fulfillment-bronze-backfill-audit>'
```

To overlap Bronze publication with a long-running raw extraction, use the
operator follower instead of waiting for every raw chunk to finish:

```bash
python3 infra/shopify-fulfillment-rollout/publish_completed_batches.py \
  --apply --profile dev --backfill-id '<approved-backfill-id>' \
  --expected-code-sha256 '<enabled-bronze-code-hash>' \
  --audit-dir '/tmp/<fulfillment-publication-follow-audit>' \
  --include-incremental --candidate-audit-dir '/tmp/<older-candidate-capture-audit>' \
  --follow --max-minutes 180 --max-invocations 1000
```

Repeat `--backfill-id` for each explicitly approved run. The follower lists only
those runs' completed-manifest prefixes; `--include-incremental` additionally
includes the existing ordinary completion prefix. It validates completed
manifest identity before sequentially invoking the existing Bronze
`process_manifest` path. Already published control states are skipped. A root
manifest need not exist yet: each immutable completed chunk can be published
while the raw producer works on later chunks. With `--follow`, discovery polls
every 30 seconds until all selected backfill roots are verified complete and all
currently discovered manifests are published. An optional candidate audit
directory keeps the follower running until its capture `summary.json` is complete
and its listed ordinary manifests are published. Ordinary completed candidate
manifests can already be discovered through `--include-incremental` before that
summary finishes.

The helper checks AWS account, bucket region, exact deployed Bronze code hash,
active state and enabled fulfillment gate, and rechecks the function before each
invocation. It preserves local intent/result/summary audit files and reads back
publication state after success. It stops on an invocation error, ambiguous
response, unexpected scope/code, 1,000 new invocations, or the configured time
limit; it never automatically clears a writer lock. Resume the same scope and
audit directory after reviewing any error. It performs no direct S3 writes,
Shopify requests, DDL, IAM edits or schedule changes. All lake writes use the
existing Lambda, existing tables and normal writer lock. The ordinary raw fetch
checkpoint is observed for audit and never restored or changed. A naturally
running fetch may legitimately advance it during publication.

The loader uses the normal order/items/publication path, skips published batches,
and uses the existing writer lock. It does not create staging tables. Do not use
`bulk_load.py` for fulfillment history: that older helper creates per-run external
staging tables, and enriched manifests are explicitly rejected there.

The January 2024 start covers the reporting cohort, but older orders can have
fulfillments inside the reporting period. `older_order_boundary.py` provides a
read-only, resumable audit of those older orders, saving local evidence only:

```bash
python3 infra/shopify-fulfillment-rollout/older_order_boundary.py \
  --run-audit --credentials-env scratch/shopify/.env \
  --audit-dir '/tmp/<older-order-boundary-audit>' --report-start 2024-01-01
```

It paginates lightweight order/fulfillment summaries, verifies exact fulfillment
counts, and selects candidates with reporting-period fulfillment creation,
update, transit or delivery dates, or evidence of outstanding work. The query
uses the store-local boundary converted to UTC. It checks starting/ending order
counts and preserves each immutable page; rerun the same directory to resume.
`summary.json` contains candidate IDs and reasons for a reviewed bounded full
capture through the existing raw/worker path. The audit itself neither captures
complete histories nor writes to AWS or mutates Shopify. It does not claim
complete shipment-event history for excluded older orders. A 100-order live probe
on October 1 took 0.589 seconds with query cost 29; a full sweep's duration depends
on actual latency/throttling and is not guaranteed. Only claim boundary coverage
once the selected full captures and their serving readback are verified.

Selection criteria version 3 keeps cancelled physical orders eligible when a
nonterminal fulfillment has explicit transit/open/active-shipment evidence.
Cancellation only suppresses the unfinished-order fallback. An old successful
fulfillment with no delivery confirmation and no explicit shipment evidence
remains excluded unless a reporting-period date qualifies it. This historical
selector is deliberately narrower than the ongoing shipment watchlist; it does
not claim complete event coverage for all unknown-delivery histories.
Existing version 2 audit directories are preserved and refused for in-place
criteria upgrades. Use a separate directory for version 3 evidence, and keep any
reviewed supplemental captures separate from the original candidate set.

Capture the reviewed candidate set with the operator helper, initially limiting
the run to one batch:

```bash
python3 infra/shopify-fulfillment-rollout/capture_older_candidates.py \
  --apply --boundary-summary '/tmp/<older-order-boundary-audit>/summary.json' \
  --expected-code-sha256 '<current-reviewed-fetch-code-hash>' \
  --credentials-file scratch/shopify/.env --profile dev \
  --audit-dir '/tmp/<older-candidate-capture-audit>' \
  --batch-size 50 --max-chunks 1
```

New captures require the complete, reconciled boundary summary with selection
criteria version 3. Keep that source summary unchanged during capture: its exact
checksum, selected IDs, batch size, boundary and reviewed deployed/local code
hash are bound to the local run identity. Requests are sequential and include
only selected numeric order IDs. Every expected ID must be observed before the
completion manifest can be written; a missing or unrequested order aborts the
batch without publication. Full capture uses ordinary raw storage and the
existing `selected_orders` contract, so the normal Bronze worker discovers it.
No main checkpoint or refresh control is changed by this capture helper.

After verifying the pilot, rerun the same command without `--max-chunks` to
continue. Completed local chunks are replayed by verifying all existing S3 raw
artifacts, counts and exact selected IDs; they issue no new Shopify requests or
raw writes. A retained `running` claim requires explicit review and is never
silently recaptured. If review confirms its completion manifest exists, use the
same command with `--reconcile-chunk <number>` to verify that existing manifest
and finalize local state without creating another batch. Missing or invalid
completion evidence leaves the claim unresolved.

For a completed version 2 capture, add `--verify-existing-v2` and use its original
summary, capture directory, batch size and recorded code hash. This only verifies
the retained completed manifests and artifacts; it makes no Shopify requests,
raw writes or audit changes, even after the deployed fetch package has changed.
It refuses new runs, missing chunks and running claims. Successful verification
covers only that original version 2 selection, not additional version 3
candidates or a separate supplement. The original audit files remain unchanged.

Use the resulting `summary.json` completion keys to publish candidate batches
through Bronze `process_manifest` and then the ordinary serving sync. Seed any
unfinished shipments from each verified ordinary manifest with
`infra/shopify-fetch-orders/seed_fulfillment_watchlist.py --manifest-key '<key>'
--profile dev --apply`. Seeding updates only the existing refresh control using
conditional writes and replay markers; it does not add a schedule or table.

Historical Lambda chunks require fully elapsed local dates. Orders captured
earlier on the current day before the fulfillment gate was enabled may not be
covered immediately by the ordinary watermark. Validate them through a bounded
selected-order/current-day capture or the independent refresh before claiming
complete coverage through the cutoff. Future ordinary captures and independent
refresh overlap with historical snapshots; latest complete capture selection
resolves the overlap.

## Verification and daily operation

Verify each stage separately: raw checksums/counts and complete artifacts,
Bronze full-field readback followed by publication, serving extraction controls,
then the intended Neon database. Keep the actual run IDs, manifest keys, query
IDs, scan bytes, coverage dates and database counts in an audit directory outside
the repository. Never put actual credentials in the audit.

The existing schedules remain: fetch at 03:00/09:00/15:00/21:00 Phoenix time,
Bronze at 03:30, serving at 04:00. Consequently a midday raw capture normally
reaches reporting the next morning. Fulfillment child refresh runs within the
existing fetch invocations with independent cursors and an unfinished-shipment
watchlist. It is bounded and can defer when execution time is short; a full
historical scan is not promised daily. Monitor refresh results and Bronze/serving
backlogs until caught up. Serving uses bounded batches, so a large publication
backlog can require multiple normal sync invocations.

The October 1 rollout seeded **1,709 watched orders**. At 20 watched orders per
fetch and four fetches per day, the watch lane alone takes roughly **22 days**
to revisit that population. Ordinary updated-order capture and the recent-order
lane can refresh records sooner; retries, deferrals and additions can lengthen
the rotation. This is not a guarantee that every shipment's child events are
refreshed daily. The historical lane similarly advances at most 60 orders per
day, independently of the ordinary update watermark.

All paths retain existing request, row, SQL-size and scan guards. Oversized
captures or ambiguous jobs stop for review without truncating history. Added
JSON increases API work and existing snapshot/storage/query sizes; it creates
no new table or schedule resource. Fulfillment dates describe different events:
created, in transit and delivered. A period metric still needs explicit store
timezone and partial/cancelled fulfillment rules before comparison with Shopify
Analytics; current `FULFILLED` order status is not that period metric.

Once the main historical root is complete and serving has caught up, run the
read-only final verifier. It creates only a local audit directory:

```bash
python3 infra/shopify-fulfillment-rollout/verify_fulfillment_rollout.py \
  --profile dev --run-id '<completed-historical-run-id>' \
  --expected-serving-code-sha256 '<reviewed-serving-code-hash>' \
  --older-summary '/tmp/<older-candidate-capture-audit>/summary.json' \
  --ordinary-manifest-key '<cutover-day-completion-key>' \
  --ordinary-manifest-key '<cancelled-order-supplement-completion-key>' \
  --ordinary-manifest-key '<latest-normal-or-refresh-completion-key>' \
  --reference-report '/tmp/<actual-shopifyql-report>/report.json' \
  --audit-dir '/tmp/<fresh-final-verification-audit>'
```

The verifier requires the full January 2024–September 2026 historical root,
checks contiguous batch windows, every retained artifact's hash/count, and the
exact older-order candidate identity from its capture audit. Each expected
order must have a complete Neon capture at least as recent as its verified raw
capture. Equal timestamps require exact complete JSON equality; newer validated
captures are reported separately because ongoing refresh may have superseded
the backfill. For those newer rows, this check establishes structural completeness
and freshness, without matching the newer payload to its own raw artifact.
`captureCoverageVerified` therefore differs from
`allCapturesExactlyMatchedToProvidedRaw`; both are recorded explicitly.
Missing, unknown, older, invalid, or equal-time changed captures
fail the check. Complete empty JSON remains distinct from legacy null.

Include every relevant enriched ordinary completion, repeating the argument as
needed. Those arguments are optional in the generic verifier, so omitting the
cutover, supplemental or latest captures narrows the verified cohort. Separately
compare the historical `distinctOrders`, `orderCount` and
`fulfillmentOrderCount` with an independent exact Shopify `ordersCount` for the
same created-date interval before claiming source coverage; internal manifest
agreement alone does not establish that independent count.

Neon queries run in one repeatable-read, read-only transaction, rolled back
after reading. The helper never invokes a Lambda, runs Athena, writes to S3,
creates database objects, or changes any processing state. Only aggregate counts,
manifest checksums/keys, and report comparisons are retained locally, without
tracking values, order IDs, credentials, or raw payloads. It rechecks the expected
serving code/gates and database destination. Running it before catchup completes
will report expected missing/older captures; that is not evidence of lost data.

The actual ShopifyQL report is available through existing app access. See
[report reconciliation](../shopify-serving-sync/FULFILLMENT_RECONCILIATION.md)
for the query and baseline. The verifier compares its period totals with
explicitly named event-date candidates from the existing order table, without
asserting analytics parity. Reconcile any delta by month and investigate
split/cancelled/boundary orders. Period distinct counts must be recomputed across
the whole interval, not summed from monthly distinct counts.

## Cost and scan guidance

Use **$4 as the conservative planning target for this rollout**, within the
agreed $4–5 tolerance. This is not a final bill or an enforced spending cap;
include Athena, Lambda, S3 and Glue when reviewing actual charges.

The October 1 cost audit's deliberately padded full-rollout estimate was
**$3.37**, including the first month of added S3 storage and allowances for all
remaining operations. This is an incremental AWS estimate, not the account's
bill, external database billing or a forecast of ongoing monthly ingestion.

During long backfills, process published serving backlogs in batches near the
existing 2,000-source-order limit while extraction and publication continue.
Defer small remaining tails until publication finishes, avoiding repeated
small extractions that reread history. Final verification compares S3 artifacts
with Neon and runs **zero
Athena queries**. Already-published Bronze batches and unchanged serving sources
also issue no Athena queries. Bronze uses batch and partition filters; preserve
its full-field reconciliation and immutable retry SQL during the rollout.

The existing Bronze guard allows **100 MB per query**; serving allows **100 MB
cumulatively per invocation**. Both are best-effort scan guards: polling can
observe an overrun after work has occurred. They are not billing caps. Athena's
on-demand scan rate in **us-west-1 is $6.75/TB**, verified for this rollout against
the [official regional price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonAthena/current/us-west-1/index.json)
(`USW1-DataScannedInTB`, SKU `BE4MTCX7QUSVD6PE`). Scanned bytes are rounded up to a
megabyte with a **10 MB minimum per query**, so small-query counts matter even
when actual scanned bytes are tiny. [AWS Athena cost model](https://docs.aws.amazon.com/whitepapers/latest/big-data-analytics-options/amazon-athena.html).

## Rollback

Disable the enriched fetch gate first. Finish or explicitly reconcile already
completed enriched raw manifests with the compatible Bronze consumer. Then turn
downstream gates off if required. **Keep compatible code and the nullable
columns/data**. Do not restore the old exact-schema Bronze ZIP, drop columns,
reset checkpoints or clear writer locks as a shortcut. A disabled serving gate
preserves collected JSON, and re-enabling it catches up publications that were
processed with the projection disabled.

## Offline checks

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
python3 -m unittest discover -s infra/shopify-raw-to-bronze/tests -v
python3 -m unittest discover -s infra/shopify-serving-sync/tests -v
python3 -m unittest discover -s infra/shopify-fulfillment-rollout/tests -v
```

Package-specific details: [fetcher](../shopify-fetch-orders/README.md),
[Bronze](../shopify-raw-to-bronze/README.md#fulfillment-history-in-existing-order-tables),
[serving](../shopify-serving-sync/README.md).
