# Shopify customer and order-contact capture

Collect customer identity data independently of sales ingestion. Account/channel
mappings and dashboard behavior are unchanged. API version: `2026-07`.

## Data captured

- All accessible customers, including customers without orders: IDs, names,
  email/phone, all saved and default addresses, notes, tags, timestamps, status,
  locale, consent states/dates, tax settings, order count, lifetime spend,
  subscriber status, customer statistics, image metadata, company-contact IDs,
  all accessible metafields and timeline event IDs/dates/messages.
- All accessible orders, without a historical date floor: customer ID, email,
  phone, billing/shipping addresses, notes, tags, custom attributes, metafields,
  order timestamps, source and B2B purchasing-entity IDs. These are the details
  currently retained on each order, not a reconstruction of every past edit.
- Companies: identity, notes, external IDs, metafields, contacts/customer IDs,
  locations and billing/shipping addresses. Dunn currently has no companies.

All nested connections selected in `customer_queries.py` are fully paginated.
The query file is the exact field contract. This is not every object reachable
from Shopify: payment instruments, subscription contracts, store-credit ledgers,
arbitrary metafield-reference objects and company catalog/role settings are not
expanded. Order sales/fulfillment histories remain in their existing pipeline.
Action links such as unsubscribe URLs are not needed or captured. Shopify may
return null for absent/redacted fields; API access errors fail the page rather
than treating denied data as empty. Customer profile history before first capture
and deleted/unavailable historical records cannot be reconstructed.

## Storage and permissions

1. Encrypted, compressed snapshots go to
   `s3://gcp-lake-dev/raw/landing/shopify/dbac/identity/{customers,orders,companies}/`.
   Each has schema version, capture time, window, records and a SHA256 checksum.
   They do not enter the order manifest/Glue pipeline.
2. Neon migration `0054_shopify_customer_capture.sql` creates the private
   `shopify_identity` schema with `customers`, `order_contacts`, `companies`, and
   `sync_state`. Current records have shop/entity/customer IDs, Shopify updated
   time, capture time, complete JSONB payload and raw-object provenance.
3. A restricted **PostgreSQL** login can select/insert/update only these four
   tables. Its TLS connection is in `CUSTOMER_DATABASE_URL` on the existing
   Lambda, following the existing serving-writer pattern. No application-facing
   endpoints are added. No AWS IAM policies or Glue/Athena tables are changed.

Raw snapshots retain observations over time; Neon stores the latest complete
observation. Older Shopify versions cannot overwrite newer ones. Customer
addresses are separate from order billing/shipping addresses. Absence in a scan
is not proof of deletion: records are retained as last-known observations, not
marked active or deleted. Apply any verified deletion/privacy requests through
the organization's data-removal process; this collector is not a deletion feed.

## Schedule and recovery

`gcp-shopify-customer-capture` invokes the existing `gcp-shopify-fetch-orders`
Lambda in `us-west-1`, account `377790490017`, with `mode=sync_customer_data`.
It reuses `gcp-shopify-fetch-orders-scheduler-role`.

- Every six hours: **03:15, 09:15, 15:15, 21:15 America/Phoenix**. The existing
  order schedule stays unchanged, 15 minutes earlier.
- First run starts a resumable full scan. Later runs filter `updated_at` with a
  ten-minute overlap and two-minute indexing delay. A full reconciliation is
  started every 30 days on a separate cursor; regular incremental updates keep
  priority while it progresses. This is polling, not immediate webhooks.
- Up to 100 pages per invocation, stopping before Lambda timeout. Each page is
  archived before an atomic Neon record/checkpoint transaction. Optimistic
  checkpoint revisions prevent concurrent invocations from skipping pages.
- Shopify transient failures have bounded retries. Scheduler retries invocation
  delivery up to three times within an hour; function failures use the existing
  Lambda asynchronous retry configuration. An incomplete page leaves its checkpoint intact.
  Completed pages survive failures and subsequent invocations resume them.
- Results/logs contain counts and safe error codes, never contact details. Review
  CloudWatch errors and `sync_state.last_page_at`, `lastWindowEnd`, `window` and
  `reconciliation`. A pending cursor means the scan is not complete.

## Deployment / backfill / rollback

Use the operator's `dev` AWS profile. `rollout.py` checks the account, shop,
existing serving-database target, and expected code hash. Never print Lambda
environment values. Save the original ZIP/config in a protected directory
outside Git (config contains credentials).

1. Run both test suites below. Download the deployed fetcher ZIP, verify its
   `CodeSha256`, and keep it as the rollback package.
2. Build with `build_zip.py --baseline <original.zip> --expected-sha256 <hash>
   --output <outside-repo.zip>`. This preserves deployed financial/fulfillment
   modules, overlays the dispatcher, and bundles identity modules/pinned pg8000.
3. `rollout.py configure --apply --env-file <backend-env> --expected-sha256 <hash>`
   applies the private migration and creates the DB writer with capture disabled.
4. `rollout.py deploy --apply --zip <zip> --expected-sha256 <previous-hash>`.
5. `rollout.py pilot --apply` enables only the mode, without changing a schedule.
   Invoke `{"mode":"sync_customer_data","maxPages":3}`. Verify full field
   readback from S3 to Neon, counts, complete nested pages and writer isolation.
6. `rollout.py enable --apply` enables the independent six-hour schedule. Invoke
   repeated bounded batches with `backfill.py` until `resumeRequired=false`, then
   verify full-scan counts and run another incremental catch-up.
7. Rollback: `rollout.py disable --apply`, wait for invocations to finish, restore
   the saved Lambda code with a revision guard. Retain captured data; do not drop
   tables or reset checkpoints to roll back code. Existing order capture remains
   separate. Future fetcher deployments must include these modules/dependencies.

For large initial histories, `bulk_backfill.py` accelerates the same unfinished
full window using Shopify's bulk-query export. Use `start`, `status`, then `import`
for `--entity customers` and `--entity orders`, with an outside-repository
`--operations` JSON journal and protected `--directory`. If the operator cannot
read the AWS secret, pass the existing local `--shopify-env` credential file.
Never print or commit it. The importer requires a successful completed operation,
validates file size and both root/child counts, reconstructs every selected
connection, and archives/upserts batches through the same storage contract.
Checkpoint advancement happens only after all export records are saved. It can
coexist with the paginated collector: revisions prevent lost checkpoint updates,
and newer observations win. Run a normal incremental catch-up afterwards. The
bulk export includes only the fixed cutoff's available records; orders/customers
updated later are collected by catch-up. Partial/failed exports are rejected.

Tests:

```sh
python3 -m unittest discover -s infra/shopify-customer-capture/tests -v
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
```

## Cost

This path makes **zero Athena calls and scans zero Athena bytes**. There are still
Lambda runtime, S3 requests/storage and Neon storage/compute costs. Backfill
summaries record API calls, raw compressed bytes, pages and duration. No SMS,
email, marketing or merchant-data changes are issued. The optional bulk helper
uses `bulkOperationRunQuery` to request a read-only export. Keep raw customer snapshots
under the same restricted access and retention controls as other customer data.

API references: [customers and update filters](https://shopify.dev/docs/api/admin-graphql/2026-07/queries/customers),
[customer fields](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Customer),
[companies](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Company).
