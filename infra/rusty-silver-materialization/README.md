# Rusty Taco Silver Materialization

This package preserves the existing logical transformation views and
materializes their cleaned output into physical Athena Iceberg tables.

For the complete upstream/downstream map and the live deployment audit, see
[Rusty Taco Data Pipelines](../../docs/data-pipelines/rusty-taco.md). For table
definitions and dependency families, see the
[Rusty Taco Athena catalog](../../docs/athena/rusty-taco-table-catalog.md).

## Deployed-state warning

The checked-in configuration targets `rusty_validation_store_day_v2`. During
the 2026-08-05 read-only audit, the deployed `us-west-1` Lambda still had
`TARGET_AGGREGATE_TABLE=gcp_silver.rusty_validation_store_day_v1` and the v1 S3
location. The backend validation service also reads v1 by default. V1 was
current through 2026-08-04, while v2 was current only through 2026-08-03.

Deploy this package before assuming the scheduled Lambda refreshes v2. This
README describes the checked-in desired configuration except where it
explicitly labels a live-state finding.

## Data flow

```text
Raw/Bronze -> Silver v6 views -> physical Silver Iceberg facts
                                           -> physical store-day aggregate
                                           -> data-validation API
```

Existing source views are not modified:

- `gcp_silver.rusty_checks_clean_v6`
- `gcp_silver.rusty_items_clean_v6`

New physical tables:

- `gcp_silver.rusty_checks_materialized_v1`
- `gcp_silver.rusty_items_materialized_v1`
- `gcp_silver.rusty_validation_store_day_v2`

The v2 validation aggregate formalizes `reconciled_item_sales_cents` while
leaving the original item-line total in `item_sales_cents`. The reconciled
measure sums check net sales only for checks represented in the materialized
item fact. This makes the item comparison accounting-consistent without hiding
missing item coverage. The deployed v1 table was extended with the same column,
and the current backend relies on it; v2 remains the checked-in desired target.

S3 data is written only below:

```text
s3://gcp-lake-dev/silver/rusty_taco/materialized/
```

The physical facts omit `raw_json`. They retain `source_s3_uri` and
`source_record_key`, so the original payload remains traceable without being
duplicated into Parquet.

## Refresh behavior

- EventBridge Scheduler invokes the Lambda at 6:00 AM
  `America/Los_Angeles`.
- The default incremental run merges the most recent 35 days.
- Checks and items refresh concurrently.
- The small store-day validation aggregate refreshes after both facts finish.
- Query IDs, bytes scanned, execution time, and date ranges are emitted as
  structured CloudWatch logs.

The refresh is idempotent by stable keys:

- Checks: brand, store, business date, and `check_key`
- Items: brand, store, business date, and `item_key`
- Aggregate: brand, store, and business date

Source views retain deleted/voided rows as status fields, so rolling merges
preserve those corrections. If a future view version removes rows entirely,
create a new materialized table version or run a controlled rebuild rather
than silently deleting historical lineage.

The Silver run is independent of the later 08:45/08:55 Phoenix-time POS retry
jobs. A late Bronze correction is normally picked up by the next day's 35-day
merge unless this Lambda is invoked again manually.

## Manual AWS setup

This package does not use CloudFormation. The setup script calls Lambda and
EventBridge Scheduler directly through the AWS CLI. The two IAM roles are
created separately and treated as deployment prerequisites.

The AWS identity running it needs the temporary setup policy in
`iam/manual-deployer-policy.json`.

```bash
cd infra/rusty-silver-materialization
AWS_PROFILE=gcp-org ./deploy.sh
```

The script refuses to run outside AWS account `377790490017` in `us-west-1`.
It directly:

1. Verifies the Lambda runtime and Scheduler invocation roles exist.
2. Packages and uploads one Lambda function.
3. Creates or updates one timezone-aware daily EventBridge schedule.

There is no infrastructure stack, artifact bucket, maintenance schedule,
alerting topic, or custom CloudWatch setup. Lambda still writes its standard
execution logs through `AWSLambdaBasicExecutionRole`.

## Initial bootstrap

Bootstrap scans the existing views once, creates missing physical tables,
and validates source versus target row counts, distinct keys, and sales.
It begins at January 1, 2024; the current source data begins January 19, 2024.
The deploy script runs checks, items, aggregate, and validation as four
resumable Lambda invocations so the full build is not constrained to one
15-minute execution.

```bash
cd infra/rusty-silver-materialization
AWS_PROFILE=gcp-org BOOTSTRAP=true ./deploy.sh
```

You can also invoke the stages separately:

```bash
for stage in checks items aggregate validate; do
  aws lambda invoke \
    --profile gcp-org \
    --region us-west-1 \
    --cli-read-timeout 900 \
    --function-name gcp-rusty-silver-materializer \
    --cli-binary-format raw-in-base64-out \
    --payload "{\"mode\":\"bootstrap\",\"stage\":\"${stage}\"}" \
    "/tmp/rusty-silver-bootstrap-${stage}.json"
done
```

When introducing a new aggregate version while the facts already exist, run
bootstrap with `stage=aggregate`, followed by `stage=validate`. No Raw,
Bronze, check-fact, or item-fact data is rewritten.

If a long bootstrap reaches the Lambda timeout, Athena queries are stopped
before termination. Reinvoke bootstrap; it skips tables that already exist.

## Backfill a date range

```bash
aws lambda invoke \
  --profile gcp-org \
  --region us-west-1 \
  --cli-read-timeout 900 \
  --function-name gcp-rusty-silver-materializer \
  --cli-binary-format raw-in-base64-out \
  --payload '{"mode":"backfill","start_date":"2025-06-01","end_date":"2025-07-31"}' \
  /tmp/rusty-silver-backfill.json
```

## Application reader

After the physical tables exist, attach the permissions in
`iam/express-reader-policy.json` to the IAM identity used by the production
backend. The application then needs only materialized Silver access; it does
not need Glue access to Raw or Bronze.

Before switching the Lambda and application from the v1 aggregate to v2,
apply the checked-in `iam/runtime-policy.json` and
`iam/express-reader-policy.json` updates. Both policies retain v1 access and
add only the v2 aggregate table ARN.

## Local tests

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile src/materialization_sql.py src/handler.py
```
