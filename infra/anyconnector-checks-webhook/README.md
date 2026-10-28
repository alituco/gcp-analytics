# AnyConnector multi-brand checks webhook

**Vendor compatibility update deployed (2026-09-30):** accepts `X-Partner-Key`
using the existing `sharedSecret`, retains HMAC, and accepts the documented
unwrapped `{"checks": [...]}` payload alongside `POSTRANS`. All **70 offline tests**
passed. The full live suite passed **98 cases / 160 requests** across all four
endpoints, including **23 checks cases / 37 requests**. The live ZIP SHA-256 is
`lmFGymEJtUW7Y5HjZBiCBPy+m5jbmdZ1uvslrRb+1iE=`. No API, IAM, secret, environment,
or storage-prefix changes were needed. See the
[latest validation](../anyconnector-api-endpoints/E2E_VALIDATION.md).

One checks receiver for Mooyah and future brands. Existing Dunn/Rusty checks
receivers and the operations receiver are separate. This package lands raw
packets only; it does not create Glue/Athena tables or trigger Bronze, Silver,
or serving syncs.

**Original deployment (2026-09-29): created and Active in us-east-1.** The deployed code hash,
execution role, runtime, storage settings, Mooyah allowlist, and shared-secret
reference were verified. All 58 offline tests passed. The deployed ZIP SHA-256
(base64) is `dQGTAvPQ5T76eMilYMWqNaYIxCf8F5eE5417we5AW7I=`.

**Earlier HMAC baseline (2026-09-30): passed.** After the integration correction,
Mooyah checks passed all 14 synthetic cases while all three operations endpoints
passed 18 cases each in the same full run (68 cases, 112 requests total). Checks validation covered authentication rejection,
JSON/gzip landing, fallback message IDs, quarantine, exact stored bytes and
metadata, and duplicate retries. This earlier run did not establish vendor
static-key compatibility; downstream analytics and real records were not tested.
See the [validation report](../anyconnector-api-endpoints/E2E_VALIDATION.md).

No secret or API was created or changed during the Lambda deployments or E2E
tests. The operator is denied API Gateway inspection; the endpoint diagnosis
uses live HTTP responses and Lambda logs. See [ADMIN_SETUP.md](ADMIN_SETUP.md).

## AWS resources and storage

- Account: `377790490017`.
- Lambda: `anyconnector-checks-webhook`, **us-east-1**, Python 3.14, arm64,
  256 MB, 10 seconds, ZIP containing the standalone handler.
- Existing role: `anyconnector-checks-webhook-role`; inline policy
  `AnyConnectorChecksRuntime`.
- Shared secret reference: `anyconnector/webhook/secret`, **us-east-1**.
- Log group: `/aws/lambda/anyconnector-checks-webhook`; set 30-day retention
  after the group exists. Runtime log permissions do not set retention.
- Existing bucket: `gcp-lake-dev`, **us-west-1**.
- Shared HTTP API: `anyconnector-multi-brand-api` (`asj9xj079d`), `$default`, with
  `POST /anyconnector/{brand}/tld`, Lambda proxy payload format 2.0.
  An explicit configured brand route also works. Keep the operations integration separate.

```text
raw/landing/<brand>/YYYY-MM-DD/<safe-message-id-or-content-hash>.json[.gz]
raw/landing/quarantine/anyconnector/checks/<reason>/brand=<brand>/YYYY-MM-DD/<safe-message-id-or-content-hash>.json[.gz]
```

Only Mooyah is enabled at bootstrap. Its accepted path remains
`raw/landing/mooyah/`, with no additional `/checks/` directory. The date is the
UTC receipt date for partner-key requests, or the authenticated `X-AC-Timestamp`
date for HMAC requests; it is not the check's business date.
Original wire bytes, including gzip compression, are preserved. Optional empty
S3 folder markers are not required. No existing objects are moved or deleted.
Readers must target enabled brands' date folders and exclude quarantine.

## Shared credentials and environment

