# ezCater financial scraper rollout

This uses the existing VPS, backend image, PostgreSQL, SES SMTP, S3 uploader,
and `rusty-plum-host.service` browser infrastructure. No new AWS role,
EventBridge scheduler, Chrome installation or VNC desktop is needed.

## Before production activation

1. Back up the production database. Apply the feature migrations **0041–0048**
   in order using the existing migration process, skipping those already applied.
   Stop old ezCater workers while changing the account keys. This PR does not
   apply migrations or copy staging records into production.
2. Put the six brand credentials (`rusty_email/password`, `dunn_email/password`,
   `mooyah_email/password`) in
   `/opt/gcp-analytics/ezcater-config/credentials.env`, root-owned mode 0600
   inside the mode-0700 directory. Never put the file in Git or image layers.
3. Configure `/opt/gcp-analytics/backend.env`:

   ```dotenv
   APP_ENV=production
   EZCATER_PORTAL_ENABLED=true
   EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=false
   EZCATER_PORTAL_PUBLIC_URL=https://<actual-website-host>
   EZCATER_BROWSER_HOST_ENABLED=true
   EZCATER_BROWSER_HOST_URL=http://host.docker.internal:8787/ezcater_browser_login
   EZCATER_BROWSER_HOST_TOKEN=<same-random-token-at-least-32-characters>
   EZCATER_PORTAL_PYTHON=python3
   EZCATER_FINANCIALS_UPLOAD_ENABLED=true
   EZCATER_FINANCIALS_UPLOADER_S3_BUCKET=gcp-lake-dev
   EZCATER_FINANCIALS_UPLOADER_AWS_REGION=us-west-1
   EZCATER_FINANCIALS_UPLOADER_AWS_ACCESS_KEY_ID=<dedicated-uploader-key>
   EZCATER_FINANCIALS_UPLOADER_AWS_SECRET_ACCESS_KEY=<dedicated-uploader-secret>
   ```

   Keep the existing production `DATABASE_URL`, SES SMTP and email-delivery
   configuration. Do not use `APP_ENV=staging` against production.
   The Docker override supplies persistent state/credentials paths automatically.
   The host installer copies the browser token, enabled flag, and optional
   account identity overrides from backend.env into its private EnvironmentFile.
   Keep port 8787 private to the host/container network, not public.

4. Confirm all three accounts' **scrape and dry-run schedules are disabled**.
   New accounts default to disabled; migration preserves existing settings.
   Check them explicitly if upgrading an existing connector.
5. Merge/deploy after review. The existing workflow runs parity and ezCater tests,
   installs the bridge alongside Plum/Toast, then applies the additive
   `deploy/ezcater.compose.yml` override. It starts a supervised
   `ezcater-worker` using the same image/env as the backend.
   With the feature flag absent/false, no ezCater worker starts.

## Mandatory live smoke test before schedules

This test is **not yet completed for this revision**. SSH from the current laptop
was blocked by host-key verification. Verify the server fingerprint and establish
SSH trust first; never disable host-key checking to get around it.

1. Open `/admin/ezcater-connection` as an administrator. Confirm worker online.
2. Enable alerts for the desired account and send a test email. Confirm the email
   links to the actual website, not localhost.
3. Connect through HTTP; exercise browser fallback with a fresh test connection.
   Enter the email verification code on the website. If CAPTCHA is required, use
   the existing opsgui desktop. Never send codes or cookies to logs.
4. Run a dry run for a narrow known payment-sent date range, then a real scrape.
   Verify payment/order counts, net earnings, and each of the six source-file
   receipts (XLSX, payment JSON, workbook JSON, order NDJSON, reconciliation,
   manifest). Customer data belongs in restricted raw storage, not logs.
5. Check the archive bucket/prefix is the mapped brand:
   `s3://gcp-lake-dev/raw/landing/ezcater/<brand>/financials/`.
   Confirm the dedicated uploader succeeds from the allowed VPS source IP.
   Unmapped recipients stay under `unmapped/financials/` pending review.
6. Retry the same capture: counts must not duplicate. Check the order breakdown
   includes tips, rewards, adjustments and net earnings independently of payout
   timing.
7. With no scrape running and schedules still off, stop just the ezCater worker.
   After about 3–4 minutes verify the API sends one offline incident to each
   account's configured recipients. Restart it and confirm the incident resolves.
