# ezCater portal operations

## Start here: code layout

This folder is the **Partner Portal financial scraper**, not the separate ezCater
webhook/GraphQL ingestion pipeline under `infra/`.

```text
ezcaterPortal/
├── config/       Account identities, store mappings and runtime settings
├── auth/         Saved sessions, email verification and browser fallback
├── scraping/     Python HTTP client, payment extraction and browser login
├── financials/   Snapshot validation, payment storage and S3 source archives
├── jobs/         Queue operations, scrape execution, schedules and alerts
├── tests/        TypeScript and Python regression tests
├── diagnostics.ts  Shared safe logging
└── README.md
```

### Where to make a change

| Responsibility                                                | File                                         |
| ------------------------------------------------------------- | -------------------------------------------- |
| Brand logins and expected account IDs                         | `config/accounts.json`, `config/accounts.ts` |
| ezCater recipient → application store                         | `config/recipientStoreMappings.ts`           |
| Environment/startup checks                                    | `config/runtime.ts`                          |
| Saved cookies, HTTP connection and code submission            | `auth/portalConnection.service.ts`           |
| Browser-login lifecycle                                       | `auth/browserLogin.service.ts`               |
| Request to the existing VPS browser host                      | `auth/browserHostClient.service.ts`          |
| HTTP login and portal API commands                            | `scraping/portal_http_worker.py`             |
| Fetch payments/orders, download XLSX and capture source files | `scraping/payment_scraper.py`                |
| SeleniumBase login and verification                           | `scraping/browser_login.py`                  |
| Validate captured identities and financial amounts            | `financials/snapshotValidation.service.ts`   |
| Import/read validated payments                                | `financials/paymentStorage.service.ts`       |
| Archive original source files in S3                           | `financials/sourceArchive.service.ts`        |
| Safe order amounts for the expanded UI                        | `financials/orderBreakdown.ts`               |
| Dashboard responses, enqueue/resume and settings              | `jobs/portalOperations.service.ts`           |
| Execute queued scrapes and recover checkpoints                | `jobs/scrapeWorker.service.ts`               |
| Weekly date/time calculations                                 | `jobs/weeklySchedule.ts`                     |
| Alert incidents and email delivery                            | `jobs/notifications.service.ts`              |
| Detect a stopped worker from the API                          | `jobs/workerMonitor.service.ts`              |
| Discover older local captures for maintenance                 | `jobs/legacySnapshots.service.ts`            |

SQL stays in the existing backend repository layer:
`src/repositories/ezcaterJobs.repo.ts` and `ezcaterFinancials.repo.ts`.
The HTTP routes stay in `src/routes/ezcaterPortal.routes.ts`.
The worker entry point stays in `src/scripts/run_ezcater_portal_worker.ts`.
The frontend is already separated under `gcp-frontend/src/features/ezcaterPortal/`.
The VPS adapter remains `plum_scraping/scripts/ezcater_browser_host.py`.

Names distinguish the Node **scrape worker** (queue execution) from the Python
**HTTP worker** (one private request/response). No new service or process was added
by this directory reorganization. Routes, environment variables, database tables,
S3 keys and saved browser/session directories are unchanged.

### Tests (from the backend directory)

```bash
npm run test:ezcater-portal
python3 -m unittest discover -s src/services/ezcaterPortal/tests -p 'test_*.py'
python3 -m unittest discover -s ../plum_scraping/scripts -p 'test_ezcater_browser_host.py'
```

CI and Docker/VPS deployment use these same source locations. The sections below
retain detailed operating notes and dated commissioning history.

See [the production rollout guide](../../../../deploy/EZCATER.md) for persistent
worker/state setup and the required live smoke test. No schedules are enabled by
this change. Dated commissioning sections below describe earlier staging tests,
not validation of the current VPS rollout.

Page: `/admin/ezcater-connection`. Backend:
`/api/admin/ezcater-portal/:accountKey/:action`.

## Scope and decisions

This is an admin-only ezCater operations page with separate portal accounts,
persistent extraction jobs, opt-in weekly schedules, financial imports into
PostgreSQL, and opt-in source-file retention in S3. Each account's connection,
schedule, history and notification settings are shared by administrators.
`config/accounts.json` is the shared TS/Python registry; it currently contains `rusty_taco`
(Rusty Taco, portal identity `943610`) and `dunn_brothers` (Dunn Brothers, portal
identity `945312`) and `mooyah` (Mooyah, portal identity `945902`).
Account identity identifies the source login; verified recipient
mapping separately establishes the application brand/store for retained evidence.

One local worker processes the combined queue sequentially; closing the page does
not stop queued or running jobs. Its leader lock and heartbeat are global, while
session locks, jobs, financial records, schedules and notifications are scoped by
account. A run keeps its account from enqueue through scraping, archival and import.
A paused account does not block queued work for another account. Database
checkpoints survive API/worker restarts, while the worker machine retains separate
local artifacts and encrypted sessions. Uploaded source snapshots also survive
loss of that machine.

Production use requires explicit activation and the rollout checks above.
It does not mutate ezCater orders, access a mailbox, or create application accounts.
Data extraction uses authenticated HTTP GraphQL and XLSX downloads. Authentication
may require the existing visible-browser helper when HTTP login is challenged;
order/payment extraction continues over HTTP after browser authentication.
Application login reads the configured database's authorization tables.

Enabled only in staging/production with `EZCATER_PORTAL_ENABLED=true`.
The page has a direct URL for this pilot; it is not in the production menu.
The backend checks the user's current active database record and exact admin role,
not just frontend visibility or the JWT's role. POST also requires an allowed
Origin, JSON content type and a custom header to prevent cross-site submissions.
Apply the five staging migrations in order from `src/migrations/`: `0041`
(financial tables), `0042` (durable jobs), `0043` (notifications and dry runs),
`0044` (source snapshots and references), and `0045_ezcater_portal_accounts.sql`
(account ownership and composite keys). The dashboard and worker require all
five plus 0046–0048 below. These additions are separate from the official ezCater API ingestion
tables. S3 routing requires a verified brand/store mapping; unknown stores must
be reviewed before they can be placed under a brand.

### Mooyah onboarding

Apply `0046_mooyah_ezcater_store_roster.sql` after the five connector migrations.
It seeds the Mooyah brand and 60 observed stores, all inactive and non-comp.
Required ownership points to an inactive "Mooyah / Ownership Unconfirmed"
placeholder; this is not a verified franchisee assignment. Unknown business
attributes are not inferred. Existing rows are preserved on rerun.

Mooyah uses `mooyah_email` / `mooyah_password` in the private credentials file,
its own encrypted session and local `accounts/mooyah/` directory. Scheduling
and emails start disabled, with no notification recipients. Authentication
must return portal identity `945902`; another brand's login is rejected.