```text
S3_BUCKET=gcp-lake-dev
S3_REGION=us-west-1
ANYCONNECTOR_BRANDS={"mooyah":{"client_names":["MOOYAH","MOOYAH_BURGER"],"packet_types":["POSTRANS"]}}
ANYCONNECTOR_SECRET_ID=anyconnector/webhook/secret
ANYCONNECTOR_SECRET_REGION=us-east-1
```

Store a JSON **SecretString** at that name with the following fields. These are
schema placeholders, not credentials to deploy:

```json
{
  "keyId": "<agreed-key-id>",
  "sharedSecret": "<agreed-random-shared-secret>"
}
```

Both fields must be nonblank strings. Agree a cryptographically random shared
secret with AnyConnector and share it securely. Use the same UTF-8 string on
both sides without implicit base64 or hex decoding. Do not put actual values in
Git, documentation, logs, or command output. Creating the Lambda does not create
or modify this secret. The Lambda role can read it but cannot create or update it.

The one credential pair serves every explicitly enabled brand route. It is not
per-brand authentication isolation: a holder of the shared secret can authenticate against
any enabled brand route. Brand allowlisting, scoped S3 permissions, and known
client-name mismatch quarantine remain in place. A different credential model
would require a separately coordinated sender/runtime change.

Valid credentials are cached for at most 300 seconds per warm Lambda
execution environment. After expiry, a failed refresh fails closed; stale
credentials are not used. Missing/invalid secret data or retrieval failures
never write to S3. There is no fallback to the old per-brand environment
credentials. Coordinate rotations with AnyConnector and allow for the cache
window; no automatic secret rotation is configured by this package.

For a future brand, add its `ANYCONNECTOR_BRANDS` entry and its own landing-prefix
write permission. With the wildcard API route no new Lambda or route is needed;
explicit routes require additional integration/invoke permissions. Brand config
alone does not extend IAM permissions. Configuration updates must preserve all
existing variables; `deploy_code.py` updates code only.

## Request flow and authentication

1. Resolve the canonical brand from the API route and explicit brand allowlist.
   Unknown brands are rejected; callers cannot invent new S3 prefixes.
2. Load the configured shared credentials and verify either the partner key or HMAC.
3. Inspect the authenticated JSON/gzip payload while preserving original bytes.
   Accept `POSTRANS` envelopes and the documented top-level `{"checks": [...]}`
   shape. The latter requires an array of objects (an empty array is valid) and
   no explicit `packetType`; it cannot bypass an unsupported explicit type.
   It is enabled only where `POSTRANS` is allowed. No body fields are rewritten.
4. Missing or unfamiliar `schemaInfo.clientName` is a warning and trusts the
   authenticated route. A name identifying another known brand is quarantined
   as `brand_mismatch`. Unknown types and malformed authenticated payloads are
   also quarantined.
5. Write with `If-None-Match: *` and acknowledge only after S3 succeeds, including
   quarantine. Existing keys return duplicate success without reading S3.

The vendor-documented method is `X-Partner-Key: <sharedSecret>`. Compare the
exact secret text; no timestamp or key ID header is needed. Keep `keyId` in
Secrets Manager for the existing HMAC method. Both fields remain required.

Alternatively, existing senders may continue using these HMAC headers:

| Header | Contract |
| --- | --- |
| `X-AC-Key` | Configured shared key ID |
| `X-AC-Timestamp` | Unix seconds within ±3600 seconds |
| `X-AC-Signature` | `sha256=` plus HMAC-SHA256 hex digest |
| `X-AC-ID` | Optional stable sender message ID |

Sign `UTF8(timestamp) + LF + exact_body_bytes`. Decode API Gateway base64
transport before authentication; decompress gzip only after authentication.
Header names are case-insensitive. A request containing `X-Partner-Key` together
with any `X-AC-Key`, `X-AC-Timestamp`, or `X-AC-Signature` header receives 400
`ambiguous auth headers`. Missing/invalid credentials fail closed. `X-AC-ID`
is optional with either method. Static partner keys rely on HTTPS and do not
provide HMAC timestamp freshness; duplicate protection remains date-scoped.
S3 metadata records `auth-method`; `auth-timestamp` is present only for HMAC.

