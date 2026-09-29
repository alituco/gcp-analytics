# AnyConnector operations webhook — AWS setup reference

**Status (2026-09-29): shared-secret code and configuration deployed and verified.**
The existing Lambda is Active with a Successful update. It now references the
shared secret and writes future quarantine packets to the operations-specific
landing quarantine prefix. The role already had the required permissions; no
IAM changes were made during this deployment. All 36 offline tests passed.
Do not repeat resource creation or replace policies without checking the
current resources.

The shared secret's existence and values have not been verified. API Gateway
inspection remains denied to Ali; an administrator needs to verify the routes,
integrations, and stages in [ENDPOINT_SETUP.md](ENDPOINT_SETUP.md). Historical
2026-09-28 direct Lambda-to-S3 tests predate this credential and quarantine
migration. See [README.md](README.md) for the deployment order and validation.

## Resources

| Resource | Name | Region |
| --- | --- | --- |
| Lambda | `anyconnector-operations-webhook` | us-east-1 |
| Execution role | `anyconnector-operations-webhook-role` | global |
| Inline policy | `AnyConnectorOperationsRuntime` | — |
| Log group | `/aws/lambda/anyconnector-operations-webhook` | us-east-1 |
| Shared secret | `anyconnector/webhook/secret` | us-east-1 |
| Dunn route | `POST /anyconnector/dunn_brothers/operations` on HTTP API `ibfimmdkz3` | us-east-1 |
| Rusty route | `POST /anyconnector/rusty_taco/operations` on HTTP API `08hr3yvkm0` | us-east-1 |
| Landing bucket | `gcp-lake-dev` (existing) | us-west-1 |

## 1. Execution role reference

Existing role: `anyconnector-operations-webhook-role`. Its trust policy is:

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

Existing inline policy, named `AnyConnectorOperationsRuntime`:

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
      "Sid": "WriteOperationalLandingAndQuarantine",
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": [
        "arn:aws:s3:::gcp-lake-dev/raw/landing/dunn_brothers/operational/*",
        "arn:aws:s3:::gcp-lake-dev/raw/landing/rusty_taco/operational/*",
        "arn:aws:s3:::gcp-lake-dev/raw/landing/mooyah/operational/*",
        "arn:aws:s3:::gcp-lake-dev/raw/landing/quarantine/anyconnector/operational/*"
      ]
    },
    {
      "Sid": "CreateOperationsLogGroup",
      "Effect": "Allow",
      "Action": "logs:CreateLogGroup",
      "Resource": "arn:aws:logs:us-east-1:377790490017:log-group:/aws/lambda/anyconnector-operations-webhook"
    },
    {
      "Sid": "WriteOwnLogs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-east-1:377790490017:log-group:/aws/lambda/anyconnector-operations-webhook:*"
    }
  ]
}
```

`GetSecretValue` lets the Lambda read the one shared secret. It does not let Ali
create a secret. The six `?` characters match the generated Secrets Manager ARN
suffix; the secret's name is exactly `anyconnector/webhook/secret`.

The function otherwise only writes: no S3 read, list, or delete is required
(duplicates use conditional writes), and no Glue/Athena access is added. The
bucket uses SSE-S3. Use `aws/secretsmanager` for the secret's encryption key;
a customer-managed key requires a separate KMS/key-policy review. Do not attach
additional broad managed policies.

The policy includes Mooyah operational landing access, but this deployment still
accepts only Dunn/Rusty operations routes. A Mooyah route requires separate code
and endpoint configuration. Existing objects in `raw/quarantine/anyconnector/`
are not moved; new quarantine objects use
`raw/landing/quarantine/anyconnector/operational/`.

## 2. Log group reference

The existing CloudWatch Logs group in **us-east-1** is
`/aws/lambda/anyconnector-operations-webhook`, with **30-day retention**.
The runtime policy permits creation of that exact group if it is absent and
writes within it. Explicitly configure retention on any new group.

## 3. Operator permissions reference

The scoped bootstrap/update policy for IAM user `Ali-Altaraif`, for example
`AnyConnectorOperationsWebhookOperator`, is:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PassOperationsWebhookRoleToLambdaOnly",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::377790490017:role/anyconnector-operations-webhook-role",
      "Condition": {
        "StringEquals": {
          "iam:PassedToService": "lambda.amazonaws.com"
        }
      }
    },
    {
      "Sid": "ManageOperationsWebhookFunctionOnly",
      "Effect": "Allow",
      "Action": [
        "lambda:CreateFunction",
        "lambda:UpdateFunctionCode",
        "lambda:UpdateFunctionConfiguration"
      ],
      "Resource": "arn:aws:lambda:us-east-1:377790490017:function:anyconnector-operations-webhook"
    }
  ]
}
```

