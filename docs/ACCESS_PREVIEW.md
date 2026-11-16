# Synthetic access preview

This preview uses a dedicated local PostgreSQL child database, fourteen fictional
accounts, and legacy password sign-in. It validates access management UI and
authorization behavior; it does **not** validate Cognito, email delivery, MFA, or
production data. No real credentials or environment files are loaded by the
backend scripts. The server binds only to loopback and starts no jobs.

All accounts use the intentionally public fixture password `AccessPreview!2026`:

| Email prefix at `access-preview.example.invalid` | Fixture access                                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `platform`                                       | Platform administration                                                                        |
| `corporate`                                      | All current/future brands; independent DBAC read grant                                         |
| `owner`                                          | Valley owner; Lake viewer                                                                      |
| `admin`                                          | Valley business admin                                                                          |
| `viewer`                                         | Valley Central store; Daily Sales only                                                         |
| `accountant`                                     | Valley and Lake memberships with different report/store grants                                 |
| `elizabeth`                                      | Selected Dunn reporting modules; independent DBAC manage grant                                 |
| `weeklyonly`                                     | One Valley store; Weekly Sales only                                                            |
| `noaccess`                                       | Active fenced account with no current grants                                                   |
| `manager`                                        | Valley admin; Lake owner                                                                       |
| `mixedbrands`                                    | Rusty Daily Sales and Dunn Weekly Sales, with separate stores                                  |
| `franchiseeplatform`                             | Separate Platform Admin for franchisee workflow tests; normal login rate limits remain enabled |
| `ridgeall`, `ridgeselected`                      | Initially no grants; tests assign all-future versus selected-store access                      |

The local PostgreSQL test service must run on `127.0.0.1:55439`, with a synthetic
`access_test` role and an `access_v2_test` control database. No production clone is
needed. The existing test helper checks every host, database name, and opt-in.

For a self-contained browser run from `gcp-frontend`:

```sh
npx playwright install chromium --only-shell
ACCESS_TEST_DATABASE_URL=postgresql://access_test@127.0.0.1:55439/access_v2_test \
ACCESS_TEST_DATABASE_HOST=127.0.0.1 \
ACCESS_TEST_ALLOW_WRITES=access-test \
ACCESS_TEST_REQUIRE_DATABASE=true \
ACCESS_BROWSER_ALLOW_RUN=synthetic-local-preview \
ACCESS_BROWSER_MANAGE_SERVERS=true \
npm run test:access-browser
```

Managed mode defaults to ports 3040 and 4041. Add
`ACCESS_BROWSER_PORTS=isolated` to use the separately guarded pair 3046/4046
without disturbing another local preview. The selected pair must be free; other
values are rejected. Managed mode refuses frontend `.env` files. It creates a
new `access_v2_preview_*` database, launches both servers,
uses isolated Chromium browser contexts, then stops its processes and drops only
that generated database. The tests block browser requests to other origins.
Screenshots go to `/tmp/gcp-access-browser-results`; invitation fields are masked
in deliberate screenshots. Traces and videos are disabled because they could
retain invitation request bodies. Failure artifacts contain synthetic data only.

For an interactive preview, from `gcp-backend`, run `prepare_access_preview.ts`
with the same `ACCESS_TEST_*` values plus
`ACCESS_PREVIEW_ALLOW_SETUP=synthetic-local-preview`. It prints the path to a
private `/tmp/gcp-access-preview-*/runtime.json` file. Start
`serve_access_preview.ts <that-path>` with
`ACCESS_PREVIEW_ALLOW_SERVE=synthetic-local-preview`, then start the frontend on
3040 with `NEXT_PUBLIC_BACKEND_ORIGIN=http://127.0.0.1:4041`. Open
`http://localhost:3040/`, sign in, and open the permitted dashboard. Runtime files are mode
600 in a mode-700 directory and must not be committed.

An already running guarded preview can be tested with only
`ACCESS_BROWSER_ALLOW_RUN=synthetic-local-preview npm run test:access-browser`.
This mode requires the preview-only response marker and leaves its servers and
fixture database available for manual review. Invitations are created as manual
links and revoked by the browser test; no email is sent.

