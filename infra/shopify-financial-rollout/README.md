# Shopify financial capture on existing tables

The three existing Shopify Lambdas carry complete dated sales-agreement history
from the API through raw S3, Bronze/Silver and Neon. Historical repair reuses
verified saved captures and fetches only identified gaps. The Shopify Sales
dashboard uses those dated events for money and order creation dates for counts;
its accounting is documented in the
[reporting README](../../gcp-backend/src/services/dbacSales/README.md).

## Existing resources and schema

AWS account `377790490017`, region `us-west-1`, bucket `gcp-lake-dev`:

| Existing Lambda | Financial change |
| --- | --- |
| `gcp-shopify-fetch-orders` | Checked agreement/sale pagination for updated orders and existing rotating refresh captures |
| `gcp-shopify-raw-to-bronze` | Validate whole histories before SQL; attach JSON to existing order snapshots |
| `shopify_serving_sync_neondb` | Select complete published history, preserve it independently and copy it into Neon |

Bronze's existing `gcp_bronze.shopify_api_order_snapshots_v1` adds nullable
`financial_history_version int`, `financial_order_updated_at timestamp`,
`financial_captured_at timestamp`, and `financial_history_json string`.
The existing `gcp_silver.shopify_api_orders_current_v1` exposes those fields;
its existing dependent items view is refreshed without changing item columns.

Neon's existing `serving.shopify_orders` adds equivalent integer/timestamptz
fields and `financial_history jsonb`, plus indexed `financial_first_event_date`
and `financial_last_event_date` in `America/Chicago`. The canonical additive
migration is [0053](../../gcp-backend/src/migrations/0053_shopify_financial_history.sql).
No new permanent tables, IAM edits, PostgreSQL grants, roles, secrets, schedules,
or storage prefixes are part of this rollout.

Version-1 JSON preserves Shopify's signed decimal strings, event/agreement IDs,
event dates, action/line types, quantities, currency and item references. It
includes `complete: true`, parent/capture timestamps and validated counts.
Verified empty histories contain `events: []`; missing history stays null.
Complete older-parent histories remain retained with their original provenance;
readers must check `financial_order_updated_at` against the current order version
before claiming freshness. A legacy capture cannot erase complete history.

## Schedule and data flow

The existing four daily fetch invocations and existing daily Bronze/serving
schedules retain their established configuration. Windows, overlap, CAS
watermarks, retry behavior and request/time bounds remain unchanged. Financial
capture also runs when the existing fulfillment refresh checks selected orders.
This rotating refresh does not establish complete historical financial coverage.
No scheduled full backfill was enabled.

Raw pages and completion manifests remain under
`raw/landing/shopify/dbac/`; financial continuations use the manifest's
`financialObjects`. Bronze validates raw checksums, parent versions, cursor
chains, IDs and counts before publishing. Serving validates normalized history,
provenance and counts before writing to Neon. The existing Bronze writer lock,
publication-last protocol and Neon transaction/checkpoint remain in use.
The existing roles already authorize the same tables and S3 paths; live
restricted-writer tests verified access to the added Neon columns without grants.

## Deployment and rollback

1. Build packages outside Git and retain the deployed ZIP/configuration for each
   function. Verify live source against the reviewed baseline, account, region,
   role and revision. `update_existing_lambda.py` changes only code and the
   independent `FINANCIAL_HISTORY_ENABLED` flag; fulfillment stays enabled.
2. Deploy compatible consumers with the financial gate false. Apply
   `shopify-serving-sync/upgrade_financial_schema.py` to an explicitly selected
   existing Neon host, then `shopify-raw-to-bronze/financial_migration.py` under
   the existing writer lock. Preserve all existing data.
3. Review Athena's canonical stored view against generated SQL and pin its hash
   in the migration and serving allowlists. The reviewed October 4 hash is
   `7c03688f619dae79c9b20326a431cd69395ced18fba9d2d54fb18e25876a5e92`.
4. Enable Bronze's financial gate and publish a bounded enriched pilot. A schema
   ALTER alone does not make the pinned Iceberg data snapshot schema ready.
5. Deploy the final reviewed serving package, enable its financial gate, run
   preflight and sync, and compare retained raw JSON with Neon. Initial catchup
   replays only financial-enriched publications; legacy null histories remain
   unknown instead of forcing a broad replay.
