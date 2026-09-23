# Shopify raw orders — AWS setup handoff

For a standalone document to send to an administrator, use
[ADMIN_SETUP.md](ADMIN_SETUP.md). It includes both roles' complete trust and
permissions policies, the existing secret ARN, and the requested confirmation checklist.

## Current status — September 23, 2026

### Scheduling setup — waiting on operator PassRole permission

The scheduler role and its scoped Lambda invoke permission were verified. The
operator attempted to create a **disabled** six-hour recurring schedule, but
AWS rejected `CreateSchedule` because user `Ali-Altaraif` lacks `iam:PassRole`
on `gcp-shopify-fetch-orders-scheduler-role`. No schedule was created, enabled,
or tested. No IAM permissions were changed to work around the denial.

Successfully configured before that denial:

- Lambda asynchronous execution: two function-error retries, maximum event age
  3,600 seconds. This applies separately from Scheduler delivery retries.
- Function-scoped CloudWatch alarms for `Errors`, `Throttles`, and
  `AsyncEventsDropped`: Sum >= 1 over five minutes, missing data not breaching.
- `InvocationDroppedCount` alarm for Scheduler's `default` group. AWS exposes
  this metric per group, so this alarm also includes other schedules in that
  group. Its name and description explicitly identify that scope.

These are console alarms with no email/SNS actions. No DLQ or failure
destination has been configured. Exhausted invocation retries are visible in
logs/metrics; the next successful ingestion resumes the persisted checkpoint.
An outage longer than a day needs successive catch-up invocations, as described
below. Alarms incur normal CloudWatch charges.

An administrator must attach the scoped permission in
[iam/operator-pass-scheduler-role.json](iam/operator-pass-scheduler-role.json)
to the **operator user or its group**, not the runtime/scheduler role. It permits
passing only this role and only to `scheduler.amazonaws.com`. The failed AWS
request named this specific missing permission. Other scheduler management
permissions will be evaluated again on retry; no broader IAM access is requested.

`configure_schedule.py` implements separate phases:

```bash
python3 infra/shopify-fetch-orders/configure_schedule.py prepare
python3 infra/shopify-fetch-orders/configure_schedule.py test
# Observe the one-time scheduled run in CloudWatch and locate its new S3 manifest.
python3 infra/shopify-fetch-orders/configure_schedule.py enable \
  --verified-completion-key 'raw/landing/shopify/dbac/_control/completed/<scheduled-test-run>.json'
```

`prepare` validates the account, function, destination, and scheduler trust/invoke
policy; configures retries/alarms; then creates the recurring schedule disabled.
It refuses to overwrite an existing recurring schedule. Rerun after the PassRole
grant to complete the interrupted setup. `test` creates a one-time invocation
roughly two minutes ahead with automatic schedule deletion after completion.
Keep the recurring schedule disabled until the one-time run has been correlated
with a new successful ingestion in CloudWatch/S3. `enable` reruns the S3 verifier
against the supplied manifest and refuses unexpected schedule configuration.
The operator remains responsible for establishing that the supplied manifest
came from the scheduled test, not an earlier manual run.

Planned recurring name: `gcp-shopify-fetch-orders-six-hourly`, group `default`,
region `us-west-1`, expression `cron(0 0,6,12,18 * * ? *)`, timezone UTC, flexible
window OFF. Target input is `{"mode":"ingest_orders"}`. Delivery has three
retries and a one-hour event-age limit. The existing `manual_ingestion` environment
value is the handler's ingestion gate; it accepts this explicit target payload
regardless of whether the caller is an operator or Scheduler. No code change is
required to use the role-backed schedule.

Rollback: use `configure_schedule.py disable` to stop the recurring schedule.
Check for any pending one-time test schedule before considering all triggers
stopped. Keep the Lambda role, checkpoint, and data. This script never creates
IAM grants or edits other schedules. CloudWatch logs remain at 30-day retention.