Tests marked `[report fixtures]` validate corporate reporting controls with
synthetic responses for explicitly named report-data endpoints. Authentication,
account status, permission snapshots, account reporting, and page guards still
use the real local application. Labor's reporting request uses POST despite
being a read. These UI fixtures do not prove financial calculations or database
scope; the separate PostgreSQL and HTTP suites cover those paths.

Tests marked `[provider contract]` mock invitation inspection, enrollment state,
and provider responses. They check fragment removal, automatic password sign-in
after signup confirmation, resumed-signup continuation, password retry after a
failed sign-in or page reload, completed-invitation cleanup,
and cancelled Google sign-in. They do not create Cognito accounts, send email,
or prove provider configuration. The completed-invitation case uses a real
synthetic application login before exercising the mocked completion response.

Desktop layout evidence uses viewport screenshots after measuring the actual
heading and card edges against the visible sidebar. Full-page captures can
trigger the responsive sidebar transition and are not used for desktop layout
acceptance.

## Cognito preview using the existing staging database

For development with real staging report data, use the existing database from an
explicit `staging.env` file. The launcher reads only its database settings each
time it starts and combines them with the reviewed private Cognito runtime JSON:

```sh
npm run dev:staging-preview -- \
  --database-env /absolute/path/to/gcp-backend/staging.env \
  --auth-config /private/path/to/preview-runtime.private.json \
  --expected-db-host EXPECTED_STAGING_HOST \
  --expected-pool-id EXPECTED_TEST_POOL
```

Run this from `gcp-backend`. The backend defaults to loopback port 4041; use
`--port 4042` for a temporary validation instance. Keep the frontend on
`http://localhost:3040` with its existing proxy to 4041. The launcher requires
verified TLS, staging mode, the exact host/pool, and localhost authentication
redirects. A supplied `PGSSLMODE=require` is strengthened to `verify-full` for the
running process without modifying the source file; other TLS modes are rejected.
It starts HTTP only, disables background schedulers, and uses an empty
private working directory so another checkout's environment cannot override the
chosen database. It never loads `.env`, copies credentials into the repository,
or applies schema/data migrations on startup.

Before switching databases, apply the reviewed auth/access schema and reconcile
accounts by email plus provider issuer/subject, preserving revocations. Existing
cookies need matching database sessions and encryption keys; otherwise sign in
again. Cognito migration and signup-admission triggers must read the same staging
database before new invitations or historical password migration are tested.

The November 16 local switch uses the existing database selected by
`../gcp-analytics/gcp-backend/staging.env`, with the access branch running on
ports 3040/4041. The private auth runtime is kept in the ignored
`gcp-backend/.env.cognito-preview.json`; its database values are never used.
Use a fresh sign-in after switching: the `gcp_access_staging` cookie and the
existing staging session encryption key keep the earlier isolated sessions
separate. No synthetic stores, accounts, sessions, or permissions are copied
from the isolated database.

Staging already had migrations 0065 and 0070–0073. This switch adds 0074–0077
and the explicitly approved Gmail Platform Admin assignment, preserving the
existing users, identities, historical account cohort, store ownership and
reporting data. Migration 0077 aligns signup admission with automatic franchisee
store scope; initial ownership-ledger rows are not required.

The November 16 permission correction translated the remaining 11 legacy
accounts using the approved mappings. All active staging accounts now use V2
authorization; the existing Platform Admin and two newly configured Dunn
memberships were preserved. The GCP email's Ormi viewer membership is limited
to stores 8–11 and the selected three sales reports. Because Rusty's franchisee
switches are off, that account currently receives no reporting access. The
existing Dunn owner/viewer still receive the four enabled Dunn reports. The
approved yyang and admin@dunn account disables were applied to this snapshot.
Passwords, identities, sessions, invitations, ownership and brand switches were
preserved and checked after the transaction.

The backend now denies unmigrated accounts by default, including when a Platform
Admin switches to them. The staging launcher forces `ACCESS_REQUIRE_V2=true`.
There is no legacy-permission fallback for accounts not yet translated; use the
reviewed incremental workflow in [the rollout guide](ACCESS_ROLLOUT_MAPPING.md)
to complete a partial migration before releasing account access.

The reporting snapshot contains sales through November 9, 2026; choose that
date or earlier for data-backed review. Later dates can have empty daily totals.

