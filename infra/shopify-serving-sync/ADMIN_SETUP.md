# Shopify serving sync — administrator setup

Status: **Production Neon configured September 25, 2026** using the
administrator-created AWS roles below. Migration 0050 and a dedicated PostgreSQL
writer login are applied. Real database permission, concurrency, replacement,
rollback, and 19,000-order/27,000-item scale tests passed (test writes rolled back).
Production load and zero-query replay passed; the daily 04:00 Phoenix schedule
is enabled. AWS IAM policies were not modified during deployment/bootstrap.
See [README.md](README.md) for the deployment and test record.

| Resource | Name |
| --- | --- |
| AWS account | `377790490017` |
| Region | `us-west-1` |
| Lambda | `shopify_serving_sync_neondb` |
| Execution role | `gcp-shopify-serving-sync-role` |
| Scheduler role | `gcp-shopify-serving-sync-scheduler-role` |
| Schedule | `shopify_serving_layer_sync` — enabled after production validation |
| Log group | `/aws/lambda/shopify_serving_sync_neondb` |
| Athena workgroup | `ETL_Workgroup` |

The Lambda will query published, deduplicated Shopify orders/items and write
Neon using a restricted PostgreSQL login. It will not write source tables, alter
Glue tables, fetch Shopify data, or process the historical-only financial ledger.
The policy also permits S3 query-result writes, matching the existing Dunn sync.
Package as a Python ZIP. No ECR, SQS, or reserved concurrency.

## 1. Create role: `gcp-shopify-serving-sync-role`

### Trust policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {"Service": "lambda.amazonaws.com"},
      "Action": "sts:AssumeRole"
    }
  ]
}
```

### Inline policy: `ShopifyServingSyncRuntime`

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RunAndReadQueriesInETLWorkgroup",
      "Effect": "Allow",
      "Action": [
        "athena:StartQueryExecution",
        "athena:StopQueryExecution",
        "athena:GetQueryExecution",
        "athena:GetQueryResults",
        "athena:GetWorkGroup"
      ],
      "Resource": "arn:aws:athena:us-west-1:377790490017:workgroup/ETL_Workgroup"
    },
    {
      "Sid": "WriteOwnLogs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-west-1:377790490017:log-group:/aws/lambda/shopify_serving_sync_neondb:*"
    },
    {
      "Sid": "LocateLakeBucket",
      "Effect": "Allow",
      "Action": "s3:GetBucketLocation",
      "Resource": "arn:aws:s3:::gcp-lake-dev"
    },
    {
      "Sid": "ListShopifySourceTablePrefixes",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::gcp-lake-dev",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "bronze/shopify/api/order_snapshots_v1",
            "bronze/shopify/api/order_snapshots_v1/*",
            "bronze/shopify/api/order_item_snapshots_v1",
            "bronze/shopify/api/order_item_snapshots_v1/*",
            "bronze/shopify/api/published_batches_v1",
            "bronze/shopify/api/published_batches_v1/*"
          ]
        }
      }
    },
    {
      "Sid": "ReadShopifySourceTableObjects",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": [
        "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/order_snapshots_v1/*",
        "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/order_item_snapshots_v1/*",
        "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/published_batches_v1/*"
      ]
    },
    {
      "Sid": "ListAthenaResultsPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::gcp-lake-dev",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "athena_results",
            "athena_results/*"
          ]
        }
      }
    },
    {
      "Sid": "ReadWriteAthenaResults",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:AbortMultipartUpload"
      ],
      "Resource": "arn:aws:s3:::gcp-lake-dev/athena_results/*"
    },
    {
      "Sid": "ReadSourceDatabases",
      "Effect": "Allow",
      "Action": "glue:GetDatabase",
      "Resource": [
        "arn:aws:glue:us-west-1:377790490017:catalog",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_bronze",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_silver"
      ]
    },
    {
      "Sid": "ReadShopifyViewsAndTheirSourceTables",
      "Effect": "Allow",
      "Action": "glue:GetTable",
      "Resource": [
        "arn:aws:glue:us-west-1:377790490017:catalog",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_bronze",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_silver",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_silver/shopify_api_orders_current_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_silver/shopify_api_order_items_current_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/shopify_api_order_snapshots_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/shopify_api_order_item_snapshots_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/shopify_api_published_batches_v1"
      ]
    }
  ]
}
```

### Why these permissions

- Athena: submit queries, poll status, read paginated results, cancel on a
  deadline, and verify the workgroup configuration. No JDBC/ODBC driver is
  planned, so **no `GetQueryResultsStream`**.
- Glue: read the two Silver views and their three underlying Bronze tables.
  Views do not have their own physical S3 data directory.
- S3 source data: read those three tables' metadata/data only. No raw payload
  access, source-table writes, `DeleteObject`, or Glue create/update permissions.
- S3 query results: list/read/write and abort multipart uploads under the shared
  `athena_results/` prefix, matching the deployed Dunn serving-sync role.
- Logs: write only this function's log streams. Pre-create the log group with
  30-day retention; the runtime cannot create the group.