The 60 recipient/store mappings were observed from payment history and a linked
order per recipient. This is an observed roster, not proof all stores remain open.
Each new snapshot independently checks order and workbook store evidence before
brand-specific archival. Inactive stores remain eligible for historical financial
imports; they are not activated for ordinary sales/comp reporting.
S3 files route to `raw/landing/ezcater/mooyah/financials/` using the existing
uploader. Local commissioning leaves S3 uploads disabled; live uploads must be
verified from the permitted server IP. No AWS role or production changes are
part of this account onboarding.

Staging commissioning on 2026-09-17: a dry run and then a normal import for
payments sent 2026-09-15 both completed (26 payments, 67 orders). Payment totals
were $25,754.60 = $25,878.95 order payouts less $124.35 advertising, with $0.00
reconciliation difference. Reimporting the same snapshots preserved order counts
and payout totals. All 26 snapshots passed brand/store archival routing checks;
no live S3 upload was performed. This validates that payment date, not every
historical payment or all 60 stores' workbooks.

### Upgrade from the shared Rusty connector

Stop both the API and worker before applying `0045` or adopting the old session.
This migration changes the settings key and the financial/queue constraints, so
old unscoped application code must not run against the upgraded schema. Apply it
once with the normal staging migration workflow, then use the updated API and
worker together.

`0045` assigns existing rows to `rusty_taco`, preserves Rusty's schedule and email
settings, and seeds Dunn with scheduling and email disabled. It replaces the
singleton settings row with `account_key` as primary key. Payment identity becomes
`(account_key,payment_id)`; run checkpoints, payment children, source references,
scheduled slots and notification deduplication also include account ownership.
Composite foreign keys prevent a run or payment from attaching another account's
source snapshot. Account keys have no implicit Rusty default after migration.
The worker table remains a singleton. Session adoption is a separate local step
described below; the SQL migration does not read or rewrite local secrets.

## Login and verification

Order earnings and cash settlement are independent. `caterer_total_due` is the
workbook's order net earnings; `amount_paid` is the payment's allocation. Neither
is overwritten with the other. Settlement differences are nonblocking
`payoutWarnings` in new captures. Older complete captures with only known settlement
warnings are independently revalidated and importable without rewriting evidence.
Unknown warnings, missing items, duplicate IDs, source mismatches, summary errors,
and corrupted reconciliation sums still block import. Migration 0048 removes the
two cash-equality constraints. Use `ezcater_portal_order_earnings` for cross-payment
analytics: one latest payment-date observation per account/order UUID, with fetch
time as the tie-breaker. Never sum lifetime earnings across payment-order evidence
rows; those intentionally preserve each payment's observation. Earnings are not
the outstanding unpaid balance. Order detail displays earnings, not allocated cash.

### Food-item representations

The order query retains both native cart representations: `foodLineItems` with
its nested modifiers, and classic `orderItems` with `orderItemOptions` and all
`itemChoices(customerViewableOnly: false)`. It also retains the separate tableware
data. A paid-food order must contain actual items in one of the food collections;
fee/tax `lineItems` do not satisfy that check. Native classic item IDs, prices and
option structures are preserved as returned, without converting them into legacy
food items or combining them with an older capture. Existing modifier-depth and
independent financial validation remain in place.

The November 17 investigation reproduced a failure where classic carts returned
empty `foodLineItems` but still exposed their food through `orderItems`, as used by
the current Partner Portal. Read-only queries restored all 34 items across the
13 affected orders, with matching cart identities/totals and matching food-name,
quantity and line-total multisets against the earlier complete capture. The
existing API endpoint and authentication flow remain unchanged.

Previously rejected captures remain archived for review. After deploying the
updated scraper, Resume fetches new evidence using both representations; it does
not relabel an incomplete saved capture as complete. If both food collections are
still empty, import remains paused and the run reports the missing-food count
instead of implying that the snapshot must be old. No database migration is needed.

Weekly dry runs are configured independently from real scrapes in Settings.
Migration `0047_ezcater_weekly_dry_runs.sql` adds per-account `dry_run_schedule`
and its cursor. Both schedules scan the previous Monday through their scheduled
day, including that day's payout when available.
Enabling/changing a schedule starts from the next occurrence, without historical
backfill. The worker catches up due occurrences after downtime. Weekly slots are
unique by account, date, and dry-run mode so validation never suppresses imports.
Dry schedules default to disabled. The manual Run scrape screen only runs now;
previously queued one-time dry runs remain intact. Dry runs still retain local
evidence/history without importing financial records or uploading to S3.

Python 3 standard-library worker handles the normal HTTP login forms, redirects,
and cookies. The verified source challenge is `/u/mfa-email-challenge` with
`code`, hidden `state`, `rememberBrowser=true`, and `action=default`.
Fresh hidden tokens come from the server, not historical HAR replay.
Users enter codes on the page; credentials are read from the backend file only.
No email-code bypass or automated inbox reading. HTTP 400/unsupported login
challenges fall back to SeleniumBase. At most five code attempts per challenge; local
challenge expiry is ten minutes. Start requests have a sixty-second cooldown.

Remember is selected by default but only posted when the source form contains
the checkbox. A captured remember cookie expires after thirty days; this is not
a guarantee of thirty days without reauthentication. Connected means identity
was verified at that point, not that the remote session is perpetually valid.

Connect queues a login job; the worker first tries HTTP. If unsupported, it opens
an isolated SeleniumBase Chrome profile, enters the account's credentials, and
waits for the next step. Enter the emailed code on the connection page; the worker
submits it to the same waiting HTTP or browser session. Verification requests and
browser-attention states create account-scoped alerts and use that account's email
notification settings. The code is stored temporarily in encrypted session state,
consumed before submission, and never returned in status, logs, or notifications.

If a CAPTCHA or unfamiliar prompt appears, the worker pauses for an operator to
complete it in that same browser on the scraper machine. It does not solve or
bypass CAPTCHA. The worker detects completion, verifies the portal account identity,
saves encrypted cookies, and resumes only that account's verification-paused jobs.
Subsequent financial extraction stays HTTP-based. Login jobs expire after 15 minutes;
a worker restart during browser login requires a new Connect. Waiting for a code
does not hold an account/database lock between polls.

An expired session during a scrape queues one recovery attempt automatically.
An explicit Disconnect writes a local suppression marker: automatic reconnect is
disabled until Connect is clicked again. Disconnect keeps financial records and
the per-account browser profile; it does not revoke remote sessions. A failed
recovery needs explicit Connect, preventing endless login/email loops.

Local prerequisites: Chrome plus a Python environment with SeleniumBase. Set
`EZCATER_PORTAL_PYTHON` to that environment's Python executable on both API and worker
(tested locally with `scratch/ezcater-browser-venv/bin/python`, SeleniumBase 4.52.4).
Run the continuous worker, not only the API. Linux needs Chrome and either an
existing graphical `DISPLAY` or Xvfb; automatic Xvfb alone does not provide a remote
desktop. To handle CAPTCHA on the VPS, configure secure operator access to the same
display/profile. Do not expose Chrome debugging or a remote desktop publicly.
Local staging supports a direct browser; production uses the existing VPS bridge.

