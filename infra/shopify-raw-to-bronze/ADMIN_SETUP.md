# Shopify bronze — IAM roles and ZIP deployment setup

Please create the following **two IAM roles** for the Shopify API raw-to-bronze
Lambda. This uses a **ZIP package with Python libraries**, not a container.

**No ECR. No SQS. No reserved or provisioned concurrency.**

The three bronze Iceberg tables already exist in `gcp_bronze`. The automated
Athena-based Lambda is deployed in `us-west-1`. Its read-only preflight and
approved live write/reconciliation test passed under the runtime role:
61 orders / 83 items, seven successful SQL statements, 22,418 actual bytes scanned.
Replay skipped the published batch without SQL. The daily 3:30 AM Phoenix
schedule is now **ENABLED**; its first scheduled execution has not yet been observed.
Roles were provisioned by the administrator; deployment did not modify IAM or
the raw fetcher. The historical backfill was not processed.
The policies below remain the version-controlled setup reference.

| Resource | Value |
| --- | --- |
| AWS account | `377790490017` |
| Region | **`us-west-1`** |
| New Lambda | `gcp-shopify-raw-to-bronze` |
| Existing bucket | `gcp-lake-dev` |
| Raw input, read only | `raw/landing/shopify/dbac/` |
| Bronze output | `bronze/shopify/api/` |
| Existing Glue database | `gcp_bronze` |
| Future schedule | `gcp-shopify-raw-to-bronze-daily` |

IAM roles are account-global. All service-resource ARNs below use `us-west-1`.
The Python runtime reads completed raw batches and submits bounded Athena SQL
to write the existing Iceberg/Parquet tables. **No Shopify secret is needed.**
Athena execution/status/results/cancellation are scoped to `ETL_Workgroup`.
`GetQueryResultsStream` is deliberately omitted: the worker uses boto3's
paginated `GetQueryResults`, not a streaming driver.
The earlier Athena test ran under the operator identity, not this runtime role.

## 1. Create role: gcp-shopify-raw-to-bronze-role

### 1.1 Trust policy

File: [iam/runtime-trust-policy.json](iam/runtime-trust-policy.json)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "lambda.amazonaws.com"
      },
      "Action": "sts:AssumeRole"
    }
  ]
}
```

### 1.2 Inline policy

Policy name: **`ShopifyAPIBronzeRuntime`**

File: [iam/runtime-policy.json](iam/runtime-policy.json)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RunShopifyBronzeQueriesInETLWorkgroup",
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
      "Resource": "arn:aws:logs:us-west-1:377790490017:log-group:/aws/lambda/gcp-shopify-raw-to-bronze:*"
    },
    {
      "Sid": "ReadShopifyRawBatches",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::gcp-lake-dev/raw/landing/shopify/dbac/*"
    },
    {
      "Sid": "LocateLakeBucket",
      "Effect": "Allow",
      "Action": "s3:GetBucketLocation",
      "Resource": "arn:aws:s3:::gcp-lake-dev"
    },
    {
      "Sid": "ListOnlySourceManifestsAndBronzePrefixes",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::gcp-lake-dev",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "raw/landing/shopify/dbac/_control/completed/",
            "raw/landing/shopify/dbac/_control/completed/*",
            "raw/landing/shopify/dbac/_backfills/",
            "raw/landing/shopify/dbac/_backfills/*",
            "bronze/shopify/api/order_snapshots_v1/",
            "bronze/shopify/api/order_snapshots_v1/*",
            "bronze/shopify/api/order_item_snapshots_v1/",
            "bronze/shopify/api/order_item_snapshots_v1/*",
            "bronze/shopify/api/published_batches_v1/",
            "bronze/shopify/api/published_batches_v1/*",
            "bronze/shopify/api/_control/",
            "bronze/shopify/api/_control/*"
          ]
        }
      }
    },
    {
      "Sid": "ReadWriteOnlyShopifyBronzeTables",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": [
        "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/order_snapshots_v1/*",
        "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/order_item_snapshots_v1/*",
        "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/published_batches_v1/*"
      ]
    },
    {
      "Sid": "ReadWriteBronzeProcessingClaims",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::gcp-lake-dev/bronze/shopify/api/_control/*"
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
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": "arn:aws:s3:::gcp-lake-dev/athena_results/*"
    },
    {
      "Sid": "ReadBronzeDatabase",
      "Effect": "Allow",
      "Action": "glue:GetDatabase",
      "Resource": [
        "arn:aws:glue:us-west-1:377790490017:catalog",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_bronze"
      ]
    },
    {
      "Sid": "ReadAndCommitOnlyShopifyIcebergTables",
      "Effect": "Allow",
      "Action": [
        "glue:GetTable",
        "glue:UpdateTable"
      ],
      "Resource": [
        "arn:aws:glue:us-west-1:377790490017:catalog",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_bronze",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/shopify_api_order_snapshots_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/shopify_api_order_item_snapshots_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/shopify_api_published_batches_v1"
      ]
    }
  ]
}
```