It allows passing this role only to Lambda and managing only this function.
It does not grant Secrets Manager creation or API Gateway administration.
Ali's permission to create secrets has not been confirmed because IAM policy
inspection and permission simulation were denied. Check `secretsmanager:CreateSecret`
separately if the shared secret must be created; the runtime read policy is
already in place.

For a fresh bootstrap only, run `python3 create_function.py --profile dev` from
this folder after the prerequisites exist. It refuses to replace a function.
For the existing function, use the migration steps in `README.md`.

## 4. API Gateway routes

Both APIs are the existing per-brand HTTP APIs. Preserve their `/tld` routes.
Create these routes only if missing; otherwise verify their integrations:

| API | Route | Integration |
| --- | --- | --- |
| Dunn `ibfimmdkz3` | `POST /anyconnector/dunn_brothers/operations` | Lambda `anyconnector-operations-webhook`, payload format 2.0 |
| Rusty `08hr3yvkm0` | `POST /anyconnector/rusty_taco/operations` | same Lambda, payload format 2.0 |

- No authorizer; the function verifies HMAC itself.
- Preserve the body bytes and authentication headers.
- Deploy the intended stage if auto-deploy is disabled.
- Use Rusty API `08hr3yvkm0`, not the obsolete `vww5oi5si3` identifier.
- The paths must match exactly; the function refuses other routes.

Route-scoped Lambda invoke permissions were observed for both APIs. Their
existence does not prove a route is integrated or deployed. Check existing
statements before adding duplicates. If a permission is missing, an administrator
can add the corresponding statement:

```bash
aws lambda add-permission --region us-east-1 --function-name anyconnector-operations-webhook --statement-id apigw-dunn-operations --action lambda:InvokeFunction --principal apigateway.amazonaws.com --source-account 377790490017 --source-arn "arn:aws:execute-api:us-east-1:377790490017:ibfimmdkz3/*/POST/anyconnector/dunn_brothers/operations"
```

```bash
aws lambda add-permission --region us-east-1 --function-name anyconnector-operations-webhook --statement-id apigw-rusty-operations --action lambda:InvokeFunction --principal apigateway.amazonaws.com --source-account 377790490017 --source-arn "arn:aws:execute-api:us-east-1:377790490017:08hr3yvkm0/*/POST/anyconnector/rusty_taco/operations"
```

## 5. One shared AnyConnector secret

Create or verify **one** Secrets Manager secret named
`anyconnector/webhook/secret` in **us-east-1**. It is shared by the new multibrand
checks Lambda and this operations Lambda, across their enabled brands. Keep the
existing standalone Dunn/Rusty `/tld` receiver credentials unchanged.

Choose **Other type of secret**, use the **aws/secretsmanager** encryption key,
and store these exact key names as nonblank strings:

| Key | Value |
| --- | --- |
| `keyId` | Agreed AnyConnector signing key identifier; not an AWS access key |
| `sharedSecret` | Agreed cryptographically random signing secret |

These two fields live in one JSON `SecretString`, not in two separate secrets.
Coordinate the values with AnyConnector over a secure channel. Never put actual
credential values into Git, tickets, logs, or ordinary chat. Leave automatic
rotation off until a coordinated sender-rotation process is established.

The prepared operations code uses these environment references:

| Variable | Value |
| --- | --- |
| `ANYCONNECTOR_SECRET_ID` | `anyconnector/webhook/secret` |
| `ANYCONNECTOR_SECRET_REGION` | `us-east-1` |

Preserve `S3_BUCKET=gcp-lake-dev`, `S3_REGION=us-west-1`, and any unrelated
settings. Remove the old empty `ANYCONNECTOR_OPERATIONS_KEY_ID` and
`ANYCONNECTOR_OPERATIONS_SHARED_SECRET` placeholders as part of the code cutover.
The new handler does not fall back to either variable. Full environment updates
replace all variables, so follow the guarded deployment order in `README.md`.

Valid credentials are cached for 300 seconds per execution environment. Missing
or invalid fields, or a failed secret read after cache expiry, refuse intake
without storing the body. Rotations affect both functions and all senders using
the shared pair; warm environments may retain the previous pair for five minutes.

AnyConnector sends `X-AC-Key`, `X-AC-Timestamp` (Unix seconds), and
`X-AC-Signature` (`sha256=` plus lowercase HMAC-SHA256 hex). Sign timestamp +
newline + exact body bytes, including compression when used. Timestamps must be
within ±1 hour. `X-AC-ID` is accepted but optional; operations deduplicates by
content hash. See `README.md` for the complete authentication contract.

## Remaining handoff

1. Verify the shared secret is created with the agreed fields, without returning
   its values in ordinary chat.
2. Deploy and verify the code/configuration migration, then validate signed
   landing and quarantine writes. The old smoke results do not cover this change.
3. Verify both API routes and return their stage names and full invoke URLs.
