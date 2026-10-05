# DBAC source metadata

The Shopify serving worker now copies source names, sales channels and matching
snapshot markers together with each updated order. This repair task reads the
exact stored raw page for current orders whose metadata markers are missing or
outdated and enriches the same `serving.shopify_orders` table. It does not call
Shopify or Athena, change IAM, create tables, or change ingestion jobs.

Apply `0052_dbac_shopify_source_metadata.sql` using the normal migration process
before running the task. The migration skips databases without Shopify serving
tables; it does not provision the upstream pipeline. Existing table grants cover
the additive columns.

From `gcp-backend`, inspect a bounded batch first:

```sh
node --import tsx src/scripts/sync_dbac_source_metadata.ts \
  --env-file=staging.env --expected-host=<staging-database-host> \
  --profile=dev --max-orders=100 --max-objects=50
```

The default is a read-only dry run. It validates raw source identity and reports
counts. Add `--apply` to write the reviewed target. Production also requires
`--allow-production`. The host must exactly match the selected environment file;
inherited database variables are ignored. Credentials, tags, raw data and object
keys are never printed.

Each batch reads at most 500 orders and 100 unique raw pages (defaults:
100/50), using up to six concurrent S3 reads. It validates all selected pages
before one parameterized bulk update in a transaction. A failed update rolls
back the entire batch. Orders replaced concurrently are skipped and remain
eligible next time. Orders outside the object limit remain pending. A malformed
source aborts the batch without marking it mapped.

After validating a dry run, a bounded full backfill can use:

```sh
node --import tsx src/scripts/sync_dbac_source_metadata.ts \
  --env-file=staging.env --expected-host=<staging-database-host> \
  --profile=dev --max-orders=500 --max-objects=100 --max-batches=100 --apply
```

`--max-batches` defaults to one, permits at most 1,000, and requires `--apply`
when greater than one. Processing stops when `selectedOrders` is zero
(`complete=true`), or when the batch limit is reached. A zero-progress apply
fails instead of spinning. Rerun to resume after a bounded or interrupted run;
previously updated snapshots are skipped. A 32 MiB in-memory LRU cache avoids
re-downloading shared files between batches. No raw data is saved locally.

`--max-total-bytes` defaults to 1 GiB and can only lower that limit; reading
aborts when streamed downloads exceed it. Per-object compressed/decoded caps
still apply. Logs report cumulative `downloadedBytes`/`downloadedObjects`, batch
counts, elapsed time and `athenaQueries: 0`. `sourceBytesRead` includes cached
pages processed in that batch, so use `downloadedBytes` for transferred data.
The CLI supports `aws login --profile dev` sessions through the AWS credential
provider or CLI credential export held only in memory.

Metadata is usable only when `source_metadata_snapshot_id` matches the current
`order_snapshot_id`. The October 2 serving-worker update projects
`source_name`/`sales_channel` from the same winning business-order snapshot and
updates both markers atomically, clearing uncaptured tags. It uses the existing
query, tables, grants and daily schedule; extra projected columns may add scan
bytes to future syncs. This manual repair task is for pre-update gaps or recovery
after an older worker is restored; it does not need its own recurring schedule.
Its raw backfill makes no Athena calls. An older worker can advance an order
without updating metadata, in which case the dashboard still rejects stale
labels and this task can safely refresh them.

The currently captured raw pages include `sourceName` and channel information.
They do not include order tags. `order_tags=NULL` means uncollected; an empty
array means the source explicitly contained an empty list. The task cannot
recover missing tags. Capturing tags in the upstream order query is a separate
change. Unknown order sources stay unknown; they are not labeled as Shop.

Only source metadata and its snapshot/capture markers are updated. Financial,
item and fulfillment fields, `synced_at`, publication state and pipeline grants
remain unchanged.

Validated production backfill: migration 0052 applied to the existing table;
19,559 orders enriched, zero pending snapshots and zero missing source names.
The 100-order pilot took 2 seconds and the remaining 19,459 orders took 62
seconds. Dry-run, pilot and main execution downloaded 6,312,971 bytes in total
(about 6.3 MB); Athena queries/scanned bytes were zero. Stored order counts and
financial totals were unchanged. A final dry run selected zero orders and read
zero objects. Browser verification confirmed Shop/Subscriptions shares,
comparisons and filtering. This records the completed historical backfill;
automatic source refresh was subsequently deployed as recorded below.

October 2 follow-up: deployed the existing serving Lambda's source projection
and repaired 250 newly missing/stale snapshots. The dry run and repair each read
30 raw objects / 103,058 bytes; the repair took 2 seconds and used zero Athena
queries. All 19,634 orders now have matching source markers and non-null source
names. Exact checksums of all non-metadata order fields and all 27,896 items
were unchanged, including retained fulfillment history. The existing 545-batch
checkpoint was preserved. A manual unchanged-source sync returned `noop` with
zero Athena queries. The bounded live source test validated 50 orders / 96 items
using two queries and 18,477,962 scanned bytes. Real restricted-writer rollback
tests passed without retaining synthetic rows. The next automatic run with new
publications, at 04:00 America/Phoenix on October 3, has not yet been observed.

For September 3–October 2 with the dashboard's default payment filters, the
175 unavailable orders became 51 Shop, 120 Subscriptions and 4 excluded draft
orders. All now has 548 orders / $19,039.95, including 163 Shop / $7,952.28 and
385 Subscriptions / $11,087.67. Source comparisons are available again. This is
an eligibility correction; stored financial values did not change.
