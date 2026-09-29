# AnyConnector operations — create and deploy endpoints

Please create or verify these two POST routes on the existing HTTP APIs. Ali
cannot inspect API Gateway, so their current integration/deployment state is
unverified. Route-scoped Lambda invoke permissions have been observed; preserve
existing correct permissions instead of adding duplicate statements.

**AWS account:** `377790490017`

**Region:** `us-east-1` (N. Virginia)

## Shared authentication prerequisite

The deployed Lambda reads **one shared Secrets Manager secret**,
`anyconnector/webhook/secret` in `us-east-1`, containing nonblank string fields
`keyId` and `sharedSecret`. It is shared with the new multibrand checks Lambda;
no separate operations or per-brand secret is needed. Its existence and values
have not yet been verified. The code/configuration migration was deployed and
verified Active on 2026-09-29; signed intake validation remains pending.

Before enabling AnyConnector delivery, verify the secret is readable and agree
its credentials with the sender through a secure channel.
The Lambda uses `ANYCONNECTOR_SECRET_ID` and `ANYCONNECTOR_SECRET_REGION` as
references; actual credentials no longer go into environment variables. See
[ADMIN_SETUP.md](ADMIN_SETUP.md) for setup and [README.md](README.md) for migration
and signed-request validation. The historical September 28 Lambda smoke test
does not validate this update or the HTTP routes.

## 1. Create or verify the routes

| Brand | Existing API ID | Method | Path |
| --- | --- | --- | --- |
| Dunn Brothers | `ibfimmdkz3` | POST | `/anyconnector/dunn_brothers/operations` |
| Rusty Taco | `08hr3yvkm0` | POST | `/anyconnector/rusty_taco/operations` |

In **API Gateway → select API → Routes**, create each route if it does not already exist.

Connect both to the existing Lambda:

```text
arn:aws:lambda:us-east-1:377790490017:function:anyconnector-operations-webhook
```

Use these settings:

- Integration: **Lambda proxy**, payload format **2.0**.
- Authorization: **NONE** — the Lambda handles authentication.
- Grant API Gateway permission to invoke this Lambda.
- Preserve the request body and headers without rewriting them.

Leave the existing checks `/tld` routes and their integrations unchanged.
Only Dunn and Rusty operations routes are supported by this release. The IAM
policy's Mooyah landing grant does not enable a Mooyah route.

## 2. Deploy

Deploy the routes to the intended existing stage. If auto-deploy is enabled,
confirm deployment completed successfully.

## 3. Send the URLs to Ali

Copy the stage's actual invoke URL and append the corresponding route path.
Include the stage prefix if using a named stage.

Please send:

- **Dunn:** full POST endpoint URL and stage name.
- **Rusty:** full POST endpoint URL and stage name.
