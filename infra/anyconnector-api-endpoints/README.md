# Set up the AnyConnector API endpoints

**AWS account:** `377790490017`

**Region:** **US East (N. Virginia) — us-east-1**

**Status (2026-09-30): vendor compatibility changes deployed to both Lambdas.**
All four endpoints passed the updated HTTP-to-S3 suite: **98 cases, 160 requests,
zero failures**. Tests cover the documented partner-key method, `CREDIT`, both
TLD shapes, and existing HMAC compatibility. Runtime source was updated without
changing API routes, roles, environment variables, or the shared secret.

Both Lambdas and execution roles already exist. The shared API ID is
`asj9xj079d`; Mooyah uses `$default`. Dunn and Rusty operations use `prod`, so
their full delivery URLs include `/prod` before `/anyconnector/...`.

- Send the [sender handoff](ANYCONNECTOR_HANDOFF.md) to the AnyConnector team;
  share the partner key separately through a secure channel.
- See the [validation report](E2E_VALIDATION.md) for coverage, retained synthetic
  objects, and limits of the tests. No real sender sample or analytics ETL was tested.

The shared API is named **`anyconnector-multi-brand-api`** because it serves both checks
and operations. Renaming an existing API changes its display name, not its API
ID or invoke URL.

## Checks

1. Open **API Gateway** and use **`anyconnector-multi-brand-api`**. If it was already
   created as `anyconnector-checks-api` or `anyconnector-api`, rename that existing
   API to `anyconnector-multi-brand-api`, keeping its API ID, routes, and stages.
   Otherwise, create it: **Create API → HTTP API → Build**.
2. Add a **separate** Lambda integration pointing to **`anyconnector-checks-webhook`**.
   Do not edit the operations integration's target; one integration can be
   attached to multiple routes, so editing it can redirect all of them.
3. In **Routes**, create **`POST /anyconnector/{brand}/tld`** and attach that
   integration. Keep `{brand}` literally in the route definition; Mooyah sends
   to `/anyconnector/mooyah/tld`.
4. Use **Lambda proxy**, **payload format 2.0**, and **Authorization: NONE**.
   The Lambda verifies `X-Partner-Key` or the existing HMAC headers. Preserve
   the request body, `X-Partner-Key`, and `X-Partner-Key`/`X-AC-*` headers.
5. Under **Stages**, use **`$default`** with **automatic deployment on** and
   confirm deployment completed. This is the stage, not a `$default` route.
6. The Lambda already uses **`anyconnector-checks-webhook-role`**. No new role is
   needed. Allow API Gateway to invoke the Lambda when adding the integration;
   verify the invoke permission under **Lambda → Configuration → Permissions**.

Only Mooyah is enabled in this checks Lambda initially. Keep the existing Dunn
and Rusty checks `/tld` integrations unchanged.

## Operations

All three routes use **`anyconnector-operations-webhook`**, with **Lambda proxy**,
**payload format 2.0**, and **Authorization: NONE**. Preserve the original body
and `X-Partner-Key`/`X-AC-*` headers.

1. Open **Rusty HTTP API `08hr3yvkm0`**:
   - Add or verify **`POST /anyconnector/rusty_taco/operations`**.
   - Attach it to **`anyconnector-operations-webhook`**.
   - Verify API Gateway invoke permission and deploy to **`prod`**.
2. Open **Dunn HTTP API `ibfimmdkz3`**:
   - Add or verify **`POST /anyconnector/dunn_brothers/operations`**.
   - Attach it to **`anyconnector-operations-webhook`**.
   - Verify API Gateway invoke permission and deploy to **`prod`**.
3. Open **`anyconnector-multi-brand-api`**, the API created above, for **Mooyah**:
   - Add a second Lambda integration pointing to **`anyconnector-operations-webhook`**.
   - Add **`POST /anyconnector/mooyah/operations`** and attach that operations integration.
   - Allow this API to invoke the **operations Lambda**. Existing Dunn/Rusty
     permissions cover different APIs and do not cover this route.
   - Confirm deployment to the same **`$default`** stage.
   - Keep `/anyconnector/{brand}/tld` connected to the **checks Lambda**.

The operations Lambda already uses **`anyconnector-operations-webhook-role`**.
No new execution role is needed. Preserve the existing Dunn/Rusty `/tld` routes.

