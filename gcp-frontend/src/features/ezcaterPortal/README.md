# ezCater operations frontend

Admin-only staging operations at `/admin/ezcater-connection`. This follows the existing feature layout used by `cogsModel`, `dataValidation`, and the sales dashboards.

## Structure

- `pages/admin/ezcater-connection.tsx`: thin route entry retaining `ContentLayout`.
- `index.ts`: public dashboard export.
- `api/types.ts`: public account metadata, dashboard, settings, run, and action-response contracts.
- `api/ezcaterPortalApi.ts`: authenticated account discovery, account-scoped dashboard GET, and action POST transport.
- `hooks/useEzcaterDashboard.ts`: polling, form state, mutation handling, notices, and date-range validation.
- `components/EzcaterOperationsDashboard.tsx`: admin guard, account discovery and selector, and a dashboard mounted separately for each selected account.
- `components/ConnectionPanel.tsx`: connection, worker status, and email verification.
- `components/SchedulePanel.tsx`: weekly schedule settings.
- `components/NotificationsPanel.tsx`: notification recipients, test email, and delivery history.
- `components/RunControls.tsx`: manual imports and immediate/scheduled dry runs.
- `components/RunHistory.tsx`: progress, cancellation, and resume actions.
- `components/AlertsPanel.tsx`: unresolved alerts and acknowledgement.
- `components/SourceUploadsPanel.tsx`: upload readiness and snapshot counts.
- `components/PaymentsTable.tsx`: imported payment summaries.
- `components/EzcaterOperationsDashboard.module.css`: original page styles scoped to the dashboard, including extracted child panels.
- `constants.ts`, `utils/accounts.ts`, and `utils/formatters.ts`: defaults, account selection, control classes, Phoenix date and currency formatting.

## Behavior preserved

Only administrators load `GET /api/admin/ezcater-portal/accounts`. Its public `{ key, label, brandKey }` records populate the selector; adding another backend account requires no new UI branch. The initial `?account=dunn_brothers` preference is accepted only when the key appears in that list. Without a valid preference, Rusty Taco is selected when available, otherwise the first configured account.

Every dashboard and action request requires the explicit account key and uses `/api/admin/ezcater-portal/:accountKey/:action`. Dashboard responses must include matching `account` metadata. The hook polls every five seconds, prevents overlapping reads/writes, ignores responses superseded by mutations, and aborts polling and pending mutation responses on unmount. Each account dashboard is keyed by account key, so switching clears form values, verification codes, notices, and old account data before the new dashboard loads.

The account selector is disabled during mutations and also checks the immediate mutation guard. Switching with unsaved schedule or email changes requires confirmation to discard them; cancelling retains the current account and edits. Polling preserves unsaved edits. Verification codes are also cleared after submission or connection-state changes. This frontend stores no credentials, cookies, or verification codes in browser persistence and has no credential-entry fields.

The admin route, action payloads, staging restrictions, 31-day payment-sent date limit, previous Monday–Sunday default, and scheduled dry-run behavior remain. Mutation responses retain connection status even when HTTP fails, so verification/reconnect requirements remain visible. Account names identify connection controls, extraction actions, notification recipients, and success notices. Backend workflow documentation is in `gcp-backend/src/services/ezcaterPortal/README.md`.

## Checks

From `gcp-frontend`:

```sh
node --import tsx --test src/features/ezcaterPortal/api/ezcaterPortalApi.test.ts src/features/ezcaterPortal/utils/*.test.ts
npm run typecheck
npm run lint
npm run build
```

The unit tests mock HTTP and do not sign in, send emails, scrape, upload files, or modify databases.
