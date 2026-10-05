# Shopify channel enrichment

User approved Athena migration/backfill/validation on September 25, 2026.
Scope: Jan 1, 2024 through completed September 2026 dates, newest first. No
customer extraction, new IAM policies, or Neon schema/channel-column changes.

## Order and safeguards

1. Run fetch, Bronze and serving unit tests. Current total: 136 passing.
2. Save deployed ZIPs for rollback. Deploy serving compatibility first, preserving
   environment, role, memory, timeout and schedule. Both legacy and additive
   view hashes are accepted, without relaxing checks on ranking/join behavior.
3. Temporarily pause the Bronze daily schedule; confirm no active writer or
   unfinished v1 batch. Do not alter the fetch/serving schedules.
4. `channel_migration.py` defaults to read-only planning. Apply requires
   `--apply --allow-athena --compatible-serving-sha256 HASH --audit-dir NEW_DIR`.
   It validates existing schemas/view hashes, uses the shared writer lock,
   adds two nullable Iceberg columns, replaces the orders view, and refreshes
   its dependent item view. Three Athena DDL statements; no DROP/DELETE.
   Uncertain failures retain writer lock and query audit for review.
5. Deploy the new Bronze ZIP while its schedule remains paused, validate
   metadata and serving preflight, then restore the original Bronze schedule.
6. Deploy the fetch ZIP using the code-hash/revision guards. Pilot a fresh
   September backfill ID with `--newest-first --workers 1`; keep raw and
   completion manifests isolated. Existing daily checkpoint must not be written
   by manual jobs. All item pages are retained to preserve winning-snapshot joins.
7. Publish September and validate channel values, uniqueness, matching items,
   full-field reconciliation, and replay. Then fetch older history backward.
   Prefer bulk publication over hundreds of per-batch MERGE calls to limit scans.
   `load_backfills.py` now requires `--expected-code-sha256` rather than a stale
   hardcoded hash if using the per-manifest loader.
8. Record actual query scans and counts. Confirm all schedules restored and
   daily fetch/backfill replay tests passed. Never claim historical monetary
   values are unchanged when Shopify itself changed an order since its last
   capture; transformation tests verify enrichment alone preserves all amounts.

## Data semantics

- `source_name`: unmodified `sourceName` (web, app ID, subscription source, etc.).
- `sales_channel`: unmodified `channelInformation.channelDefinition.channelName`.
- Null remains null. No inferred labels, no fallback overriding another field.
- Bronze is append-only, published batches immutable. Fresh raw/backfill IDs
  produce fresh order/item snapshots. Most recent source updated_at wins;
  captured_at breaks ties. Items follow the exact winning order snapshot.
- Static historical reporting/reconciliation tables are not rebuilt.
- New raw snapshots can naturally update existing financial values in serving
  via its unchanged daily sync; no manual Neon refresh is part of this rollout.

## Costs and rollback

No Athena is run until explicit approval. Batch MERGEs and bounded validation
queries are preferred. Record actual scans, including failures; shared workgroup
and worker limits are not guaranteed billing caps. No scheduler/IAM additions.

If migration or publication fails, stop and inspect the recorded query IDs and
writer control state. Do not clear locks or delete published batches. Retain the
additive columns; old raw remains readable. Restore a reviewed compatible ZIP,
not an old Bronze binary whose exact schema check rejects the added columns.
The original view can be restored with approval, and serving accepts both view
definitions. Keep Bronze paused until code/schema are consistent, explicitly
reporting any pause. Rollback artifacts stay outside Git.

## Deployment record

September 25, 2026: additive migration and all three compatible ZIP deployments
succeeded. Existing roles and schedule timing were preserved; all three schedules
are enabled. Neon schema and its explicit sync column lists are unchanged.

- Fetch code SHA256: `QN7seVmC3EJV+UK5i8ygqVjbqavg1TxZcrBkSIVm2Tc=` (version 2).
- Bronze: `UQR0SJOmO8CJPzKeN6RUCklvwvSPJsAvD64WXDpTw+Q=`.
- Serving: `tJfeAU62eW/zfourYar20vkYwzC5UflQD4pOKsGmdc8=`.
- Three migration DDL statements succeeded with zero scanned bytes.
- September 1–24 (Chicago dates), run `57c7aeafb7e54cfc8ea883a632ad6cf2`:
  458 orders / 728 items, four published batches. All raw checksums and full-field
  Bronze SQL reconciliations passed. Daily checkpoint unchanged.
- Silver validation returned 458 distinct orders / 728 distinct items. Channels:
  web / Online Store: 144; subscription_contract_checkout_one / null: 185;
  shopify_draft_order / null: 15; 294517 / null: 114.
- Replaying a published September manifest returned zero new batches and zero
  scanned bytes. Automated tests: fetch 51, Bronze 52, serving 33, all passing.
- January 2024–August 2026 raw backfill completed under run
  `565b73a7a0a6480c9bf4fff91f6d7fe4`, dispatched newest-first with three bounded
  workers. Completion order varied within the three in-flight windows.
  All 140 batches were published: 18,169 orders / 25,797 items, with full-field
  reconciliation and unchanged daily checkpoint. Replay returned zero new
  batches and zero scanned bytes.
- Full Silver validation: January 1, 2024–September 24, 2026 inclusive (Chicago),
  18,627 unique orders / 26,525 unique items, matching the combined raw manifests.
  Every winning order and item is from these enriched backfills; no duplicate
  logical keys. All orders have `source_name`. Returned channel labels: 6,992
  Online Store, 47 Shop, 11,588 null (source values retained, not inferred).
  September 25 was excluded because it was still an incomplete local day.
- Final live checks: all three Lambda deployments active/successful; Bronze
  writer idle; fetch, Bronze and serving schedules enabled at their original
  America/Phoenix times. Serving preflight ready with zero Athena queries.

Measured Athena usage for the entire channel rollout: **26 queries,
85,432,322 bytes scanned (85.43 decimal MB)**, including both validations and
the interrupted read-only inventory. This is scanned data, not a billing
estimate (per-query billing minimums can differ).

| Operation | Queries | Bytes scanned |
| --- | ---: | ---: |
| Additive schema/view migration | 3 | 0 |
| Interrupted publication inventory | 1 | 23,861 |
| September bulk publication/reconciliation | 10 | 16,681,395 |
| September Silver validation | 1 | 3,609,193 |
| Older-history bulk publication/reconciliation | 10 | 54,369,524 |
| Full-range Silver validation | 1 | 10,748,349 |

Validation query IDs: September `b53f0ba3-51b4-48f6-9685-c56ba49d0f85`;
full range `e4e6c20d-350a-4b13-80af-049fcc6718ef`.
The two bulk loads leave their isolated staging data/catalog tables for audit;
this rollout did not delete staging or historical data.

Local audit/rollback artifacts: `/tmp/shopify-channels.ngcyLu` (not committed).
An interrupted read-only publication inventory was verified succeeded before
its writer lock was conditionally released; no writes were retried blindly.
The older-history preflight had one transient API network error; retry succeeded
before historical chunks were started. Full historical publication and final
validation completed successfully.