AWS references: [asynchronous Lambda retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async-error-handling.html)
and [Scheduler metrics](https://docs.aws.amazon.com/scheduler/latest/UserGuide/monitoring-cloudwatch.html).

### Manual S3 ingestion

The fetcher now supports `{"mode":"ingest_orders"}` when
`DEPLOYMENT_STAGE=manual_ingestion`. Automatic scheduling is not configured or
enabled. A plain scheduled event is rejected. This section supersedes the
earlier bootstrap and API-only test descriptions below.

Live validation succeeded on September 23, 2026:

| Check | Result |
| --- | --- |
| Initial window (UTC) | Sep 22 23:33:37 through Sep 23 23:31:45, upper bound excluded |
| Initial batch | `76a4f265937541509460772ff8ccc6d7` |
| Initial data | 77 updated orders, 109 line items, 8 gzip JSON files, 24,171 compressed bytes |
| Initial execution | 7.56 seconds, 106 MB used, 8 GraphQL requests, 172 query-cost points |
| S3 verification | Every object hash/size/encoding/encryption checked; counts and checkpoint matched |
| Resume batch | `31837036fa524fdb920a38e292b4a704` |
| Resume behavior | Started at previous checkpoint minus 10 minutes; 2 order snapshots / 2 line items / 1 raw file; conditional checkpoint update succeeded |

The resume batch overlaps the initial capture intentionally; its two orders must
not be added to the initial count as new sales. Counts refer to updated orders,
not orders placed within those dates. Local tests exercise nested line-item
pagination; no live order in these two batches needed an extra line-item page.
The source/durability tests total 26 passing checks. The scheduler remains off.

Source responsibilities:

- `src/handler.py`: explicit invocation modes and sanitized diagnostics.
- `src/shopify_api.py`: existing Secrets Manager credentials and HTTP transport.
- `src/ingestion.py`: GraphQL pagination, raw uploads, completion, checkpoint.
- `deploy_ingestion.py`: account/region/revision-checked deployment and optional
  single synchronous ingestion.
- `verify_ingestion.py`: read-only verification of the actual S3 files.

The first deployment anchors `SHOPIFY_INITIAL_START_UTC` to the previous 24
hours. This timestamp is retained across retries and deployments. Subsequent
runs start at the last completed checkpoint minus ten minutes, never before
the initial anchor, and stop two minutes behind the current time. Each run
advances at most 24 hours; a backlog needs successive invocations. This is
incremental capture from the configured start, not a historical backfill.

Orders are selected by `updated_at` with a fixed inclusive lower/exclusive upper
bound and sorted by `UPDATED_AT`. Every order page and remaining line-item page
is fetched. Each original GraphQL response, query, variables, shop, API version,
run ID, capture time, and window is stored in a gzip JSON envelope under:

```text
raw/landing/shopify/dbac/received_date=YYYY-MM-DD/<run-id>-page-NNNN.json.gz
raw/landing/shopify/dbac/_control/completed/<run-id>.json
raw/landing/shopify/dbac/_control/fetch-state.json
```

Contract v1 selects order identifiers, creation/update/processing/cancellation
timestamps, test/status fields, currencies, original/current totals, subtotal,
discount/tax/shipping/refunded totals, and line identifiers, SKU/title, quantities,
prices, and product/variant references. It excludes customer contact/address
fields. These are raw responses for the selected fields, not every possible
Shopify field. Individual refund transactions and payouts are not ingested.
GraphQL `totalRefundedSet` is an aggregate on the order only. The stored contract
version must change if downstream meaning or selected coverage changes.

The completion record lists each raw object's key, compressed size, SHA-256,
and type, plus order/line/page counts. It is written only after all pages succeed;
only then is the checkpoint advanced. A failed run's files remain for diagnosis
and are ignored by consumers unless a completion record exists. Unique keys and
`If-None-Match` prevent overwriting raw/completion files. Checkpoint updates use
the previously read ETag (`If-Match`), or `If-None-Match` for the first run.
Competing runs can produce duplicate valid batches, but cannot blindly overwrite
progress. Downstream processing must deduplicate by shop, order ID and update
timestamp, attaching extra line pages from the same batch. A checkpoint conflict
fails the invocation; it does not invalidate an already complete manifest.

Missing checkpoints are checked using a permitted control-prefix listing.
AccessDenied is never treated as missing state. A corrupt or mismatched
checkpoint fails closed. An order changing during nested pagination fails the
batch for retry. Shopify is a live API, not a transactionally frozen snapshot;
the overlap captures late updates, but unusually late indexing or permissions
that hide old orders require operational review/replay. Order history visibility
remains subject to the installed app's Shopify scopes.

HTTP throttling/server/network errors and retryable GraphQL errors get up to
three bounded retries. Access failures, other GraphQL errors, partial data,
invalid cursors, search warnings, API-version drift, and duplicate nodes fail.
The job stops before the Lambda deadline or after 300 GraphQL attempts, leaving
progress unchanged. Exhausting those limits repeatedly means the window/page
strategy needs adjustment; it must not skip forward.

Deployment increases this function to 256 MB and a 300-second timeout, sets
only ingestion-related environment values while preserving others, and keeps
the dedicated execution role. No IAM, secret, schedule, bucket policy, Athena,
or database change is needed. Cost is bounded Lambda runtime, Secrets Manager,
S3 requests/storage, and CloudWatch logs. The log group has 30-day retention;
raw data has no new lifecycle/deletion policy.

Validate and deploy only with authorization:

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
python3 -m py_compile infra/shopify-fetch-orders/src/*.py infra/shopify-fetch-orders/deploy_ingestion.py infra/shopify-fetch-orders/verify_ingestion.py
python3 infra/shopify-fetch-orders/deploy_ingestion.py \
  --expected-code-sha256 '<inspected current hash>' --invoke
python3 infra/shopify-fetch-orders/verify_ingestion.py \
  --completion-key 'raw/landing/shopify/dbac/_control/completed/<run-id>.json'
```

The verifier downloads only that manifest, its raw objects, and the checkpoint;
it verifies hashes, compression/encryption metadata, parent references, counts,
and the checkpoint link without printing raw payloads. Verification uses the
operator's authorized read access; the Lambda's role still only needs raw writes
and control-prefix reads/writes. The temporary local downloads are removed when
verification exits.

For rollback, first stop manual invocations and set `DEPLOYMENT_STAGE=bootstrap`
while preserving other environment values. Redeploy the prior source if needed.
Retain raw files, manifests, and checkpoint. Do not remove or move a checkpoint
to force a retry; successful batches may already be consumed. Scheduler retries,
monitoring, failure destinations, and activation are a separate next step.

References: [Shopify orders](https://shopify.dev/docs/api/admin-graphql/latest/queries/orders),
[line items](https://shopify.dev/docs/api/admin-graphql/latest/objects/LineItem),
[S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html).

### Manual API test follow-up

The dedicated runtime role now exists and has been attached to the Lambda. Its
inline policy matches the scoped template. The log group has been created for
the manual test with 30-day retention. The bootstrap inventory and handoff below describe the original
setup; this section records the follow-up work.

The deployed manual test succeeded on September 23, 2026 (request
`f68faf94-237c-4654-b259-5a2f4da1759f`): five orders returned, all paid and
fulfilled, totaling USD 245.30. Both requested and served API versions were
`2026-07`. Query cost was 6 points; Shopify reported 3,994 of 4,000 available
points and a restore rate of 200 points/second. Lambda execution took 6.43
seconds and used 95 MB of its configured 128 MB. CloudWatch received the safe
success/count summary. The first two attempts stopped before Shopify while
diagnosing the existing secret format; the final attempt succeeded after the
reader was adapted. Sixteen local tests passed. S3 access was not exercised.

`src/handler.py` now supports only an explicitly requested `manual_api_test` when
`DEPLOYMENT_STAGE=manual_test`. It reads the existing secret from us-east-1,
exchanges the app credentials for a Shopify token, and requests the five most
recently updated orders. The response includes order IDs/numbers, timestamps,
financial/fulfillment statuses, original and current totals, API version, and
query cost. It excludes customer fields and never logs credentials, tokens,
or order payloads. GraphQL errors, including partial responses, fail the test.

The reader supports both the documented `SHOPIFY_CLIENT_ID` /
`SHOPIFY_CLIENT_SECRET` JSON fields and the existing administrator-created
single-field format where a 32-character hexadecimal client ID is the key and
the client secret is its value. No secret edits or rotation are required.

The test performs no S3 writes, checkpoint changes, backfill, or scheduler work.
`hasMoreOrders` explicitly indicates that this is a sample, not a complete batch.
The existing DBAC landing paths and IAM grants remain in place. A multi-brand
prefix redesign has not been deployed. Scheduled events still fail closed.

Validate locally before deployment:

```bash
python3 -m unittest discover -s infra/shopify-fetch-orders/tests -v
python3 -m py_compile infra/shopify-fetch-orders/src/handler.py infra/shopify-fetch-orders/test_manual_api.py
```

With explicit authorization to deploy/invoke the test, inspect the function's
`CodeSha256` and run:

```bash
python3 infra/shopify-fetch-orders/test_manual_api.py \
  --expected-code-sha256 '<inspected Lambda CodeSha256>'
```

The script checks the AWS account, exact runtime role, shop, current code hash,
and update status; preserves existing environment settings; adds the secret ARN
and explicit secret region; deploys the tested handler; and synchronously invokes
one sample request. Revision IDs protect configuration/code updates against
concurrent modification. AWS failures stop the script. A returned `ok: false`
also fails the script, even though Lambda itself completed the invocation.

Expected incremental costs are one secret read, one short Lambda invocation,
and its logs. There are no Athena queries or recurring jobs. This validates
Secrets Manager and Shopify API access only; S3 writes and full ingestion still
need separate tests. Shopify authentication follows the
[client credentials grant](https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant).

To disable the manual test, set `DEPLOYMENT_STAGE=bootstrap`, preserving the
other environment settings. For code rollback, redeploy the prior bootstrap
handler from Git. Keep the dedicated role and log group; do not restore the
shared AnyConnector role or remove existing data.

### Original bootstrap status

The Lambda **has been created**, but **ingestion is not implemented or enabled**.
This is intentionally a bootstrap placeholder, not a working data pipeline.
It raises `SHOPIFY_INGESTION_NOT_CONFIGURED` if invoked. The user has now supplied
an existing secret ARN in us-east-1; its contents and runtime access have not been
verified. No orders were fetched by Lambda, and no schedule or API
Gateway was created. A separate local read-only Shopify sample fetch succeeded;
that did not write to S3 or activate ingestion.

| Setting | Value |
| --- | --- |
| Account | `377790490017` |
| Region | `us-west-1` (same as the landing bucket) |
| Function | `gcp-shopify-fetch-orders` |
| Function ARN | `arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-fetch-orders` |
| Runtime / handler | Python 3.12, arm64 / `handler.lambda_handler` |
| Bootstrap memory / timeout | 128 MB / 30 seconds |
| Initial brand | `dbac` — Dunn Brothers Alternative Channels |
| Shop | `dunn-brothers-coffee.myshopify.com` |
| Raw destination | `s3://gcp-lake-dev/raw/landing/shopify/dbac/` |
| Planned checkpoint | `s3://gcp-lake-dev/raw/landing/shopify/dbac/_control/fetch-state.json` |
| API version configuration | `2026-07` |

[Open the Lambda console](https://us-west-1.console.aws.amazon.com/lambda/home?region=us-west-1#/functions/gcp-shopify-fetch-orders)

## Updated layout — all ingestion files under Shopify / DBAC

The following is the agreed target layout, **not populated infrastructure**.
Only the Lambda placeholder and existing landing prefix have been created.
The policy/configuration changes below are local source changes, not an AWS deployment.

```text
s3://gcp-lake-dev/raw/landing/shopify/
  dbac/
    received_date=2026-09-23/
      <run-id>-page-0001.json.gz
      <run-id>-page-0002.json.gz
    received_date=2026-09-24/
      <run-id>-page-0001.json.gz
    _control/
      fetch-state.json
      completed/
        <run-id>.json
```

- `received_date` is the UTC ingestion date, not the original order date. Store
  the original Shopify creation/update timestamps inside each response snapshot.
- Each unique run/page file preserves a raw API response. Do not overwrite older
  captures. Pagination may produce multiple files; overlapping fetches intentionally
  capture repeated order snapshots.
- `_control/fetch-state.json` holds the last successfully completed fetch window.
- `_control/completed/<run-id>.json` records the window and exact raw object keys
  for a fully saved batch. Write it only after all pages succeed, then advance the
  checkpoint. Incomplete batches must not advance progress or be processed as complete.
- The future Bronze transformer should use completion records to discover complete
  batches, read only their raw response files, and never parse `_control/` JSON as
  order data. It must reconcile snapshots by shop/order ID and update timestamp.
- There is no separate top-level control prefix. No order/item/product subfolders
  are required for this initial order feed; items remain nested in order responses.

### Resource inventory

| Resource | Name / location | Status |
| --- | --- | --- |
| Fetch Lambda | `gcp-shopify-fetch-orders`, `us-west-1` | Created; placeholder only |
| Dedicated runtime role | `gcp-shopify-fetch-orders-role` | Not created; IAM permission blocked |
| Runtime inline policy | `ShopifyDBACRawIngestion` | Local template; not attached |
| Scheduler execution role | `gcp-shopify-fetch-orders-scheduler-role` | Trust/invoke policy files prepared; not deployed |
| App secret | `shopify/dunn-brothers/client-credentials`, `us-east-1` | ARN supplied by user; values and runtime access not verified |
| Log group | `/aws/lambda/gcp-shopify-fetch-orders`, `us-west-1` | Dedicated log setup pending |
| Landing data and progress | Tree above | No ingestion or checkpoint writes yet |
| Fetch schedule | Every six hours, UTC | Not created; enable only after implementation/testing |
| Raw-to-Bronze transformer | Separate future job | Not created; outside this bootstrap |

The role's trust policy is unchanged. Credentials stay in Secrets Manager, not
S3. Logs stay in CloudWatch. The Shopify folder restriction applies to S3 ingestion
files, including all checkpoint and completion metadata.

### Temporary role — replace before using the function

The existing role below was passed to Lambda solely to allow creation:

`arn:aws:iam::377790490017:role/service-role/anyconnector-webhook-role-w22jojve`

Its policies were inspected before use: it has no inline policies and one
attached logging-only policy. That policy is scoped to **us-east-1**, including
the existing AnyConnector log group. It does **not** permit S3, Secrets Manager,
or logging for the new function in us-west-1. Nothing on that shared role was
changed. **Do not add Shopify permissions to it.** Replace it with the dedicated
role below; do not delete or modify the old role, which may serve another function.

Ali's current identity was denied `iam:CreateRole` and
`secretsmanager:CreateSecret` (also `secretsmanager:DescribeSecret`). Creating
Lambda with the existing limited role was permitted. Those denied operations
did not create a role or a secret.

## Administrator checklist

Perform these steps in account **377790490017**. Lambda, logs, and the landing bucket
are in **us-west-1**; the supplied secret is in **us-east-1**. Commands below assume this package directory is the working directory
and an administrator-authorized AWS CLI session. Check `aws sts get-caller-identity`
first. IAM roles are account-global, not regional.

### 1. Create the dedicated Lambda execution role

Name: **`gcp-shopify-fetch-orders-role`**.

Use [iam/trust-policy.json](iam/trust-policy.json); it allows only the Lambda
service principal to assume the role.

```bash
aws iam create-role \
  --role-name gcp-shopify-fetch-orders-role \
  --assume-role-policy-document file://iam/trust-policy.json \
  --query 'Role.Arn' --output text
```

Expected ARN: `arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role`.

### 2. Use the supplied secret — do not create a duplicate

The user supplied this secret ARN:

```text
arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7
```

Use this secret in **us-east-1**. Do not create the previously proposed
`gcp/shopify/dbac` secret. Its values have not been read or validated. The expected
JSON keys for the future fetcher remain:

```json
{
  "SHOPIFY_CLIENT_ID": "<existing app client ID>",
  "SHOPIFY_CLIENT_SECRET": "<existing app client secret>"
}
```

Ali has the values locally in `scratch/shopify/.env`. That local file currently
spells the secret key `SHOPIDY_SECRET`; copy its **value** into the correctly named
`SHOPIFY_CLIENT_SECRET` key above. Do not commit credentials, include them in
this document, paste them into CLI arguments, or email them back.

The future fetcher must explicitly configure its Secrets Manager client for
`SHOPIFY_SECRET_REGION=us-east-1`, using `SHOPIFY_SECRET_ARN` as the secret ID.
It must not inherit the Lambda's us-west-1 region for this client. S3 and logs
remain in us-west-1. Do not return secret values in chat/email. If a customer-managed
KMS key encrypts this secret, review decrypt access to that key in us-east-1.

### 3. Create the function's log group

```bash
aws logs create-log-group --region us-west-1 \
  --log-group-name /aws/lambda/gcp-shopify-fetch-orders
aws logs put-retention-policy --region us-west-1 \
  --log-group-name /aws/lambda/gcp-shopify-fetch-orders \
  --retention-in-days 30
```

If the group already exists, skip creation and set retention. The runtime policy
does not grant log-group creation; this is deliberately an administrator step.

### 4. Attach the scoped runtime policy

The [runtime policy](iam/runtime-policy.template.json) now contains the exact
supplied secret ARN (no secret-ARN substitution is needed). Apply:

```bash
aws iam put-role-policy \
  --role-name gcp-shopify-fetch-orders-role \
  --policy-name ShopifyDBACRawIngestion \
  --policy-document file://iam/runtime-policy.template.json
```

The policy grants only:

- Write logs to this function's log group.
- Read this one secret; no ability to create or modify secrets.
- Write raw objects under `raw/landing/shopify/dbac/`; no delete permission.
- Read/write checkpoint and completion metadata under
  `raw/landing/shopify/dbac/_control/`, with listing restricted to that prefix.
  The fetcher should explicitly list that prefix when checking for initial state;
  an access-denied error must never be treated as a missing checkpoint.

No Athena, Bronze, other-brand data, or general S3 access is included.
If the bucket or secret uses a customer-managed KMS key, have the key owner add
the necessary key-specific permissions and key-policy authorization (secret
decryption; S3 data-key generation and decryption as applicable). Do not add
wildcard KMS access. Check bucket policies for any additional encryption requirements.

### 5. Replace the temporary execution role

```bash
aws lambda update-function-configuration --region us-west-1 \
  --function-name gcp-shopify-fetch-orders \
  --role arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role
aws lambda wait function-updated-v2 --region us-west-1 \
  --function-name gcp-shopify-fetch-orders
```

This requires `lambda:UpdateFunctionConfiguration` on this function and
`iam:PassRole` on the dedicated role. The latter can be limited with
`iam:PassedToService = lambda.amazonaws.com`. Do not grant Ali general IAM
administration just for this setup; the administrator can perform these steps.

In Lambda configuration, **add** `SHOPIFY_SECRET_ARN` with the ARN from step 2
and `SHOPIFY_SECRET_REGION=us-east-1`,
preserving all existing non-secret environment settings. Do not store the actual
client secret or access token in Lambda environment variables.

Also add these planned path settings without replacing the existing settings:

```text
CHECKPOINT_KEY=raw/landing/shopify/dbac/_control/fetch-state.json
COMPLETION_PREFIX=raw/landing/shopify/dbac/_control/completed/
```

`LANDING_BUCKET=gcp-lake-dev` and `LANDING_PREFIX=raw/landing/shopify/dbac/`
remain unchanged. The local creation script now includes the new path settings,
but does not update the already-created function. The actual fetcher must implement
their behavior before invocation or scheduling.

### 6. Send this completion note to Ali

```text
Account: 377790490017
Region: us-west-1
Role ARN: arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role
Secret ARN: arn:aws:secretsmanager:us-east-1:377790490017:secret:shopify/dunn-brothers/client-credentials-bYCsQ7
Secret region: us-east-1
Runtime policy attached: yes/no
Dedicated role attached to Lambda: yes/no
Log group created and retention set: yes/no
SHOPIFY_SECRET_ARN and SHOPIFY_SECRET_REGION added, other environment settings preserved: yes/no
Any customer-managed KMS key requirements: <none, or key ARN/details>
```

## Remaining engineering work — after administrator setup

IAM and the secret alone will **not** activate ingestion. The deployed handler
is still a placeholder. Next steps:

1. Implement/deploy the actual GraphQL fetcher. Read the secret at runtime using
   an explicitly us-east-1 Secrets Manager client;
   obtain store-specific access tokens without logging them. Define and validate
   the order-field contract (GraphQL returns selected fields, not every field).
2. Fetch orders by `updated_at`, initially covering the previous 24 hours with
   a fixed upper bound. Paginate all orders and selected nested connections
   such as line items. Handle API throttling and GraphQL errors, including errors
   returned with HTTP 200. Do not treat partial responses as successful batches.
3. Preserve raw response pages under `raw/landing/shopify/dbac/received_date=YYYY-MM-DD/`
   with unique run/page keys. Record batch completion under the same DBAC root's
   `_control/completed/` prefix, separate from the response payloads. Advance the checkpoint
   only after the full batch is durable; overlap windows and catch up from the
   last successful checkpoint after outages. Bronze must later deduplicate snapshots.
4. Test pagination, time windows, retries, incomplete runs, checkpoint safety,
   and replay. Increase timeout/memory for the real fetcher as needed; configure
   concurrency control before overlapping executions can update one checkpoint.
5. Run one limited manual ingestion, verify S3 output and checkpoint, and check
   logs contain no tokens or customer payloads. No historical backfill is included
   in this bootstrap. Any backfill needs a separately approved window and runbook.
6. Only after validation, create an EventBridge Scheduler schedule for every six
   hours (proposed UTC 00:00, 06:00, 12:00, 18:00). Give its **separate** execution
   role only `lambda:InvokeFunction` on this function. Use the `default` schedule
   group in us-west-1, matching [the scheduler trust policy](iam/scheduler-trust-policy.json).
   Its [invocation policy](iam/scheduler-invoke-policy.json) grants no data access.
   These files are prepared only; no scheduler role or schedule was deployed.
   Agree retry/event-age limits,
   failed-invocation handling, and alerts before enabling. API Gateway is not needed.

No Scheduler retry policy, Lambda async failure destination, or alarms have been
configured at bootstrap. The placeholder deliberately fails if invoked; do not
attach automatic invokers yet. A later Bronze transformer is outside this setup
and has not been created. New brands can reuse the implementation later but need
explicit shop/secret/prefix configuration and appropriately extended IAM scopes;
tokens must not be reused across shops.

## Source, validation, recreation, and rollback

Source is isolated on branch `ali/shopify-fetch-orders-bootstrap`. No existing
application or ingestion function was modified. No PR or merge is part of this task.

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile src/handler.py create_bootstrap.py
```

The bootstrap test verifies that every invocation fails closed and does not echo
its input. Layout tests ensure configured progress paths and S3 object permissions
stay under the Shopify/DBAC landing root. They do **not** test Shopify ingestion
because none is implemented yet.

`create_bootstrap.py` requires the AWS CLI and standard-library Python only. It
checks the account and bucket region, packages the handler in a temporary directory,
creates the function and waits for Active. It never changes existing functions,
IAM policies, secrets, or schedules. If the function already exists, creation fails
rather than overwriting it. Only use it if recreating a missing bootstrap:

```bash
python3 create_bootstrap.py \
  --role-arn arn:aws:iam::377790490017:role/gcp-shopify-fetch-orders-role
```

Verify AWS status without invoking the placeholder:

```bash
aws lambda get-function-configuration --region us-west-1 \
  --function-name gcp-shopify-fetch-orders \
  --query '{Name:FunctionName,State:State,Role:Role,LastUpdateStatus:LastUpdateStatus}'
```

For rollback, leave the bootstrap unscheduled. If removal is requested, remove only
this new Lambda after confirming no invokers were added; never delete the temporary
shared role or existing landing data. After actual ingestion is enabled, disable
its schedule first and retain raw data/checkpoints for investigation before rolling
back code. Deployment archives and credentials must not be committed.

Without invocations, this bootstrap creates no ingestion/storage workload.
Later costs include Secrets Manager storage/API use, Lambda execution, S3
requests/storage, logs, and Scheduler. Monitor page counts/runtime and storage
growth before expanding to more shops or historical data.

AWS reference: [Lambda execution roles](https://docs.aws.amazon.com/lambda/latest/dg/lambda-intro-execution-role.html).