**Athena results:** the live `ETL_Workgroup` uses managed results, confirmed
September 25. `GetQueryResults` provides access through the workgroup; there is
no customer-owned result prefix required for this configuration. At the user's
request, the policy additionally includes access to
`s3://gcp-lake-dev/athena_results/`, matching the existing serving syncs. Live
inspection confirmed Dunn has ListBucket, GetObject, PutObject and
AbortMultipartUpload there; Rusty also has ListMultipartUploadParts. We match
Dunn's narrower result-object actions. These S3 grants are compatibility access,
not a managed-results requirement, and do not change the workgroup configuration.
The shared prefix may contain other pipelines' results; this grants access to
those objects too. A dedicated result prefix would provide narrower isolation.
Any future change to S3 result storage must be explicit, not a silent fallback.

Managed results currently have no configured customer-managed KMS key, and the
lake bucket defaults to SSE-S3 (`AES256`). No KMS permission is proposed from
those settings alone. Object-specific encryption, bucket policies, or Lake
Formation restrictions must still be checked during the approved live test;
stop and review any access denial rather than automatically expanding access.

Result reads are **workgroup-wide**, not isolated to Shopify queries. An IAM
allow for `StartQueryExecution` also does not itself enforce SELECT-only SQL;
the restricted S3/Glue grants constrain what this role can modify. Use a
dedicated workgroup later if stricter query/result isolation is required.

## 2. Create role: `gcp-shopify-serving-sync-scheduler-role`

### Inline policy: `InvokeShopifyServingSync`

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeShopifyServingSync",
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": "arn:aws:lambda:us-west-1:377790490017:function:shopify_serving_sync_neondb"
    }
  ]
}
```

### Trust policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {"Service": "scheduler.amazonaws.com"},
      "Action": "sts:AssumeRole",
      "Condition": {
        "StringEquals": {
          "aws:SourceAccount": "377790490017",
          "aws:SourceArn": "arn:aws:scheduler:us-west-1:377790490017:schedule-group/default"
        }
      }
    }
  ]
}
```

The trust condition intentionally uses the **schedule group ARN**, as required
by EventBridge Scheduler, not the individual schedule ARN.

## 3. Allow the deployment user to pass those roles

Attach this identity policy to the deploying user/group if equivalent grants
are not already present. This belongs on the deployment identity, **not** either
execution role. It does not independently grant Lambda/Scheduler creation.

### Policy: `PassShopifyServingSyncRoles`

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PassServingRoleToLambda",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::377790490017:role/gcp-shopify-serving-sync-role",
      "Condition": {"StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}}
    },
    {
      "Sid": "PassServingSchedulerRole",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::377790490017:role/gcp-shopify-serving-sync-scheduler-role",
      "Condition": {"StringEquals": {"iam:PassedToService": "scheduler.amazonaws.com"}}
    }
  ]
}
```

## 4. Database setup and deployment order

1. Execution and scheduler roles above have been created and inspected. No
   other pipeline's role was reused, and deployment did not alter IAM.
2. Production was explicitly approved. Migration 0050 creates
   `serving.shopify_orders`, `serving.shopify_order_items`,
   `public.shopify_sync_runs`, and `public.shopify_sync_state`; it is applied.
3. The dedicated PostgreSQL login `shopify_serving_sync` has schema USAGE,
   database CONNECT/TEMP, SELECT/INSERT/UPDATE/DELETE on these four tables,
   and MAINTAIN on `serving.shopify_orders` only. MAINTAIN permits ANALYZE
   immediately after order upserts so foreign-key checks use correct statistics
   during the first bulk load. No ownership, superuser, or unrelated-table grants.
   This is a PostgreSQL privilege, not an AWS IAM policy change.
4. Configure `DATABASE_URL` securely as Lambda environment configuration,
   matching the current Dunn/Rusty pattern. Do not copy their database login
   or put a URL in Git, logs, or this document. Use certificate-verified TLS.
   This design needs no Secrets Manager permission. If switching to a secret,
   scope `GetSecretValue` to its exact ARN before deployment.
5. Worker, log group (30-day retention), and ZIP Lambda are deployed.
   Python 3.12, arm64, 512 MB and 600-second timeout.
6. Obtain approval for bounded Athena testing and the initial Neon load.
   Validate amounts, unique keys, item replacement, no-op replay, rollback,
   overlapping invocations, and an old order changed in a new publication.
7. Only after validation and approval, create/enable the schedule:
   `shopify_serving_layer_sync`, `cron(0 4 * * ? *)`, `America/Phoenix`.
   Bronze currently runs at 03:30 Phoenix time, but readiness must be checked
   from successful publications rather than assumed from clock time.

The scheduler has two delivery retries and a 3,600-second maximum
event age; Lambda has one asynchronous execution retry and the same maximum
event age. Verify database idempotency before enablement. Scheduler delivery
failures and Lambda execution failures are distinct; monitor both plus source
freshness. Failure/staleness notification recipients remain to be chosen;
no alarms or notifications have been configured.

## References

- [Lambda execution roles](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html)
- [Athena managed results](https://docs.aws.amazon.com/athena/latest/ug/managed-results.html)
- [Scheduler trust-policy conditions](https://docs.aws.amazon.com/scheduler/latest/UserGuide/cross-service-confused-deputy-prevention.html)

## Fulfillment history extension

No IAM policy, execution role, scheduler role or PostgreSQL grant changes are
needed. Fulfillment history is nested JSON in the existing order source/serving
tables. Migration `0051_shopify_fulfillment_history.sql` adds three nullable
columns to `serving.shopify_orders`; the current table-level DML and MAINTAIN
permissions already cover it. Enable `FULFILLMENT_HISTORY_ENABLED=true` only after
source and destination columns exist. See README for the guarded migration,
independent capture selection, gate catchup and rollback procedure.
