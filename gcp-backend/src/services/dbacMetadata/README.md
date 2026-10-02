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

An invocation reads at most 500 orders and 100 unique raw pages (defaults:
100/50). It reads each selected page once, caps compressed and decoded sizes,
and validates every selected page before starting a write transaction. A failed
update rolls back the entire batch. Orders replaced concurrently are skipped
and remain eligible next time. Rerun until `selectedOrders` is zero. Orders
outside the object limit remain pending. A malformed source causes a failure;
repair or review that source before retrying rather than treating it as mapped.

Metadata is usable only when `source_metadata_snapshot_id` matches the current
`order_snapshot_id`. A later serving sync leaves the old metadata in place but
changes its eligibility; rerunning this task refreshes it safely. Run after the
existing Shopify serving sync, and after historical catchup. This PR provides a
manual task; it does not add or enable a schedule. Incorporate the task into the
existing serving worker after that pipeline's separate branch is merged.

The currently captured raw pages include `sourceName` and channel information.
They do not include order tags. `order_tags=NULL` means uncollected; an empty
array means the source explicitly contained an empty list. The task cannot
recover missing tags. Capturing tags in the upstream order query is a separate
change. Unknown order sources stay unknown; they are not labeled as Shop.

Only source metadata and its snapshot/capture markers are updated. Financial,
item and fulfillment fields, `synced_at`, publication state and pipeline grants
remain unchanged.
