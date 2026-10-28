# AnyConnector multi-brand checks webhook — admin setup

The `anyconnector-checks-webhook` Lambda was created and verified Active on
2026-09-29 with Mooyah enabled and the shared-secret reference configured.
The dedicated `anyconnector-checks-webhook-role` was also verified; its trust
and runtime policy match the definitions below. The secret and API still need
verification/setup before intake. See [README.md](README.md) for deployment
validation and remaining work.

## Resources

| Resource | Name | Region |
| --- | --- | --- |
| Lambda | `anyconnector-checks-webhook` | us-east-1 |
| Execution role | `anyconnector-checks-webhook-role` | IAM/global |
| Runtime policy | `AnyConnectorChecksRuntime` | — |
| Shared secret | `anyconnector/webhook/secret` | us-east-1 |
| Log group | `/aws/lambda/anyconnector-checks-webhook` | us-east-1 |
| Landing bucket | `gcp-lake-dev` | us-west-1 |

## 1. Existing execution role

Trust policy:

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

Inline policy **AnyConnectorChecksRuntime**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadAnyConnectorWebhookSecret",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:377790490017:secret:anyconnector/webhook/secret-??????"
    },
    {
      "Sid": "WriteChecksLandingAndQuarantine",
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": [
        "arn:aws:s3:::gcp-lake-dev/raw/landing/mooyah/*",
        "arn:aws:s3:::gcp-lake-dev/raw/landing/quarantine/anyconnector/checks/*"
      ]
    },
    {
      "Sid": "WriteOwnLogs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-east-1:377790490017:log-group:/aws/lambda/anyconnector-checks-webhook:*"
    }
  ]
}
```

The six `?` characters match the Secrets Manager ARN suffix. The runtime uses
its actual secret name, not that wildcard ARN. This role only reads the secret;
it does not grant the deployment operator permission to create secrets. No
Secrets Manager write, Athena, Glue, S3 read/list/delete, ECR, or SQS access is
needed. AWS-managed secret encryption and SSE-S3 are assumed; a custom KMS key
needs separately scoped decrypt access.

## 2. Shared secret

An authorized administrator must create or verify `anyconnector/webhook/secret`
in us-east-1 as a JSON SecretString with nonblank `keyId` and `sharedSecret`
fields. Coordinate the actual values with AnyConnector through a secure channel;
do not place them in this document or source control.

The Lambda environment contains only the secret reference:

```text
ANYCONNECTOR_SECRET_ID=anyconnector/webhook/secret
ANYCONNECTOR_SECRET_REGION=us-east-1
```

One shared credential pair serves the configured brands. This does not isolate
one brand's callers from another brand's route. The handler still rejects
unconfigured routes and quarantines payloads identifying a different known brand.
Credentials are cached for at most five minutes; retrieval/validation failures
fail closed with no environment-credential fallback.

On 2026-09-29 the operator's AWS identity was denied secret metadata inspection,
IAM user-policy inspection, and IAM permission simulation. Its ability to call
`secretsmanager:CreateSecret` could therefore not be verified without a write.
No secret creation was attempted. Granting secret read permission to the Lambda
role does not grant secret creation permission to the operator.

## 3. Deployment operator

If needed, attach this policy to the operator, not to the execution role.
Suggested name: **AnyConnectorChecksWebhookOperator**.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PassChecksWebhookRoleToLambdaOnly",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::377790490017:role/anyconnector-checks-webhook-role",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "lambda.amazonaws.com"
        }
      }
    },
    {
      "Sid": "ManageChecksWebhookFunctionOnly",
      "Effect": "Allow",
      "Action": [
        "lambda:CreateFunction",
        "lambda:UpdateFunctionCode",
        "lambda:UpdateFunctionConfiguration",
        "lambda:GetFunctionConfiguration"
      ],
      "Resource": "arn:aws:lambda:us-east-1:377790490017:function:anyconnector-checks-webhook"
    },
    {
      "Sid": "CheckLandingBucketRegionBeforeDeployment",
      "Effect": "Allow",
      "Action": "s3:GetBucketLocation",
      "Resource": "arn:aws:s3:::gcp-lake-dev"
    }
  ]
}
```

The create script checks account and bucket region and creates only this Lambda
using its dedicated role. It does not replace an existing function or create
an API, secret, IAM policy, or schedule.

## 4. API endpoint and sender

Create or verify an HTTP API in us-east-1 with:

- `POST /anyconnector/{brand}/tld`, or explicitly `/anyconnector/mooyah/tld`.
- Integration with `anyconnector-checks-webhook`, Lambda proxy payload 2.0.
- No separate authorizer; the handler verifies `X-Partner-Key` or the existing HMAC headers.
- Lambda resource-based invoke permission scoped to the actual API, POST, and
  enabled route. This is separate from the execution-role policy.
- A deployed stage and the full actual invoke URL, including any stage prefix.

Mooyah is the first enabled brand. Leave existing Dunn/Rusty checks integrations
unchanged. Verify partner-key and HMAC JSON/gzip, duplicate, rejection, and quarantine behavior
before enabling real sender delivery. Invalid credentials must never land data.

Future brands reuse the Lambda. Add brand allowlist entries, corresponding S3
write permissions, and signed validation. Explicit API routes require additional
integration/invoke permission; a wildcard route does not.

## 5. CloudWatch

The runtime role has log creation/write permissions. After the first invocation
creates the group, set its retention to 30 days. The runtime role cannot set
retention. No invocation is performed by the create script.

Accepted Mooyah checks stay under `raw/landing/mooyah/`. Quarantine is
`raw/landing/quarantine/anyconnector/checks/`. No existing packets are moved.
