# Cognito authentication

Status: implemented for isolated local review. Production deployment, production
database migration and production account migration are separate rollout steps.

## Identity and authorization

Cognito authenticates passwords with emailed verification codes and Google. The application still authorizes
every request using its existing numeric `users.id`, active flag, roles,
franchisee/store grants and DBAC profile. JWT claims never grant store access.

An operator provisions native `(issuer, subject)` mappings for existing local
accounts. First-time Google sign-in can automatically attach its identity to
exactly one existing, active, Cognito-enabled user with the same normalized
email, after verifying current Google ownership as described below. Login never
creates local users, changes roles/grants, activates disabled accounts or migrates
legacy accounts implicitly. Unknown Google users can acquire a Cognito federated
profile but cannot acquire an application session. No Lambda trigger or runtime
administrative IAM permission is required. Cognito native MFA does not add MFA to
federated Google logins; Google controls that account's authentication.

## Native sign-in configuration

The selected flow is **password followed by an emailed verification code**, with
optional Remember me for 30 days. The test pool requires MFA with email enabled
and authenticator-app/TOTP disabled. It retains password as the first factor;
passwordless email sign-in is not enabled. Google sign-in remains federated.

Email verification messages use the existing SES configuration, from
`Dashboard360 <no-reply@dashboard360.cloud>`. Code lifetime follows the app client's
five-minute authentication session. The website redirects to Cognito's managed
login for password/code entry; passwords and email codes never go to our backend.

Account recovery is `admin_only`: users contact an administrator for password
resets. Cognito does not permit the same email destination for both email MFA and
self-service password recovery. The existing native test account keeps the
password the user already chose and now uses email MFA. These settings must also
be applied to the production pool during its separately authorized rollout.

