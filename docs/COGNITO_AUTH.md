# Cognito authentication

Status: implemented for isolated local review. Production deployment, production
database migration and production account migration are separate rollout steps.

## Identity and authorization

Cognito authenticates passwords with emailed verification codes and Google. The application still authorizes
every request using its existing numeric `users.id`, active flag, roles,
franchisee/store grants and DBAC profile. JWT claims never grant store access.

An operator can provision native `(issuer, subject)` mappings or explicitly enroll
a snapshot of historical accounts for first-login migration. Enrolled users keep
their existing email/password: Cognito's migration trigger checks the historical
bcrypt hash, then Cognito requires the emailed verification code. Only successful
MFA commits the native mapping, application session and legacy-authentication
cutoff together. Google sign-in can attach to one active, enrolled historical
account or an already Cognito-enabled account with the same normalized email,
after current Google ownership is verified as described below.

Login never creates local users, changes roles/grants or activates disabled
accounts. Unknown Google users can acquire a Cognito federated profile but cannot
acquire an application session. The website needs no administrative Cognito IAM
permission. Cognito native MFA does not add MFA to federated Google logins; Google
controls that account's authentication.

## Historical account migration

Enrollment is a finite operator-selected snapshot, not a signup mechanism. Run
migration 0073 after 0070–0072, then review the enrollment CLI's dry run:

```bash
APP_ENV=staging npm run auth:prepare-migration -- \
  --all-active --expected-db-host EXACT_STAGING_PGHOST \
  --expected-pool-id us-west-2_7Fejm5mMU
```

Use `--user-ids 1,2` instead of `--all-active` for a pilot. Add `--apply` only for
the reviewed selection. The command reports IDs/counts without emails or hashes.
It creates neither users nor provider profiles and leaves authorization unchanged.
Re-running keeps the original migration UUID and password fingerprint. Accounts
with changed emails/hashes, inactive accounts, ambiguous normalized emails and
existing native mappings are excluded; stale enrollment requires explicit recovery.
Accounts created after the snapshot are not automatically enrolled.

The read-only Lambda consumes `cognito_migration_credentials`, which exposes only
eligible, current, pending hashes. It returns an immutable
`custom:legacy_migration_id` attribute bound to the approved account/issuer/email
and hash fingerprint. The client may read this attribute but must never write it;
Google must not map it. Signed email equality alone cannot create a native mapping.
The onsite login requires a completed `EMAIL_OTP` challenge before accepting the
signed migration marker. Password-only and managed-login callbacks cannot finalize
a new native mapping. No password reset is required for eligible historical users.

Google-first and password-first keep the same local user ID, role and grants.
Google-first retires legacy password-only/JWT access, but leaves the historical
password eligible for Cognito migration until native MFA succeeds. The existing
hash remains in PostgreSQL; after native completion it is no longer exposed by
the migration view and cannot bypass Cognito password changes. Session failures
roll back mapping, cutoff and completion together.

An existing, unmapped native Cognito profile can prevent the migration trigger
from running for that email. Review those collisions before production enrollment;
do not delete or reset an established account automatically. Operator-provisioned
accounts keep their current Cognito credentials. Native and Google subjects remain
separate provider identities mapped to the same application user.

See [migration infrastructure](../infra/cognito-user-migration/README.md) for the
isolated trigger, restricted database role, credential storage, deployment and
rollback. Its runtime and deployment are pinned to the test account/pool/database;
production requires a separate reviewed configuration and fresh cohort snapshot.

## Native sign-in configuration

The selected flow is **password followed by an emailed verification code**, with
optional Remember me for 30 days. The test pool requires MFA with email enabled
and authenticator-app/TOTP disabled. It retains password as the first factor;
passwordless email sign-in is not enabled. Google sign-in remains federated.

Email verification messages use the existing SES configuration, from
`Dashboard360 <no-reply@dashboard360.cloud>`. Code lifetime follows the app client's
five-minute authentication session. The website hosts the email/password, email
code and initial-password-setup screens in its existing design. Its backend calls
Cognito's public `InitiateAuth` (`USER_PASSWORD_AUTH`) and
`RespondToAuthChallenge` APIs over TLS with a server-only confidential client hash.
Passwords and codes pass through the backend in memory but are never persisted,
placed in URLs, logged, or returned in responses. Google continues to use the
existing authorization-code/PKCE redirect flow.