Authentication and every payment-list/scrape request verify
`me.catererAccount.id` against the selected account's expected identity. Fresh
sessions carry `accountKey` and `portalAccountId`; wrong-account state or a changed
portal identity is rejected. The optional
`EZCATER_PORTAL_<CREDENTIAL_PREFIX>_ACCOUNT_ID` environment override uses the
registry's uppercase credential prefix, for example `EZCATER_PORTAL_DUNN_ACCOUNT_ID`.
An account without a configured expected identity pins its first successful identity
locally in `identity.json`; verify that identity during commissioning and record
the expected ID before routine use. Clearing the session does not clear this pin.

## Storage and secrets

Set `EZCATER_PORTAL_CREDENTIALS_FILE` to the private env-format credentials file
(default `../scratch/ezcater_cred.env`, relative to backend cwd). Its keys are
`<credentialPrefix>_email` and `<credentialPrefix>_password`: currently
`rusty_email`, `rusty_password`, `dunn_email`, and `dunn_password`. Values remain
only in that ignored backend file. Generic `email`/`password` entries are not used
as a fallback for a selected account.
Set `EZCATER_PORTAL_STATE_DIR` if needed; default is
`../scratch/ezcater-portal-private`, gitignored. New work uses
`<state-root>/accounts/<accountKey>/`:

```text
accounts/<accountKey>/
  portal.enc                      encrypted cookies, login job, pending forms/code
  encryption.key                  this account's local encryption key
  identity.json                   pinned portal account ID
  login-disabled                  present after an explicit Disconnect
  automated-browser-profile/      isolated worker-owned SeleniumBase profile
  browser-profile/                isolated profile for manual browser sign-in
  payments/<payment-id>/<snapshot-id>/
  runs/<run-id>/dry-run.json
```

The API and worker must use the same private state directory and database.
Pending forms and cookies are AES-256-GCM encrypted, atomically saved, mode 0600,
under a mode-0700 directory. The random local key is also mode 0600 in that folder.
This protects accidental disclosure, NOT compromise of the laptop/OS account.
Production mounts this directory persistently with restricted permissions.
Externally managed encryption keys would be a separate hardening step.
The password and entered code are not added to the session state. The worker
communicates via private subprocess pipes; stderr is not forwarded. No cookies,
form tokens or signed report URLs are returned to the browser or application logs.
Clearing a connection deletes only that account's `portal.enc` for all administrators. It
does not revoke remote ezCater sessions, delete downloaded records, or remove
staging financial records, job history, the identity pin, or the local browser
profile. Other accounts' sessions are unchanged.
No request body logging may be added to these endpoints.

### Explicit adoption of a legacy local session

Old root-level `portal.enc` and `admin-<user-id>.enc` files are not loaded
automatically. With the API and worker stopped, explicitly call
`adoptSharedRustySession()` from `auth/portalConnection.service.ts` to reuse the old shared
Rusty session. It decrypts the old file with the old root key, validates any stored
identity, binds it to `rusty_taco`, and re-encrypts it under the new Rusty account
key. It preserves the original file and never overwrites an existing scoped
session. A missing source or existing destination returns `false` without replacing
anything. Restart the API and worker afterward and check Rusty's status.

For an older per-admin pilot file, `adoptLegacySession(userId)` performs the same
explicit Rusty-only upgrade from `admin-<user-id>.enc`. Neither helper adopts a
Rusty session into Dunn. This is local maintenance, not a public API action or
automatic worker startup behavior.

Example from backend cwd, while the API and worker are stopped:

```sh
APP_ENV=staging EZCATER_PORTAL_ENABLED=true node --import tsx -e '
require("./src/config/loadEnvironment").loadEnvironment();
require("./src/services/ezcaterPortal/auth/portalConnection.service").adoptSharedRustySession()
  .then(adopted => console.log(adopted ? "Rusty session adopted." : "No session replaced."))
  .catch(() => { console.error("Rusty session adoption failed."); process.exitCode = 1; });
'
```

### Manual browser sign-in

`src/scripts/ezcater_browser_login.py` is the optional local commissioning helper.
It requires macOS Google Chrome, Python `websocket-client`, Node and the backend's
`tsx` dependency. Stop both API and worker before running it; it does not acquire
their database session lock. Choose the account explicitly:

```sh
APP_ENV=staging EZCATER_PORTAL_ENABLED=true \
  python3 src/scripts/ezcater_browser_login.py --account dunn_brothers
```

Run from backend cwd. If the API/worker use nondefault
`EZCATER_PORTAL_CREDENTIALS_FILE` or `EZCATER_PORTAL_STATE_DIR`, export those same
values first. This helper reads its inherited environment; it does not load
`staging.env` itself. Optional `--port 9238` selects another unprivileged local
debugging port when the default `9237` is occupied.

The helper opens an account-specific Chrome profile, fills that account's
credentials on supported sign-in pages, and waits for the operator to click
continue/sign-in and complete any CAPTCHA or email verification manually. It
does not read an inbox or bypass a challenge. Once connected, it verifies identity
again over HTTP and imports the session encrypted through `importBrowserSession`.
It prints only account/status/identity information and performs no scrape,
PostgreSQL import or S3 upload. Restart API and worker afterward and resume the
selected account's paused runs as needed. Use this helper for current accounts;
the scratch browser scripts mentioned in historical QA below describe the old pilot.

## Operations page and durable jobs

The account selector loads `GET /api/admin/ezcater-portal/accounts`, which returns
`{accounts:[{key,label,brandKey}]}` from the server registry. Only authenticated
administrators in the enabled staging environment can use it. An account-specific
link such as `/admin/ezcater-connection?account=dunn_brothers` selects that account
on initial load.

The page polls `GET /api/admin/ezcater-portal/:accountKey/dashboard` every five
seconds without overlapping requests. It shows that account's connection,
schedule, run history, alerts, imported payments, email history and source upload
counts, plus the shared worker heartbeat. The response includes
`account:{key,label,brandKey}`. Upload counts include that account's historical
snapshots independently of reconciliation result. The page exposes no local
source paths, customer payloads or signed S3 download links.

Unsaved schedule edits are retained during polling. Switching accounts asks before
discarding unsaved schedule/email changes and remounts the account's form state;
old reads are cancelled or ignored. Switching is disabled during a mutation.
Verification codes remain transient, are cleared after submission, and are not
carried into another account's form.

All action URLs use `/api/admin/ezcater-portal/:accountKey/:action`:

| Method | Actions                                                                                                                       |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `status`, `dashboard`                                                                                                         |
| POST   | `start`, `verify`, `disconnect`, `settings`, `runs`, `resume`, `acknowledge`, `notifications`, `test-email`, `cancel-dry-run` |

