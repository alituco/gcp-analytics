# Shopify financial capture on existing tables

The three existing Shopify Lambdas now carry complete dated sales-agreement
history from the API through raw S3, Bronze/Silver and Neon. This rollout covers
capture and transport. Financial dashboard accounting and full historical
backfill remain separate, paused work.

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

## October 4, 2026 live validation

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

Approved one-time incremental AWS limit: **$2**. The local ledger reserves funds
before cloud work and refuses reservations beyond the limit. This bounded
rollout reserved $1 for schema/pilot work and $0.50 for other services; it did
not launch a full historical backfill. Scan cancellation is an operational
safeguard rather than a strict billing cap, so the scope and input sizes were
reviewed before submitting queries.

Final Athena evidence: **30 statements**, **29,774,798 actual bytes scanned**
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