6. Enable fetch capture, run a normal invocation, publish its exact manifests,
   sync, reconcile and verify idempotent replays. All three financial flags
   remain enabled for the existing schedules after validation.

Rollback disables only the financial gate and restores the recorded compatible
ZIP under code-hash/revision guards. Retain added columns and recovered history.
Do not reset fetch watermarks or serving checkpoints, drop tables/columns,
overwrite immutable manifests, clear an unresolved writer lock, or modify IAM.
Any further historical capture requires its own reviewed scope and budget.

## Initial October 4, 2026 schema and pilot validation

- All three existing Lambdas were deployed and both financial/fulfillment flags
  read back true; unrelated configuration matched the saved baseline.
- Additive Neon and Bronze migrations succeeded. Three schema/view statements
  scanned zero bytes. No IAM or PostgreSQL grant changes were applied.
- A six-order pilot retained 18 agreements / 32 events. Its raw financial JSON
  exactly matched Neon; existing subtotal, total, refund and item-count
  aggregates matched their pre-pilot values.
- A normal Lambda invocation captured 24 updated orders / 70 events and
  completed a 50-order rotating refresh with zero unavailable orders. Both
  manifests passed Bronze publication and serving sync with zero pending
  batches.
- Across all three batches, **80 distinct order histories / 206 events** exactly
  matched retained raw JSON in Neon. All 80 fulfillment histories also matched;
  financial provenance was current. Verification used S3 and Neon, not Athena.
- Existing Neon contains 19,837 orders, 19,836 fulfillment histories and 80
  financial histories at verification. Remaining null histories were not
  backfilled or presented as zero.
- Published Bronze replay scanned zero bytes; unchanged serving replay issued
  zero Athena queries and added no duplicate records.
- **296 offline tests** passed across fetch, Bronze, serving and budget suites.
  Nine live restricted-writer/rollback checks passed with zero persisted
  synthetic rows and zero Athena queries.

Deployed package hashes (base64 SHA256):

| Lambda | Hash |
| --- | --- |
| Fetch | `9cElC2R4Tzqq1joeUg13AxMey3qVGstrBddsiUGBefQ=` |
| Bronze | `kfYcTmfpeELyzzdj9voI6akfEuuCwZ4RydmBCusX6Zc=` |
| Serving | `k5I9pB9/sdq/LY2WisSwQoqX1IqytjgyQH+3WgM24Z8=` |

Detailed private audit artifacts, raw pilot data, rollback ZIPs, configurations,
query journals and cost evidence stay outside Git under
`/tmp/shopify-financial-rollout-20261004/` (directory mode 0700).

## Budget tracking

Approved cumulative one-time incremental AWS limit: **$2**. The local ledger reserves funds
before cloud work and refuses reservations beyond the limit. This bounded
initial rollout reserved $1 for schema/pilot work and $0.50 for other services.
The historical repair shares the same cumulative $2 limit. Scan cancellation is an operational
safeguard rather than a strict billing cap, so the scope and input sizes were
reviewed before submitting queries.

Initial rollout Athena evidence: **30 statements**, **29,774,798 actual bytes scanned**
(29.77 MB), conservatively **293,601,280 billable bytes** including per-query
minimums/rounding. Regional `us-west-1` pricing was verified against the
[official Athena offer](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonAthena/current/us-west-1/index.json):
$6.75/TB, yielding approximately **$0.001982** for Athena. Billed Lambda reports
add approximately **$0.00185**. A separate conservative **$0.10 allowance** covers
indirect S3 requests, Glue, logging, transfer and first-month added storage.
The padded total estimate is **below $0.11**, comfortably within $2. It is an
estimate, not the delayed AWS invoice or a promise of zero ongoing costs.

`cost_report.py --audit-dir /tmp/shopify-financial-rollout-20261004` reads final
query statistics and billed runtime reports; it submits no SQL or invocations.
Save serving query journals from the existing run log alongside Bronze stage
logs before generating the report. Keep all detailed evidence private.

