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
