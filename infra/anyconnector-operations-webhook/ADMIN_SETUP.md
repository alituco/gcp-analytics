# AnyConnector operations webhook — AWS setup reference

**Vendor compatibility update deployed (2026-09-30):** the code adds
`X-Partner-Key` authentication using the existing `sharedSecret` and accepts
`CREDIT` packets. HMAC remains supported; mixed static-key and HMAC headers are
rejected. This is a code-only update with no role, secret, environment, or API
route changes. All 46 package tests and the full 98-case endpoint suite passed.
See [README.md](README.md) for deployment and validation.

**Status (2026-09-29): Mooyah operations support deployed and verified Active.**
All 38 offline tests passed and the live update is Successful.
The code update adds Mooyah alongside Dunn/Rusty without changing the shared
secret, execution role, environment, or storage conventions. Mooyah endpoint
setup and its new Lambda invoke permission are separate steps in the
[unified endpoint guide](../anyconnector-api-endpoints/README.md).

The previous shared-secret code/configuration revision was deployed and verified
Active with a Successful update. It references the
shared secret and writes future quarantine packets to the operations-specific
landing quarantine prefix. The role already had the required permissions; no
IAM changes were made during that previous deployment. Its 36 offline tests passed.
Do not repeat resource creation or replace policies without checking the
current resources.

The shared secret and routes were verified through synthetic partner-key and
HMAC HTTP-to-S3 delivery on 2026-09-30. API Gateway inspection remains denied
to Ali. See
[ENDPOINT_SETUP.md](ENDPOINT_SETUP.md) for the existing route configuration. Historical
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
| Mooyah route | `POST /anyconnector/mooyah/operations` on `anyconnector-multi-brand-api` (`asj9xj079d`) | us-east-1 |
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

The policy already includes Mooyah operational landing access. The deployed code
adds its operations route with `MOOYAH` and `MOOYAH_BURGER` client-name aliases,
matched case-insensitively after trimming surrounding whitespace. Confirm the
actual sender values with a real sample before enabling delivery. No execution
role update is needed, but API integration and a new invoke permission are. Existing objects in `raw/quarantine/anyconnector/`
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
For the existing function, use the code-only Mooyah deployment steps in `README.md`.

## 4. API Gateway routes

Dunn/Rusty keep their existing per-brand HTTP APIs and `/tld` routes. Add Mooyah
operations to the new/shared `anyconnector-api` HTTP API using a second
integration pointing to the operations Lambda; its `/tld` integration continues
to point to the checks Lambda. Follow the
[unified endpoint guide](../anyconnector-api-endpoints/README.md).

The Mooyah Lambda update is deployed. Create missing routes or verify
existing integrations:

| API | Route | Integration |
| --- | --- | --- |
| Dunn `ibfimmdkz3` | `POST /anyconnector/dunn_brothers/operations` | Lambda `anyconnector-operations-webhook`, payload format 2.0 |
| Rusty `08hr3yvkm0` | `POST /anyconnector/rusty_taco/operations` | same Lambda, payload format 2.0 |
| `anyconnector-multi-brand-api` (`asj9xj079d`) | `POST /anyconnector/mooyah/operations` | same operations Lambda, payload format 2.0 |

- No authorizer; the function verifies the partner key or HMAC itself.
- Preserve the body bytes and authentication headers.
- Deploy the intended stage if auto-deploy is disabled.
- Use Rusty API `08hr3yvkm0`, not the obsolete `vww5oi5si3` identifier.
- The paths must match exactly; the function refuses other routes.

Route-scoped Lambda invoke permissions were observed for the Dunn/Rusty APIs. Their
existence does not prove a route is integrated or deployed. Check existing
statements before adding duplicates. If a permission is missing, an administrator
can add the corresponding statement:

```bash
aws lambda add-permission --region us-east-1 --function-name anyconnector-operations-webhook --statement-id apigw-dunn-operations --action lambda:InvokeFunction --principal apigateway.amazonaws.com --source-account 377790490017 --source-arn "arn:aws:execute-api:us-east-1:377790490017:ibfimmdkz3/*/POST/anyconnector/dunn_brothers/operations"
```

```bash
aws lambda add-permission --region us-east-1 --function-name anyconnector-operations-webhook --statement-id apigw-rusty-operations --action lambda:InvokeFunction --principal apigateway.amazonaws.com --source-account 377790490017 --source-arn "arn:aws:execute-api:us-east-1:377790490017:08hr3yvkm0/*/POST/anyconnector/rusty_taco/operations"
```

Mooyah needs a **new resource-based invoke permission on the operations Lambda**
for the actual API ID of `anyconnector-api`. The Dunn/Rusty statements above
cover other APIs and cannot authorize it. Allow `apigateway.amazonaws.com` to
perform `lambda:InvokeFunction`, scoped to account `377790490017` and this source
ARN (replace the API ID placeholder):

```text
arn:aws:execute-api:us-east-1:377790490017:<ANYCONNECTOR_API_ID>/*/POST/anyconnector/mooyah/operations
```

This permission belongs to the operations Lambda even though the API name
contains `checks`. Verify the integration is attached to the operations route,
then deploy/confirm the `$default` stage. The code-only rollout does not create
this API integration or invoke permission.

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
| `sharedSecret` | Agreed cryptographically random secret for the static key and HMAC |

These two fields live in one JSON `SecretString`, not in two separate secrets.
Coordinate the values with AnyConnector over a secure channel. Never put actual
credential values into Git, tickets, logs, or ordinary chat. Leave automatic
rotation off until a coordinated sender-rotation process is established.

The operations code already uses these environment references; the Mooyah update
keeps them unchanged:

| Variable | Value |
| --- | --- |
| `ANYCONNECTOR_SECRET_ID` | `anyconnector/webhook/secret` |
| `ANYCONNECTOR_SECRET_REGION` | `us-east-1` |

Preserve `S3_BUCKET=gcp-lake-dev`, `S3_REGION=us-west-1`, and any unrelated
settings. The old empty `ANYCONNECTOR_OPERATIONS_KEY_ID` and
`ANYCONNECTOR_OPERATIONS_SHARED_SECRET` placeholders were removed in the earlier
shared-secret migration; the handler does not fall back to either variable.
The Mooyah addition needs no environment changes. Full environment updates
replace all variables, so preserve all settings if a separate update is needed.

Valid credentials are cached for 300 seconds per execution environment. Missing
or invalid fields, or a failed secret read after cache expiry, refuse intake
without storing the body. Rotations affect both functions and all senders using
the shared pair; warm environments may retain the previous pair for five minutes.

After the compatibility update is deployed, AnyConnector can send just
`X-Partner-Key: <sharedSecret>` over HTTPS. No key ID or timestamp header is
required for this method. Do not combine it with HMAC authentication headers.

Existing HMAC clients send `X-AC-Key`, `X-AC-Timestamp` (Unix seconds), and
`X-AC-Signature` (`sha256=` plus lowercase HMAC-SHA256 hex). Sign timestamp +
newline + exact body bytes, including compression when used. Timestamps must be
within ±1 hour. `X-AC-ID` is accepted but optional; operations deduplicates by
content hash. See `README.md` for the complete authentication contract.

## Remaining handoff

1. Verify the shared secret is created with the agreed fields, without returning
   its values in ordinary chat.
2. Validate signed landing and
   quarantine writes for all three brands. The old smoke results do not cover
   Mooyah, shared-secret retrieval, or the current quarantine prefix.
3. Verify all three operations routes and return their stage names and full
   invoke URLs. Mooyah requires the new API-scoped operations invoke permission.
