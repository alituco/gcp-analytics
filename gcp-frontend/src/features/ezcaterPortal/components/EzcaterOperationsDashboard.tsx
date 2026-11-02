import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { fetchAccounts } from "../api/ezcaterPortalApi";
import type { PortalAccount } from "../api/types";
import { useEzcaterDashboard } from "../hooks/useEzcaterDashboard";
import { inputClass } from "../constants";
import { initialAccount } from "../utils/accounts";
import { ConnectionPanel } from "./ConnectionPanel";
import { SchedulePanel } from "./SchedulePanel";
import { SourceUploadsPanel } from "./SourceUploadsPanel";
import { NotificationsPanel } from "./NotificationsPanel";
import { RunControls } from "./RunControls";
import { AlertsPanel } from "./AlertsPanel";
import { RunHistory } from "./RunHistory";
import { PaymentsTable } from "./PaymentsTable";
import { ScrapeOverview } from "./ScrapeOverview";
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
      <h1 className="mt-6 text-2xl font-semibold">ezCater connection</h1>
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
  const [page, setPage] = useState("overview");
  const model = useEzcaterDashboard(account.key, account.label);
  const { dashboard, error, pollError, notice } = model;
  const openPage = (next: string) => {
    setPage(next);
    model.refresh();
  };
  return (
    <div>
      {dashboard?.readOnly && (
        <p className="mt-4 text-sm text-amber-300">
          Read-only production preview. Settings, history and payments are live
          database data; browser connection status is local to this machine.
          Saving and scraping are disabled.
        </p>
      )}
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
      <nav className={styles.navigation} aria-label="ezCater views">
        {[
          ["overview", "Overview"],
          ["run", "Run scrape"],
          ["history", "History"],
          ["payments", "Payments"],
          ["settings", "Settings"],
        ].map(([key, label]) => (
          <button
            key={key}
            aria-current={page === key ? "page" : undefined}
            onClick={() => openPage(key)}
          >
            {label}
          </button>
        ))}
        <button disabled={!!model.busy} onClick={model.refresh}>
          Refresh
        </button>
      </nav>
      {page === "connection" && (
        <button className="underline mt-4" onClick={() => openPage("overview")}>
          ← Overview
        </button>
      )}
      {pollError && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-amber-600 p-4 text-sm text-amber-300"
        >
          {pollError} Displayed data may be out of date.{" "}
          {dashboard && !dashboard.worker.state
            ? "Retrying automatically."
            : "Select Refresh to try again."}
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
          Loading {account.label} operations…
        </p>
      )}

      {page === "overview" && dashboard && (
        <ScrapeOverview
          dashboard={dashboard}
          status={model.status}
          open={openPage}
        />
      )}
      {page === "connection" && (
        <div className="mt-6">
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
        </div>
      )}
      {page === "settings" && (
        <div className="mt-6">
          <SchedulePanel
            accountLabel={account.label}
            dashboard={model.dashboard}
            settings={model.settings}
            settingsDirty={model.settingsDirty}
            updateSettings={model.updateSettings}
            busy={model.busy}
            request={model.request}
          />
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
        </div>
      )}
      {page === "run" && (
        <RunControls
          accountLabel={account.label}
          dashboard={model.dashboard}
          busy={model.busy}
          request={model.request}
          dates={model.dates}
          setDates={model.setDates}
          dryRun={model.dryRun}
          setDryRun={model.setDryRun}
          invalidDates={model.invalidDates}
          rangeDays={model.rangeDays}
        />
      )}

      {page === "history" && (
        <>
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
        </>
      )}
      {page === "payments" && <PaymentsTable dashboard={model.dashboard} />}
    </div>
  );
}
