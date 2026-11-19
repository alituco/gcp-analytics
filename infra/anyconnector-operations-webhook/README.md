# AnyConnector operations webhook

**November 19, 2026 production release.** Routes five native payload shapes for
Dunn Brothers, Rusty Taco and Mooyah. All 52 package tests passed. The deployed
ZIP SHA-256 is `YelWuXEA8dXgaW1OMPFyyWF7SVb8HC1wRgJXr5R+l0o=`.
See [Native operations payloads](#native-operations-payloads) for the mapping.

**September 30 vendor compatibility release:** accepts `X-Partner-Key`
using the existing shared secret, retains HMAC, and routes `packetType: CREDIT`
to `credit_memos`. All **46 offline tests** and compilation passed. The full
live suite passed **98 cases / 160 requests**, including **25 cases / 41 requests
per operations endpoint**. September 30 ZIP SHA-256:
`dqWSCrxoS7iDBYkypEY7B1cDiHsT059y0k2+ibBb6Uo=`. Existing URLs, roles, secret,
environment, storage paths, and schedules were preserved. See the
[latest validation](../anyconnector-api-endpoints/E2E_VALIDATION.md).

**Earlier HMAC baseline (2026-09-30): all three operations HTTP endpoints passed full synthetic
ingestion E2E validation: 54 cases, 90 requests, and 36 S3 objects read back.**
Coverage includes six landing categories per brand, gzip, raw-byte preservation,
metadata, duplicate retries without new object versions, authentication rejection
without landing writes, and quarantine. No real sender records or downstream
analytics were tested. See the [validation report](../anyconnector-api-endpoints/E2E_VALIDATION.md)
and [sender handoff](../anyconnector-api-endpoints/ANYCONNECTOR_HANDOFF.md).
The final full run also tested all three operations endpoints alongside Mooyah
checks: 68 cases and 112 requests passed with zero failures. All four endpoints
were verified using synthetic HMAC requests; they did not establish compatibility
with the vendor's static-key authentication or `CREDIT` packet type.

**Deployment (2026-09-29): Mooyah operations support deployed and verified Active.**
This code update adds `POST /anyconnector/mooyah/operations` alongside the existing
Dunn/Rusty routes. It reuses the same shared secret, folder routing, quarantine
prefix, and execution-role permissions. It needs no environment change. The
Mooyah API route and its permission to invoke this Lambda were verified through
live delivery; setup is recorded in the [unified endpoint guide](../anyconnector-api-endpoints/README.md).

All **38 tests** and Python compilation passed. The live update is Successful,
with ZIP SHA-256 (base64) `hRBr+X3f3qUfrg7qN9UtrVNv9HmMXXNYaDNle/A+AzY=`.
The deployed hash, unchanged environment/runtime settings, and existing IAM policy
were verified. That deployment changed code only; the September 30 tests then
verified signed live intake without changing any AWS configuration.

The previous shared-secret/quarantine migration was deployed and verified. That
Lambda revision was Active with a Successful update in `us-east-1`. Its code,
role, runtime, storage settings, and shared-secret reference were verified. The
old empty credential variables were removed; other environment settings were
preserved. Both this function and the new checks receiver now reference
`anyconnector/webhook/secret` in `us-east-1`. Existing IAM permissions already
covered the secret and new quarantine prefix, so no IAM change was made.

For that previous migration, all 36 offline tests and Python compilation passed.
Its ZIP SHA-256 (base64) is `tUYgeUgiodzXO9HuieoqdLXDYkLcK3oNeOm838taTwU=`. No secret, API route,
schedule, or stored object was created or modified; no live invocation was run.
The existing CloudWatch log group retains its configured 30-day retention.

The shared secret was verified functionally by valid/invalid signed delivery.
API Gateway inspection is still denied, so deployed throttle settings remain
unverified. The 2026-09-28 direct Lambda-to-S3 smoke results below apply to
the earlier environment-credential implementation and old quarantine path;
they do not validate this migration. See [ENDPOINT_SETUP.md](ENDPOINT_SETUP.md)
for endpoint work and [ADMIN_SETUP.md](ADMIN_SETUP.md) for prerequisites.

Receives AnyConnector's operational packets — inventory, invoices, credit memos,
transfers, payroll, and schedules — for Dunn Brothers, Rusty Taco, and Mooyah, and stores
each body unchanged in S3. It only lands data; nothing downstream reads it yet.

The POS `/tld` webhooks and their pipeline are unaffected. The raw POS Athena
tables (`gcp_raw.dunn_brothers_landing_raw`, `gcp_raw.rusty_taco_landing_raw`)
use date partition projection over `raw/landing/<brand>/<yyyy-MM-dd>/`, so they
never read `operational/`, and the bucket has no S3 event triggers.

## AWS resources

| Resource       | Name                                          | Region    |
| -------------- | --------------------------------------------- | --------- |
| Lambda         | `anyconnector-operations-webhook` (Python 3.14, arm64, 256 MB, 10 s) | us-east-1 |
| Execution role | `anyconnector-operations-webhook-role` + inline `AnyConnectorOperationsRuntime` | global |
| Log group      | `/aws/lambda/anyconnector-operations-webhook` (30-day retention) | us-east-1 |
| Dunn route     | `POST /anyconnector/dunn_brothers/operations` on HTTP API `ibfimmdkz3`, stage `prod` | us-east-1 |
| Rusty route    | `POST /anyconnector/rusty_taco/operations` on HTTP API `08hr3yvkm0`, stage `prod` | us-east-1 |
| Mooyah route   | `POST /anyconnector/mooyah/operations` on `anyconnector-multi-brand-api` (`asj9xj079d`), stage `$default` | us-east-1 |
| Bucket         | `gcp-lake-dev` (existing, SSE-S3, versioned)  | us-west-1 |
| Shared secret  | `anyconnector/webhook/secret` (verified through signed delivery) | us-east-1 |

## Request flow

```text
AnyConnector ── POST /anyconnector/<brand>/operations, X-Partner-Key or HMAC ──▶
API Gateway HTTP API (us-east-1) ──▶ anyconnector-operations-webhook ──▶ s3://gcp-lake-dev
```

1. The brand comes from the route (`routeKey`), never from the body.
2. Read the key ID and shared secret from Secrets Manager and authenticate
   with either the static partner key or the HMAC protocol below. One credential pair serves all enabled operations
   routes and the new multibrand `anyconnector-checks-webhook`. The existing
   standalone Dunn/Rusty `/tld` receiver credentials remain unchanged.
3. The body is base64-decoded if needed, gunzipped if it starts with the gzip
   magic bytes (at most 25 MiB decompressed), and parsed as the AnyConnector
   envelope: `packetType`, `schemaInfo.clientName`, `packetData`, `siteIdenNo`
   (including the documented `packetData.packetDataArray` structure). The receiver
   routes this envelope and preserves its content; it does not validate individual
   inventory, payroll, or other business records.
4. The packet is routed to a folder or a quarantine reason, then written with
   `If-None-Match: *` exactly as received.

## Authentication contract

The documented vendor method is `X-Partner-Key: <sharedSecret>` over HTTPS.
The value must exactly match the existing Secrets Manager `sharedSecret` as
UTF-8 text; comparison is constant-time and does not trim or normalize it.
No timestamp or key ID header is needed for this method. Empty, incorrect, or
non-string partner keys return 401 `bad partner key` before parsing or storage.

Alternatively, existing clients can keep using HMAC:

| Header | Value |
| --- | --- |
| `X-AC-Key` | Agreed key ID matching the secret’s `keyId` field |
| `X-AC-Timestamp` | Unix seconds, within ±3600 seconds of Lambda's clock |
| `X-AC-Signature` | `sha256=` followed by the lowercase HMAC-SHA256 hex digest |
| `X-AC-ID` | Sender message ID; optional for authentication, as in checks |

Sign `UTF8(timestamp) + LF + exact_body_bytes`, using the UTF-8 shared secret.
Decode API Gateway's base64 transport encoding before verification, but do not
decompress gzip or reserialize JSON before computing the HMAC. Header names are
case-insensitive. HMAC requests send a digest, while static-key requests send
`sharedSecret` itself in `X-Partner-Key` over HTTPS. Do not send both methods:
if `X-Partner-Key` is present alongside any `X-AC-Key`, `X-AC-Timestamp`, or
`X-AC-Signature` header (even empty), the request returns 400 `ambiguous auth headers`.
`X-AC-ID` is optional and may accompany either method. Missing `X-Partner-Key`
retains the existing HMAC authentication path; failed HMAC never falls back to
static-key authentication.

The HMAC protocol mirrors checks. Existing packet routing, receipt dates,
and content-hash/conditional-PUT deduplication remain unchanged. Quarantine
writes use the operations-specific prefix below.
`X-AC-ID` is not used as the S3 key. No `HeadObject` or additional S3 read access
is introduced. The route and message ID are not covered by the checks signature;
a shared credential does not isolate brands. Present, mismatched client names
are quarantined, but an absent client name still trusts the route.

## Routing

| Exact route | Accepted `schemaInfo.clientName` |
| --- | --- |
| `POST /anyconnector/dunn_brothers/operations` | `DBC` |
| `POST /anyconnector/rusty_taco/operations` | `RUSTYTACO` |
| `POST /anyconnector/mooyah/operations` | `MOOYAH` or `MOOYAH_BURGER` |

Client names are compared case-insensitively after trimming surrounding
whitespace; spelling and underscores otherwise must match. The Mooyah aliases
match the new checks receiver's configuration, but still require confirmation
with a real sender sample. Dunn/Rusty routing is unchanged.

`packetType` is matched case-insensitively with `_`, `-` and spaces ignored:

| `packetType`                   | Folder         |
| ------------------------------ | -------------- |
| `INVENTORY`, `INVENTORIES`     | `inventory`    |
| `INVOICE`, `INVOICES`          | `invoices`     |
| `CREDIT`, `CREDIT_MEMO`, `CREDITMEMOS`… | `credit_memos` |
| `TRANSFER`, `TRANSFERS`        | `transfers`    |
| `PAYROLL`                      | `payroll`      |
| `SCHEDULE`, `SCHEDULES`        | `schedules`    |

The vendor operations specification documents `CREDIT` for credit memos. Any
other unrecognized value is kept in `unknown_packet_type` quarantine; to route it, add it to
`FOLDERS` in `src/lambda_function.py` and deploy.

### Native operations payloads

Some live AnyConnector deliveries omit the documented `packetType` envelope.
When the field is absent, the operations Lambda recognizes the following
record structures. The URL identifies the brand. A conflicting client name
still goes to brand-mismatch quarantine. An explicitly unknown type or an
unrecognized or ambiguous native record goes to unknown-packet-type quarantine.

| Native payload | Folder under `raw/landing/<brand>/operational/` |
| --- | --- |
| `cbEmpData` with dated employee shifts, including an empty employee list | `schedules/` |
| `invObjData.packetDataArray` with inventory-count records | `inventory/` |
| Invoice header with invoice number, supplier, receipt date and invoice total | `invoices/` |
| Payroll period with employee and job-code lists | `payroll/` |
| Store and business date with `wstVitDetails` waste lines | `waste/` |

The code-only release uses the existing Lambda, API endpoints, S3 prefixes and
execution role. Writes still use the original bytes and the receipt hash, with
one conditional S3 PUT per delivery. There is no new recurring job. To roll
back this routing change, deploy the September 30 handler from commit
`34a741c` with the code deployment script and the currently deployed hash.

## Storage layout

```text
raw/landing/<brand>/operational/<folder>/received_date=YYYY-MM-DD/<sha256>.json[.gz]
raw/landing/quarantine/anyconnector/operational/<reason>/received_date=YYYY-MM-DD/<sha256>.json[.gz]
```

- `received_date` is the UTC date API Gateway received the request.
- `<sha256>` is the hash of the decompressed content (of the raw bytes when
  unreadable). It is the receipt ID and the idempotency key.
- `.gz` objects are stored exactly as sent, with `Content-Encoding: gzip`.
- Object metadata: `brand`, `packet-type`, `client-name`, `received-at`,
  `api-request-id`, plus `reason` and `detail` in quarantine.

| Quarantine reason     | When                                                                 |
| --------------------- | -------------------------------------------------------------------- |
| `brand_mismatch`      | `schemaInfo.clientName` is present and does not match an accepted alias for the route above |
| `unknown_packet_type` | A JSON object whose `packetType` is missing or not in the routing table |
| `invalid_payload`     | `detail` is `not_json`, `not_object`, `bad_gzip`, or `too_large`     |

A packet without `clientName` is trusted to the route's brand, including Mooyah.
Mooyah packets use `raw/landing/mooyah/operational/<folder>/...`, already covered
by the runtime role. A configured API route and route-scoped Lambda invoke
permission are also required; IAM landing access alone does not enable delivery.

Existing objects under `raw/quarantine/anyconnector/` remain there. The earlier
quarantine change affected future writes only; no S3 migration, deletion, or
replay is performed by the Mooyah update.

## Responses and retries

| Case                                  | Response                                   | Stored            |
| ------------------------------------- | ------------------------------------------ | ----------------- |
| Routed                                | 200 `{"status": "stored"}`                 | landing folder    |
| Quarantined                           | 200 `{"status": "quarantined", "reason"}`  | quarantine        |
| Same content again, same UTC day      | 200 `{"status": "duplicate"}`              | already stored    |
| Missing HMAC headers / invalid timestamp / mixed auth methods | 400                                      | nothing           |
| Wrong/empty partner key, wrong key ID/signature, or stale timestamp | 401                                      | nothing           |
| Empty or unreadable body              | 400                                        | nothing           |
| Any route other than the three above    | 404                                        | nothing           |
| Missing configuration or invalid secret fields | 500 `not_configured`                | nothing           |
| Secret retrieval fails                       | 500 `secret_unavailable`                    | nothing           |
| S3 or other failure                   | 500 `internal_error`; AnyConnector retries | nothing           |

A 200 is returned only after S3 confirms the write. A retry after UTC midnight
lands under the new date as a second object with the same hash.

## Configuration

| Variable | Value | Purpose |
| --- | --- | --- |
| `S3_BUCKET` | `gcp-lake-dev` | Existing landing bucket |
| `S3_REGION` | `us-west-1` | Bucket region |
| `ANYCONNECTOR_SECRET_ID` | `anyconnector/webhook/secret` | Shared Secrets Manager secret name |
| `ANYCONNECTOR_SECRET_REGION` | `us-east-1` | Secret region |

The secret's `SecretString` must be a JSON object containing two nonblank string
fields: `keyId` and `sharedSecret`. Store the agreed credentials there;
they are not AWS access keys. Environment variables contain only the secret
reference, never its value. The handler has no fallback to
`ANYCONNECTOR_OPERATIONS_KEY_ID` or `ANYCONNECTOR_OPERATIONS_SHARED_SECRET`.

Valid credentials are cached for 300 seconds per Lambda execution environment.
Missing or invalid configuration and retrieval failures refuse the request
without an S3 write. Once the cache expires, a failed refresh cannot reuse stale
credentials. Coordinate rotation with every sender using the shared pair, since
warm execution environments may retain the previous pair for up to five minutes.

`aws lambda update-function-configuration --environment` replaces **all**
variables. Preserve unrelated variables when adding the two secret references
and removing the old empty credential placeholders. `deploy_code.py` changes
code only and validates the expected secret references before deployment.

## IAM

- Runtime (`iam/runtime-policy.json`): `secretsmanager:GetSecretValue` for
  `arn:aws:secretsmanager:us-east-1:377790490017:secret:anyconnector/webhook/secret-??????`;
  `s3:PutObject` on Dunn, Rusty, and Mooyah `operational/*` and
  `raw/landing/quarantine/anyconnector/operational/*`; creation and writes for
  the function's own log group. The six `?` characters match AWS's ARN suffix,
  not part of the secret name.
- These grants already exist on the runtime role; using the shared secret does
  not require adding another runtime policy. No S3 read/list/delete or new
  Glue/Athena permissions are needed. Mooyah landing access is already present;
  enabling its route changes code and requires API integration setup.
- Use the Secrets Manager managed encryption key, `aws/secretsmanager`, for this
  setup. A customer-managed key would need a separate KMS/key-policy review.
- Operator (`iam/operator-policy.json`): lets Ali pass only this role, only to
  Lambda, and create/update only this function. A runtime read permission does
  not grant the operator `secretsmanager:CreateSecret`.
- API Gateway invoke permission: one per route, scoped to `POST` on that path.
  Mooyah needs a new permission on the operations Lambda for the API ID of
  `anyconnector-api`. Existing Dunn/Rusty API permissions do not cover it.
  This resource-based invoke permission is separate from the execution role.

## Deployment and bootstrap

### Existing function: vendor compatibility update

1. Run the offline tests and compilation below. Save the current deployment ZIP
   securely and record its code hash for rollback.
2. Deploy code only with the then-current hash:
   ```bash
   python3 deploy_code.py --profile dev --expected-code-sha256 <current CodeSha256>
   ```
3. Confirm `Active` / `Successful`, then verify static-key `CREDIT` packets for
   all three brands, including `packetData.packetDataArray`, gzip, exact S3 bytes,
   duplicates, quarantine, rejected keys, and mixed-auth rejection. Verify
   existing HMAC delivery still succeeds.
4. Update the sender handoff only after live verification. There are no new
   resources, API routes, IAM permissions, secrets, environment variables, or
   schedules for this change; existing standalone Dunn/Rusty checks stay unchanged.

To roll back this update, restore the saved prior deployment ZIP using the
then-current code hash and preserve configuration. Coordinate with the sender:
that version requires HMAC and quarantines `CREDIT`, so pause static-key delivery
or switch it back to HMAC before rollback. Existing `CREDIT_MEMO` aliases and
storage locations remain compatible.

### Existing function: add Mooyah operations

1. Run the documented offline tests and compilation, and record the current
   deployed code hash. The starting shared-secret revision has ZIP hash
   `tUYgeUgiodzXO9HuieoqdLXDYkLcK3oNeOm838taTwU=`.
2. Deploy the code, preserving all environment settings and the existing role:
   ```bash
   python3 deploy_code.py --profile dev --expected-code-sha256 <current CodeSha256>
   ```
   This deployment changes code only; it creates no resource,
   secret, table, schedule, or backfill and does not migrate stored objects.
3. Verify the Lambda is `Active`, the update is `Successful`, and its code hash
   matches the prepared package. Keep Dunn/Rusty route handling unchanged.
4. Follow the [unified endpoint guide](../anyconnector-api-endpoints/README.md)
   to add the Mooyah route on `anyconnector-api`, attached to a second
   integration for this operations Lambda. Add/verify a route-scoped invoke
   permission for that API ID on this Lambda; Dunn/Rusty permissions are
   insufficient. This API setup is separate from the code-only deployment.
5. Before enabling the sender, confirm the shared secret and verify a real
   Mooyah sample's client name and packet types. Validate signed landing and
   quarantine behavior plus existing Dunn/Rusty requests.

### Earlier migration reference: credentials and quarantine

1. Confirm the shared reference will be `anyconnector/webhook/secret` in
   `us-east-1`, as for the new multibrand checks Lambda. Code/configuration can
   be deployed before the secret exists; intake then remains closed. Before
   enabling delivery, verify the secret contains valid `keyId` and `sharedSecret`
   fields and agree those credentials with the operations sender. Do not create
   separate secrets per brand or function.
2. Confirm the existing role matches `iam/runtime-policy.json`. Record the
   deployed code revision and current environment securely for rollback.
3. Update the existing function's environment with the two secret references
   above. Remove the old empty operations credential placeholders and preserve
   `S3_BUCKET`, `S3_REGION`, and any other unrelated settings. Wait for the
   configuration update to complete. A function with populated legacy credentials
   requires a coordinated sender cutover before removing them.
4. Deploy from this folder using the current deployed hash:
   ```bash
   python3 deploy_code.py --profile dev --expected-code-sha256 <current CodeSha256>
   ```
   The script guards account, bucket region, role, environment, code hash, and
   revision. It changes code only; it does not create secrets or modify IAM.
5. Verify `Active`/`Successful`, the deployed code hash, and the secret reference
   settings, then validate signed delivery and the new quarantine prefix below.
   Configure or verify API routes using `ENDPOINT_SETUP.md` as needed.

That earlier migration changes the existing function's code and credential
references, plus future quarantine destinations. It creates no new API, schedule, table, or
backfill job and does not change the existing checks receivers.

### Fresh bootstrap

1. An administrator creates the execution role, scoped policies, and log group
   from `ADMIN_SETUP.md` if they are missing.
2. Create the function (the script refuses an existing function):
   ```bash
   python3 create_function.py --profile dev
   ```
3. Create or verify the shared secret and coordinate the sender credentials.
   The function refuses intake until the secret is valid and readable.
4. Add the three operations routes, their integrations, and invoke permissions
   using the unified endpoint guide, then validate end to end.

### Scheduling, retries, and backfill

This is request-driven ingestion with no scheduler. Receipt partitions use UTC.
AnyConnector controls retries after non-200 responses; there is no Lambda
asynchronous retry schedule for these synchronous API requests. Quarantine
returns 200 after durable storage, so its remediation requires deliberate replay.
No backfill is included. A separately authorized replay must use the normal
authenticated endpoint and account for date-based deduplication; a replay on another UTC
day can produce a second object with the same content hash. For the November
native-packet recovery, read the original bytes and brand metadata from
`unknown_packet_type`, validate the hash against the source key, and replay to
the matching authenticated operations endpoint. Verify the destination bytes
and brand/folder for each receipt. Keep the original quarantine object and its
original receipt date. Replayed objects partition under the replay date in UTC.
A backfill incurs one-time S3 reads, API requests, Lambda invocations and S3
writes; retries can deduplicate within the same receipt day.

### Rollback

For the Mooyah addition, retain the prior shared-secret package, whose ZIP hash
is `tUYgeUgiodzXO9HuieoqdLXDYkLcK3oNeOm838taTwU=`. Restoring that code preserves
Dunn/Rusty handling, shared-secret configuration, and the current quarantine
prefix, but returns `404 unknown_route` for Mooyah. Pause the Mooyah sender before
rollback and preserve all environment settings. Use the then-current deployed
hash when running `deploy_code.py` to avoid overwriting another deployment.

Do not roll back to the older environment-credential release. That version
reads credential environment variables and writes to
`raw/quarantine/anyconnector/*`, which the current scoped role no longer grants.
Do not restore that version blindly: a rollback must preserve the new quarantine
path or have the old path permission explicitly restored, and it must restore
valid legacy credentials and coordinate the sender. A code-only rollback across
these changes is not sufficient. Coordinate any IAM change separately.

For later compatible releases, check out the previous package version and run
`deploy_code.py` with the then-current deployed hash. Intake can be paused by an
administrator disabling the affected operations routes.

## Validation

The vendor compatibility update passes 46 offline tests, including exact UTF-8
static-key comparison, case-insensitive header names, rejection of mixed methods,
secret failures with no storage or credential logging, documented credit payloads
for all three brands, raw/gzip preservation, and retries across both auth methods.
The earlier results below are HMAC baseline evidence only; the latest full
run linked above additionally validates partner-key delivery and `CREDIT`.

### Historical Lambda-to-S3 smoke test — 2026-09-28

This test preceded the Secrets Manager and quarantine-prefix migration and does
not validate either change. Run `smoke-b36095e21a574c409cac2c953f883705`:
21 direct synchronous invocations
passed using temporary environment credentials. All six packet types for both
brands landed correctly (12 cases); a duplicate returned `duplicate`; gzip was
preserved; unknown type and wrong-brand packets went to their quarantine paths;
wrong signatures, wrong key IDs, missing auth headers, stale timestamps and
tampered bodies were rejected. Every successful new write was read back from
S3 and checked for exact bytes and brand/reason metadata. Invocation log tails
did not expose the temporary credentials.

The original environment was restored and both credential placeholders were
verified empty. No runtime IAM, deployed code, API routes, or checks webhooks
were modified. Fifteen synthetic objects remain for audit under
`received_date=2026-09-28/`, marked `testOnly: true`, `siteIdenNo: TEST_ONLY`,
and the run ID above; they contain no real payroll or business records.
Do not include these marked packets in future downstream transformations.
API Gateway inspection was denied to the operator; this test does not validate
route integration, API invocation permissions, or actual AnyConnector delivery.

Unit tests, from this folder:

```bash
python3 -m unittest discover -s tests -v
```

```bash
python3 -m py_compile src/lambda_function.py create_function.py deploy_code.py
```

For future deployments, verify secret loading without logging its values, all
three brands' landing destinations, and the operations quarantine prefix. Also verify:
missing auth headers return 400; wrong key IDs,
signatures, and out-of-window timestamps return 401 and store nothing. Test
plain and gzip signed requests, body tampering, and both ±1-hour boundaries.
Confirm `MOOYAH` and `MOOYAH_BURGER` are accepted on the Mooyah route and a
Dunn/Rusty client name there is quarantined as `brand_mismatch`; a Mooyah client
name on either legacy brand route is also quarantined. Each Mooyah packet type
must land under `raw/landing/mooyah/operational/<folder>/`.
One test packet per type lands in its folder; `POSTRANS` goes to
`unknown_packet_type`; a `DBC` packet on the Rusty route goes to
`brand_mismatch`; sending the same packet twice returns `duplicate`; `/tld`
still works. Test objects stay in the real folders (the bucket is versioned),
so mark test packets clearly.

## Risks and cost

- **Payroll access.** Roles with read access across `raw/`
  (`gcp-lambda-athena-plum-ingest`, both silver materializer roles,
  `rusty-taco-olo-etl-role`) and the brand POS webhook roles (`s3:GetObject` on
  `raw/landing/<brand>/*`; the Rusty role is shared with both Olo webhooks) can
  read these folders. Restricting that needs a bucket policy.
- **Shared credentials.** All enabled operations and new checks routes share one
  credential pair. Rotation affects both functions and their senders, with up to
  five minutes of cache overlap. A secret-service failure after cache expiry
  blocks intake until retrieval succeeds.
- **Secret access.** Function configuration exposes the reference only. Principals
  with `secretsmanager:GetSecretValue` can read the signing credentials; control
  that access separately. The existing standalone Dunn/Rusty checks credentials
  are unchanged.
- **Static-key authentication.** HTTPS carries the shared secret in the request
  header. Unlike HMAC, this method has no timestamp freshness check or per-request
  signature; content deduplication is scoped to the UTC receipt date. Keep headers
  out of logs and coordinate rotation if the key is disclosed.
- **Unconfirmed with AnyConnector:** actual `schemaInfo.clientName` values,
  maximum size (Lambda rejects requests over about 6 MB), and gzip use.
  Unknown types are quarantined, not lost. The selected static header name is
  `X-Partner-Key`; a different name must be agreed before delivery.
- **Logs** never include headers or bodies.
- **Cost:** per-request Lambda and API Gateway charges, S3 PUTs and storage,
  us-east-1 → us-west-1 transfer, and shared Secrets Manager storage/API charges.
  A successful secret value is cached for five minutes per execution environment
  to limit retrieval calls. No scheduled compute is added.