This allows the Lambda to:

- Start/cancel queries and read results, status and settings in `ETL_Workgroup`.
  This does not grant workgroup modification or query-history listing. Table
  and S3 permissions below limit accessible data; IAM does not restrict SQL
  text to the statements in our code.
- Read the existing API raw files and completed manifests, including the API
  backfill. **It cannot modify raw files or the fetcher's checkpoint.**
- List only the specified completed-manifest, backfill and bronze prefixes.
  Code must use these exact prefixes, including the trailing slash.
- Read/write data and Iceberg metadata for the three existing bronze tables.
- Read/write processing claims under `bronze/shopify/api/_control/`, separate
  from raw ingestion's control files. Claims require conditional writes,
  ownership checks; no deletion is granted. The writer lock does not expire
  automatically: an uncertain Athena execution requires operator recovery.
- Read/update only the three Glue table definitions. The catalog/database
  resources are required ancestors, not grants on every table in the database.
- Write its own CloudWatch logs.
- List and read/write `s3://gcp-lake-dev/athena_results/`, including multipart
  upload inspection/abort, matching ezCater's results-prefix permissions.

No object/table deletion, table creation, full-bucket listing or broad managed
policies are included. `s3:AbortMultipartUpload` only cleans up incomplete uploads.
`s3:ListMultipartUploadParts` supports multipart-upload inspection/recovery.
Snapshot expiration, orphan cleanup and compaction are outside this setup.

**Athena result scope:** on September 24, 2026, `ETL_Workgroup` was confirmed to
use Athena-managed query results, with no customer S3 result location configured.
These results are accessed through the Athena APIs; no additional S3 results
prefix grant is needed for this mode. The grant is **workgroup-wide**, not
limited to results involving the three Shopify tables. Anyone using this role
with a query ID can read that query's retained results within this workgroup.
For Shopify-only result isolation, a dedicated workgroup would be required;
none is created by this document.

At the user's request, the policy also grants list/read/write access to the
shared `gcp-lake-dev/athena_results/` prefix, matching ezCater. This covers
existing S3-backed results and permits output there if separately configured.
It is not restricted to Shopify results. Adding this permission does not change
the workgroup or the worker's managed-results configuration; other S3 prefixes
are not granted by these statements.

The existing tables must be preserved:

1. `gcp_bronze.shopify_api_order_snapshots_v1`
2. `gcp_bronze.shopify_api_order_item_snapshots_v1`
3. `gcp_bronze.shopify_api_published_batches_v1`

## 2. Create role: gcp-shopify-raw-to-bronze-scheduler-role

### 2.1 Inline policy

Policy name: **`InvokeShopifyAPIBronze`**

File: [iam/scheduler-invoke-policy.json](iam/scheduler-invoke-policy.json)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeShopifyBronzeTransformer",
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": "arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-raw-to-bronze"
    }
  ]
}
```

### 2.2 Trust policy

File: [iam/scheduler-trust-policy.json](iam/scheduler-trust-policy.json)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "scheduler.amazonaws.com"
      },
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

The trust condition uses the **schedule-group ARN**, not the individual schedule
ARN. This role only invokes the bronze Lambda; it does not read data or write
tables. If a Lambda alias is introduced later, review the invocation ARN.

## 3. Allow the operator to pass these roles

Attach this to **IAM user `Ali-Altaraif` or the approved deployment group/role**,
not either execution role. This addresses the previous `iam:PassRole` blocker.

Policy name: **`PassShopifyAPIBronzeRoles`**

File: [iam/operator-pass-roles-policy.json](iam/operator-pass-roles-policy.json)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PassBronzeRuntimeRoleOnlyToLambda",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::377790490017:role/gcp-shopify-raw-to-bronze-role",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "lambda.amazonaws.com"
        }
      }
    },
    {
      "Sid": "PassBronzeSchedulerRoleOnlyToScheduler",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::377790490017:role/gcp-shopify-raw-to-bronze-scheduler-role",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "scheduler.amazonaws.com"
        }
      }
    }
  ]
}
```

This is not a complete deployment policy: the operator still needs separately
approved Lambda create/update/get/invoke permissions for
`arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-raw-to-bronze`
and Scheduler create/update/get permissions for
`arn:aws:scheduler:us-west-1:377790490017:schedule/default/gcp-shopify-raw-to-bronze-daily`.
These management permissions belong to the operator, not the execution roles.
If missing, report the exact denied action instead of granting administrator access.

## 4. ZIP deployment prerequisites

1. Precreate CloudWatch log group
   `/aws/lambda/gcp-shopify-raw-to-bronze` in **us-west-1**, with **30-day**
   retention. The runtime role intentionally cannot create log groups.