Unknown account keys are rejected. Resume/cancel/acknowledge also require the
referenced run or alert to belong to the URL's account. The temporary legacy
`/api/admin/ezcater-portal/:action` alias always means Rusty; it never follows
the browser selector or another administrator's choice. New callers must use
explicit account URLs. The `/accounts` discovery endpoint is the exception to
that legacy alias, and never exposes credential names or paths.

**Queue extraction** accepts an inclusive range of 1–31 **payment SENT dates**.
This is not an order event-date filter. The API returns HTTP 202 with a durable run
ID; the worker discovers all payments for each date, extracts them sequentially,
validates each snapshot, and imports its financial records. The page may close
after the queue request completes. When the worker is offline, jobs remain queued.
Submitting the same range/trigger/dry-run timing within one account while a matching
run is queued, running, or paused returns its existing run ID. Another account can
queue the same date range independently.

The **Import verified local files** button and public `import-local` action have
been removed. The page now queues fresh portal extractions only. Internal local
import helpers remain for maintenance and existing job history/checkpoint recovery;
the removal does not delete previously imported financial data or local evidence.

Runs move through `queued`, `running`, `needs_verification`, `needs_review`,
`failed`, and `succeeded`. Payment checkpoints track discovery, downloaded files,
and committed imports. Progress counts successfully imported payments and their
orders. A failure stops that run before another payment is processed and preserves
previously imported data. **Resume run** requeues a failed/paused run, skips already
imported payments, reuses downloaded snapshots when available, and retries payment
extraction when reconciliation needs review. Review the reported issue first;
resuming does not waive validation or make an unmatched payment importable.

The worker uses explicit transactions and transaction-scoped PostgreSQL advisory
locks, because staging uses a transaction pooler. A dedicated open transaction
pins one backend connection and holds worker leadership; the heartbeat issues
`SELECT 1` on that connection to verify ownership. Job/financial writes commit
separately in short transactions. Each portal operation has its own transaction
and account-specific connection lock to coordinate that account's session writes
between the API and worker. A Dunn login can proceed between Rusty operations
without sharing Rusty's session. Extraction jobs still run one at a time across
all accounts; running a second worker is rejected by the global leader lock.
Session-scoped advisory locks are not used across pooled transactions.

The worker records a heartbeat every 15 seconds; the dashboard reports offline
after 90 seconds without a current heartbeat. On worker restart, abandoned
`running` jobs return to `queued` and resume from saved checkpoints. Bounded retries
apply to recognized transient portal errors; authentication and reconciliation
problems require attention rather than an automatic login loop.
The worker checks notifications for every configured account between payment
checkpoints and discovery dates, so another account's MFA alert need not wait for
an entire long extraction. A single portal request can still take up to its
bounded timeout. Notification failures do not interrupt financial checkpoints.

### Weekly schedule

Each account's saved schedule is **disabled by default**, initially Monday at 10:00 in
`America/Phoenix`. Administrators can change weekday, local time, timezone, and
enabled state on the page. Each scheduled slot scans from the Monday of the
previous calendar week **through the scheduled day, inclusive**, in the selected
schedule timezone. The portal listing filters expected execution date; it does
not filter the payment's `sentOn` field. Order event dates and the payment's
accounting-period dates do not determine the scan range.

First enable, re-enable, or an enabled schedule change sets the cursor to the most
recent slot. The first new run is therefore a future slot; enabling scheduling
does not launch an unexpected historical run. Use a manual date range for earlier
payments. Once enabled, missed slots during worker downtime are caught up from the
saved account cursor, with unique `(account_key,schedule_slot)` preventing duplicate
scheduled runs. Both accounts may use the same day/time independently. Disabling
an account's schedule prevents its new scheduled work; existing queued/running jobs
remain in the queue. The separate ezCater worker evaluates these schedules; no system
cron job or other application's scheduler is enabled by this feature.

### Persistent alerts and optional staging email

Verification, reconciliation, failed runs, and worker recovery create database
alerts. **Acknowledge** hides an alert from the active dashboard without resuming
its run or deleting its history. Successful completion resolves that run's alerts.
The local alert record exists even when email delivery is disabled or fails.

Apply all migrations through `0045_ezcater_portal_accounts.sql` before using these controls.
Email is opt-in through **Email notifications** on `/admin/ezcater-connection`.
Admins enable delivery, edit recipients (one per line or comma-separated, maximum
20), and save settings for the selected account. **Send test email** queues a test
for that account's recipients. The existing SES SMTP transport requires `SES_SMTP_USERNAME` and
`SES_SMTP_PASSWORD` in `staging.env`; host/from overrides are optional. Restart
the API and worker after changing environment variables. Existing global email
delivery restrictions/allowlists still apply; this feature does not change them.

The page shows missing configuration and email history. Enabling notifications
requeues only that account's unresolved, unacknowledged local alerts. Manual connection failures and
verification challenges also create alerts, not just scheduled run failures.
Repeated polling does not resend the same active incident; deduplication includes
the account key. Reconnecting Rusty does not resolve Dunn connection alerts.
SMTP failures retry
up to three attempts, five minutes apart; missing configuration does not consume
attempts. Sent means SMTP accepted the message, not guaranteed inbox delivery.
Delivery is at-least-once: a process/database failure after SMTP acceptance can
cause a duplicate. Subjects and bodies identify the account, and the page link
selects it with `?account=<accountKey>`. Messages contain a controlled issue summary and run ID, never
a verification code, cookie, password, or financial attachment. Production links
use the required HTTPS `EZCATER_PORTAL_PUBLIC_URL`; local staging defaults to localhost.

### Dry runs and one-time scheduling

Choose **Dry run** in the manual-run form. Run immediately or choose a future
date, time, and timezone (within one year). Ambiguous/nonexistent daylight-saving
times are rejected. Cancel is available while queued. If the laptop/worker is
offline at the selected time, the run starts when the worker next becomes
available. This is separate from the recurring weekly import schedule.

A dry run performs real portal requests, downloads reports, and validates the
same reconciliation checks, but `validateOnly` returns before any financial
table connection/write. Run metadata and alerts are stored in Postgres; source
files stay under ignored scratch. Dry runs do not upload to S3 or create source
snapshot tracking records. The summary is recorded in the run result and
`scratch/ezcater-portal-private/accounts/<accountKey>/runs/<run-id>/dry-run.json`. Successful dry runs
can send a completion email; failures and verification needs use normal alerts.
It does not insert/update payments, payment orders, or advertising-spend rows.

Historical Rusty QA on September 14: 63 TypeScript tests passed and both frontend and backend
source-only typechecks passed. A live dry run validated 20 payments, 69 orders,
and $18,629.22. Full-row fingerprints (including update timestamps) of all three
financial tables were unchanged. Future jobs stayed queued before their due time;
duplicate enqueue and queued cancellation were verified. Email settings were
explicitly enabled for aaltaraif@galacapitalpartners.com, but SMTP credentials
were absent, so actual email delivery has not been verified.
The Athena helper and the invoice-backfill/COGS-sync scripts imported by the API
now use the central environment loader instead of `dotenv/config`: otherwise
importing the API silently loaded `.env` on top of `staging.env`, making API and
worker transport readiness disagree. After all API imports, missing staging SMTP
credentials remain missing rather than falling back to another environment.