Account recovery is `admin_only`: users contact an administrator for password
resets. Cognito does not permit the same email destination for both email MFA and
self-service password recovery. The existing native test account keeps the
password the user already chose and now uses email MFA. These settings must also
be applied to the production pool during its separately authorized rollout.

References: [AWS email MFA](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa-sms-email-message.html),
[AWS account recovery](https://docs.aws.amazon.com/cognito/latest/developerguide/managing-users-passwords.html).

## Schema and rollout modes

Migrations (in order): `gcp-backend/src/migrations/0070_cognito_authentication.sql`,
`gcp-backend/src/migrations/0071_cognito_remembered_sessions.sql`,
`gcp-backend/src/migrations/0072_cognito_native_challenges.sql`, and
`gcp-backend/src/migrations/0073_cognito_historical_accounts.sql`.

| Object                          | Purpose                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `users.auth_policy`             | `legacy` by default; `cognito` blocks the old password and JWT for that account                                                   |
| `users.legacy_auth_valid_after` | Prevents old JWTs becoming usable again if an account is explicitly reverted                                                      |
| Nullable `users.password_hash`  | Supports future accounts without local passwords; existing hashes are preserved                                                   |
| `user_auth_identities`          | Unique issuer/subject mapped to local user; one native and one Google identity per pool/user                                      |
| `auth_sessions`                 | Hashed browser token, encrypted refresh token, fixed expiry, remembered-browser choice, revocation and refresh generation         |
| `auth_transactions`             | One-use state, browser binding, encrypted PKCE verifier, nonce optional session/user binding and the server-bound remember choice |
| `auth_native_transactions`      | Five-minute browser-bound native challenges, encrypted provider session/username, attempt count and fixed remember choice         |
| `cognito_migration_accounts`    | Explicit historical snapshot, stable provenance UUID, approved email/hash fingerprint, independent native completion              |
| `cognito_migration_credentials` | Restricted view of eligible historical bcrypt hashes for the migration trigger only                                               |

`AUTH_MODE=legacy` is the default and works without the migration. `hybrid` enables
Cognito while allowing unmigrated accounts to use legacy login. `cognito` rejects
all legacy logins/JWTs. Per-account `auth_policy=cognito` remains enforced even
when the process mode returns to `legacy`; mode changes must not resurrect old
credentials.

Hybrid mode, and legacy mode in production, require an explicit `JWT_SECRET` of
at least 32 characters at startup. The development fallback must never authenticate
a deployed account. Production Cognito mode also requires an HTTPS public origin.

## Request flow

1. `GET /api/auth/config` returns public login availability, including `nativePasswordEnabled`.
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

Only then does a transaction lock exact normalized email matches and require one
active registered user whose authentication policy permits legacy or Cognito
login. No existing Google mapping or manually prepared cohort is required.
Before historical Google cutover, it atomically establishes a missing cohort for
an existing supported password hash so subsequent old-password login still
migrates. Null passwords remain null; existing stale/completed provenance is never
overwritten. It inserts the Google identity and creates the session together;
cohort creation and historical cutover roll back if session creation fails.
Password-first historical users still need the reviewed cutover cohort because
the native migration trigger has read-only database access.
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
and email-code authentication within five minutes. Otherwise the endpoint returns
`/?reauth=1` for onsite native reauthentication. Completion must match the same
local user and bound session, demonstrate a fresh `auth_time`, rotate the app
session and revoke the old one. Reauthentication keeps the existing remember choice and absolute
expiry; it does not start another 30-day window. Return to account settings and
select Connect Google again.

The Google callback must match the original session, have a verified email equal
to the approved user's email, and not belong to another mapped identity. Linking
retains the native app session and revokes the unused Google refresh grant.
Subsequent Google sign-in uses the explicit saved issuer/subject mapping. DBAC
users receive only exact self-service auth exceptions, not a general `/auth/*`
authorization bypass.

## Onsite native authentication

- `POST /api/auth/cognito/password` accepts email, password, the boolean remember
  choice, and optional `reauth`. It starts Cognito password authentication, then
  stores only an encrypted provider challenge with a hashed browser binding.
- `POST /api/auth/cognito/challenge` accepts a transaction ID and either the email
  code or initial new password. The provider session, canonical username, purpose,
  session binding and remember choice come from server-side state. A new password
  can only advance to email MFA; password-only token success is rejected/revoked.
- `POST /api/auth/cognito/cancel` consumes the browser-bound attempt when the user
  starts over. A new code requires starting a fresh password flow; the browser
  never retains the password to implement an automatic resend.

Each attempt has an absolute five-minute deadline and at most five incorrect
answers. Row locks serialize responses, and consuming a successful email
challenge and creating its app session happen in one transaction. Passwords and
codes never enter PostgreSQL. Successful reauthentication also locks/replaces the
prior session, retaining its original expiry and remember choice.

If completed email MFA returns a signed native token with `email_verified=false`,
the backend performs one OAuth refresh. The original pair must pass every other
token check and match the email stored with the encrypted challenge. The refreshed
pair must pass strict verified-email validation and preserve the subject, email,
provider, authentication time and migration marker. A rotated refresh token is
retained; unsuccessful recovery revokes unused grants. This recovery is limited to
completed `EMAIL_OTP` challenges; ordinary refresh, Google and password-only
responses retain strict verified-email requirements.

The binding cookie is HttpOnly, SameSite=Lax, scoped to `/api/auth/cognito`, and
Secure on HTTPS. All native POSTs require the exact configured browser Origin and
have abuse limits. Public responses contain only a random transaction ID,
challenge kind, masked destination/deadline, or safe success route. Codes, provider
sessions, tokens and client secrets are never exposed in responses. Authentication
JSON parser errors are sanitized before logging so malformed request bodies
cannot leak a password into error logs. Temporary upstream errors allow retry;
expired or exhausted challenges require starting over.

The TEST client enables `ALLOW_USER_PASSWORD_AUTH` alongside SRP. There are no
administrative Cognito API calls or additional runtime IAM permissions. Cognito
device remembering stays disabled; our seven-/thirty-day app session is separate.
The existing OAuth refresh endpoint supports tokens issued through `InitiateAuth`
when Cognito remembered devices are disabled. Initial-password setup supports
pre-provisioned accounts with no missing required attributes; other setup states
fail closed and require administrator assistance.

References: [InitiateAuth](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_InitiateAuth.html),
[RespondToAuthChallenge](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_RespondToAuthChallenge.html),
[email verification after MFA](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-mfa-sms-email-message.html),
[refresh compatibility](https://docs.aws.amazon.com/cognito/latest/developerguide/token-endpoint.html).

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
role and grants. Initial password setup and automatic Google linking are verified.
The user now enters the emailed verification code on our website to finish native
sign-in. No authenticator enrollment is required. The Google project remains External/Testing;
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
Native password/code tests cover browser binding, five-attempt exhaustion,
first-password setup, simultaneous submissions, persisted remember choices,
exact-session reauthentication, and rollback of challenge/session writes together.
Client tests cover current Google ownership, substituted subjects/emails, missing
Workspace proof and Google outages. The ordinary test suite uses no live
Cognito passwords or Google credentials.

## Before production

### Production host settings for the pilot

The deployment owner stages the settings below in `/opt/gcp-analytics/backend.env` on the production VPS. Compose reads this file when it recreates the backend container. The production deployment workflow does not populate it.

| Setting | Pilot value |
| --- | --- |
| `AUTH_MODE` | `hybrid` during the pilot, so unmigrated users can still choose **Use existing account sign-in** |
| `AUTH_PUBLIC_ORIGIN` | `https://dashboard360.cloud` |
| `COGNITO_REGION`, `COGNITO_USER_POOL_ID` | `us-west-2`, `us-west-2_gEYt69TxW` |
| `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN` | `2u1d1eoq1ek8bq4tcaj6f17fr`, `https://dashboard360-prod-377790490017.auth.us-west-2.amazoncognito.com` |
| `COGNITO_CALLBACK_URL`, `COGNITO_LOGOUT_URL` | `https://dashboard360.cloud/api/auth/cognito/callback`, `https://dashboard360.cloud/` |
| `COGNITO_CLIENT_SECRET` | Supply the confidential production app client's secret through the host’s credential-management channel. |
| `JWT_SECRET` | Preserve the existing legacy signing secret. Hybrid mode requires at least 32 characters. |
| `AUTH_SESSION_ENCRYPTION_KEY`, `AUTH_SESSION_ENCRYPTION_KEY_VERSION` | Set a stable production-only 32-byte key encoded as base64. The initial key version defaults to `v1`. |
| `COGNITO_ENROLLMENT_SIGNING_KEY_ID`, `COGNITO_ENROLLMENT_SIGNING_PRIVATE_KEY_B64` | Set a production key ID and a host-protected Ed25519 private key encoded as base64 PKCS#8 DER. Configure its matching public key on Lambda. |
| `COGNITO_ENROLLMENT_ENABLED` | Keep `false` while preparing the host. Enable after the production admission guard and its denial checks pass. |

Hybrid mode shows the Cognito sign-in options to everyone using that deployment. An existing user who completes Google sign-in can migrate their own account even before a bulk password enrollment. A single-user trial on a shared hostname needs a separately routed test audience if other users must continue seeing exactly the old login.

For a compatibility release before translating the existing accounts, explicitly set `ACCESS_REQUIRE_V2=false` to retain legacy authorization for users still on version 1. All version 2 accounts still enforce their translated permissions. Set it to `true` after verifying zero active legacy accounts. Verify that the serving release and its fallback both enforce account blocks and switched-account permissions before applying the account mapping.

Before a real invitation, verify that the public `/api/auth/config` advertises hybrid sign-in, that the existing sign-in path still works for an unmigrated account, and that one controlled user completes Google and password/email-code sign-in through the production hostname. A public health response alone cannot verify the OAuth callback.

Historical migration validation through November 12, 2026: 115 auth unit/HTTP tests,
55 real PostgreSQL integration tests, and 20 Lambda tests passed. The isolated
Lambda also passed seven live acceptance/denial cases. Real Cognito accepted the
synthetic historical password, retained the immutable migration marker, required
`EMAIL_OTP`, rejected an invalid code and preserved the same provider profile on
retry. No application identity/session was created before successful MFA. Its
first observed cold invocation reported 1,298 ms execution time; all three
synthetic database users and the one synthetic Cognito profile were removed.
The updated preview is running at `http://localhost:3010`.

Controlled Google-first sign-in and subsequent old-password/email-MFA completion
passed on November 12 in the isolated pool/database. The same existing account,
password hash, permissions, Google mapping and original legacy cutoff were
preserved. The first-verification test reproduced Cognito's stale
`email_verified=false` ID token, then verified that exactly one refresh produced
strictly valid tokens with `email_verified=true` and a rotated refresh grant. Only
then were the native mapping, MFA session and migration completion committed;
the historical credential disappeared from the migration reader's view. Backend
typechecking and all 115 auth tests passed after the fix. No real historical
accounts have been bulk-enrolled in the preview or production.

- Hosted and onsite native password/email-code sign-in, remembered session
  creation and automatic Google linking are verified. The onsite walkthrough on
  November 11, 2026 created a native session with the selected 30-day lifetime.
- Apply required email MFA, disabled TOTP and administrator-assisted recovery to
  the production pool; the current changes were applied only to the test pool.
- Apply the upstream Google access-token mapping and client attribute permissions
  to the production pool, without changing its Google scopes or IAM policies.
- Enable `ALLOW_USER_PASSWORD_AUTH` on the production client before enabling the
  onsite form; preserve MFA, rotation and the existing OAuth configuration.
- Review and deploy the [production-specific migration function](../infra/cognito-user-migration/README.md#production-package) using the approved pilot execution role and a restricted production database credential. The test package rejects
  production targets. Add the immutable migration UUID attribute to client read
  permissions only, then attach the narrowly scoped pool trigger.
- Apply the additive migration through a reviewed direct database connection,
  then deploy this compatible code with production credentials and pilot mode.
- Review native-provider collisions and the explicit historical enrollment dry
  run. Apply a fresh production snapshot at cutover; preview enrollment does not
  migrate production accounts. Verify real first-login MFA and Google-first then
  password login before admitting the complete cohort.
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
