# ezCater operations frontend

Admin-only staging operations at `/admin/ezcater-connection`. This follows the existing feature layout used by `cogsModel`, `dataValidation`, and the sales dashboards.

## Structure

- `pages/admin/ezcater-connection.tsx`: thin route entry retaining `ContentLayout`.
- `index.ts`: public dashboard export.
- `api/types.ts`: existing dashboard, settings, run, and action-response contracts.
- `api/ezcaterPortalApi.ts`: authenticated dashboard GET and action POST transport.
- `hooks/useEzcaterDashboard.ts`: polling, form state, mutation handling, notices, and date-range validation.
- `components/EzcaterOperationsDashboard.tsx`: existing admin guard and page composition.
- `components/ConnectionPanel.tsx`: connection, worker status, and email verification.
- `components/SchedulePanel.tsx`: weekly schedule settings.
- `components/NotificationsPanel.tsx`: notification recipients, test email, and delivery history.
- `components/RunControls.tsx`: manual imports and immediate/scheduled dry runs.
- `components/RunHistory.tsx`: progress, cancellation, and resume actions.
- `components/AlertsPanel.tsx`: unresolved alerts and acknowledgement.
- `components/SourceUploadsPanel.tsx`: upload readiness and snapshot counts.
- `components/PaymentsTable.tsx`: imported payment summaries.
- `components/EzcaterOperationsDashboard.module.css`: original page styles scoped to the dashboard, including extracted child panels.
- `constants.ts` and `utils/formatters.ts`: existing defaults, control classes, Phoenix date and currency formatting.

## Behavior preserved

Only administrators poll the backend. The hook polls every five seconds, prevents overlapping reads/writes, ignores responses superseded by mutations, and aborts polling on unmount. Unsaved schedule and notification edits are preserved. Verification codes are cleared after submission or connection-state changes; no browser session or secrets are persisted by this frontend.

The route, API endpoints, request payloads, staging restrictions, 31-day payment-sent date limit, previous Monday–Sunday default, and scheduled dry-run behavior are unchanged. Mutation responses retain connection status even when HTTP fails, so verification/reconnect requirements remain visible.

This refactor introduces no database, worker, authentication, or upload-policy changes. Backend workflow documentation is in `gcp-backend/src/services/ezcaterPortal/README.md`.

## Checks

From `gcp-frontend`:

```sh
node --import tsx --test src/features/ezcaterPortal/api/ezcaterPortalApi.test.ts src/features/ezcaterPortal/utils/formatters.test.ts
npm run typecheck
npm run lint
npm run build
```

The unit tests mock HTTP and do not sign in, send emails, scrape, upload files, or modify databases.
