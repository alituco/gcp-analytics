# ezCater operations frontend

Admin-only ezCater operations at `/admin/ezcater-connection`, explicitly enabled by the backend in staging or production. This follows the existing feature layout used by `cogsModel`, `dataValidation`, and the sales dashboards.

## Structure

- `pages/admin/ezcater-connection.tsx`: thin route entry retaining `ContentLayout`.
- `index.ts`: public dashboard export.
- `api/types.ts`: public account metadata, dashboard, settings, run, and action-response contracts.
- `api/ezcaterPortalApi.ts`: authenticated account discovery, account-scoped dashboard GET, and action POST transport.
- `hooks/useEzcaterDashboard.ts`: polling, form state, mutation handling, notices, and date-range validation.
- `utils/dashboardPolling.ts`: worker presentation and activity/deadline-based dashboard refresh scheduling.
- `components/EzcaterOperationsDashboard.tsx`: admin guard, account discovery and selector, and a dashboard mounted separately for each selected account.
- `components/ConnectionPanel.tsx`: connection, worker status, and email verification.
- `components/SchedulePanel.tsx`: independent weekly scrape and dry-run schedules (day, time, timezone, enabled).
- `components/NotificationsPanel.tsx`: notification recipients, test email, and delivery history.
- `components/RunControls.tsx`: manual imports and immediate dry runs; recurring dry-run scheduling is in Settings.
- `components/RunHistory.tsx`: progress, cancellation, and resume actions.
- `components/AlertsPanel.tsx`: unresolved alerts and acknowledgement.
- `components/SourceUploadsPanel.tsx`: upload readiness and snapshot counts.
- `components/PaymentsTable.tsx`: imported payment summaries.
- `components/EzcaterOperationsDashboard.module.css`: original page styles scoped to the dashboard, including extracted child panels.
- `constants.ts`, `utils/accounts.ts`, and `utils/formatters.ts`: defaults, account selection, control classes, Phoenix date and currency formatting.

## Behavior preserved

The landing view is a concise overview: connection/worker status, latest
non-dry-run scrape, next queued scrape or weekly schedule, and latest outcome.
Dry runs remain in History and never replace the latest imported-scrape result.
Run scrape, History (including alerts), Payments, and Settings are separate
in-page views. Connection controls are opened from Manage connection. Switching
views preserves form state; switching accounts retains the existing unsaved-change
confirmation. Unresolved alert counts remain visible on the overview.

Payment names are drill-down controls. Selecting one opens a modal containing
its payment totals, all stored order financial rows, and any advertising rows.
The detail endpoint is admin-only, account-scoped and uncached. It intentionally
does not expose local paths, file hashes, raw rows, or customer data.
When a connection reports `verification_required`, Overview replaces “Manage
connection” with “Enter verification code”; that opens the existing backend-only
verification form. Enabled notification recipients are also emailed by the worker.

Connect queues HTTP login with automatic SeleniumBase fallback in the worker.
`connecting` and `verifying` show progress; `browser_attention_required` asks the
operator to complete a CAPTCHA/prompt in the scraper machine's same browser.
Email codes entered here are submitted by the worker to whichever login transport
is waiting. Successful authentication automatically resumes that account's paused
runs. Disconnect suppresses automatic recovery until Connect is clicked again.

The staging selector now includes Mooyah alongside Rusty Taco and Dunn Brothers.
Use `/admin/ezcater-connection?account=mooyah` to open it directly. The shared UI
does not activate Mooyah in sales reports or grant non-admin access.

Only administrators load `GET /api/admin/ezcater-portal/accounts`. Its public `{ key, label, brandKey }` records populate the selector; adding another backend account requires no new UI branch. The initial `?account=dunn_brothers` preference is accepted only when the key appears in that list. Without a valid preference, Rusty Taco is selected when available, otherwise the first configured account.

Every dashboard and action request requires the explicit account key and uses `/api/admin/ezcater-portal/:accountKey/:action`. Dashboard responses must include matching `account` metadata. The hook prevents overlapping reads/writes, ignores responses superseded by mutations, and aborts polling and pending mutation responses on unmount. Each account dashboard is keyed by account key, so switching clears form values, verification codes, notices, and old account data before the new dashboard loads.

When the backend idle scheduler is enabled, `worker.state` distinguishes `idle`,
`starting`, `working`, and `offline`. Healthy idle workers allow Connect and Run
even when their last heartbeat is old. The frontend makes no automatic requests
while idle or hidden: authentication itself queries the database, so cached
dashboard responses would still keep it awake. Opening the page, returning to a
visible/focused tab, changing views, selecting Refresh, and completing actions
refresh the dashboard. Ready queued/running jobs, active login challenges,
working workers, and pending deliverable notifications refresh every five
seconds while visible. Future queued jobs wait until `notBefore`; the worker's
`nextWakeAt` also sets a local refresh timer. Those internal wake deadlines are
not shown in product text. Notification retry deadlines are supplied through
`nextWakeAt`, rather than treating historical failures as active forever.

Actions that wake the worker and scheduled wake deadlines allow up to two
minutes of fast polling for the response to catch up; observing active work
ends this grace period, and completion returns the UI to idle. A worker stuck
in `starting` also has a two-minute polling limit. An unchanged past wake
deadline cannot restart that window repeatedly. Without `worker.state`, the
existing five-second polling and Online/Offline controls remain in effect,
allowing the backend feature flag to be rolled back independently.

Offline workers with queued jobs or stale login challenges get at most two
minutes of recovery polling. Repeated dashboard fetch failures have the same
limit, even if the last successful response showed a working worker. After
that window, automatic reads stop, including cached wake/job deadlines;
Refresh, focus, visibility, or an action starts a fresh bounded attempt.
A successful response restores normal activity and healthy idle deadline
scheduling. Superseded mutation reads are ignored rather than counted as errors.

The account selector is disabled during mutations and also checks the immediate mutation guard. Switching with unsaved schedule or email changes requires confirmation to discard them; cancelling retains the current account and edits. Polling preserves unsaved edits. Verification codes are also cleared after submission or connection-state changes. This frontend stores no credentials, cookies, or verification codes in browser persistence and has no credential-entry fields.

The admin route, action payloads, 31-day payment-sent date limit, previous Monday–Sunday default, and scheduled dry-run behavior remain. Mutation responses retain connection status even when HTTP fails, so verification/reconnect requirements remain visible. Account names identify connection controls, extraction actions, notification recipients, and success notices. Backend workflow documentation is in `gcp-backend/src/services/ezcaterPortal/README.md`.

Click an order number in payment details to expand its financial breakdown, including tips, rewards, discounts and adjustments. Net earnings remain independent of cash payout timing. The API sends only allowlisted financial amounts, not customer data.

`npm run test:ezcater-portal` runs the API, utility, connection-control, polling/timer and financial-breakdown tests in both CI and the production deployment gate.

## Checks

From `gcp-frontend`:

```sh
node --import tsx --test src/features/ezcaterPortal/api/ezcaterPortalApi.test.ts src/features/ezcaterPortal/utils/*.test.ts
npm run typecheck
npm run lint
npm run build
```

The unit tests mock HTTP and do not sign in, send emails, scrape, upload files, or modify databases.
