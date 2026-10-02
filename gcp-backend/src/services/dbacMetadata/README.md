# DBAC source metadata

The Shopify serving table contains financial/order snapshots, but the existing
serving worker does not copy source names or sales channels. This small task
reads the exact stored raw page for each current order and enriches the same
`serving.shopify_orders` table. It does not call Shopify or Athena, change IAM,
create tables, or change the existing ingestion jobs.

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
`order_snapshot_id`. A later serving sync leaves the old metadata in place but
changes its eligibility; rerunning this task refreshes it safely. Run after the
existing Shopify serving sync, and after historical catchup. This PR provides a
manual task; it does not add or enable a schedule. For durable automated capture,
extend the existing serving extraction to project `source_name`/`sales_channel`
already present in Bronze/Silver, along with matching snapshot markers. Clear
uncaptured tags when advancing a snapshot. This can use the existing query,
tables and grants; extra projected columns may add scan bytes to future syncs.
The raw backfill itself makes no Athena calls.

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
automatic source refresh still requires the serving extraction change above.