## Set rate and burst limits

Set **20 requests/second** and **burst 40** on each route below. Expected delivery
is about one JSON request every three seconds; these limits allow headroom for
spikes and retries. Live throttle settings remain unverified because API Gateway
inspection is denied to the operator. The E2E run did not change them or perform
a load test; an administrator should verify the actual values.

| API | Route | Stage |
| --- | --- | --- |
| `anyconnector-multi-brand-api` | `POST /anyconnector/{brand}/tld` | `$default` |
| `anyconnector-multi-brand-api` | `POST /anyconnector/mooyah/operations` | `$default` |
| Rusty: `08hr3yvkm0` | `POST /anyconnector/rusty_taco/operations` | `prod` |
| Dunn: `ibfimmdkz3` | `POST /anyconnector/dunn_brothers/operations` | `prod` |

An administrator can use **AWS CloudShell** to configure these settings:

1. Copy the API ID and actual stage name from API Gateway. For the shared API,
   use its ID, not its display name. Keep `$default` inside single quotes.
2. Inspect the existing settings:

   ```bash
   aws apigatewayv2 get-stage \
     --region us-east-1 \
     --api-id YOUR_API_ID \
     --stage-name '$default' \
     --query 'RouteSettings'
   ```

3. Run the following for each table row, replacing the API ID, stage name, and
   `YOUR_ROUTE_KEY` with the exact route, including `POST`. If there are existing
   route settings, include those entries and their other fields unchanged in
   the JSON; add or update only these two throttling fields for the target route.

   ```bash
   aws apigatewayv2 update-stage \
     --region us-east-1 \
     --api-id YOUR_API_ID \
     --stage-name '$default' \
     --route-settings '{
       "YOUR_ROUTE_KEY": {
         "ThrottlingRateLimit": 20,
         "ThrottlingBurstLimit": 40
       }
     }' \
     --query 'RouteSettings'
   ```

4. Verify the returned settings show rate `20` and burst `40` for all four routes
   on their respective APIs and stages. Keep the existing Dunn/Rusty checks
   `/tld` settings unchanged; do not change the stage-wide defaults.

The checks route's allowance is shared across all brands matching `{brand}`.
Burst 40 allows short spikes; it is not an extra 40 requests every second.
Excess requests can receive **HTTP 429** rather than being queued. Confirm
AnyConnector retries these deliveries with backoff. Throttling is best effort,
not a guaranteed spending cap.

## Send back

Send Ali the **full POST URL, API ID, and stage name** for:

- Mooyah checks.
- Mooyah operations.
- Dunn operations.
- Rusty operations.

Use the stage's actual **Invoke URL** plus the route path. Keep any named stage
prefix, such as `/prod`; `$default` has no stage prefix.

Both Lambdas use the [same shared secret](../anyconnector-shared-secret/README.md).
After the secret and endpoints are ready, validate authenticated delivery before
AnyConnector starts sending real data. Opening a URL in a browser sends GET and
does not test these authenticated POST routes.

## Repeat the ingestion validation

`validate_e2e.py` requires explicit `--run-live` and writes marked synthetic
objects with empty record arrays. It checks account, bucket region, bucket
notifications, deployed code hashes, and destination configuration first.
It does not deploy, alter IAM/API settings, run backfills, or delete objects.
Use only for an authorized live test; the `testOnly` field is a marker, not an
automatic downstream exclusion. Keep the generated object manifest for readers.

From the repository root, run the full suite across all four endpoints:

```bash
python3 infra/anyconnector-api-endpoints/validate_e2e.py \
  --run-live --profile dev \
  --secret-env scratch/archive/multibrand_api.env
```

Use endpoint selectors for the feeds being tested. Omitting them runs all four. Results
and synthetic wire payloads are written to a temporary directory; no signing
credentials or request headers are persisted. Small test requests incur normal
API, Lambda, S3, and logging charges; no schedule or ongoing compute is added.

AWS references: [HTTP API creation](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop.html),
[Lambda integrations](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html),
[stages](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-stages.html),
[invoke permissions](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-troubleshooting-lambda.html),
[route throttling](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html),
[stage settings](https://docs.aws.amazon.com/cli/latest/reference/apigatewayv2/update-stage.html),
[updating an API name](https://docs.aws.amazon.com/cli/latest/reference/apigatewayv2/update-api.html).
