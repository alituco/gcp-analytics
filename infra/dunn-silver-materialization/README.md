# Dunn Brothers Silver Materializer

This directory contains the manually deployed Lambda that refreshes the
existing physical Dunn Brothers check tables in `gcp_silver`. It does not use
CloudFormation and does not create an EventBridge schedule.

## AWS resources

- Lambda: `gcp-dunn-silver-materializer`
- Runtime role: `gcp-dunn-silver-materializer-runtime`
- Future scheduler role: `gcp-dunn-silver-materializer-scheduler`
- Region: `us-west-1`
- Account: `377790490017`
- Athena workgroup: `ETL_Workgroup`
- Data bucket: `gcp-lake-dev`

The function refreshes these owned Iceberg tables in order:

1. `gcp_silver.dunn_check_source_day_quality_v1`
2. `gcp_silver.dunn_checks_canonical_v1`
3. `gcp_silver.dunn_checks_quarantine_v1`
4. `gcp_silver.dunn_check_validation_store_day_v1`

Their physical layout separates trusted serving data from operational audit
data:

```text
s3://gcp-lake-dev/silver/dunn_brothers/
|-- materialized/
|   `-- checks_v1/                 # canonical checks used downstream
|-- audit/
|   |-- source_day_quality_v1/     # source authority and QA decisions
|   |-- quarantine_v1/             # overlapping non-authoritative checks
|   `-- validation_store_day_v1/   # one selected-source row per store-day
`-- archive/
    |-- legacy_checks_parquet_v0/  # retained 2023-2025 legacy snapshot
    `-- trash/
        `-- layout_migration_20260817/
            |-- checks_v1/                 # prior canonical layout
            |-- source_day_quality_v1/     # prior audit layout
            |-- quarantine_v1/             # prior quarantine layout
            `-- validation_store_day_v1/   # prior validation layout
```

Rusty Taco and Dunn Brothers intentionally have different audit layouts
because their source histories and reconciliation rules differ. Both brands
place their canonical check data under `materialized/checks_v1`.

Each requested date window is deleted and reinserted. That deliberately
removes checks whose source was corrected or reclassified instead of leaving
stale rows behind. The final Athena query verifies row counts, canonical keys,
reporting sales, quarantine rows, and validation coverage.

## Bronze view migrations

The `sql/` directory records manually applied Athena view changes that affect
Silver inputs. `20260819_fix_webhook_gift_card_item_identity.sql` preserves
distinct Plum item lines by preferring `item_jn` over the reusable item
`unique_id`. This prevents multiple equal-value gift-card activations on one
check from being collapsed into a single line.
`20260819_use_check_level_gift_card_totals.sql` then uses Plum's finalized
check-level issued and reloaded totals. Both those totals and the item-line
fallback are capped at nonnegative check net sales, preventing canceled,
discounted, or voided gift-card activity from creating negative reporting
sales.

The one-time physical layout migration is implemented by
[`migrate_layout.py`](migrate_layout.py). Its `prepare` phase creates additive
copies and compares schema plus monthly rows, keys, dates, and sales. Its
`cutover` phase preserves the original Glue names and retains rollback tables.
The `archive-backups` phase copies every rollback table to
`archive/trash/layout_migration_20260817`, validates all four copies, and only
then drops the old rollback tables. It requires the explicit
`--confirm-archive-cleanup` flag. There is no direct-drop phase.

[`archive_legacy_parquet.py`](archive_legacy_parquet.py) moves the independent
2023-2025 Dunn Parquet snapshot from the Silver root into
`archive/legacy_checks_parquet_v0`. It first copies and compares every object,
then changes the existing Glue table and all 25 partition locations, validates
its Athena fingerprint, and only then removes the old prefix. The archived
table remains queryable as `gcp_silver.dunn_brothers_checks_parquet`.

`archive/` is immutable operational history. The Lambda runtime role has no
write or delete access there. `archive/trash/` holds superseded physical
layouts that are no longer active but were retained for rollback and audit;
it does not mean the files are unvalidated or disposable.

Reserved concurrency must remain `1` because concurrent Iceberg writes to the
same tables are unsafe.

## Control snapshot prerequisite

Source selection and independent validation use:

`gcp_bronze.dunn_check_daily_control_typed_v1`

That view reads the daily control snapshot exported from Neon. The Lambda
checks that the snapshot reaches the requested end date before changing any
Silver table. A stale snapshot causes a clear failure and no writes.

Refresh the control object before a historical bootstrap:

```bash
cd gcp-backend
npm run dunn:export-check-control
```

Automating this control export is required before enabling the daily
EventBridge schedule.

## Runtime role

Create `gcp-dunn-silver-materializer-runtime` with:

- trusted service `lambda.amazonaws.com`
- AWS managed policy `AWSLambdaBasicExecutionRole`
- inline policy name `DunnSilverMaterialization`
- inline policy document [`iam/runtime-policy.json`](iam/runtime-policy.json)

The runtime role can write only the Dunn `materialized/*` and `audit/*`
prefixes. See [`ROLE_SETUP.md`](ROLE_SETUP.md) for the complete instructions
that can be sent to the IAM administrator.

The person deploying the Lambda also needs the permissions in
[`iam/manual-deployer-policy.json`](iam/manual-deployer-policy.json), most
importantly `iam:PassRole` for the runtime role.

For the later EventBridge schedule, create
`gcp-dunn-silver-materializer-scheduler` with:

- trusted service `scheduler.amazonaws.com`
- inline policy name `InvokeDunnSilverMaterializer`
- inline policy document
  [`iam/scheduler-policy.json`](iam/scheduler-policy.json)

The scheduler role is deliberately not used until the historical bootstrap
and one manual 35-day refresh have passed validation.

## Deploy the Lambda

After the role exists and the AWS CLI session is authenticated:

```bash
AWS_PROFILE=gcp-org ./infra/dunn-silver-materialization/deploy_lambda.sh
```

The deploy command creates or updates only the Lambda. It does not invoke it.

## Invoke a refresh

The default invocation refreshes the inclusive 35-day window ending at T-1 in
`America/Los_Angeles`:

```bash
aws lambda invoke \
  --profile gcp-org \
  --region us-west-1 \
  --function-name gcp-dunn-silver-materializer \
  --cli-read-timeout 900 \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"incremental"}' \
  /tmp/dunn-silver-refresh.json
```

Historical bootstrap ranges should be invoked in monthly chunks:

```json
{
  "mode": "backfill",
  "start_date": "2025-01-01",
  "end_date": "2025-01-31"
}
```

The maximum range per invocation is 62 days. If a run fails after a window
delete, rerun the same date range. The function will replace and validate that
window deterministically.
