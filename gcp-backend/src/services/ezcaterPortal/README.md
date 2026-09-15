# ezCater portal operations — staging

Page: `/admin/ezcater-connection`. Backend: `/api/admin/ezcater-portal/:action`.

## Scope and decisions

This is an admin-only, shared ezCater connection with persistent extraction jobs,
an opt-in weekly schedule, financial imports into staging PostgreSQL, and opt-in
source-file retention in S3. A separate
local worker processes jobs; closing the operations page does not stop a queued or
running job. Database checkpoints survive API/worker restarts, while the worker
machine retains the local source artifacts and encrypted session. Uploaded source
snapshots also survive loss of that machine.

This work supports staging S3 uploads without deploying production services and
must not run against production.
It does not mutate ezCater orders, access a mailbox, or create application accounts.
Data extraction uses authenticated HTTP GraphQL and XLSX downloads. Authentication
may require the existing visible-browser helper when HTTP login is challenged;
order/payment extraction continues over HTTP after browser authentication.
Existing application login reads staging's users/store authorization tables.

Enabled only when `APP_ENV=staging` AND `EZCATER_PORTAL_ENABLED=true`.
The page has a direct URL for this pilot; it is not in the production menu.
The backend checks the user's current active database record and exact admin role,
not just frontend visibility or the JWT's role. POST also requires an allowed
Origin, JSON content type and a custom header to prevent cross-site submissions.
Apply the four staging migrations in order from `src/migrations/`: `0041`
(financial tables), `0042` (durable jobs), `0043` (notifications and dry runs), and
`0044` (source snapshots and references). The dashboard and worker require all
four. These additions are separate from the official ezCater API ingestion
tables. S3 routing requires a verified brand/store mapping; unknown stores must
be reviewed before they can be placed under a brand.

## Login and verification

Python 3 standard-library worker handles the normal HTTP login forms, redirects,
and cookies. The verified source challenge is `/u/mfa-email-challenge` with
`code`, hidden `state`, `rememberBrowser=true`, and `action=default`.
Fresh hidden tokens come from the server, not historical HAR replay.
Users enter codes on the page; credentials are read from the backend file only.
No email-code bypass or automated inbox reading. Unsupported challenges and
HTTP access failures stop. At most five code attempts per challenge; local
challenge expiry is ten minutes. Start requests have a sixty-second cooldown.

Remember is selected by default but only posted when the source form contains
the checkbox. A captured remember cookie expires after thirty days; this is not
a guarantee of thirty days without reauthentication. Connected means identity
was verified at that point, not that the remote session is perpetually valid.

The worker never starts login or requests a verification email automatically.
Expired authentication pauses a run as `needs_verification` and creates a persistent
alert. Use **Connect ezCater** or **Reconnect ezCater**, then enter the emailed code.
A successful verification on the page requeues runs waiting for verification.
For an unsupported browser challenge, finish authentication with the existing
secure browser helper on the worker machine, then use **Resume run** on the page.
Coordinate this manual helper with the local worker so both do not write the
shared session at once. Never paste cookies, passwords, or session exports into
the operations page. The Connect button itself remains HTTP-only.

## Storage and secrets

Set `EZCATER_PORTAL_CREDENTIALS_FILE` to the env-format file with `email` and
`password` (default `../scratch/ezcater_cred.env`, relative to backend cwd).
Set `EZCATER_PORTAL_STATE_DIR` if needed; default is
`../scratch/ezcater-portal-private`, gitignored. All administrators and the worker
use one shared encrypted session, `portal.enc`, with the local `encryption.key`.
The API and worker must use the same private state directory and staging database.
Pending forms and cookies are AES-256-GCM encrypted, atomically saved, mode 0600,
under a mode-0700 directory. The random local key is also mode 0600 in that folder.
This protects accidental disclosure, NOT compromise of the laptop/OS account.
Any future production design needs externally managed session keys and deployment
controls; this implementation is deliberately gated to staging.
The password and entered code are not added to the session state. The worker
communicates via private subprocess pipes; stderr is not forwarded. No cookies,
form tokens or signed report URLs are returned to the browser or application logs.
Clearing the shared connection deletes `portal.enc` for all administrators. It
does not revoke remote ezCater sessions, delete downloaded records, or remove
staging financial records and job history.
No request body logging may be added to these endpoints.

### Explicit adoption of a legacy local session

Old `admin-<user-id>.enc` files are not loaded automatically. To reuse a previously
verified pilot connection, explicitly call `adoptLegacySession(userId)` from
`connection.service.ts` with staging enabled and the original state directory/key.
The helper copies that legacy file to `portal.enc` only when no shared session
exists; it preserves the original and never overwrites an existing shared session.
A missing source is a no-op, so check the dashboard after adoption. This is a local
upgrade operation, not a public API action or automatic worker startup behavior.

Example from backend cwd, for the previously verified staging admin 1:

```sh
APP_ENV=staging EZCATER_PORTAL_ENABLED=true node --import tsx -e '
require("./src/config/loadEnvironment").loadEnvironment();
require("./src/services/ezcaterPortal/connection.service").adoptLegacySession(1)
  .catch(() => { console.error("Legacy session adoption failed."); process.exitCode = 1; });
'
```

## Operations page and durable jobs

The page polls `GET /api/admin/ezcater-portal/dashboard` every five seconds without
overlapping requests. It shows the shared connection, worker heartbeat, saved
schedule, run progress/history, unacknowledged alerts, imported payment totals,
and aggregate source snapshot upload counts. Upload counts include historical
snapshots, independently of their reconciliation result. The page exposes no
local source paths, customer payloads, or signed S3 download links.
Unsaved schedule edits are retained during polling. Verification codes stay in
transient form state and are cleared after submission.

**Queue extraction** accepts an inclusive range of 1–31 **payment SENT dates**.
This is not an order event-date filter. The API returns HTTP 202 with a durable run
ID; the worker discovers all payments for each date, extracts them sequentially,
validates each snapshot, and imports its financial records. The page may close
after the queue request completes. When the worker is offline, jobs remain queued.
Submitting the same range/trigger while a matching run is queued, running, or
paused returns the existing run ID instead of creating another active run.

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
and connection lock to coordinate shared session writes between the API and worker.
Session-scoped advisory locks are not used across pooled transactions.

The worker records a heartbeat every 15 seconds; the dashboard reports offline
after 90 seconds without a current heartbeat. On worker restart, abandoned
`running` jobs return to `queued` and resume from saved checkpoints. Bounded retries
apply to recognized transient portal errors; authentication and reconciliation
problems require attention rather than an automatic login loop.

### Weekly schedule

The saved schedule is **disabled by default**, initially Monday at 10:00 in
`America/Phoenix`. Administrators can change weekday, local time, timezone, and
enabled state on the page. Each scheduled slot processes payments **SENT during
the previous complete Monday–Sunday calendar week** in the selected schedule
timezone. Order event dates and the payment's accounting-period dates do not
determine that selection.

First enable, re-enable, or an enabled schedule change sets the cursor to the most
recent slot. The first new run is therefore a future slot; enabling scheduling
does not launch an unexpected historical run. Use a manual date range for earlier
payments. Once enabled, missed slots during worker downtime are caught up from the
saved cursor, with a unique schedule slot preventing duplicate scheduled runs.
Disabling the schedule prevents new scheduled work; existing queued/running jobs
remain in the queue. The separate ezCater worker evaluates this schedule; no system
cron job or other application's scheduler is enabled by this feature.

### Persistent alerts and optional staging email

Verification, reconciliation, failed runs, and worker recovery create database
alerts. **Acknowledge** hides an alert from the active dashboard without resuming
its run or deleting its history. Successful completion resolves that run's alerts.
The local alert record exists even when email delivery is disabled or fails.

Apply `0043_ezcater_notifications_dry_runs.sql` before using these controls.
Email is opt-in through **Email notifications** on `/admin/ezcater-connection`.
Admins enable delivery, edit recipients (one per line or comma-separated, maximum
20), and save settings in the staging database. **Send test email** queues a test
for the worker. The existing SES SMTP transport requires `SES_SMTP_USERNAME` and
`SES_SMTP_PASSWORD` in `staging.env`; host/from overrides are optional. Restart
the API and worker after changing environment variables. Existing global email
delivery restrictions/allowlists still apply; this feature does not change them.

The page shows missing configuration and email history. Enabling notifications
requeues unresolved, unacknowledged local alerts. Manual connection failures and
verification challenges also create alerts, not just scheduled run failures.
Repeated polling does not resend the same active incident. SMTP failures retry
up to three attempts, five minutes apart; missing configuration does not consume
attempts. Sent means SMTP accepted the message, not guaranteed inbox delivery.
Delivery is at-least-once: a process/database failure after SMTP acceptance can
cause a duplicate. Messages contain a controlled issue summary and run ID, never
a verification code, cookie, password, or financial attachment. Local page links
in these staging emails require access to the laptop running the app.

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
`scratch/ezcater-portal-private/runs/<run-id>/dry-run.json`. Successful dry runs
can send a completion email; failures and verification needs use normal alerts.
It does not insert/update payments, payment orders, or advertising-spend rows.

September 14 staging QA: 63 TypeScript tests passed and both frontend and backend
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
share the encrypted connection described above.

`financial.py` follows the same relationships as the portal's "Orders in this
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
`scratch/ezcater-portal-private/payments/<payment-id>/<snapshot-id>/`

The snapshot ID is a timestamp/random suffix generated by extraction; it is
distinct from the durable job's UUID. Legacy pilot snapshots remain under
`admin-<user-id>/payments/`; existing imports and saved evidence are retained.

