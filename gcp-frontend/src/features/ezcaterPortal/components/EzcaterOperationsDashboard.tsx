import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { fetchAccounts } from "../api/ezcaterPortalApi";
import type { PortalAccount } from "../api/types";
import { useEzcaterDashboard } from "../hooks/useEzcaterDashboard";
import { inputClass, timezone } from "../constants";
import { initialAccount } from "../utils/accounts";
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
        PostgreSQL and preserve source files in S3 when uploads are enabled.
        Each account has its own connection, schedule, and notification
        settings, shared by administrators.
      </p>
      <p className="mt-2 text-xs text-gray-400">
        Updates every 5 seconds · Times shown in {timezone}
      </p>
      <AccountOperations />
    </main>
  );
}

/** Only mounted after the administrator check, before any portal requests. */
function AccountOperations() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<PortalAccount[] | null>(null);
  const [selected, setSelected] = useState<PortalAccount | null>(null);
  const [accountError, setAccountError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetchAccounts(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setAccounts(next);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setAccountError(
            error instanceof Error
              ? error.message
              : "Unable to load ezCater accounts.",
          );
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (accounts && router.isReady && !selected)
      setSelected(initialAccount(accounts, router.query.account));
  }, [accounts, router.isReady, router.query.account, selected]);

  if (accountError)
    return (
      <p role="alert" className="mt-4 text-red-300">
        {accountError}
      </p>
    );
  if (accounts?.length === 0)
    return (
      <p role="status" className="mt-6">
        No ezCater accounts are configured.
      </p>
    );
  if (!accounts || !selected)
    return (
      <p role="status" className="mt-6">
        Loading ezCater accounts…
      </p>
    );

  return (
    <AccountDashboard
      key={selected.key}
      account={selected}
      accounts={accounts}
      onSelect={setSelected}
    />
  );
}

function AccountDashboard({
  account,
  accounts,
  onSelect,
}: {
  account: PortalAccount;
  accounts: PortalAccount[];
  onSelect: (account: PortalAccount) => void;
}) {
  const model = useEzcaterDashboard(account.key, account.label);
  const { dashboard, error, pollError, notice } = model;
  return (
    <div>
      <label className="mt-6 block text-sm">
        ezCater account
        <select
          className={inputClass}
          value={account.key}
          disabled={!!model.busy}
          onChange={(event) => {
            const next = accounts.find(
              (item) => item.key === event.target.value,
            );
            if (!next || next.key === account.key || model.isMutationPending())
              return;
            if (
              model.hasUnsavedChanges() &&
              !window.confirm(
                `Discard unsaved schedule or email changes for ${account.label} and switch to ${next.label}?`,
              )
            )
              return;
            onSelect(next);
          }}
        >
          {accounts.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <h2 className="mt-6 text-lg font-semibold">{account.label} operations</h2>
      <p className="mt-2 text-sm text-gray-400">
        Connections, extractions, schedules, and emails below apply to{" "}
        {account.label}.
        {model.busy
          ? " Finish the current request before switching accounts."
          : ""}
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
          Loading {account.label} staging operations…
        </p>
      )}

      <div className="operations-grid mt-8 grid gap-6 lg:grid-cols-2">
        <ConnectionPanel
          accountLabel={account.label}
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
          accountLabel={account.label}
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
        accountLabel={account.label}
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
        accountLabel={account.label}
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
    </div>
  );
}
