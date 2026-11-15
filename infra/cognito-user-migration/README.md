# Test Cognito password migration

This package lets an enrolled legacy user retain their existing bcrypt password
when first signing in to the isolated Cognito test pool. It only authenticates
the legacy credential and returns migration attributes. The existing required
email MFA flow must complete before the application accepts the native identity.

The handler and deployment are restricted to account `377790490017`, region
`us-west-2`, pool `us-west-2_7Fejm5mMU`, function
`dashboard360-test-user-migration`, and database host
`ep-cold-hall-ad2rhvtl.c-2.us-east-1.aws.neon.tech`. Production use requires a
separate reviewed change. This package does not deploy the application or
modify its database schema.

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

Only `UserMigration_Authentication` is accepted. Event region, pool ID, and
caller app client must match configuration exactly before any secret or database
access. Forgot-password migration and every other trigger are rejected.

The sole SQL statement selects `migration_id`, `email`, and `password_hash` from
`public.cognito_migration_credentials`, using the pool issuer and normalized
email as bound parameters, with `LIMIT 2`. Exactly one matching row is required.
The view's owner must enforce enrollment, active account, unique normalized
email, current password fingerprint, no completed migration, and no existing
native identity. Those eligibility rules belong in the view and must not be
replaced by grants on the underlying user/credential tables.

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
unchanged. A reused role's resource scopes may not cover the test log group;
missing CloudWatch delivery is a test limitation, not a production configuration.
The current `dev` identity cannot create IAM roles or Secrets Manager entries.
The isolated deployment therefore uses the encrypted environment credential and
an existing logs-only role. Production requires a dedicated role with the correct
log-group scope and separately reviewed secret storage.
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