Local validation commands:

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -q
python3 -m unittest discover -s infra/shopify-raw-to-bronze/tests -q
python3 -m unittest discover -s infra/shopify-serving-sync/tests -q
python3 -m unittest discover -s infra/shopify-financial-rollout/tests -q
```

## Reusing saved financial history for an authorized historical repair

`reuse_financial_history.py` bridges already captured, verified sales histories
through the existing order tables. It creates newly identified selected-order
completion manifests under the existing raw prefix; it never changes historical
completion objects, existing publication rows, raw watermarks or their checksums.
There is no new table, role, grant, storage prefix, scheduler or Shopify request
in the reuse path. Historical repair requires an explicitly reviewed cohort and
the remaining approved AWS budget; capturing events alone does not establish
financial report parity.

1. Inventory the saved financial roots with direct S3 reads, verifying original
   compressed bytes and SHA256 values before building a private decoded cache.
   `read_capture(storage, completion_key)` supplies that validation. An equivalent
   verified cache record contains `manifest_key`, `manifest`, `manifest_hash` and
   `pages` as `[object_key, decoded_envelope]` pairs. Keep this cache outside Git.
2. Choose one complete saved capture per order whose parent update timestamp
   matches the latest order/API inventory. Skip orders whose Neon capture is
   already current. Record missing/stale order IDs separately. Also enumerate
   older orders for financial activity after the reporting-history start; a
   created-date cohort alone cannot establish refund/edit coverage.
3. Assemble bounded cohorts using `prepare_bridge(captures, selected_by_source,
   run_seed=<stable seed>, now=<fixed UTC timestamp>,
   expected_order_versions={<order ID>: <current UTC update timestamp>})`.
   Selections map original completion keys to explicitly chosen IDs. The planner
   revalidates every source count, parent version and financial cursor chain;
   it combines selected pages from multiple original batches. Complete histories
   after assembly must equal their original normalized JSON and provenance.
   By default, `compact_order_pages=True` combines initial order envelopes only
   when their original capture timestamp is identical. It preserves every
   order/item value and timestamp, original object/query/variable lineage, and
   untouched financial continuations. The compaction version participates in
   the new deterministic identity; `False` retains the earlier layout/identity.
   Previously saved plans remain valid for ordinary write/replay.
4. Review `plan.summary`: source/order/item/event counts, artifact bytes,
   decompressed bytes and the exact expected number of worker SQL statements
   under current row/SQL-byte chunk bounds. Begin with roughly 400 orders and
   shrink a cohort if it exceeds the existing 100 ordinary-page, 1,000 financial-
   page, 1,000 order, 5,000 item or 50 MB decompressed bounds. Reuse performs no
   fulfillment recapture, no Shopify calls and no Athena scan of raw history.
   After the pilot, compact pages may support larger cohorts without a Lambda
   update. Keep the deployed 100-row/250 KB SQL bounds and allow runtime margin;
   the October 4 operator limited compact cohorts to 28 expected statements for
   the existing 300-second Bronze Lambda. Exclude already published orders when
   replanning, and drain serving until `remaining_batches` is zero.
5. Reserve the bounded S3/publication allowance in the local budget ledger before
   cloud work. `write_bridge(s3, plan)` revalidates artifact checksums/completeness,
   conditionally writes gzip objects and writes completion last. It does not
   invoke Lambda or submit SQL. Deterministic run IDs and a fixed planning time
   make retry bytes stable; identical objects are reused and conflicts stop
   without overwrite. The caller must verify the intended AWS account/region.
6. Publish each new completion through the existing financial-enabled Bronze
   Lambda's `process_manifest` mode, retaining its exclusive writer lock, SQL
   progress and publication-last checks. Sync the existing serving consumer in
   its bounded 2,000 source-order groups. Journal every query and invocation;
   settle actual/minimum-billed scan and runtime costs before adding work.
7. Fetch only the remaining explicitly identified missing/stale histories using
   the existing collector's selected-order support, with financial capture on
   and fulfillment capture off when only financial history is needed. Current
   complete fulfillment history is retained independently by the consumers.
   Deliberately overlap new collection with the repair and deduplicate through
   existing order/sale IDs and whole-history parent-version precedence.
8. Reconcile complete financial provenance and event JSON from retained source
   to Neon, compare order/item monetary aggregates, and test replay with no new
   records or Athena queries. Account for orders unavailable from today's API;
   never label missing data as complete or a zero-event history.

The planner retains every original `capturedAt`, financial parent version and
continuation variable. New envelopes explicitly identify themselves as reused
verified pages and carry original manifest/hash/object lineage. Reuse therefore
cannot turn a stale capture into a fresh one by changing its receipt timestamp.
Raw receipt/completion times describe the new transport only. Restart from
saved plans and normal control state after a terminal failure; do not clear an
uncertain writer lock or create new identities to bypass partial progress.


## Historical repair validation — October 5, 2026

The approved repair is complete in the existing AWS and Neon resources. The
application changes remain on review branches; no application PR was merged.

- Inventoried 18,870 orders from January 2024 through the capture cutoff. Checked
  every agreement page on all 24,984 older available orders; none had activity
  in the reporting period. Missing/unavailable API records cannot be recreated.
- Reused complete current saved histories for 18,566 orders and fetched 1,200
  identified missing/stale histories, including older existing serving orders.
  Five original pilot groups and 24 compact groups transported the reused data;
  six bounded groups transported newly captured histories.
- Compared every final history with its normalized retained source: **19,843
  current financial histories and 45,486 distinct sale events**, with **19,836
  existing fulfillment histories preserved**. No duplicate sale IDs remained.
- Live reporting reads reconciled sources, items, chart bins, all paginated order
  exports and monthly totals over three periods. January 1–October 1, 2026 matches
  all eight Shopify screenshot figures: net **$436,844.55**, total **$452,676.82**,
  and **5,603 placed orders**. The original one-year screenshot is fully explained
  by five later October 2 evening orders in the newer capture: +$250 net and +5
  placed orders, with corresponding gross/discount/shipping/tax differences.
- Published-manifest and unchanged-serving replays created no additional records,
  submitted no Athena queries and scanned zero bytes. Desktop and mobile checks
  passed for the breakdown, order export, item totals and chart animation.

One serving transaction failed with a terminal database protocol error and was
rolled back. Its explicit retry succeeded; both attempts are included in the
cost evidence. Final serving backlog was zero. Private raw captures, database
snapshots, logs, credentials and query journals remain outside Git.

Historical publication used **833 Athena executions**, scanned **327,451,206
bytes (327.45 MB)** and had **8,885,633,024 minimum/rounded billable bytes**.
Completed Lambda REPORT records and Athena query metadata estimate **$0.15874**
for historical Athena/Lambda operations. Including the earlier rollout and
conservative indirect-service allowances, the cumulative padded estimate is
**$0.91257**, below the approved **$2 limit**. These are tracked estimates, not an
AWS invoice. Read-only final reconciliation submitted no Athena SQL.


## Older-order history follow-up — October 5, 2026

A later reporting read found 41 older serving orders with no persisted financial
history. The earlier API boundary audit had verified that those exact parent
versions had no financial activity since January 2024, but that audit was not
stored as whole-history evidence on their order rows. One December 2017 order
updated in July 2026 therefore blocked current-period totals; the other missing
histories also blocked prior-year comparisons.

The approved targeted repair captured all 41 orders and 68 financial events
through the existing collector, with fulfillment recapture disabled. All events
were before January 2024. The existing Bronze and serving Lambdas published the
histories; the July 5–22, 2026 net is $51,966.30 for 357 placed orders, the prior
June 17–July 4 net is $33,109.33 for 370 orders, and last-year July 5–22 net is
$57,458.72 for 309 orders. Selected, prior and prior-year history coverage is
complete. Fulfillment and fresh source metadata were preserved on all targets;
closed YTD and one-year screenshot reconciliation remains unchanged.

The API activity-date boundary audit does not replace persisted history for an
older order that exists in Neon. Coverage verification must include all serving
rows that the reader can conservatively select, including older rows introduced
by legacy captures. Capture their complete histories even when the audit proves
zero recent activity; do not bypass the reporting guard or fabricate an empty
history from the absence of recent events.

The repair submitted 9 Athena queries and scanned 16,008,521 bytes (16.01 MB).
Bronze and serving replays submitted no queries and added no records. Tracked
Athena/Lambda estimate is $0.00131; with the new indirect allowance, cumulative
padded rollout cost is $0.96387 against the $2 cap. No new permanent tables, IAM
policies, schedules or application code changes were needed.