## Report diagnostic

The internal `test` connection action retains the original report-download
diagnostic described below. The operations page/public route uses durable jobs;
the old browser-driven `test`, `payments`, and `scrape` API actions are not exposed.

Lists the first payment for a selected sent date, requests report generation,
polls at most eight times for a link, downloads it without portal cookies, and
validates XLSX ZIP structure and worksheet names. Returns only counts, payment ID,
size, and sheet names. Bytes are discarded, not imported or stored. Maximum
download is 20 MB / expanded ZIP 100 MB. The only mutation generates a report.
This proves download mechanics, not financial reconciliation, all-brand coverage,
or newly generated report freshness: the URL could reference an existing report.

## Payment and individual-order extraction

The background worker invokes the internal `payments` action for each selected
sent date, then `scrape` for each discovered payment. Each fresh extraction creates
a local evidence snapshot before the financial import. Login and data extraction
use the encrypted connection belonging to the run's immutable account.

`scraping/payment_scraper.py` follows the same relationships as the portal's "Orders in this
payment" links, through authenticated GraphQL:

1. `me.catererAccount.billing.vendorPayments`: date-filtered list, 50 at a time.
2. `billing.vendorPayment(id).vendorPaymentItems`: all payment/order links,
   paginated with total-count, duplicate-ID and changing-list guards.
3. Generate/download the XLSX report. Preserve every original column, including
   commission, transaction fees, taxes, adjustments, promotions, rewards and ads.
4. `me.catererAccount.order(id)`: order identifiers, store, event/delivery address,
   customer fields returned by the portal, status, food items, quantities, prices,
   modifiers, cart adjustments, tips and totals. No card/payment-instrument fields,
   login tokens or account-wide embedded browser cache are requested or saved.
5. Join report order numbers (punctuation-normalized) to payment order numbers.
   Verify portal ID, UUID, number and recipient/store ID against each fetched order.
6. Verify each workbook `Caterer Total Due` against its payment item `amountPaid`;
   then sum order payouts plus signed advertising totals against the payment.
   Money reconciliation uses decimal arithmetic; missing amounts are not zeros.

Original workbook numbers are retained as strings in JSON to preserve decimal
precision, blanks are null, and known Excel date columns become ISO local date/time
strings (no timezone invented). Workbook Total rows are not counted twice. Some
payments omit the Ad Spend sheet; no ad rows means zero, but the final payment must
still reconcile. Missing/duplicate/unmatched orders fail rather than silently skip.
Modifier nesting beyond the requested depth also fails visibly. Positive report
food totals with no returned food items are marked for review.

### Local files

Default location, relative to repo root:
`scratch/ezcater-portal-private/accounts/<accountKey>/payments/<payment-id>/<snapshot-id>/`

The snapshot ID is a timestamp/random suffix generated by extraction; it is
distinct from the durable job's UUID. Legacy Rusty snapshots remain under the old
state root's `payments/` or `admin-<user-id>/payments/`; existing imports and saved
paths remain recoverable. Only Rusty accepts those explicit legacy layouts. Do
not move an old schema-v1 snapshot into an account folder to relabel its provenance.