| File                  | Contents                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payment.json`        | Payment ID, recipient/store, sent/period dates, amount and method                                                                                 |
| `payment.xlsx`        | Original financial report bytes                                                                                                                   |
| `workbook.json`       | Every sheet/column from the workbook, including source summary rows                                                                               |
| `orders.ndjson`       | One row per payment/order link: payment item ID, amount paid, complete financial report row and selected order detail with nested items/modifiers |
| `reconciliation.json` | Counts, order payouts, advertising, payment amount, difference and warnings                                                                       |
| `manifest.json`       | Schema version, run ID, retrieval timestamps, expected/saved order counts, complete/incomplete status and reconciliation result                   |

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
per payment, not concatenate every run. The relationship key is payment ID plus
payment item ID. Do not globally deduplicate by order number: an order can appear
in multiple payouts/adjustments. This v1 flags repeated order numbers within one
payment for review instead of guessing an allocation.

Order details are the portal's **current state at retrieval**, while the financial
row describes the particular payment. They are not guaranteed to be an as-of-payment
snapshot of the order. Null customer fields mean unavailable, not a parser failure.
No order item sum is substituted for the official payout/fee figures. This checks
payment arithmetic and mapping, not the correctness of ezCater's commission contract.

### S3 source snapshots

`sourceSnapshots.service.ts` tracks and uploads the six artifacts listed above,
including the original XLSX and all available order/customer detail. Each new
capture has its own S3 prefix, so later captures preserve previous evidence:

```text
s3://<bucket>/raw/landing/ezcater/<brand>/financials/payment_id=<payment-id>/snapshot_id=<snapshot-id>/
```

Verified Rusty Taco store mappings use the `rusty_taco` prefix. The shared portal
account is not itself proof of brand ownership. Unknown or conflicting mappings,
including recipients missing from the application's Rusty store registry, retain
their evidence under `unmapped` with no application store association. They need
review before they can be attributed to Rusty. A later mapping change cannot move
an existing snapshot implicitly; capture a new snapshot after resolving it.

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

Staging rollout: apply `0044` after the existing three migrations, configure the
dedicated uploader, verify one payment from EC2, and then archive the existing
validated snapshots. Verify the six object sizes/checksums and database references.
Keep the weekly schedule disabled while reviewing the result. This rollout does
not deploy or enable production services.

The maintenance CLI archives snapshots already referenced by imported payments.
Preview one payment from backend cwd (no S3 or snapshot-reference writes):

```sh
npm run ezcater:archive:staging -- --payment-id 17167301
```

Add `--upload` to archive that payment and attach its source reference. After the
single-payment check, archive all imported snapshots:

```sh
npm run ezcater:archive:staging -- --all-imported --upload
```

The CLI loads `staging.env`, requires verified Rusty recipient mappings, and checks
the retained files against the existing imported snapshot's exact hashes before
writing. Complete imported snapshots must include all six files. Upload success
attaches a source reference to the existing verified payment without changing its
financial values. A missing or changed source requires review; this maintenance
command does not choose replacement financial evidence automatically.

### Staging financial storage

`financialStorage.service.ts` imports only complete, matched schema-v1 snapshots
without reconciliation warnings. It independently checks IDs, workbook/order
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
a payment and all of its child rows, so readers do not see mixed snapshots.
An older source `fetchedAt` is rejected before it can replace newer imported data.
An exact reimport with unchanged source hashes is a no-op, preserving the existing
rows and update timestamps. A newer valid snapshot replaces the payment instead
of multiplying its totals; previous source snapshots remain on disk and, when
uploaded, in S3. Invalid or
stale source files pause the run as `needs_review`; **Resume run** requests a fresh
snapshot while retaining previously verified financial records.
Preserve the payment ID/payment-item ID
relationship rather than deduplicating orders globally.

Separate orchestration tables hold settings, runs, payment checkpoints, worker
heartbeats, and alerts. They contain job metadata, not complete order payloads.
Migration `0044` adds `ezcater_portal_source_snapshots` and nullable
`source_snapshot_id` references on `ezcater_portal_payments` and
`ezcater_portal_run_payments`. The snapshot table records payment/snapshot identity,
verified brand/store association, S3 location, local source path, file inventory,
manifest checksum, independent upload/validation status, and retry timestamps.
The source table preserves history while the payment reference identifies the
snapshot supporting its current financial values.

All eight existing tables remain: three financial tables plus
`ezcater_portal_settings`, `ezcater_portal_runs`, `ezcater_portal_run_payments`,
`ezcater_portal_worker`, and `ezcater_portal_alerts`. S3 does not replace their query,
checkpoint, or notification responsibilities. No customer, food-item, or modifier
tables are added; source detail remains in the retained files.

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
`EZCATER_PORTAL_ENABLED=true` for the API and worker and apply the four staging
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

Local helper: `scratch/ezcater_financial_scraper/browser_test.py` with
`scratch/ezcater-browser-venv/bin/python`. Result metadata is saved in
`scratch/ezcater_financial_scraper/browser-test-result.json`. The workbook bytes
were validated in memory, not retained or imported. Browser-assisted connection
is still a local helper; the web page's Connect button remains HTTP-only.

Focused local test commands from backend cwd:

```sh
npm run test:ezcater-portal
python3 -m unittest discover -s src/services/ezcaterPortal -p 'test_*.py'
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
