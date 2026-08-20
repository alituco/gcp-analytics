# Dunn Silver AWS Roles

The Dunn Silver layout is:

```text
s3://gcp-lake-dev/silver/dunn_brothers/
|-- materialized/
|   `-- checks_v1/
|-- audit/
|   |-- source_day_quality_v1/
|   |-- quarantine_v1/
|   `-- validation_store_day_v1/
`-- archive/
    |-- legacy_checks_parquet_v0/
    `-- trash/layout_migration_20260817/
```

`materialized` contains trusted canonical checks used downstream. `audit`
contains source-selection, quarantine, and validation records. The audit
layout does not need to match Rusty Taco because the brands have different
source histories and QA requirements.

`archive` contains retained legacy data and prior physical layouts. The Lambda
must not modify it, so the runtime policy deliberately grants no archive write
or delete permissions.

## Lambda runtime role

- Name: `gcp-dunn-silver-materializer-runtime`
- Trusted service: Lambda
- AWS managed policy: `AWSLambdaBasicExecutionRole`
- Inline policy name: `DunnSilverMaterialization`
- Inline policy: [`iam/runtime-policy.json`](iam/runtime-policy.json)
- Trust policy: [`iam/runtime-trust-policy.json`](iam/runtime-trust-policy.json)

The important S3 write statement in the inline policy is:

```json
{
  "Sid": "WriteDunnSilver",
  "Effect": "Allow",
  "Action": [
    "s3:AbortMultipartUpload",
    "s3:DeleteObject",
    "s3:GetObject",
    "s3:ListMultipartUploadParts",
    "s3:PutObject"
  ],
  "Resource": [
    "arn:aws:s3:::gcp-lake-dev/silver/dunn_brothers/materialized/*",
    "arn:aws:s3:::gcp-lake-dev/silver/dunn_brothers/audit/*"
  ]
}
```

The existing `ReadLakeBuckets` statement already permits listing `silver/*`,
so it covers both new prefixes.

## EventBridge Scheduler role

- Name: `gcp-dunn-silver-materializer-scheduler`
- Trusted service: EventBridge Scheduler
- Inline policy name: `InvokeDunnSilverMaterializer`
- Inline policy: [`iam/scheduler-policy.json`](iam/scheduler-policy.json)
- Trust policy: [`iam/scheduler-trust-policy.json`](iam/scheduler-trust-policy.json)

The scheduler role invokes only:

```text
arn:aws:lambda:us-west-1:377790490017:function:gcp-dunn-silver-materializer
```

## Manual deployer

The IAM principal deploying the Lambda needs the permissions in
[`iam/manual-deployer-policy.json`](iam/manual-deployer-policy.json). In
particular, it needs `iam:PassRole` for
`gcp-dunn-silver-materializer-runtime`.