| File                  | Contents                                                                                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment.json`        | Payment ID, recipient/store, sent/period dates, amount and method                                                                                                |
| `payment.xlsx`        | Original financial report bytes                                                                                                                                  |
| `workbook.json`       | Every sheet/column from the workbook, including source summary rows                                                                                              |
| `orders.ndjson`       | One row per payment/order link: payment item ID, amount paid, complete financial report row and selected order detail with nested items/modifiers                |
| `reconciliation.json` | Counts, order payouts, advertising, payment amount, difference and warnings                                                                                      |
| `manifest.json`       | Schema version, account key and portal identity, run ID, retrieval timestamps, expected/saved order counts, complete/incomplete status and reconciliation result |

New captures use schema version 2 and include `accountKey` in both the manifest
and each `orders.ndjson` record. The manifest also records `portalAccountId`.
Account/path mismatches fail validation. Schema-v1 captures without account
metadata remain accepted only for Rusty in its supported legacy locations.

Artifacts are **not encrypted**, but are private local files (0600) under private
directories (0700), all gitignored. They contain customer/business data; do not
publish, commit, or log them. The dashboard returns operational summaries and
financial payment totals, not complete order/customer payloads or private paths.
Disconnect removes login state, **not downloaded records**.
The S3 workflow below adds durable staging retention. Local files remain available
for retries; uploading does not delete them.

Each rerun makes a new snapshot and preserves earlier ones. Failed runs retain an
incomplete manifest and any downloaded data; a hard process timeout may leave no
manifest. An uploaded file is not proof of a valid payment. Financial consumers
must require `status=complete` AND
`reconciliationStatus=matched`, and must select one approved/latest successful run
per account/payment, not concatenate every run. The relationship key is account
key plus payment ID plus payment item ID. Do not globally deduplicate by order number: an order can appear
in multiple payouts/adjustments. The importer flags repeated order numbers within one
payment for review instead of guessing an allocation.

Order details are the portal's **current state at retrieval**, while the financial
row describes the particular payment. They are not guaranteed to be an as-of-payment
snapshot of the order. Null customer fields mean unavailable, not a parser failure.
No order item sum is substituted for the official payout/fee figures. This checks
payment arithmetic and mapping, not the correctness of ezCater's commission contract.

### S3 source snapshots

`financials/sourceArchive.service.ts` tracks and uploads the six artifacts listed above,
including the original XLSX and all available order/customer detail. Each new
capture has its own S3 prefix, so later captures preserve previous evidence:

```text
s3://<bucket>/raw/landing/ezcater/<brand>/financials/payment_id=<payment-id>/snapshot_id=<snapshot-id>/
```

`config/recipientStoreMappings.ts` resolves a verified `(accountKey,recipientId)` pair to a
brand/store, then the uploader confirms the corresponding application store exists.
Verified Rusty Taco stores use the `rusty_taco` prefix. Account membership alone
does not establish brand ownership, and a successful Dunn login does not populate
Dunn recipient mappings. Unknown or conflicting mappings, including missing
application stores, preserve evidence without a store association under:

```text
s3://<bucket>/raw/landing/ezcater/unmapped/financials/account_key=<accountKey>/payment_id=<payment-id>/snapshot_id=<snapshot-id>/
```

The extra account segment prevents different accounts from sharing an unmapped
capture path. Existing Rusty archive records retain their original prefixes on
retry. A mapping change cannot move an existing snapshot implicitly; capture a
new snapshot after resolving it. Commissioning verified all 30 currently observed
Dunn recipients; future recipients still require verification. This does not
establish live S3 upload coverage.

Configure the API and worker consistently in `staging.env`:

```dotenv
EZCATER_FINANCIALS_UPLOAD_ENABLED=true
EZCATER_FINANCIALS_UPLOADER_S3_BUCKET=gcp-lake-dev
EZCATER_FINANCIALS_UPLOADER_AWS_REGION=us-west-1
EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID=<dedicated-uploader-access-key>
EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY=<dedicated-uploader-secret>
```

Uploads are disabled unless explicitly enabled. Bucket and region default to
`gcp-lake-dev` and `us-west-1`. The dedicated uploader credentials must be present
when enabled; the uploader never falls back to Athena, other AWS credentials, or
an SDK default credential chain. Restart the API and worker after configuration
changes. Do not copy secrets into the repository or PR.

The source snapshot record inventories each file with its name, S3 key, byte size,
and SHA-256 checksum, including `payment.xlsx` and `manifest.json`. The manifest
hash also identifies the captured inventory. Uploads retain available artifacts
from incomplete or unreconciled captures, with their validation status preserved;
they cannot make those captures eligible for financial import. Missing artifacts
are not fabricated, and credentials, cookies, verification codes, and session
state are never part of the upload inventory.

Upload state is `pending`, `uploading`, `uploaded`, or `failed`, separately from
validation state (`matched`, `needs_review`, or `incomplete`). A manifest reporting
a match is only a candidate: the archive reruns the financial importer's independent
validation with `validateOnly` before recording `matched`. If that validation
fails, the archive still preserves all available files and records `needs_review`.
The raw manifest remains unchanged as source evidence; its reported status does
not override the independently checked database status. This validation does not
write payment, order, or advertising records. The database records
attempt counts, a safe error summary, and upload completion time. Existing run
checkpoints and alerts handle retry/recovery; the feature adds no scheduler or
separate queue. An interrupted upload can retry the same immutable snapshot.

S3 writes happen outside database transactions. A snapshot is marked uploaded only
after its artifact upload finishes. The payment's source reference changes with
the verified financial import in a short PostgreSQL transaction, so failed uploads
or invalid captures cannot point current financial totals at partial evidence.
If upload succeeds but a later database operation fails, the files remain in S3
and the operation can resume. This is recoverable work, not a cross-system atomic
transaction. Older local path references remain during the transition.

Staging rollout: apply migrations through `0045`, configure the
dedicated uploader, verify one payment from EC2, and then archive the existing
validated snapshots. Verify the six object sizes/checksums and database references.
Keep each affected account's weekly schedule disabled while reviewing the result. This rollout does
not deploy or enable production services.

The maintenance CLI archives snapshots already referenced by imported payments.
Preview one payment from backend cwd (no S3 or snapshot-reference writes):

```sh
npm run ezcater:archive:staging -- --account rusty_taco --payment-id 17167301
```

Add `--upload` to archive that payment and attach its source reference. After the
single-payment check, archive all imported snapshots for that account:

```sh
npm run ezcater:archive:staging -- --account rusty_taco --all-imported --upload
```

`--account ACCOUNT_KEY` is required even for preview and `--all-imported`; neither
mode searches other accounts. Use another configured key only after its imported
evidence and recipient mapping are ready. Preview is read-only but requires access
to staging PostgreSQL and the retained local artifacts.

The CLI loads `staging.env`, requires verified recipient mappings for the chosen
account, and checks
the retained files against the existing imported snapshot's exact hashes before
writing. Complete imported snapshots must include all six files. Upload success
attaches a source reference to the existing verified payment without changing its
financial values. A missing or changed source requires review; this maintenance
command does not choose replacement financial evidence automatically.

### Staging financial storage

`financials/paymentStorage.service.ts` imports only complete, matched schema-v2 account
snapshots, or supported legacy Rusty schema-v1 snapshots, without reconciliation
warnings. It validates real filesystem paths and manifest/order account ownership,
then independently checks IDs, workbook/order
mappings, counts, summary rows, advertising arithmetic, and decimal payout sums
before opening the database transaction. Invalid files leave previously verified
database records intact.

PostgreSQL stores payment headers/totals and evidence references in
`ezcater_portal_payments`, payment/order identifiers and financial rows in
`ezcater_portal_payment_orders`, and advertising charges in
`ezcater_portal_payment_ad_spend`. Source row numbers, the local snapshot path,
retrieval timestamps, and hashes of the JSON/NDJSON evidence link records back to
their artifacts. Financial source cells use explicit allowlists. Customer names,
delivery addresses, driver/account details, and full food-item/modifier payloads
remain in the private scratch files and uploaded S3 source snapshots; they are
not copied into these financial tables.

Monetary values use exact decimal strings in the importer and `NUMERIC(20,2)` in
PostgreSQL. One transaction replaces the current verified financial snapshot for
an `(account_key,payment_id)` pair and its child rows, so readers do not see mixed snapshots.
An older source `fetchedAt` is rejected before it can replace newer imported data.
An exact reimport with unchanged source hashes is a no-op, preserving the existing
rows and update timestamps. A newer valid snapshot replaces the payment instead
of multiplying its totals; previous source snapshots remain on disk and, when
uploaded, in S3. Invalid or
stale source files pause the run as `needs_review`; **Resume run** requests a fresh
snapshot while retaining previously verified financial records.
Preserve the account/payment/payment-item relationship rather than deduplicating
orders globally. Backend maintenance callers must pass the account explicitly:

```ts
connectionAction(accountKey, actorId, action, input);
importFinancialSnapshot(directory, { accountKey, validateOnly: true });
prepareSourceSnapshot(directory, paymentId, accountKey);
archiveSourceSnapshot(directory, { accountKey, paymentId, runId });
listFinancialPayments(accountKey, limit);
financialPaymentDetail(accountKey, paymentId);
```

These are service signatures, not commands to run as part of viewing the page.
Archival and a non-validation import perform the opt-in writes described above.

Separate orchestration tables hold settings, runs, payment checkpoints, worker
heartbeats, and alerts. They contain job metadata, not complete order payloads.
Migration `0044` adds `ezcater_portal_source_snapshots` and nullable
`source_snapshot_id` references on `ezcater_portal_payments` and
`ezcater_portal_run_payments`. The snapshot table records payment/snapshot identity,
verified brand/store association, S3 location, local source path, file inventory,
manifest checksum, independent upload/validation status, and retry timestamps.
The source table preserves history while the payment reference identifies the
snapshot supporting its current financial values.

All nine tables remain: three financial tables plus
`ezcater_portal_settings`, `ezcater_portal_runs`, `ezcater_portal_run_payments`,
`ezcater_portal_worker`, `ezcater_portal_alerts`, and
`ezcater_portal_source_snapshots`. `0045` adds account ownership to every table
except the shared worker table. S3 does not replace their query,
checkpoint, or notification responsibilities. No customer, food-item, or modifier
tables are added; source detail remains in the retained files.

### Adding another portal account

The UI discovers accounts from the server registry; the worker iterates that
registry. There is no two-brand enum or separate dashboard/worker implementation
to extend. To commission a future account:

1. Add a reviewed `config/accounts.ts` entry with a stable unique `key`, display `label`,
   `brandKey`, `credentialPrefix`, and verified `expectedPortalAccountId` when known.
   Keys must satisfy the database's lowercase identifier format. Do not rename an
   existing key to represent another login; history and identity pins use that key.
2. Add the matching `<prefix>_email` and `<prefix>_password` entries to the private
   credential file. Restart API and worker with the same registry and state root.
   Settings rows are created lazily for configured accounts with schedule/email
   disabled; another schema migration is not needed just to add an account.
3. Connect the selected account or use the stopped-process browser workflow.
   Confirm the returned portal identity and bind the expected ID before enabling
   recurring work. Inspect a small payment-sent-date sample and its reconciliation.
4. Verify payment recipient IDs, order caterer/store IDs and workbook store numbers
   against the application store registry. Add explicit entries under that account
   in `PORTAL_RECIPIENTS`; never infer a brand from a name or login alone. Accounts
   without verified mappings retain the `unmapped` behavior described above.
5. Validate account separation, dry-run results and any required S3 checks. Configure
   that account's schedule/timezone and notification recipients explicitly, then
   enable only the reviewed operations. Existing accounts keep their own settings.

Separate logins can still expose overlapping upstream stores/payments. Review
coverage during onboarding: account-scoped IDs preserve source ownership and do
not automatically deduplicate overlapping business activity across logins.

### Durable staging workflow QA — September 14, 2026

The completed backend checks passed: 55 TypeScript tests and 19 Python tests,
backend source-only TypeScript checking, and ESLint. Live local API checks returned
401 for anonymous access, 403 for a database viewer even with an admin-role JWT,
403 for an untrusted Origin, and 400 for invalid date ranges.

The shared connection was connected. Staging contained 20 payments, 69 orders,
and 15 advertising rows totaling $18,629.22. Exact reimport left existing rows
unchanged. A paused live extraction resumed from 19 of 20 payments to a successful
20 of 20. Live transaction-pooler checks confirmed portal-operation mutual
exclusion and refusal of a second worker. The final dashboard reported the worker
online, schedule disabled, and zero open alerts. No email notification was sent.

A read-only local Chrome check confirmed the connected page, online worker,
disabled schedule, 20 rendered payment rows, and visible controls after correcting
the page's styling for the existing application theme. No JavaScript runtime errors
were reported. Six missing shared layout logo assets generated resource errors;
these did not prevent the operations page from rendering. Jobs had completed by
the browser check, so changing live progress was verified by the backend run checks
above rather than observed during that browser pass. No form was submitted or job
queued by the browser check.

These results cover the local staging account/date and workflow tested. They do
not establish all-brand coverage, deployment readiness, or uninterrupted future
authentication.

### Historical extraction QA — September 14, 2026

The following results describe the original local extraction pilot, before durable
jobs and database import. They are not live verification of the new scheduler,
worker, migrations, or PostgreSQL import workflow.

Payment sent date September 8, 2026: all 20 accessible payments extracted, 69
distinct orders, 281 food line items. Total payments: $18,629.22. All 20 payout
reconciliations matched to the cent; all order numbers/IDs/store mappings matched.
All 69 current order caterer-total-due values also matched the payment rows in this
sample (that is an observed result, not an assumption for future runs). No positive
food totals lacked line items. This validates this sent date/account, not all dates
or all brands. Earlier failed development runs remain marked incomplete and must
not be ingested. Twenty focused tests passed (17 Python and 3 TypeScript).
Live local endpoint checks also passed: anonymous 401, viewer 403, cross-origin
403, invalid payment ID 400, admin listing 20 payments, and admin extraction of
all five orders in payment 17167301 with matched reconciliation. The local page
returned 200. Frontend and backend source-only TypeScript checks passed.

## Local launch

Use backend cwd and `APP_ENV=staging`. Load `staging.env` through the existing
loader with the intended staging PostgreSQL configuration. Set
`EZCATER_PORTAL_ENABLED=true` for the API and worker and apply the five staging
migrations listed above. For this pilot start `createApp()` directly on
127.0.0.1:4001, omitting unrelated scheduler startup and cache warmers. Set
`CORS_ORIGIN=http://localhost:3000`.
Start frontend with `NEXT_PUBLIC_BACKEND_ORIGIN=http://127.0.0.1:4001` and
`NEXT_PUBLIC_BYPASS_AUTH=false`, `npm run dev -- --port 3000`.
Run the dedicated worker in a separate process from backend cwd:

