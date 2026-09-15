import Link from "next/link";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { useEzcaterDashboard } from "../hooks/useEzcaterDashboard";
import { timezone } from "../constants";
import { ConnectionPanel } from "./ConnectionPanel";
import { SchedulePanel } from "./SchedulePanel";
import { SourceUploadsPanel } from "./SourceUploadsPanel";
import { NotificationsPanel } from "./NotificationsPanel";
import { RunControls } from "./RunControls";
import { AlertsPanel } from "./AlertsPanel";
import { RunHistory } from "./RunHistory";
import { PaymentsTable } from "./PaymentsTable";
import styles from "./EzcaterOperationsDashboard.module.css";

export default function EzcaterOperationsDashboard() {
  const { checking, user } = useRequireAuth();
  const model = useEzcaterDashboard(!checking && user?.role === "admin");
  const { dashboard, error, pollError, notice } = model;
  if (checking)
    return <div className="p-6 animate-pulse">Loading connection…</div>;
  if (user?.role !== "admin")
    return <div className="p-6">Administrators only.</div>;
  return (
    <main className={styles.dashboard}>
      <Link href="/app/analytics" className="text-sm text-gray-400">
        ← Analytics
      </Link>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">ezCater operations</h1>
        <span className="rounded-full border border-amber-500 px-3 py-1 text-xs text-amber-300">
          Staging only
        </span>
      </div>
      <p className="mt-2 text-sm text-gray-400">
        Import payment reports, orders, fees, and reconciliation into staging
        PostgreSQL and preserve source files in S3 when uploads are enabled. The
        connection and schedules are shared by administrators.
      </p>
      <p className="mt-2 text-xs text-gray-400">
        Updates every 5 seconds · Times shown in {timezone}
      </p>
      {pollError && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-amber-600 p-4 text-sm text-amber-300"
        >
          {pollError} Displayed data may be out of date. Retrying automatically.
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-red-700 p-4 text-sm text-red-300"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="mt-4 rounded-lg border border-gray-600 p-4 text-sm"
        >
          {notice}
        </p>
      )}
      {!dashboard && !pollError && (
        <p role="status" className="mt-6 animate-pulse text-sm">
          Loading staging operations…
        </p>
      )}

      <div className="operations-grid mt-8 grid gap-6 lg:grid-cols-2">
        <ConnectionPanel
          dashboard={model.dashboard}
          status={model.status}
          busy={model.busy}
          request={model.request}
          code={model.code}
          setCode={model.setCode}
          remember={model.remember}
          setRemember={model.setRemember}
        />

        <SchedulePanel
          dashboard={model.dashboard}
          settings={model.settings}
          settingsDirty={model.settingsDirty}
          updateSettings={model.updateSettings}
          busy={model.busy}
          request={model.request}
        />
      </div>

      <SourceUploadsPanel dashboard={model.dashboard} />

      <NotificationsPanel
        dashboard={model.dashboard}
        busy={model.busy}
        request={model.request}
        emailEnabled={model.emailEnabled}
        setEmailEnabled={model.setEmailEnabled}
        emailRecipients={model.emailRecipients}
        setEmailRecipients={model.setEmailRecipients}
        emailDirty={model.emailDirty}
      />

      <RunControls
        dashboard={model.dashboard}
        busy={model.busy}
        request={model.request}
        dates={model.dates}
        setDates={model.setDates}
        dryRun={model.dryRun}
        setDryRun={model.setDryRun}
        runLater={model.runLater}
        setRunLater={model.setRunLater}
        runDate={model.runDate}
        setRunDate={model.setRunDate}
        runTime={model.runTime}
        setRunTime={model.setRunTime}
        runTimezone={model.runTimezone}
        setRunTimezone={model.setRunTimezone}
        invalidDates={model.invalidDates}
        rangeDays={model.rangeDays}
      />

      <AlertsPanel
        dashboard={model.dashboard}
        activeAlerts={model.activeAlerts}
        busy={model.busy}
        request={model.request}
      />

      <RunHistory
        dashboard={model.dashboard}
        status={model.status}
        busy={model.busy}
        request={model.request}
      />

      <PaymentsTable dashboard={model.dashboard} />
    </main>
  );
}