8. Only after that evidence is reviewed, enable each desired weekly scrape/dry-run
   schedule and choose its day/time in Settings.

## Operations

- API and worker share `/var/lib/gcp-analytics/ezcater` on the host, mounted at
  `/var/lib/ezcater`. Encrypted sessions, local encryption keys, retained captures
  and run artifacts survive container replacement. Back this directory up securely.
  Local encryption does not protect against a compromised host/root user.
- Browser profiles stay under
  `/home/opsgui/chrome-profiles/ezcater/<account-key>`, separate from Plum/Toast.
- The worker validates credentials, database schema, Python and production settings
  at startup. Docker restarts an exited worker; its healthcheck detects stale
  heartbeats. **Docker does not automatically restart an unhealthy-but-live process.**
- The API independently checks the worker heartbeat every minute (three-minute
  threshold/startup grace). It handles only worker-offline emails; the worker
  retains connection/scrape alerts. Notifications must be enabled per account.
  This does not monitor a total VPS/API/SMTP outage; external uptime monitoring
  would be required for that.
- Logs contain allowlisted account/run/payment IDs, stage and error code only.
  No raw exceptions, credentials, cookies, codes or customer payloads.
- Scheduling/queue concurrency is unchanged: one worker, sequential scrapes.
- To turn off this feature, set `EZCATER_PORTAL_ENABLED=false` and run the
  deployment script. It stops the old ezCater worker without deleting evidence.
  Do not roll database migrations back blindly.

## Optional idle worker scheduling

`EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED` is a separate opt-in from the portal
feature flag. The deployment script reads its persistent value from `backend.env`
and supplies the same value to both the API and worker. An absent setting defaults
to `false`; invalid values or duplicate entries stop deployment before any container
is changed. Inherited shell values cannot override the persisted setting. This
release does not activate it on the VPS or change credentials, schedules,
recipients, or AWS resources.

When enabled, the worker waits locally between real work: configured schedule
times, queued retry deadlines, login/action wake requests, or a six-hour database
reconciliation. The reconciliation covers changes made outside the API and
recovery from an interrupted producer. API actions publish durable wake markers
under the shared `worker-control/wake` directory. A UUID identifies each request;
acknowledging captured requests cannot remove a later request for the same account.
Markers use atomic rename and filesystem synchronization. A one-second local
directory scan supplements filesystem watch events, so losing an event does not
leave an action waiting until the next reconciliation.
If the API's publication connection drops, it publishes another wake after its
action settles. If the API also crashes before that finalizer, durable queued work
remains and the six-hour reconciliation covers this combined failure.

Worker liveness also stays local. Each worker instance has a private Unix socket
and its own heartbeat file under `worker-control`, with a 30-second heartbeat and
a three-minute stale threshold. A fresh file alone is insufficient: the socket
must respond, so a crashed process cannot look healthy until its file ages out.
A duplicate live worker is rejected without modifying the original worker's files.
Ownership uses a listening socket separately from health: a paused process or
stale heartbeat cannot admit a second daemon. Relative socket addresses support
long local checkout prefixes while keeping the socket on the same shared volume;
if neither address fits the Unix limit, startup requires a shorter shared state path.
If two new workers register at exactly the same time, admission fails closed;
one or both may exit and be restarted by the supervisor. Run one worker service.
Stale instance files never overwrite a replacement's status. The directory is mode
0700, and wake files, heartbeat files, and sockets are mode 0600.

The Docker healthcheck uses this local liveness when the flag is enabled. The API
monitor retains its three-minute startup grace and one-minute checks, but a healthy
unchanged worker causes no database query after one startup reconciliation. That
initial reconciliation clears any legacy offline incident without a local marker;
lock contention or database failure leaves a marker for a later retry. Offline or
unreadable local health must persist across observations for three minutes before
the existing notification/delivery path runs. A brief socket timeout followed by
recovery creates no incident or polling SQL. Offline delivery retries continue
after that grace; recovery resolves the incident once. A local incident marker
preserves recovery across API restarts. If the filesystem cannot store that marker,
the API retains recovery in memory and startup reconciliation covers its restart.
With the flag disabled, the existing SQL healthcheck and monitor remain in use.
Local health proves worker process responsiveness; it does not prove that an
external portal, SMTP server, or database is available for the next job.