```sh
npm run ezcater:worker:staging
```

For a single scheduler/queue cycle, processing at most one queued run before exit:

```sh
npm run ezcater:worker:staging -- --once
```

The script loads `staging.env` through the existing loader. Because that file
overrides shell values, ensure it enables the connector and targets the intended
staging database. Keep unrelated application schedulers disabled. A running API
alone does not process ezCater jobs; the separate worker must remain running.
Default scheduling and email notifications remain disabled until explicitly
configured. No AWS/VPS service, system cron, production menu, or deployment is
created by these commands.

Run through tsx: the Python file is source-adjacent and is not copied by tsc;
do not deploy the dist build until packaging/runtime dependencies are addressed.

## Historical login QA and remaining work

Local checks on September 11, 2026: live HTTP email/password login reached the
email challenge; pending state was saved encrypted for staging admin user 1.
Nine focused tests passed. Frontend typecheck and backend source-only typecheck
passed. Normal backend typecheck was blocked by an existing unrelated TypeScript
file under backend scratch outside rootDir. The page returned HTTP 200; real local
API checks returned 401 for anonymous, 403 for a viewer, 200 for admin status, and
403 for a cross-site start request.

September 14 live test completed using the same visible SeleniumBase/Chrome setup
as Toast with a separate `scratch/ezcater-chrome-profile`. The HTTP login attempt
had encountered an HTTP 400 on a password form containing a CAPTCHA field. Browser
login successfully reached email verification. The user entered the code, and the
helper submitted it and obtained the authenticated portal session. The helper
passed the session to HTTP requests with the browser's user agent and encrypted
the session for local staging admin user 1.

The report test found 20 payments for September 8, generated/downloaded payment
17167301, and validated an 8,612-byte workbook containing `Order Data` and
`Ad Spend Data`. After Chrome closed, an independent process loaded the saved
encrypted session and successfully queried the portal identity over HTTP.
The saved `remember_contact_code` cookie expires October 14, 2026, 17:25:26 UTC;
this establishes cookie lifetime, not a guarantee against earlier reauthentication.
The checkbox for remembering the MFA device was not confirmed selected in this
test. Preserve that distinction from the portal's 30-day remember cookie.