The November 16 reporting performance correction combines permission reads into
one atomic SQL statement per account. Existing management/export transactions
retain their locks and isolation; there is no permission TTL cache. Concurrent
browser account checks share only their pending request. The page guard supplies
its validated account to the report, and a later failed account check clears
navigation authority. Account switching still invalidates older requests.

Daily Sales starts with loading placeholders, Weekly Sales makes one initial
scoped summary request, and these reports plus Hot/Cold cancel pending fetches
on navigation or filter changes. Hot/Cold publication lookup uses the authorized
numeric store list as an index filter while retaining full-week ownership checks.
Read-only staging comparisons confirmed identical permission snapshots for all
14 accounts. The ASU permission snapshot dropped from roughly 450 ms to 72 ms;
its Hot/Cold service probe dropped from roughly 1.5 s to 0.32 s. These are bounded
backend measurements, not guaranteed end-to-end page times. Browser regressions
cover one account request per fresh direct/switched report load and one Weekly
summary, cancellation on client navigation, and failed-auth navigation cleanup.

Migration 0078 adds brand-wide franchisee report availability. Platform Admins
use **Access → Brand modules** to enable a report once for a brand's current and
future stores. **Franchisees** manages teams and their store/report selections;
**People** manages staff accounts. Transfers, invitations and audit history are
under **More**. Individual selections still limit the brand's approved reports;
corporate and DBAC grants remain independent.

The migration preserves existing accounts and grants. It seeds global choices
only from enabled approvals for active franchisees with stores of that brand,
and cannot reenable choices when replayed. Staging had no franchisee module
approvals, so its new choices start disabled until configured in Brand modules.

## Earlier controlled Cognito preview

The separate provider proof uses the existing `dashboard360-test` pool and a
temporary, isolated Neon database. It starts HTTP only, with background jobs
disabled, a separate session cookie and encryption/signing keys, and verified TLS
(`APP_ENV=staging`, explicit `PGHOST` fields, `PGSSLMODE=verify-full`). Private
runtime files stay outside the repository, mode 600 inside a mode-700 directory.
The ordinary application environment must never be loaded by this preview.

Before enabling test self-registration, the operator installed the admission
guard with registration closed and verified the exact code, environment, pool,
client, execution role and invocation scope. No IAM policy changes were needed.
Actual Lambda invocations rejected missing/forged proof, wrong bindings,
historical-account signup, revoked invitations and uninvited Google identities;
a valid signed database-backed control passed. After enabling registration,
both the public Cognito SignUp API and the managed signup form rejected an
uninvited synthetic identity without creating a provider profile. Email MFA
remained enabled.

The controlled positive test grants one new, user-provided account a viewer
membership for one permitted store and Daily Sales only. Opening or inspecting
the invitation does not create membership. The invitation now offers password
setup only; normal Google sign-in remains on the login page and automatically
links an existing active account after verified mailbox-ownership proof. Native
confirmation and email MFA have completed successfully, and a read-only check
confirmed the resulting account, session, and exact store/module permissions.
Subsequent ordinary Google sign-in also linked to the same local account,
preserving its native identity and exact read-only grants. These live checks used
the account owner's confirmation, MFA, and Google sign-in; automated
provider-contract tests alone do not prove that configuration.

Invitations show one main next step: sign in, switch from a different account,
or accept with the invited account. The server compares the authenticated
account's full email with the invitation; matching masked hints is insufficient.
Switching accounts preserves the invitation. Acceptance still independently
requires the existing verified identity and recent-session checks.

The isolated database initially lacked three serving tables and fiscal-calendar
reference rows, causing the Daily Sales preview requests to fail. It now has the
verified empty table definitions and the required calendar references. No sales
transactions were copied. All seven report controller requests and the permitted
store picker succeed for the controlled account, with normal empty-data results;
this does not validate production financial totals.

The Daily Sales picker also intersects those permissions with the Rusty report
checklist. The controlled preview now includes its test store number `990001`
in that checklist, with no recipients and both scheduling and manual sending
disabled. The franchisee preview also includes the other 36 Rusty catalog stores
with active source owners, so existing-franchisee selectors can be reviewed.
Normal account permissions still narrow every returned store list. The exact filtered request returns only the permitted store. The
synthetic browser regression checks both that request and the rendered picker,
including selection of its one assigned store.

