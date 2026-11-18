# Cognito password migration and signup admission

This package lets an enrolled legacy user retain their existing bcrypt password
when first signing in to the isolated Cognito test pool. Its migration path authenticates
the legacy credential and returns migration attributes. The existing required
email MFA flow must complete before the application accepts the native identity.
The package also contains a separately tested, fail-closed `PreSignUp` admission
handler for invitation enrollment. That handler is source implementation only
until the explicit isolated deployment sequence below has been completed.

The preview entry point and its deployment helpers are restricted to account `377790490017`, region
`us-west-2`, pool `us-west-2_7Fejm5mMU`, function
`dashboard360-test-user-migration`, and database host
`ep-cold-hall-ad2rhvtl.c-2.us-east-1.aws.neon.tech`. The [production entry point](#production-package) has independent target checks. This package does not deploy the application or
modify its database schema.

## Production package

Build from this directory using Node.js 22, npm and Python 3. Choose a new output path. The packager installs the locked runtime dependencies in a temporary directory and includes only the declared source files. It makes no AWS or database changes.

```sh
npm test
python3 production/package.py /tmp/dashboard360-prod-user-migration.zip
```

Use Node.js 22 with the Lambda handler `production/handler.handler`. Its target values in [production/handler.mjs](production/handler.mjs) pin the AWS account, region, function, pool, app client, and database. The runtime validates the Lambda-provided invocation ARN, region and function name, including invocations through an alias or version of the same function. It checks the event's pool and region before accessing data. Password authentication, invitation signup, and Google signup all require the configured app client. Cognito's follow-up callback after password migration uses the service client value described below.

Set `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` and `EXPECTED_DATABASE_HOST` to the exact production target. Set `ENROLLMENT_PROOF_PUBLIC_KEYS_JSON` to the production enrollment signer's public key map. Supply `MIGRATION_DATABASE_URL` through encrypted Lambda environment configuration using the dedicated `dashboard360_cognito_migration_prod` database login on `neondb` and TLS. Omit all preview target selectors. The function rejects Secrets Manager configuration and uses read-only SQL connections. Grant this database login SELECT only on the four views named below. Verify the grants and the stored reader credential before allowing invocation. Keep the signing private key on the application server.

For the production pilot, reuse the preview function’s existing Lambda-trusted execution role with its current policies. Its CloudWatch permissions are scoped to a different log group and region. The handler can process requests without log delivery. Verify the FunctionError field and the redacted response on a controlled invocation, then verify signup and sign-in before inviting the pilot owner. Configure the function’s invocation grant for the Cognito service, exact production pool ARN and AWS account.

If function logs are enabled later, precreate `/aws/lambda/dashboard360-prod-user-migration` and use [the Lambda trust policy](iam/trust-policy.json) and [function-scoped logging permissions](iam/production-environment-policy.json). Production calls are on demand and incur Lambda and database usage, plus log ingestion and storage when enabled.

Attach this function to `UserMigration` and `PreSignUp` only after the four database views, role and signing configuration have been verified. Preserve other pool settings. Verify admission denials before opening self-registration, then test authorized signup and historical sign-in using the production domain. Retain the deployed function version and pool configuration for rollback. Close self-registration before reverting a signup guard, preserve historical account data and credential state, and restore only the relevant version or trigger settings.

## Runtime contract

Configure these non-secret Lambda environment values:

| Variable                 | Required value                    |
| ------------------------ | --------------------------------- |
| `COGNITO_USER_POOL_ID`   | `us-west-2_7Fejm5mMU`             |
| `COGNITO_CLIENT_ID`      | Exact approved test app client ID |
| `EXPECTED_DATABASE_HOST` | The test host above               |

Lambda supplies `AWS_REGION`; it must be `us-west-2`. Configure **exactly one**
credential source; remove the unused key entirely, including empty values:

- `MIGRATION_DATABASE_URL`: the dedicated test migration reader's connection
  URL, stored using Lambda's standard encrypted environment configuration.
  This is the approved isolated-preview option after `CreateSecret` was denied.
  It performs no Secrets Manager calls and needs no Secrets Manager permissions.
- `MIGRATION_DATABASE_SECRET_ARN`: an exact Secrets Manager ARN in the same
  account and region, for use when provisioning permissions are available.
  Its `AWSCURRENT` value must be JSON with a `DATABASE_URL` string.

Both options use only the newly created, dedicated read-only test credential;
never reuse production or application-owner credentials. There is no automatic
fallback when Secrets Manager fails. Never put the URL/password in command
arguments, source control, build artifacts, logs, or unredacted configuration
backups. Treat access to Lambda environment configuration as credential access.

The URL must use `postgres`/`postgresql`, the exact test host, port 5432, and
explicit database/user/password. It may contain `sslmode=require` or
`sslmode=verify-full`; other query parameters, certificate paths, and connection
options are rejected. The handler extracts the connection fields and supplies
`ssl.rejectUnauthorized=true` plus the expected TLS server name. It does not
pass the original URL to `pg`, whose URL SSL options can otherwise override
explicit certificate verification. Use a standard public CA chain.

The migration path accepts only `UserMigration_Authentication`. Event region, pool ID, and
caller app client must match configuration exactly before any secret or database
access. Forgot-password migration and every other trigger are rejected.

The migration SQL statement selects `migration_id`, `email`, and `password_hash` from
`public.cognito_migration_credentials`, using the pool issuer and normalized
email as bound parameters, with `LIMIT 2`. Exactly one matching row is required.
The view's owner must enforce enrollment, active account, unique normalized
email, current password fingerprint, no completed migration, and no existing
native identity. Those eligibility rules belong in the view and must not be
replaced by grants on the underlying user/credential tables.

## Invitation admission and acceptance

`src/handler.mjs` dispatches `PreSignUp_*` events to `src/admission.mjs`.
Invitation signup uses `PreSignUp_SignUp` and Google uses `PreSignUp_ExternalProvider`.
After the migration trigger checks a historical password, Cognito sends a
`PreSignUp_AdminCreateUser` event with client ID `CLIENT_ID_NOT_APPLICABLE`
and a service-generated username. This path requires the canonical email,
`email_verified=false`, and the protected `custom:legacy_migration_id` attribute.
The handler checks that the exact issuer, email, and migration ID still match a
pending account in `public.cognito_migration_credentials`. The query returns
only the email and eligibility. The user must still complete the login email code.

Native signup requires a server-signed Ed25519 assertion in
`ClientMetadata.enrollment_proof`. Its exact bindings are version, issuer,
audience, pool, app client, normalized email, enrollment UUID and purpose
(`native_signup` or `native_link`), with a maximum 120-second lifetime. A valid
signature is insufficient without current eligible state in
`public.access_signup_admissions`. The signing key is independent of session
encryption and remains on the application server. Lambda receives only
`ENROLLMENT_PROOF_PUBLIC_KEYS_JSON`, a map of key ID to base64 SPKI DER public
key. No raw invitation token, password or session authority goes into metadata.

The Google first-profile path requires the external Google trigger, a verified
mapped email and either issuer-bound invitation eligibility in
`public.access_google_admissions` or an existing unique, active, auth-enabled
local account in `public.access_registered_google_admissions`. The latter is an
email-only nonsecret projection: the handler must validate its configured pool,
region and app client before querying it. It is not a wildcard issuer or public
signup allowlist. Unknown, inactive and ambiguous local emails remain denied.

Normal Google login checks OAuth state, PKCE/nonce, exact verified subject/email
and fresh authoritative Google mailbox ownership, then links to the existing
local user without changing their authorization grants. It does not require a
pre-linked Google identity or manual cohort enrollment. Historical accounts with
no native identity acquire a missing cohort atomically before legacy credential
cutover when a local password exists; the current email and supported bcrypt fingerprint remain bound to that
same user/issuer. Existing provenance is never overwritten or reopened. Stale or
completed conflicting provenance fails closed. Mapping/cohort/cutover roll back
unless a matching application session commits. Old-password native migration
therefore remains available after Google-first login. A registered account with
a null local password needs no invented migration cohort or password. Native registration still
requires an invitation, and historical reservations cannot use ordinary SignUp.
Invitation acceptance separately requires its bound browser/enrollment proof;
normal sign-in cannot activate a pending invitation.

Migration `0076_registered_google_admission.sql` adds the email-only projection.
The existing restricted trigger database role needs **SELECT on this fourth
view only**, in addition to its existing migration/native/Google projections; it
must retain no base-table reads or writes. No new IAM action, role, secret, AWS
resource, schedule or retry policy is required. Its grouped lookup adds a small
existing-account read to first Google profile creation; no polling or background
job is introduced. The deployment helper checks the exact four-view privilege
boundary and rejects any missing read or extra table/write permission.

For a reviewed target, apply migration 0076, grant the existing restricted role
`SELECT ON public.access_registered_google_admissions`, verify its four-view
privileges, and only then deploy the reviewed handler code. Preserve the exact
pool/client/region/host pins and current admission guard throughout. Refresh the
code/environment-pinned denial receipts after rerunning unknown/disabled/
ambiguous-email and wrong-pool/client negative gates; an older archive receipt
does not validate the changed handler. A code rollback may keep the additive
view and preserves all identities/cohorts. Never remove admission while signup
is enabled or undo a successfully completed account cutover. Current work is
local-only; any test or production installation remains separately reviewed.

Migration `0075_access_enrollment.sql` adds nonsecret admission projections,
immutable browser/provider/enrollment provenance, bounded confirmation attempts,
native enrollment reservations, and onboarding references on auth transactions.
Organization and platform-only staff invitations remain distinct. Acceptance
revalidates the inviter and current grants, locks management changes, and commits
identity binding, account-wide v2 enforcement, membership or explicit staff/DBAC
grants, invitation consumption, audit and the matching app session together.
Existing users require their reviewed v2 translation before acceptance; no legacy
grant fallback or automatic translation is performed.

SignUp and ConfirmSignUp use the confidential client public APIs, not IAM admin
APIs. ConfirmSignUp always sends `ForceAliasCreation=false`; its optional login
grant is ignored. Normal password plus EMAIL_OTP is still required. New
Google-first users may add a password only through an explicitly bound recent
Google session and a nonhistorical native enrollment. Existing historical users
continue through old-password migration. No password-reset feature is added.

An ambiguous SignUp result, collision, exhausted confirmation attempt budget, or
provider-created profile without completed local acceptance requires controlled
reconciliation. The application does not blindly retry profile creation, reset
passwords, take over aliases, link by email alone, or delete profiles. A revoked
invitation may therefore leave an unusable provider profile; reconcile only its
exact recorded subject after review. There is no automated cleanup schedule.

The browser-bound `POST /access/enrollment/state` endpoint returns only the
enrollment identifier, purpose, expiry and current progress. A reload must use
this server state rather than trusting a saved UI phase. The same invitation or
Google session and existing enrollment cookie can resume a reservation without
calling `SignUp` again or changing its password. Confirmation is idempotent after
successful confirmation, but never creates a session or skips password plus
`EMAIL_OTP`. The original enrollment expiry is separate from the shorter MFA
challenge expiry. Expired or ambiguous reservations require controlled
reconciliation; losing the initial response before receiving its browser cookie
cannot be recovered by email alone. The API returns the fixed
`ENROLLMENT_RECONCILIATION_REQUIRED` code for these protected failures.

New enrollment and explicit Google linking request the supported
`prompt=select_account`; ordinary Google login is unchanged. Account selection
is not treated as fresh authentication proof: enrollment still checks the
signed Cognito `auth_time` against its transaction. A live resume with an
existing Google/Cognito browser session must satisfy that check. Cognito
forwards prompt values to the provider, while Google's documented prompt values
do not include `login`; do not assume forwarding `prompt=login` is a safe Google
reauthentication mechanism. See the [Cognito authorization endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html)
and [Google OIDC parameters](https://developers.google.com/identity/openid-connect/reference).

## Isolated admission rollout order

1. Keep self-registration and `COGNITO_ENROLLMENT_ENABLED` disabled. Prepare a
   disposable database or an explicitly approved clone of the isolated test
   branch; apply `0074`, `0075` and `0076` before deploying code that writes onboarding
   references. Existing migration/session rows remain unchanged.
2. Review the exact account/pool/client/database target. The current source pins
   the original test database host above. A fresh clone needs its exact host
   explicitly reviewed and pinned in the test-target configuration; a suffix or
   arbitrary environment hostname is not an equivalent guard.
3. Grant the dedicated read-only trigger database role SELECT on the three final
   admission views in addition to the historical credentials view. Do not grant
   base-table access, write privileges or the intermediate invitation projection.
   These are SQL grants, not web-server Cognito administrator IAM permissions.
4. Generate an independent Ed25519 key pair privately. Configure the backend with
   `COGNITO_ENROLLMENT_SIGNING_KEY_ID` and
   `COGNITO_ENROLLMENT_SIGNING_PRIVATE_KEY_B64` (base64 PKCS8 DER). Add only the
   corresponding public key map to Lambda. Preserve the existing credential
   source and every unrelated Lambda/pool/client setting.
5. Deploy the reviewed dispatch package and attach the same function to
   PreSignUp **before** enabling self-registration. Verify the exact Cognito
   invocation policy rather than assuming the migration grant is sufficient.
   Preserve UserMigration, email MFA, Google mapping, client attribute rights,
   callback/logout URLs and all existing profiles. Use the staged
   `deploy-test.mjs --admission` helper described below.
6. While self-registration remains disabled, invoke the installed handler with
   controlled negative fixtures to prove missing proof and revoked/historical
   enrollment denial. Then enable test-pool self-registration while the backend
   enrollment flag remains disabled. Prove direct API and managed-login denial
   without proof, with only an invited email, and for revoked, historical,
   disabled and ambiguous accounts. Pool-level signup denial alone does not
   prove the trigger ran. Only after those checks enable backend enrollment.
   Native/Google mailbox tests must use controlled consenting recipients; local
   tests never send messages. Keep production disabled.
7. Verify native signup → email confirmation → password → email MFA and
   Google-first → later native linking, exact local user/subject/grant preservation,
   existing historical invitations and revoked/stale invite denial. Neither
   offline handler tests nor local PostgreSQL tests prove SES/Google/live pool
   behavior. A preview `COOKIE_NAME` distinct from other localhost apps isolates
   session, OAuth, native challenge and enrollment cookies.

`src/access-test-target.mjs` pins the reviewed temporary project
`twilight-queen-07440878`, branch `br-icy-fire-bclsijfc`, and exact host
`ep-bitter-field-bcotjjxg.c-16.us-east-1.aws.neon.tech`. The source test branch
`br-purple-sunset-adqm0pfw` prohibits child branches because it expires, so this
is a separate PG17 project containing a schema-only dump plus two explicitly
approved test accounts and their required identity/grant/business metadata.
No analytics facts, sessions, OAuth/native transactions or invitations were
copied. Source account fingerprints and expiration remained unchanged.
The new endpoint is limited to 0.25 CU and suspends after 300 seconds. Remove
this temporary project after the controlled proof and rollback review.
The staged deployment and synthetic-fixture validation helpers remain limited
to this copy; they do not target the original staging branch.
`ACCESS_ENROLLMENT_PREVIEW=true` selects this exact additional runtime pin by
default (or with `ACCESS_ENROLLMENT_DATABASE_TARGET=isolated`). Historical test
configuration without the preview flag retains its original target.

### Explicit return to the original staging database

For the authorized staging-data preview, the same handler also accepts
`ACCESS_ENROLLMENT_PREVIEW=true` together with
`ACCESS_ENROLLMENT_DATABASE_TARGET=staging`. This selects only
`TEST_TARGET.databaseHost`,
`ep-cold-hall-ad2rhvtl.c-2.us-east-1.aws.neon.tech`; both
`EXPECTED_DATABASE_HOST` and the credential URL must match that exact host.
The test account, region, pool, and preview client guards remain unchanged.
Unknown selector values, a selector without the preview flag, and arbitrary
database hosts are rejected. This does not allow a production target.

This opt-in requires a separately reviewed deployment; the isolated-copy helper
must not be used against the original staging database. Before switching, verify
that staging has the four migration/admission views and the existing
`dashboard360_cognito_migration_test` role can read only those views, with no
table writes or inherited authority. Ensure the backend uses the same database,
pool, client, and enrollment signing key. The shared trigger changes migration
and new-profile admission for every local preview using this test pool, so pause
those flows while changing targets. Preserve existing local accounts and
provider identities; selecting a target does not copy or migrate them.

Back up the current function code/environment privately, deploy the tested code,
then update only the exact target selector, expected host, and read-only database
credential using current Lambda revision checks. Verify configuration and
positive/negative signed-admission and legacy-migration checks against staging
before resuming enrollment. `npm test` and `npm run check` cover runtime pins,
native/Google eligibility, legacy passwords, read-only connections, and TLS; they
do not prove the live staging data or credentials. The isolated-copy validators
assume specific synthetic records and must not be repurposed for staging.

The existing test Lambda is the only AWS resource whose code/environment needs
updating. Its execution role and exact Cognito invocation policy stay unchanged;
no new IAM permission or AWS resource is required. Queries continue to read only
the four restricted views on the selected database. No schedule, timezone,
retry, or storage behavior changes, and query volume/cost is unchanged. On
failure, keep enrollment paused and restore the saved code/environment with
fresh revision checks, then verify the previous target before resuming. Never
reset either database or delete accepted identities as part of this switch.
Verify the original branch remains available before choosing it; the historical
expiration warning below still applies.

### Isolated-copy deployment and validation

Prepare a mode-0700 temporary directory containing `database-secret.json`
(`DATABASE_URL` for the dedicated read-only role on the approved test copy)
and `enrollment-public-keys.json` (key ID to base64 Ed25519 SPKI map). The private
signing key stays in the backend. The preparation phase makes read-only AWS and
SQL calls, tests/builds the ZIP, backs up current code/configuration privately,
and writes concrete update payloads and a safe plan. It verifies the credential
can read only the four final trigger views and cannot read other public
relations or write data. It creates no roles, grants, secrets or invocation
permissions. The existing role must remain Lambda-trusted and logs-only, and its
existing resource policy must restrict invocation to the exact test pool/account.

```bash
node deploy-test.mjs --admission --phase prepare --profile dev \
  --output-dir /tmp/cognito-access-admission
node deploy-test.mjs --admission --phase install --profile dev \
  --output-dir /tmp/cognito-access-admission --apply
```

Installation requires an unchanged prepared baseline. It first attaches the
guard, then updates only function code/environment and adds the localhost3040
callback/logout URLs while preserving3010. It preserves runtime, role, email
MFA, attribute rights, other triggers and pool/client settings. Self-registration
stays off. On partial failure, stop and inspect the private snapshots; do not
blindly re-run or remove the guard. Start a new preparation directory only after
reviewing the actual current state.
Configuration fingerprints canonicalize object-key ordering; changed values
and array ordering still fail verification. Preserve original snapshots when
reconciling a verification failure rather than preparing from a changed baseline.

`validate-admission-test.mjs` proves the installed handler directly, without
calling Cognito signup/profile creation or email APIs. It requires the reviewed
installation, private owner/backend configurations, and `--apply` because it
creates synthetic invitation/enrollment fixtures in the exact copied database.
It first proves a valid signed admission against the real database, then checks
missing/forged proofs, wrong bindings, historical accounts, revoked invitations
and uninvited Google profiles. It checks controlled-account preservation and
an empty session store. Cleanup revokes invitations, cancels enrollments and
removes its synthetic historical account; the terminal invitation/enrollment
records remain as required by the append-only schema. Only safe booleans and
durations are written to the proof receipt; temporary invocation payloads are
removed.

```bash
node validate-admission-test.mjs --profile dev --apply \
  --output-dir /tmp/cognito-access-admission \
  --preview-config /tmp/cognito-access-preview/preview-runtime.private.json \
  --owner-config /tmp/cognito-access-preview/target-owner.private.json
```

After reviewing actual installed-handler denial evidence, write the safe
`admission-denial-proof.json` receipt with the installed `codeSha256` and
`environmentDigest` from `admission-installed.json`, plus boolean
`directLambdaDeniedMissingProof`, `directLambdaDeniedHistoricalAndRevoked` and
`backendEnrollmentDisabled`. The receipt records operator-reviewed evidence;
creating it without the tests is not validation. The enable phase changes only
the pool's self-registration setting and must match the prepared
`pool-enable-reviewed.json` exactly. The separate backend flag is never changed
by this tool. Perform the real API/managed-login negative checks before enabling
the backend.

```bash
node deploy-test.mjs --admission --phase enable --profile dev \
  --output-dir /tmp/cognito-access-admission --apply
# Close new registration while retaining the guard and accepted identities:
node deploy-test.mjs --admission --phase disable --profile dev \
  --output-dir /tmp/cognito-access-admission --apply
```

After enablement, `validate-public-signup-test.mjs` sends a native SignUp request
with the confidential client's valid secret hash but no enrollment assertion;
`validate-managed-signup-test.mjs` submits the actual managed-login signup form
in a fresh isolated Playwright context. Both use synthetic `.invalid` addresses,
require the fixed trigger rejection, and verify that neither a synthetic profile
nor the separately specified controlled recipient exists. They do not attempt
Google login. The browser check requires the frontend's installed Playwright.

```bash
node validate-public-signup-test.mjs --profile dev --apply \
  --output-dir /tmp/cognito-access-admission \
  --preview-config /tmp/cognito-access-preview/preview-runtime.private.json \
  --recipient-email '<approved fresh test recipient>'
node validate-managed-signup-test.mjs --profile dev --apply \
  --output-dir /tmp/cognito-access-admission \
  --preview-config /tmp/cognito-access-preview/preview-runtime.private.json \
  --recipient-email '<approved fresh test recipient>'
```

All preparation files remain private: configuration backups include a client
secret and the encrypted-at-rest Lambda environment credential. Never attach
these files to a PR or print them. The helper emits only fixed outcome codes and
safe booleans. Preparation and installation passed against this reviewed test
copy, with unchanged email MFA and existing callbacks. All ten direct-handler
checks passed, including the valid signed control. Test registration was then
enabled behind the guard; both the actual public API and managed-login signup
form rejected unsigned native enrollment without creating a profile. Positive
human mailbox/Google/MFA acceptance remains a separate gate.

For rollback, first disable backend enrollment and close test-pool registration
with the disable stage. Keep the guard attached while restoring code and
credentials. The private `lambda-before.zip` and `configuration-before.json`
are the original baseline, including the original database credential; never
recreate that baseline from post-install state. Prepared `pool-rollback.json`,
`client-rollback.json`, and `lambda-environment-rollback.json` in the reviewed
test evidence directory restore the exact original pool/client/environment.
Restore function code and environment with fresh Lambda revision IDs and wait
for each update before the next; restore the pool/client only after code and
environment verification. The original pool had self-registration disabled,
email MFA enabled, no PreSignUp trigger, and localhost3000/3010 callbacks.
Capture all CLI output privately because configuration responses contain secrets.

The original source branch expires at **2026-11-17 22:36:00 UTC**. Verify it is
still available before restoring its credential. Do not silently extend that
expiration or point the function at an expired branch; leave enrollment closed
and retain the independent test copy for an explicitly reviewed target choice.
Do not delete accepted identities, accounts, memberships, audit records, shared
pool/client/function/role, or the new test project while the human proof is in
progress. After separate cleanup authorization and evidence retention, deleting
only temporary project `twilight-queen-07440878` removes its copied database and
dedicated SQL role. It does not clean up the shared Cognito identities; any such
cleanup requires an exact identity-specific review.

The test pool, client and trigger are shared with the earlier localhost3010
preview. Callback URLs do not select a database: changing the trigger's exact
database host affects migration and new-profile admission from both previews.
Pause earlier-preview migration/enrollment tests while3040 owns this trigger;
existing profiles and normal authentication remain configured as before. The
database copy isolates application data, not these already-shared test-provider
resources.

The change creates no scheduled job or automatic retry. Runtime adds at most one
small read-only SQL lookup per signup attempt and ordinary Cognito signup/code
delivery charges; production volume/cost has not been measured. Validation uses
`npm test` in this package, backend `test:auth`, and the explicitly guarded local
`enrollment.*.test.ts` suites. The real PostgreSQL suite tests actual transactions,
race/rollback behavior and a role that can read admission views but not users or
write enrollment. No production users or credentials are test fixtures.

Rollback disables application enrollment and pool self-registration first,
while retaining the PreSignUp guard, historical migration, consumed invitations,
identities, account-wide enforcement, audit and revocations. Do not remove the
guard while hosted signup remains enabled, delete accepted state, or deploy code
that ignores the v2 fence. Preserve valid public keys for in-flight assertions
during key rotation, or deliberately reject those attempts; never share the
session-encryption key with this handler.

The handler validates an RFC UUID migration marker and supported bcrypt hash
(cost 4–12, matching the application's current cost 12), then verifies the
unmodified password with portable `bcryptjs`. Existing bcrypt's 72-byte password
semantics are retained. Higher-cost hashes require a latency review before
enrollment. Passwords are never normalized or logged.

On success the original event is returned with a replaced, allowlisted response:

```json
{
  "finalUserStatus": "CONFIRMED",
  "messageAction": "SUPPRESS",
  "forceAliasCreation": false,
  "userAttributes": {
    "email": "normalized enrolled email",
    "email_verified": "false",
    "custom:legacy_migration_id": "enrolled migration UUID"
  }
}
```

The custom attribute must exist, be immutable, and not be writable by the app
client. The backend must validate it and finalize the native mapping only after
successful Cognito authentication/MFA. This Lambda never writes the database,
marks a migration complete, creates users through an admin API, verifies email,
or takes an existing user's alias. It does not trust incoming response fields,
client metadata, roles, or user attributes.

## Timeouts and resource limits

Cognito gives synchronous triggers a fixed five-second deadline. This handler
uses at most four seconds, or the Lambda's remaining time minus 250 milliseconds
if smaller. Configure the test Lambda for Node.js 22, a five-second timeout,
and sufficient CPU (1024 MB recommended for measured cost-12 verification).

Each invocation reads its explicitly configured credential source and creates one short-lived pool
with `max: 1`. Connection timeout is one second; server statement timeout is one
second; driver query timeout is 1.1 seconds; lock timeout is 750 milliseconds.
Connections default to read-only transactions. The connection is released and
pool closed before bcrypt verification. Deadline failures abort the secret
request, destroy an acquired connection, and reject late acquisition/query/hash
results. Driver and cleanup errors never replace the generic authentication
error or disclose their contents. There are no credential-row caches or
background retries; Secrets Manager mode makes one attempt. Environment mode
does not initialize the Secrets Manager client or make an AWS credential request.

Cold starts, database wake-up, cross-region latency and bcrypt CPU time must be
measured in the isolated environment before admitting real users. The deadline
fails closed. No schedule is created; Cognito invokes the function on demand.
Cognito can retry trigger failures, so the read-only operation is deliberately
idempotent. Retrying does not mark migration completion.

## Permissions and deployment

`iam/trust-policy.json` trusts only the Lambda service.
For the approved encrypted-environment preview,
`iam/runtime-environment-policy.json` permits only this function's log streams;
it has no Secrets Manager actions. Use `--credential-store lambda-environment`
with the deployment helper, which validates the dedicated database user and
exact test host before AWS mutations. Update the encrypted environment value
when rotating this test credential.

For Secrets Manager mode,
`iam/runtime-policy.template.json` grants only `GetSecretValue` for the exact
rendered secret ARN, plus creation/writes of streams in this function's log
group. Provision the log group separately; the runtime has no log-group creation
permission. The template assumes the AWS-managed Secrets Manager KMS key; use
of a customer-managed key needs a separately reviewed exact-key decrypt grant.
There are no Cognito admin, Secrets Manager write, database-admin, or wildcard
secret permissions.

The test deployment helper is `deploy-test.mjs`. It is the single deployment
entry point for this package and must verify account, region, pool, client,
test database host, dedicated database user and selected credential store before
changing named test resources.
`--execution-role-arn` can reuse an existing Lambda-trusted role only in
encrypted-environment mode. The helper verifies that every permission grants
only CloudWatch log-writing actions and leaves that role and its policies
unchanged. A reused role's resource scopes may omit the function's log group.
The current `dev` identity cannot create IAM roles or Secrets Manager entries.
The isolated deployment therefore uses the encrypted environment credential and
an existing logs-only role. The [production pilot](#production-package) uses the
same role and its own restricted database credential.
Attach the invoke permission for only `cognito-idp.amazonaws.com`, the exact
test pool ARN, and this AWS account. Preserve all unrelated pool triggers and
settings when attaching `UserMigration`. Never replace a different existing
migration trigger without reviewing its configuration first.

Deployment/rollback authority follows [Infrastructure Agent Guidance](../AGENTS.md).
Before attachment, retain the existing Lambda code/configuration, runtime role
policy, resource permission, and pool trigger configuration. To stop this test
migration, restore/remove only this pool's `UserMigration` assignment and its
exact invoke permission. Disabling the trigger does not undo users already
created by Cognito; cleanup of test identities/cohort rows is a separate explicit
operation. Do not delete native identities to roll back a successful real login.

Run the database credential helper once, after applying migration 0073 on the
direct isolated connection. It verifies that the new role has no permissions on
other public data tables and writes the credential to a private temporary file:

```bash
node prepare-test-database.mjs --output-dir /tmp/cognito-migration-deployment --apply
node deploy-test.mjs --output-dir /tmp/cognito-migration-deployment \
  --credential-store lambda-environment \
  --execution-role-arn "$COGNITO_TEST_ROLE_ARN" --apply
```

Omit `--execution-role-arn` to create this package's dedicated role when IAM
permissions permit. Omit `--credential-store` to use Secrets Manager when creation
is permitted. Do not copy the temporary credential into source control. Existing
role/credential files are not implicitly rotated. If a database commit result is
uncertain, verify whether the role exists before retaining/removing that file.

The deployment directory contains private rollback snapshots; it can include
Lambda environment credentials and must remain mode 0700 with files mode 0600.
The helper preserves Cognito MFA, OAuth and client settings, and compares the
settings after deployment. An attribute added to a Cognito schema cannot be
deleted; rollback leaves an unused migration attribute in place. Code, trigger
and client configuration can be restored separately. No schedule or backfill is
installed. Cost is limited to on-demand Lambda executions, log storage where
enabled, and the database compute those executions use.

## Verification

```bash
npm ci --ignore-scripts
npm test
npm run check
```

The offline suite covers actual bcrypt success/failure, strict event/config
matching before I/O, duplicate/malformed rows, parameter binding, verified TLS,
read-only/time limits, generic errors with no logs, and deadlines during secret
fetch, late connection acquisition, query execution and bcrypt verification.

Live acceptance uses only the isolated pool/database and scoped test cohort:
wrong password must fail; correct historical password must lead to email MFA;
unverified/failed MFA must not finalize application identity; successful MFA must
retain the same application user/grants and carry the enrolled migration marker.
Also verify non-enrolled, stale-hash, ambiguous, inactive, completed and already
native accounts cannot enter this migration path. Record only safe outcomes and
latencies, never the trigger event, credential, code, token, or raw driver error.

`validate-test.mjs` creates only synthetic viewer accounts, uses SES mailbox
simulator addresses, and removes its provider profiles/database fixtures in
`finally`. It pins the reviewed Lambda code hash and exact test targets:

```bash
node validate-test.mjs --run-live --profile dev \
  --deployment-dir /tmp/cognito-migration-deployment \
  --output-dir /tmp/cognito-migration-validation \
  --expected-code-sha256 "$COGNITO_TEST_CODE_SHA256"
```

The harness checks real password migration, its immutable provenance attribute,
MFA enforcement, retry behavior, rejection cases and the restricted SQL login.
Only safe booleans/counts/latencies are retained. AWS CLI payloads containing
generated synthetic test passwords use private temporary files removed after
each call. Simulator OTPs cannot be read, so successful MFA completion and actual
Google-first federation still require a controlled human sign-in; real PostgreSQL
integration tests separately verify the application completion transactions.

Primary references: [AWS migration trigger](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-migrate-user.html),
[Cognito trigger deadlines](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-working-with-lambda-triggers.html),
[node-postgres TLS configuration](https://node-postgres.com/features/ssl),
[bcryptjs password behavior](https://github.com/dcodeIO/bcrypt.js).