References: [AWS email MFA](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa-sms-email-message.html),
[AWS account recovery](https://docs.aws.amazon.com/cognito/latest/developerguide/managing-users-passwords.html).

## Schema and rollout modes

Migrations (in order): `gcp-backend/src/migrations/0070_cognito_authentication.sql`
and `gcp-backend/src/migrations/0071_cognito_remembered_sessions.sql`.

| Object                          | Purpose                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `users.auth_policy`             | `legacy` by default; `cognito` blocks the old password and JWT for that account                                                   |
| `users.legacy_auth_valid_after` | Prevents old JWTs becoming usable again if an account is explicitly reverted                                                      |
| Nullable `users.password_hash`  | Supports future accounts without local passwords; existing hashes are preserved                                                   |
| `user_auth_identities`          | Unique issuer/subject mapped to local user; one native and one Google identity per pool/user                                      |
| `auth_sessions`                 | Hashed browser token, encrypted refresh token, fixed expiry, remembered-browser choice, revocation and refresh generation         |
| `auth_transactions`             | One-use state, browser binding, encrypted PKCE verifier, nonce optional session/user binding and the server-bound remember choice |

`AUTH_MODE=legacy` is the default and works without the migration. `hybrid` enables
Cognito while allowing unmigrated accounts to use legacy login. `cognito` rejects
all legacy logins/JWTs. Per-account `auth_policy=cognito` remains enforced even
when the process mode returns to `legacy`; mode changes must not resurrect old
credentials.

Hybrid mode, and legacy mode in production, require an explicit `JWT_SECRET` of
at least 32 characters at startup. The development fallback must never authenticate
a deployed account. Production Cognito mode also requires an HTTPS public origin.

## Request flow

1. `GET /api/auth/config` returns public login availability only.
2. `GET /api/auth/cognito/login` creates a ten-minute OAuth transaction and a
   callback-scoped HttpOnly browser-binding cookie. `provider=Google` goes directly
   to Google; the native option uses `prompt=login`.
3. Cognito returns an authorization code to `/api/auth/cognito/callback`. The
   backend atomically consumes state bound to that browser and exchanges the code
   using its client secret and PKCE verifier. Both ID and access tokens are
   verified against pinned-pool JWKS, including issuer, client, token use,
   signatures, expiry, matching subject, verified email and nonce.
4. An approved identity receives a random `s1.` application cookie, not a Cognito
   JWT. Cookie is HttpOnly, SameSite=Lax, host-only, path `/`, and Secure for HTTPS.
   Selecting Remember me creates a persistent cookie for up to 30 days; otherwise
   it is a browser-session cookie with a seven-day maximum server lifetime.
5. `requireAuth` resolves session state and fresh database grants on every request.
   Unsafe cookie-authenticated requests in hybrid/Cognito mode require the exact
   configured website Origin. Next API proxies forward the actual Origin.
6. On-demand refresh occurs within 30 seconds of access-token expiry. A PostgreSQL
   row lock coordinates concurrent requests/processes, with timeouts and no
   background heartbeat. Refresh rotates the encrypted token and increments its
   generation. Remembered sessions expire 30 days after login; other sessions have
   a seven-day server cap. Refresh never extends those absolute deadlines.
7. Invalid refresh credentials revoke the local session. Temporary database,
   network or provider failures return 503 without clearing the browser cookie.
   The frontend shows Retry instead of falsely signing the user out.
8. POST logout first revokes the local session under the same lock, then attempts
   provider revocation. The browser navigates to Cognito's logout endpoint.
   Provider unavailability cannot undo local revocation. Google itself stays
   signed in; Cognito logout does not sign out the Google account.

Refresh tokens and PKCE verifiers use AES-256-GCM, random IVs and row-specific
authenticated context. Store the encryption key separately from PostgreSQL.
Changing the active key/version without retaining the old key makes existing
encrypted sessions unusable; this version intentionally supports one active key.
Expired transactions/sessions are deleted in bounded batches on new login starts,
so there is no polling workload keeping Neon awake. Deletion may take several
login starts after a long idle period. A provider revocation failure does not have
a background retry worker; local revocation is authoritative for application APIs.

## Automatic Google sign-in and verification fallback

On Google login, an existing issuer/subject mapping takes priority. If none
exists, the backend uses the upstream Google access token mapped into Cognito's
`custom:google_access_token` attribute to request current account information from
the fixed `https://openidconnect.googleapis.com/v1/userinfo` endpoint. It requires
the returned subject to match the Google `userId` in Cognito's signed `identities`
claim, the email to match Cognito's verified email, and `email_verified=true`.
Google must also be authoritative for the mailbox: Gmail, or a Google Workspace
account with a current nonempty `hd` claim. Workspace's hosted domain need not
equal an email alias's domain. A stored mapped `hd` value is never trusted.

Only then does a transaction lock exact normalized email matches, require one
active `auth_policy=cognito` user, insert the Google identity and verify ownership.
Duplicate emails and existing identity conflicts fail closed. Email normalization
trims and lowercases; it does not merge aliases, dots, plus addresses or domains.
The existing user ID, role and access grants are retained, and the ordinary login
creates its requested seven- or thirty-day session. Later sign-ins and refreshes
use the saved subject mapping without Google userinfo requests.

The upstream Google credential is used only in memory for this first-link proof;
it is never saved in PostgreSQL, logged or returned to the browser. Cognito retains
the mapped attribute and includes it in its server-consumed ID token. Do not dump
unfiltered Cognito user attributes. Missing/expired proof or a non-authoritative
Google email returns `GOOGLE_VERIFICATION_REQUIRED`; temporary Google outages
return the retryable availability error. For these ownership-verification cases,
users can sign in with password plus email code and use Connect Google once.

References: [Google email ownership](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token),
[Google userinfo](https://developers.google.com/identity/openid-connect/openid-connect),
[AWS token mapping and stale attributes](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-specifying-attribute-mapping.html).

### Manual verification fallback

Account settings POST `/api/auth/google/link`. Linking needs a native password
authentication within five minutes. Otherwise the endpoint returns a URL for
native reauthentication; its callback must match the same local user and bound
session, demonstrate a fresh `auth_time`, rotate the app session and revoke the
old one. Reauthentication keeps the existing remember choice and absolute
expiry; it does not start another 30-day window. Return to account settings and
select Connect Google again.

The Google callback must match the original session, have a verified email equal
to the approved user's email, and not belong to another mapped identity. Linking
retains the native app session and revokes the unused Google refresh grant.
Subsequent Google sign-in uses the explicit saved issuer/subject mapping. DBAC
users receive only exact self-service auth exceptions, not a general `/auth/*`
authorization bypass.

## Local preview

This worktree uses frontend `http://localhost:3010`, backend `127.0.0.1:4010`, and
the existing isolated Neon `cognito_setup` branch. The older Item Sales preview on
3000/4000 can continue independently. Browser cookies use `gcp_cognito_preview` to
avoid collisions with other localhost applications.

Private ignored files (never commit):

- `gcp-backend/staging.env`: isolated database, test pool and encryption settings.
- `gcp-backend/.env.cognito-test-user.local`: temporary test account credential.
- `gcp-frontend/.env.local`: backend proxy URL and bypass-auth disabled.

Start from each directory:

```sh
# gcp-backend: HTTP only, no scheduled jobs or email sends
npm run dev:auth

# gcp-frontend
npm run dev -- --hostname 127.0.0.1 --port 3010
```

The test pool is `us-west-2_7Fejm5mMU`. Its client includes both localhost:3000 and
3010 callbacks/logout URLs. Production uses a separate pool and credentials.
Set Cognito's region independently; do not change the application's AWS region.
The test app client's rotating refresh-token validity is 30 days, while access and
ID tokens remain 15 minutes. Signing out ends the current remembered session; a
subsequent login requires authentication again.

App clients must read `email`, `email_verified`, `identities` and
`custom:google_access_token`, and write `email` and `custom:google_access_token`.
The Google provider maps `access_token` to that mutable String custom attribute
(maximum 2,048 characters), retaining the existing email/email_verified/username
mappings. The signed `identities` claim distinguishes a Google login from a native
password login. This is configured only on the test pool/client; apply it to
production during its separately reviewed rollout. Cognito custom attributes
cannot be deleted or redefined, and an upstream token exceeding the mapped length
would fail provider sign-in. AWS documents
that token attributes follow [client read permissions](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-attributes.html)
and describes the [identities claim](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-id-token.html).

Ali's native test identity is mapped to existing test user 2, retaining its viewer
role and grants. Initial password setup is complete. The user enters the emailed
verification code in Cognito to finish sign-in. No authenticator enrollment is
required. The Google project remains External/Testing;
finish its required branding and publication before a broader rollout.

## Operator provisioning

Create the native account in the correct pool using an operator's Cognito IAM
permissions, with verified approved email and the intended invitation behavior.
Do not expose the operator's AWS credentials to the application. The CLI below
checks the actual pool/user with `AdminGetUser`, confirms enabled native status
and verified email, and requires exact database/pool confirmation before mapping:

```sh
APP_ENV=staging npm run auth:provision -- \
  --user-id LOCAL_ID --username APPROVED_EMAIL --profile dev \
  --expected-db-host EXACT_CONFIGURED_HOST --expected-pool-id EXACT_POOL_ID
# Review the dry run, then append --apply.
```

Mapping atomically sets the account policy to Cognito and the legacy cutoff,
preserving its local ID, role and grants. It cannot reassign an existing subject.
No email-only migration or automated bulk import is involved. The legacy
`user:create` helper now requires an explicit role instead of defaulting to admin.

## Verification

```sh
# Backend
npm run typecheck
npm run test:auth
npm test

# Frontend
npm run typecheck
npm test
```

The PostgreSQL integration suite is opt-in and never uses the inherited
application DATABASE_URL. Set `AUTH_INTEGRATION_DATABASE_URL` to an isolated
direct test URL, `AUTH_INTEGRATION_DATABASE_HOST` to its exact hostname, and
`AUTH_INTEGRATION_ALLOW_WRITES=cognito-test`, then run `npm run test:auth`.
Synthetic users and auth records are cleaned up. It tests actual row locks,
concurrent refresh/callback replay, expiry, revocation, disabled users, safe
failure recovery, automatic linking, duplicate email rejection and link collisions.
Client tests cover current Google ownership, substituted subjects/emails, missing
Workspace proof and Google outages. The ordinary test suite uses no live
Cognito passwords or Google credentials.

## Before production

- Native password/email-code sign-in and its remembered session are verified.
  Finish the first-time automatic Google sign-in browser walkthrough.
- Apply required email MFA, disabled TOTP and administrator-assisted recovery to
  the production pool; the current changes were applied only to the test pool.
- Apply the upstream Google access-token mapping and client attribute permissions
  to the production pool, without changing its Google scopes or IAM policies.
- Apply the additive migration through a reviewed direct database connection,
  then deploy this compatible code with production credentials and pilot mode.
- Keep client secrets and encryption keys in server-only deployment secrets.
- Configure reverse-proxy/access logs to exclude callback query strings; Next
  development request logging already suppresses that route. Never log auth
  request/response bodies, cookies, codes or tokens.
- Preserve browser Origin through all proxies. Do not blindly trust arbitrary
  `X-Forwarded-For`. The local rate limits use a generous shared proxy-IP budget
  plus per-account legacy limits and per-user link limits. Review trusted edge
  rate limits before public rollout.
- Provision and test one production account before migrating the remaining users.
  Do not change roles/grants or erase local hashes as an implicit migration step.
- Roll back to a version aware of `auth_policy` and nullable hashes; never deploy
  pre-migration password-only code after creating passwordless accounts. Keep
  tables/mappings. Explicit account recovery must issue fresh credentials rather
  than re-enable a previously valid JWT.

The production deployment workflow now includes backend and frontend auth test
gates. These repository changes do not deploy anything until explicitly merged.
