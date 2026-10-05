# Shopify integration — AWS permissions setup request

Please create the two IAM roles below for the Shopify → S3 integration. My AWS
user cannot create IAM roles. The Lambda already exists, but its ingestion code
is not implemented yet. This request is for permissions/configuration only:
**do not enable a schedule, invoke the function, or run a backfill.**

## Resources

| Resource | Location / name |
| --- | --- |
| AWS account | `377790490017` |
| Existing Lambda | `gcp-shopify-fetch-orders` in `us-west-1` |
| Lambda ARN | `arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-fetch-orders` |
| S3 destination | `s3://gcp-lake-dev/raw/landing/shopify/dbac/` (bucket in `us-west-1`) |
| Existing secret | `shopify/dunn-brothers/client-credentials` in `us-east-1` |
| Secret ARN | `arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7` |
| Future EventBridge Scheduler group | `default` in `us-west-1` |

IAM roles are account-global. The different secret region is intentional; the
fetcher will explicitly read Secrets Manager in `us-east-1`. Please do not move
the secret or create another copy.

## 1. Lambda execution role

**Role name:** `gcp-shopify-fetch-orders-role`

Purpose: let the Lambda read the one Shopify secret, write raw orders, manage its
progress files, and write its own logs. No Athena access or administrator access
is needed. In IAM, create the role with this trust policy:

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

Add an **inline permissions policy** named **`ShopifyDBACRawIngestion`**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "WriteOwnLogs",
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:us-west-1:377790490017:log-group:/aws/lambda/gcp-shopify-fetch-orders:*"
    },
    {
      "Sid": "ReadShopifyAppSecret",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7"
    },
    {
      "Sid": "WriteDBACRawOrders",
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::gcp-lake-dev/raw/landing/shopify/dbac/*"
    },
    {
      "Sid": "ReadWriteDBACCheckpoint",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::gcp-lake-dev/raw/landing/shopify/dbac/_control/*"
    },
    {
      "Sid": "ListCheckpointPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::gcp-lake-dev",
      "Condition": {"StringLike": {"s3:prefix": "raw/landing/shopify/dbac/_control/*"}}
    }
  ]
}
```

`_control/` holds the fetcher's progress and completed-batch records; it stays
inside the same Shopify/DBAC folder. This policy does not grant deletion, listing
the whole bucket, or access to other brands' data. Do not attach broad managed
policies such as S3 full access or Secrets Manager read/write.

### Log group and Lambda configuration

1. In CloudWatch Logs, **us-west-1**, create
   `/aws/lambda/gcp-shopify-fetch-orders` if absent. Set retention to **30 days**.
   The role above can write streams/events but deliberately cannot create groups.
2. Change the existing Lambda's execution role to
   `arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role`.
3. Do **not** modify or delete the current temporary role,
   `arn:aws:iam::377790490017:role/service-role/anyconnector-webhook-role-w22jojve`.
   It may be used by another function; no Shopify permissions should be added to it.
4. Add/update the following Lambda environment settings, **preserving all other
   existing settings**. These are references/paths, not credential values:

```text
SHOPIFY_SECRET_ARN=arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7
SHOPIFY_SECRET_REGION=us-east-1
LANDING_BUCKET=gcp-lake-dev
LANDING_PREFIX=raw/landing/shopify/dbac/
CHECKPOINT_KEY=raw/landing/shopify/dbac/_control/fetch-state.json
COMPLETION_PREFIX=raw/landing/shopify/dbac/_control/completed/
```

Keep `DEPLOYMENT_STAGE=bootstrap`. These settings will be used when the real
fetcher is deployed; adding them does not activate ingestion.

### Verify the existing secret's format securely

The expected JSON keys are:

```json
{
  "SHOPIFY_CLIENT_ID": "<existing app client ID>",
  "SHOPIFY_CLIENT_SECRET": "<existing app client secret>"
}
```

Please confirm the key names without emailing the values. Do not overwrite the
secret with the placeholders above or rotate the Shopify credentials for this
setup. Ali's local file uses the misspelling `SHOPIDY_SECRET`; the runtime contract
uses `SHOPIFY_CLIENT_SECRET`. If the existing secret has different key names or
is shared with another application, send the key names only before changing it.

The bucket's observed default encryption is SSE-S3 (`AES256`), so no bucket KMS
grant is proposed. If the secret uses a **customer-managed KMS key**, also grant
the Lambda role `kms:Decrypt` on that exact key and ensure its key policy permits
the role. Please return the key ARN if applicable. Do not grant wildcard KMS
access. Check for bucket/secret policies or permission boundaries that would
override the permissions above.

## 2. EventBridge Scheduler execution role

**Role name:** `gcp-shopify-fetch-orders-scheduler-role`

Purpose: allow EventBridge Scheduler to invoke this Lambda only. It must not have
S3, secret, or Athena permissions. This role can be created now, independently of
the Lambda execution role.

Use this **trust policy**:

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

This restricts role assumption to Scheduler in our account's `default` schedule
group in `us-west-1`. When we create the schedule later, it must use this group.
If another group is chosen, update the trust policy to that group's ARN—not an
individual schedule ARN. This follows [AWS Scheduler guidance](https://docs.aws.amazon.com/scheduler/latest/UserGuide/cross-service-confused-deputy-prevention.html).

Add an **inline permissions policy** named **`InvokeShopifyOrdersFetcher`**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeShopifyOrdersFetcher",
      "Effect": "Allow",
      "Action": "lambda:InvokeFunction",
      "Resource": "arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-fetch-orders"
    }
  ]
}
```

Do not attach this role as the Lambda's execution role. It will instead be selected
as the **schedule's execution role** when scheduling is configured.

**No schedule needs to be created now.** If one is created separately, leave it
disabled. The intended cadence is every six hours (00:00, 06:00, 12:00, 18:00 UTC),
but retries, failure handling, and monitoring will be configured and tested before
activation. The placeholder currently fails deliberately when invoked.

## Administrator permissions versus runtime permissions

The administrator performing setup needs role creation/policy management,
CloudWatch log-group setup, Lambda configuration access, and `iam:PassRole` for
the Lambda role. Those are **setup permissions for the administrator**, not actions
to add to either role above. Later, the person configuring Scheduler needs
`iam:PassRole` for the scheduler role. These grants can be restricted to the
specific role ARNs and their respective destination services.

There is no request to give Ali broad IAM/admin access or secret-value access.
Creating these roles does not create an API Gateway, enable any timer, or deploy
the ingestion implementation. No extra data copies or recurring workload are
introduced by these policies alone; later logs, ingestion, and scheduling have
their normal service costs.

## Please send back

```text
Lambda execution role ARN:
Scheduler execution role ARN:
Both inline policies attached: yes/no
Dedicated Lambda role attached to existing function: yes/no
CloudWatch log group ready with 30-day retention: yes/no
Environment references/paths configured, existing settings preserved: yes/no
Secret key names confirmed (do not include values):
Secret customer-managed KMS key ARN, if any:
No schedule enabled: confirmed/not confirmed
Any policy/permissions blockers:
```

Afterward, Ali will implement the fetcher and test access with the dedicated
runtime role before enabling scheduling. Verify the configured role ARN, trust
policies, inline policies, and environment references without invoking the
placeholder. Configuration checks alone do not prove runtime access; that requires
the subsequent ingestion test.

If setup needs to be paused, keep the function unscheduled. Do not delete the
existing secret, landing data, or shared temporary role. Any cleanup of the new
roles should wait until they are confirmed unused and removal is approved.
