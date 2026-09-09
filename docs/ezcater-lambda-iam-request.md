# ezCater Bronze ingestion — IAM request

This role lets the manual ingestion Lambda read enriched ezCater records from S3 and append new event snapshots to the existing Bronze Iceberg table through Athena. A scheduler may be added separately later.

| Setting | Value |
| --- | --- |
| AWS account | `377790490017` |
| Lambda region | `us-west-1` |
| Role name | `gcp-ezcater-raw-to-bronze-role` |
| Inline permissions policy name | `ezcater-bronze-ingestion` |
| Lambda function name | `gcp-ezcater-raw-to-bronze` |
| Athena workgroup | `ETL_Workgroup` |
| Target table | `gcp_bronze.ezcater_order_snapshots_v1` |

## 1. Role trust policy

Use this JSON in the role's trust relationship. It allows AWS Lambda to assume the role.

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

## 2. Inline permissions policy

On the role, choose **Add permissions → Create inline policy → JSON**. Paste the following and save it as **ezcater-bronze-ingestion**.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "RunAthenaIngestionQueries",
      "Effect": "Allow",
      "Action": [
        "athena:StartQueryExecution",
        "athena:GetQueryExecution",
        "athena:GetQueryResults",
        "athena:StopQueryExecution",
        "athena:GetWorkGroup"
      ],
      "Resource": "arn:aws:athena:us-west-1:377790490017:workgroup/ETL_Workgroup"
    },
    {
      "Sid": "ReadRequiredGlueMetadata",
      "Effect": "Allow",
      "Action": [
        "glue:GetDatabase",
        "glue:GetTable",
        "glue:GetTableVersion",
        "glue:GetTableVersions",
        "glue:GetPartition",
        "glue:GetPartitions",
        "glue:BatchGetPartition"
      ],
      "Resource": [
        "arn:aws:glue:us-west-1:377790490017:catalog",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_raw",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_bronze",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_raw/rusty_ezcater_webhook_raw_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_raw/rusty_ezcater_order_details_raw_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_raw/rusty_ezcater_webhook_events_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_raw/rusty_ezcater_order_details_sanitized_v1",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/ezcater_order_snapshots_v1"
      ]
    },
    {
      "Sid": "CommitBronzeIcebergMetadata",
      "Effect": "Allow",
      "Action": "glue:UpdateTable",
      "Resource": [
        "arn:aws:glue:us-west-1:377790490017:catalog",
        "arn:aws:glue:us-west-1:377790490017:database/gcp_bronze",
        "arn:aws:glue:us-west-1:377790490017:table/gcp_bronze/ezcater_order_snapshots_v1"
      ]
    },
    {
      "Sid": "ReadLakeBucketLocation",
      "Effect": "Allow",
      "Action": "s3:GetBucketLocation",
      "Resource": "arn:aws:s3:::gcp-lake-dev"
    },
    {
      "Sid": "ListRelevantLakePrefixes",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::gcp-lake-dev",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "raw/landing/ezcater/rusty_taco/received_date=*",
            "raw/landing/ezcater/rusty_taco/order_details",
            "raw/landing/ezcater/rusty_taco/order_details/*",
            "bronze/ezcater/rusty_taco/order_snapshots_v1",
            "bronze/ezcater/rusty_taco/order_snapshots_v1/*",
            "operational/ezcater/bronze-ingestion",
            "operational/ezcater/bronze-ingestion/*"
          ]
        }
      }
    },
    {
      "Sid": "ReadEzcaterRawObjects",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": [
        "arn:aws:s3:::gcp-lake-dev/raw/landing/ezcater/rusty_taco/received_date=*/hour=*/*",
        "arn:aws:s3:::gcp-lake-dev/raw/landing/ezcater/rusty_taco/order_details/*"
      ]
    },
    {
      "Sid": "ReadAndWriteBronzeIcebergObjects",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": "arn:aws:s3:::gcp-lake-dev/bronze/ezcater/rusty_taco/order_snapshots_v1/*"
    },
    {
      "Sid": "ReadAndWriteIngestionState",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::gcp-lake-dev/operational/ezcater/bronze-ingestion/*"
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
      "Sid": "CreateLambdaLogGroup",
      "Effect": "Allow",
      "Action": "logs:CreateLogGroup",
      "Resource": "arn:aws:logs:us-west-1:377790490017:log-group:/aws/lambda/gcp-ezcater-raw-to-bronze"
    },
    {
      "Sid": "WriteLambdaLogs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-west-1:377790490017:log-group:/aws/lambda/gcp-ezcater-raw-to-bronze:log-stream:*"
    }
  ]
}
```

## Scope and deployment notes

- Source and Bronze paths were verified against the live Glue definitions and S3 objects. The ingestion-state prefix is a new planned location.
- Athena-managed results are enabled. Access to `athena_results/*` is also included as requested for compatibility with an explicit S3 results location.
- This policy covers the current Rusty Taco ezCater pipeline. New Dunn Brothers or Mooyah source locations will require corresponding permission updates.
- Attach this role to the Lambda when deploying it. The deployment operator needs `iam:PassRole` on this role; that permission belongs to the operator, not the Lambda.
- EventBridge Scheduler needs its own execution role with permission to invoke the Lambda. That separate role is not included in this Lambda execution-policy request.
- The role was verified with a successful ingestion and immediate zero-insert rerun before scheduler planning.
