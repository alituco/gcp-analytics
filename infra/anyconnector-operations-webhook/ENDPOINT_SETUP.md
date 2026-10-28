# AnyConnector operations — create and deploy endpoints

Please create or verify these three POST routes. Dunn/Rusty stay on their
existing HTTP APIs; Mooyah uses the new/shared `anyconnector-multi-brand-api` HTTP API.
Follow the [unified endpoint guide](../anyconnector-api-endpoints/README.md) for
that API's setup. On 2026-09-30 all three operations endpoints passed partner-key and HMAC
HTTP-to-S3 E2E validation. Ali cannot inspect API Gateway settings directly;
retain the working route integrations and invoke permissions. The final full run
passed for all four endpoints together after the integration correction
(98 cases, 160 requests, including the vendor compatibility update). See the
[validation report](../anyconnector-api-endpoints/E2E_VALIDATION.md).

**AWS account:** `377790490017`

**Region:** `us-east-1` (N. Virginia)

## Shared authentication prerequisite

The vendor compatibility update accepts `X-Partner-Key: <sharedSecret>` over
HTTPS, using the existing secret below; it also preserves HMAC support. Choose
one method per request. `X-Partner-Key` together with any HMAC authentication
header returns 400. No API authorization, route, IAM, or secret changes are
needed. This update is deployed and verified by the live suite above.

The deployed Lambda reads **one shared Secrets Manager secret**,
`anyconnector/webhook/secret` in `us-east-1`, containing nonblank string fields
`keyId` and `sharedSecret`. It is shared with the new multibrand checks Lambda;
no separate operations or per-brand secret is needed. The credential pair was
verified through partner-key and HMAC deliveries on all three routes on 2026-09-30. The
code/configuration migration was deployed and verified Active on 2026-09-29.

**Mooyah code support is deployed and verified Active (2026-09-29).** All 38
offline tests passed; 54 live operations test cases also passed. It accepts
`schemaInfo.clientName` equal to `MOOYAH` or `MOOYAH_BURGER`, case-insensitively
with surrounding whitespace trimmed. Verify those values with a real sender
sample. The update preserves existing Dunn/Rusty behavior and needs no new
secret, execution-role policy, or environment variables.

Before enabling AnyConnector delivery, verify the secret is readable and agree
its credentials with the sender through a secure channel.
The Lambda uses `ANYCONNECTOR_SECRET_ID` and `ANYCONNECTOR_SECRET_REGION` as
references; actual credentials no longer go into environment variables. See
[ADMIN_SETUP.md](ADMIN_SETUP.md) for setup and [README.md](README.md) for migration
and authentication validation. The historical September 28 Lambda smoke test
does not validate this update or the HTTP routes.

## 1. Create or verify the routes

| Brand | API | Method | Path |
| --- | --- | --- | --- |
| Dunn Brothers | `ibfimmdkz3` | POST | `/anyconnector/dunn_brothers/operations` |
| Rusty Taco | `08hr3yvkm0` | POST | `/anyconnector/rusty_taco/operations` |
| Mooyah | `anyconnector-multi-brand-api` (`asj9xj079d`) | POST | `/anyconnector/mooyah/operations` |

In **API Gateway → select API → Routes**, create each route if it does not already exist.

Connect all three operations routes to the existing Lambda:

```text
arn:aws:lambda:us-east-1:377790490017:function:anyconnector-operations-webhook
```

Use these settings:

- Integration: **Lambda proxy**, payload format **2.0**.
- Authorization: **NONE** — the Lambda handles authentication.
- Verify API Gateway permission to invoke this Lambda for each API/route.
- Add Mooyah's permission on the **operations Lambda** for the actual API ID of
  `anyconnector-multi-brand-api`, scoped to `POST /anyconnector/mooyah/operations` and
  account `377790490017`. Existing Dunn/Rusty grants cover different API IDs.
- Preserve the request body and headers without rewriting them.

Leave the existing checks `/tld` routes and their integrations unchanged.
On `anyconnector-multi-brand-api`, add a second integration for operations; retain
the checks integration on `/anyconnector/{brand}/tld`. The existing runtime role
already permits Mooyah operational landing writes. The code-only deployment
does not create its API integration or resource-based invoke permission.

## 2. Deploy

Deploy Dunn/Rusty routes to their existing **`prod`** stages. Use the `$default`
stage with automatic deployment on `anyconnector-multi-brand-api` for Mooyah. Confirm
each integration and route is deployed, then validate authenticated delivery before
enabling its sender.

## 3. Send the URLs to Ali

Copy the stage's actual invoke URL and append the corresponding route path.
Dunn/Rusty URLs include `/prod` before `/anyconnector/...`; Mooyah uses no
stage prefix. Full verified URLs are in the
[sender handoff](../anyconnector-api-endpoints/ANYCONNECTOR_HANDOFF.md).

Please send:

- **Dunn:** full POST endpoint URL and stage name.
- **Rusty:** full POST endpoint URL and stage name.
- **Mooyah:** full POST endpoint URL, API ID, and stage name.
