# Olo Silver Materializer

This component preserves the Rusty Taco Olo bronze layer in sixteen separate
Athena Iceberg tables. It intentionally does not classify orders, reconcile Olo
to Plum, or write to Neon/Postgres.

## Data contract

- Every bronze source column is retained in Silver.
- `silvered_at` is the only added column.
- Customer, delivery-address, login-provider, and raw-payload data remains in
  `s3://gcp-lake-dev/silver_secure/olo/`.
- Other entities use `s3://gcp-lake-dev/silver/olo/`.
- All tables are registered individually in `gcp_silver` and partitioned by
  month of `landing_date`.
- A seven-day refresh replaces all rows for touched orders, including child
  rows that disappeared from a later Olo payload.
- Each run fails if source and target row counts, exact lineage-hash
  multiplicities, or landing-date bounds differ.

## Operations

The EventBridge Scheduler invokes `gcp-olo-silver-materializer` daily at 2:00 PM
Los Angeles time, after the observed Olo bronze processing window.

Supported Lambda payloads:

```json
{"mode":"incremental"}
{"mode":"incremental","start_date":"2026-08-01","end_date":"2026-08-05"}
{"mode":"validate"}
{"mode":"bootstrap"}
```

`bootstrap` creates only missing tables and validates complete source/target
parity. `incremental` creates missing tables, applies additive source schema
changes, refreshes the selected landing window, and validates all tables.

The deployment script uses direct AWS CLI calls to create or update the IAM
roles, Lambda function, and EventBridge Scheduler. It does not use
CloudFormation. Deploy and run the initial backfill with:

```bash
AWS_BIN=/path/to/aws ./infrastructure/olo-silver-materializer/deploy.sh
```

The deploying principal needs IAM role create/update/pass permissions plus
Lambda and Scheduler create/update permissions. The generated runtime role is
limited to the Olo Bronze/Silver prefixes, Olo Glue tables, and the
`ETL_Workgroup` Athena workgroup.

For an authenticated operator with Athena/Glue access but without IAM deployment
permissions, the same bootstrap and validation can be run directly:

```bash
AWS_BIN=/path/to/aws python3 \
  infrastructure/olo-silver-materializer/cli_runner.py bootstrap
```

Run the SQL unit tests with:

```bash
python3 -m unittest discover \
  -s infrastructure/olo-silver-materializer/tests -v
```