Password setup keeps the password just entered in component memory through
email confirmation, then automatically starts password sign-in and email MFA.
Resuming an existing signup uses that entered password as a login attempt; it
does not change the provider password. The password is never saved in browser
storage and is cleared after successful sign-in initiation or leaving setup.
A reload without an active MFA challenge requires the original password again;
this continuation does not implement forgotten-password recovery.

Invitation delivery currently means **copying a one-time link** from Access
Management and giving it to the recipient. Automatic invitation email delivery
is not implemented. Cognito registration and MFA codes are separate provider
emails. New outsiders must accept an invitation; franchisee owners/admins cannot
bypass acceptance by directly assigning a known user ID. Platform Admin can
perform direct assignments, and owners/admins can edit existing team members
within their role limits.

The provider setup is a test-only change, not production deployment. Preserve
its original configuration/code backups until the test concludes. Close pool
self-registration before restoring its original trigger, client and Lambda
settings, and restore/verify those settings before removing the temporary
provider database. Do not delete preexisting test identities or restore an old
database snapshot over current data.

The live native test exposed a provider-subject validation defect: Cognito returned
an opaque account identifier that did not satisfy our application UUID regex.
Provider subjects now use bounded opaque-string validation, while application
and migration UUID validation stays strict. Recovery of that one unconfirmed
test profile preserves its password and still requires normal confirmation plus MFA;
its private operator recovery wrapper is not a production endpoint. No grant or
session is created by the recovery operation itself.

For Google linking, migration `0076_registered_google_admission.sql` adds a fourth,
nonsecret read-only projection for existing registered accounts. Apply it and
its exact SELECT grant before updating the admission handler. Unknown, inactive,
ambiguous and conflicting identities remain denied. The callback retains
current Google mailbox-ownership verification; historical credentials and
existing membership/module/store permissions are preserved.

## Platform Admin account switching

Sign in as an account with an explicit Platform Admin assignment and choose
**Switch account** in the desktop header, or on the Account page on mobile.
Search by name/email or select an account from the list. Inactive accounts are
unavailable. The selected account's normal permissions determine reports,
stores, downloads, and allowed business actions. The banner identifies both
the selected account and the administrator; **Return to my account** restores
the original view, including when the target becomes unavailable.

Selection stays in that browser tab. The real administrator's session remains
unchanged, and no target session or provider identity is created. Credential and
invitation-onboarding operations require exit. Other tabs retain their own
view. A stalled stop-audit request cannot indefinitely prevent returning.

The backend rechecks the real administrator's explicit grant on every acted
request. Central audit attempts are persisted before handlers run, with safe
outcome records afterward. Existing audit/creator fields record the actual
actor; fields that also define resource ownership retain the effective target,
including invoice-test run ownership. Exports recheck both principals and their
scope before sending bytes. Explicit Next proxies preserve the target and
private cache headers, and browser requests reject mismatched account metadata
and stale responses.

Synthetic coverage includes legacy/v2 targets, owner actions, viewer denials,
per-tab selection, actor/target revocation, malformed responses, private proxy
delivery, and recovery when the stop request fails or stalls. These tests use
the guarded local database and do not send real invitations or emails.

## Franchisee access without a second setup

Open **Access administration → Franchisees**, select an existing franchisee,
approve its reporting modules, and add or invite an owner, admin, or viewer.
The store list comes from existing franchisee assignments. There is no separate
business creation, activation/linking wizard, or manual store initialization.
The internal access settings are created with the first explicit grant when
needed; browsing the list does not create accounts or permissions.

New stores assigned to that franchisee automatically join the eligible roster.
Owners/admins and viewers with **All current and future stores** receive them
within approved modules. Selected-store viewers keep their explicit selection.
Existing permissions, disabled access, user identities, and sessions remain
unchanged by this simplification. Historical/unconfirmed ownership placeholders
and old corporate visibility groups are not treated as franchisee ownership.

Use **Store transfers** only for actual dated transfers or verified ownership
history. Transfers can initialize internal franchisee settings when needed, but
do not create user memberships or module grants. The buyer can see all store analytics history; a former owner can see
only its verified ownership period. Unknown acquisition dates are not guessed.