Historical pilot helper: `scratch/ezcater_financial_scraper/browser_test.py` with
`scratch/ezcater-browser-venv/bin/python`. Result metadata is saved in
`scratch/ezcater_financial_scraper/browser-test-result.json`. The workbook bytes
were validated in memory, not retained or imported. Browser-assisted connection
is still local. That pilot used the manual helper; the current Connect button
queues the HTTP → SeleniumBase fallback described under Login and verification.
`src/scripts/ezcater_browser_login.py` remains an offline commissioning option.

Focused local test commands from backend cwd:

```sh
npm run test:ezcater-portal
python3 -m unittest discover -s src/services/ezcaterPortal/tests -p 'test_*.py'
```

The existing `CI` workflow runs these isolated TypeScript and Python tests under
its `backend` job, alongside the daily sales/report parity tests, on pull requests
and pushes to `dev`. Each suite has a clearly named step. Tests require no AWS,
portal, or database credentials. The production deployment's existing parity
check remains unchanged. Current durable-workflow results are listed
in the dedicated staging QA section; earlier login/extraction results are historical.
Production remains outside this work. A future design would need dedicated
capability/account ownership, managed session keys, production storage/retention
controls, Python packaging, rate limits, safe observability, and source correction/
fresh-report detection. PostgreSQL checkpoints and advisory locks support the
current shared staging worker; they are not a production deployment.

## S3 archival QA — September 15, 2026

Migration `0044` was applied to the database configured by `staging.env`.
128 TypeScript tests, 21 Python tests, and the existing four daily-report parity
tests passed. Backend build/typecheck/lint and frontend build/typecheck passed.
An integration check exercised real staging SQL for all 20 imported payments with
120 mocked S3 PUT receipts (934,479 source bytes), then attached all 20 source
references within a fully rolled-back transaction. All captures independently
validated and mapped to Rusty. Financial row counts stayed 20 payments, 69 orders,
15 advertising rows; fingerprints excluding only the new source reference were
identical before and after attachment, including financial update timestamps.
No mock upload rows or references were committed.

Live S3 permission/checksum verification remains pending. The attempted isolated
EC2 test was blocked before transferring data because explicit approval is needed
to send source/customer files and staging/uploader credentials to that host.
No source files were uploaded during this QA, no production database was changed,
and no production service or weekly schedule was enabled. Local evidence and all
credentials remain uncommitted. S3 upload success is not claimed by the mock test.

## Separate-account commissioning QA — September 15, 2026

Migration `0045_ezcater_portal_accounts.sql` was applied to staging. The current
Dunn login was verified against portal account ID `945312`, separately from
Rusty's `943610`. The initial Hastings payment `17207491` reconciled one order
and $66.42.

A live inventory contained 1,459 Dunn payment headers across 30 observed
recipients. Commissioning examined the latest payment for each recipient and
verified all 30 recipient identities against payment, order and workbook/store
evidence; those 30 reviewed pairs were added to the Dunn recipient registry.
This is coverage of the observed recipients and their sampled payments, not a
full historical payment/order backfill or a guarantee about future recipients.

Twenty-nine sampled payments reconciled, containing 47 orders and 3 advertising
rows totaling $5,894.28. Davenport store `220`, payment `16853001`, remains
`needs_review`: its adjustment's actual paid amount is $21.95 while the workbook
reports $42.14. That exception is retained for review and is not treated as a
matched financial import. The result does not waive reconciliation checks for
later runs.

The 29 matched samples were imported into staging and imported again to verify
idempotency: payment rows, child records and update timestamps stayed unchanged.
Rusty's 20 existing payments totaling $18,629.22 stayed unchanged. Account-specific
dashboard queries and a cross-account payment lookup were checked against staging.
Dunn scheduling and email delivery remain disabled; configure its own recipients
and schedule explicitly before enabling them. No historical bulk backfill ran.

The source API returned one adjustment as `1.759999999999998`. For JSON numeric
values only, both parsers tolerate at most $0.000000001 of representation noise
around a cent. Raw source values and checksums are preserved. Text amounts and
meaningful fractional cents remain strict; no tolerance hides the workbook/payout
mismatch. Davenport was recaptured with all six artifacts and both linked orders,
marked `needs_review`, and left out of financial imports.

No Dunn S3 upload is claimed by these identity, mapping and extraction checks.
The archive workflow still requires explicit upload enablement and separate
verification of objects/checksums. Unknown or newly appearing recipient mappings
continue to use the `unmapped` handling above.

# Existing VPS browser infrastructure

Browser fallback can now use the existing `rusty-plum-host.service`, running as
`opsgui` with `.venv-plum`, Chrome and the VNC desktop (`DISPLAY=:1`). Do not install
a second browser stack in the backend container. HTTP scraping stays in the
backend; only browser login/verification uses the host bridge.

Set these server-only values in `/opt/gcp-analytics/backend.env` (and the worker's
environment). Use the same private Docker-to-host address used for Plum/Toast:

```dotenv
EZCATER_BROWSER_HOST_URL=http://<existing-host-address>:8787/ezcater_browser_login
EZCATER_BROWSER_HOST_ENABLED=true
EZCATER_BROWSER_HOST_TOKEN=<one-random-shared-token-at-least-32-characters>
EZCATER_PORTAL_PYTHON=python3
```

The deployment workflow copies `ezcater_browser_host.py`, `scraping/browser_login.py` and
`scraping/portal_http_worker.py` to the host. The existing installer copies the enable flag and token
into the root-only host environment file and restarts the existing service.
No ezCater passwords or AWS keys need to be copied into that host environment.
Keep port 8787 private to the host/backend network; do not expose it publicly.
The bearer token protects credentials/cookies on this new endpoint; HTTP is
appropriate only over that private same-host connection (use TLS otherwise).

Profiles live under `/home/opsgui/chrome-profiles/ezcater/<account-key>` and are
separate from Toast and Plum. Host account identities use the same registry and overrides as TypeScript.
The website's verification code is forwarded to that same browser. CAPTCHA
still requires an operator on the existing VNC desktop. Sessions expire after
15 minutes, including when the backend disappears. Host restarts require a new
Connect attempt; previously saved backend cookies are unaffected.

Without a host URL, local staging retains the direct SeleniumBase subprocess.
Production-mode Node will not silently attempt to launch a local Chrome.
The backend Docker image now includes Python for standard-library HTTP extraction
and packages the adjacent Python modules in `dist`.

The opt-in production worker and persistent mounts are now defined in
`deploy/ezcater.compose.yml`. Deployment does not apply migrations or enable
schedules. Follow the rollout guide; never use `APP_ENV=staging` against production.

Offline bridge test: `python3 -m unittest discover -s plum_scraping/scripts -p
test_ezcater_browser_host.py` from the repository root. It uses harmless Python
subprocesses, not a real portal login. Validate a real Connect/code/CAPTCHA cycle
on the VPS before enabling scheduled scraping.