Safe message IDs match `[A-Za-z0-9][A-Za-z0-9_-]{0,127}`; otherwise the key uses
SHA-256 of original wire bytes. Deduplication applies to destination, the authentication method’s
UTC date described above, message ID/hash, and compression suffix. Different IDs/dates can create
multiple objects; reusing an ID for different bodies on one date suppresses the
later object. Downstream order deduplication remains separate.

## Deployment, validation, and remaining setup

1. Confirm the dedicated role matches `iam/runtime-policy.json`; the verified
   live role already has the shared-secret and checks-quarantine permissions.
2. Run the offline checks:
   ```bash
   python3 -m unittest discover -s tests -v
   python3 -m py_compile src/lambda_function.py create_function.py deploy_code.py
   ```
3. Create the Lambda:
   ```bash
   python3 create_function.py --profile dev
   ```
   The script checks account and bucket region, packages only the handler,
   uses the dedicated role, and refuses to replace an existing function. It does
   not edit IAM, create a secret, connect an API, invoke the function, or add a
   schedule. Missing secret configuration keeps ingestion closed.
4. An authorized secret administrator creates or verifies the agreed secret.
5. Create/verify the shared or explicit HTTP API route in us-east-1, payload
   format 2.0, and its scoped Lambda invoke permission. Keep existing Dunn/Rusty
   checks routes unchanged.
6. Run authorized partner-key and HMAC endpoint tests for JSON, gzip, duplicate retries,
   invalid authentication, known wrong-brand names, malformed packets, and
   quarantine. Verify exact stored bytes and no credential/body leakage in logs.
   Clearly mark synthetic objects and exclude them from downstream ingestion.
7. Set log retention, then give AnyConnector the endpoint and signing contract.

IAM is limited to `secretsmanager:GetSecretValue` on the shared secret's exact
name (with its six-character ARN suffix), `s3:PutObject` on the enabled landing
and checks quarantine prefixes, and this Lambda's own logs. The policy assumes
SSE-S3 and the AWS-managed Secrets Manager key. Customer-managed KMS keys need
separately scoped decrypt permissions. No Athena, Glue, S3 read/list/delete,
ECR, SQS, scheduler, or periodic backfill is introduced.

## Updates, rollback, and operations

Read the deployed code hash without printing secret values, then update code:

```bash
python3 deploy_code.py --profile dev --expected-code-sha256 '<current CodeSha256>'
```

The updater verifies role, state, runtime, architecture, bucket, shared-secret
reference, and expected hash. It uses the Lambda revision ID to guard concurrent
updates. Environment variables are preserved.

Rollback must retain compatible Secrets Manager configuration and the allowed
quarantine prefix. The pre-creation environment-credential handler is not a safe
code-only rollback: it expects different configuration and writes to a prefix
outside the current policy. The previous HMAC-only revision rejects partner-key senders, so coordinate
rollback with the sender. Restore a reviewed compatible version; do not delete
raw objects. Coordinate the sender or disable its route to pause intake.

AnyConnector should retry transient non-success responses with backoff and fresh
valid timestamps for HMAC only. Successful quarantine writes are acknowledged to avoid endless
retries; monitor and explicitly replay quarantined data after correction. There
is no transaction spanning S3 and the HTTP response, so lost responses must be
safe to retry. Payloads must fit upstream API Gateway/Lambda limits and the
handler's 25 MiB decompression cap.

A shared Lambda couples deployments and capacity across brands. Monitor errors,
throttles, latency, and quarantine. Costs comprise request-based Lambda/API
Gateway, S3 writes/storage, CloudWatch logs, cached Secrets Manager reads, and
possible cross-region transfer. No analytics scans or always-on compute are added.
Existing broad S3 readers retain their own access; this role only limits writes.