To activate after staging verification, set exactly one entry in
`/opt/gcp-analytics/backend.env`:

```dotenv
EZCATER_PORTAL_IDLE_SCHEDULER_ENABLED=true
```

Then run the existing deployment script:

```bash
cd /opt/gcp-analytics
bash deploy/deploy_ezcater.sh
```

Use this script for subsequent deployments and rollback; it parses only the
allowlisted flag and never sources or prints `backend.env`. The persisted value
survives unattended deployments. When changing modes, deploy during a quiet window
with no active login or scrape. After pulling images, the script stops API and
worker together before recreating either, preventing old API actions from reaching
a new idle worker without a wake request. This creates a brief API outage during
mode changes.

After startup, deployment verifies the actual flag on both containers, checks the
API's local `/api/health`, and waits for worker Docker health. It fails on missing,
stopped, mismatched, or unhealthy services. Readiness waits are bounded to 240
seconds by default, including timeouts for Docker inspection/exec calls; the
`GCP_EZCATER_HEALTH_TIMEOUT_SECONDS` override allows 1–600 seconds. The checks print
only generic status and the selected boolean, never container environments or
credentials. Worker health uses the filesystem in idle mode and the existing SQL
check in legacy mode. The script never runs the worker's job-processing entry point
as a health probe.

Validate a manual action, scheduled run, queued retry, and worker crash/restart in
staging; verify queued requests remain after a crash and that a healthy idle
worker/API/healthcheck does not issue heartbeat or polling SQL. Verify offline
alerts and recovery with the same recipients as before. No live sends or schedule
changes are part of these unit tests. Roll back by changing the same `backend.env`
entry to `false` and rerunning the script; both running flags are verified after
recreation. Retained captures and wake files stay on disk.
An unhealthy-but-live container still requires operator action: Docker's healthcheck
does not itself restart it.

### Production operations workflow

The manual **ezCater production operations** workflow runs on the existing VPS
runner. Select the `prod` branch and supply the full SHA of the successfully
deployed release as `expected_release_sha`. Start with `action=inspect`; the
workflow verifies the checkout, immutable image IDs, persisted/runtime flags,
read-only database aggregates, local worker health, and saved connection status.
It does not expose credentials, cookies, contact addresses, or source records.

Use `action=enable` to persist the flag atomically and recreate API and worker
together. Activation requires a quiet window: no queued/running jobs, active login,
resumable verification run, or schedule/email due in the next 30 minutes. Failed
activation restores the previous persisted value and attempts the same coordinated
deployment again, while still marking the operation failed. `action=disable`
performs the guarded reverse transition. Both workflows share a non-cancelling
deployment concurrency group.

The optional `verify_wake=true` check requires a healthy idle worker and an empty
wake queue. It publishes one wake marker without creating a job or calling a
business action, then verifies acknowledgment, return to idle, and unchanged
financial, run, schedule, and notification aggregates. This proves the production
wake path; it does not test an external portal login or scrape. Close ezCater tabs
and compare sparse snapshots more than five minutes apart to verify the idle
worker's SQL heartbeat stays unchanged while its local health remains fresh.

## Code boundaries and tests

- `config/accounts.json`: shared TS/Python account registry; identity overrides use the
  same names on both paths.
- `jobs/portalOperations.service.ts`: orchestration and safe dashboard/payment responses.
- `repositories/ezcaterJobs.repo.ts`: job/settings/read SQL and locking.
- `jobs/legacySnapshots.service.ts`: legacy local-file discovery.
- `financials/snapshotValidation.service.ts`: validation/reconciliation without DB writes.
- `repositories/ezcaterFinancials.repo.ts`: transactional persistence/read SQL.
- `financials/paymentStorage.service.ts`: compatibility facade.
- `jobs/workerMonitor.service.ts`: independent API-side liveness alerts.

CI on PRs and dev/prod pushes runs backend ezCater, Python extraction, Python
host-bridge and frontend ezCater tests. Production image/deploy jobs depend on
the feature tests and the existing daily-sales/report parity tests.
Unit tests use synthetic fixtures, never real login credentials or live uploads.
`deployment.test.ts` is included in the existing backend ezCater test glob and
exercises the deployment script with temporary files and fake Docker/sudo commands.