2. Build the code-only ZIP for **Python 3.12** using `build_zip.py`. The handler
   is **`worker.handler`**. It uses Python's standard library plus Lambda's
   included boto3; no PyIceberg, PyArrow, native libraries, ECR or layers.
   Validate that the deployed runtime SDK supports S3 `IfMatch`/`IfNoneMatch`.
   If bundling a pinned SDK later, include its complete dependencies and remeasure.
3. **Measure the complete artifact before deployment.** Lambda's limit is
   **250 MB uncompressed, including all layers**. The direct-upload limit is
   **50 MB compressed**; a larger ZIP can be deployed through an S3 object in the
   same region only if it still meets the uncompressed limit. Layers do not
   bypass that limit. The build command reports actual compressed/uncompressed
   size; Linux/Lambda execution still requires a separately authorized smoke test.
4. If S3 delivery is necessary, request a narrowly scoped deployment-artifact
   prefix and operator upload/read permission separately. Do not use the raw
   or bronze data prefixes to store code, and do not grant artifact upload
   permissions to the runtime role. No artifact prefix is provisioned by this
   document.
5. After the package passes size and Linux import/runtime tests, create the
   Lambda with `PackageType=Zip`, the role from section 1, **1,024 MB memory**
   and a **300-second timeout**.
6. Leave reserved concurrency **unconfigured**; setting it to zero disables
   invocations. Do not configure provisioned concurrency or a VPC just for
   this setup.
7. If the package does not fit, stop and report the measured size.
   **Do not silently switch to ECR or add infrastructure.**
8. Do not change existing Glue tables, raw objects, the raw fetcher Lambda,
   or its schedule.

`worker.py` is the runtime, with conditional S3 locking and persisted batch
progress. Do not deploy the one-off table-creation test as the scheduled Lambda.
See README for manifest inputs, bounded queries and fail-closed lock recovery.
The runtime does not create tables or change the shared workgroup configuration.

## 5. Schedule — configure disabled until tested

| Setting | Value |
| --- | --- |
| Name | `gcp-shopify-raw-to-bronze-daily` |
| Region / group | `us-west-1` / `default` |
| Expression | `cron(30 3 * * ? *)` |
| Timezone | `America/Phoenix` |
| Frequency | Once daily, 3:30 AM Phoenix time |
| Flexible time window | Off |
| Target | `arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-raw-to-bronze` |
| Role | `arn:aws:iam::377790490017:role/gcp-shopify-raw-to-bronze-scheduler-role` |
| Input | `{"mode":"process_pending"}` |
| Initial state | **DISABLED** |

Only configure this after the Lambda exists. Enable it after a manual test,
count/field reconciliation, retry/overlap recovery testing and initial backlog
processing succeed. Iceberg does not enforce unique keys, so disabling reserved
concurrency does not remove the need for processing claims.

Proposed retry settings: Scheduler delivery retries **3**, event age **3,600
seconds**; separately configure Lambda async function-error retries **2**, event
age **3,600 seconds**. Terminal failures resume from persisted batch progress.
Hard timeouts or ambiguous query submissions retain the global writer lock and
require operator recovery; retries cannot steal that lock.
Use CloudWatch logs and failure/staleness alarms; notification delivery requires
a separately configured, confirmed recipient. No queue or failure destination.

## 6. Checks for the administrator

- Confirm both role ARNs and that the inline/trust policies match this document.
- Confirm operator PassRole access is service-restricted as above.
- Confirm the log group exists with 30-day retention.
- Preserve existing table/data access controls. If Lake Formation governs these
  tables, confirm the runtime has the required table/data access and metadata
  commit grants; IAM alone may not suffice.
- The policy assumes SSE-S3/AES256 and no customer-managed catalog encryption
  key. If customer-managed KMS encryption applies, identify the exact key and
  required access separately; do not add wildcard KMS permissions.
- Report permission boundaries, explicit denies or missing operator deployment
  permissions without attempting to bypass them.
- Confirm **no ECR, no SQS, no reserved concurrency, no enabled schedule and no
  changes to the raw ingestion pipeline**.

## Local validation and AWS references

Policy JSON files are kept alongside this document and tested for agreement:

```bash
python3 -m unittest discover -s infra/shopify-raw-to-bronze/tests -v
```

- [AWS: Python ZIP deployment packages](https://docs.aws.amazon.com/lambda/latest/dg/python-package.html)
- [AWS: Lambda package limits](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)
- [AWS: Glue ancestor permissions](https://docs.aws.amazon.com/athena/latest/ug/fine-grained-access-to-glue-resources.html)
- [AWS: Managed Athena result permissions](https://docs.aws.amazon.com/athena/latest/ug/managed-results.html)
