import { useEffect, useRef, useState } from "react";
import type { Dashboard, Settings } from "../api/types";
import { fetchDashboard, postAction } from "../api/ezcaterPortalApi";
import { initialSettings, timezone } from "../constants";
import { previousWeek } from "../utils/formatters";

/** Mount this hook in a component keyed by accountKey: form state belongs to one account. */
export function useEzcaterDashboard(accountKey: string, accountLabel: string) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const settingsDirtyRef = useRef(false);
  const [dates, setDates] = useState(previousWeek);
  const [busy, setBusy] = useState("");
  const mutationBusy = useRef(false);
  const mutationVersion = useRef(0);
  const activeController = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailRecipients, setEmailRecipients] = useState("");
  const emailDirty = useRef(false);
  const [dryRun, setDryRun] = useState(false);
  const [runLater, setRunLater] = useState(false);
  const [runDate, setRunDate] = useState("");
  const [runTime, setRunTime] = useState("10:00");
  const [runTimezone, setRunTimezone] = useState(timezone);

  useEffect(() => {
    const controller = new AbortController();
    activeController.current = controller;
    let pending = false;
    async function poll() {
      if (pending || mutationBusy.current) return;
      pending = true;
      const version = mutationVersion.current;
      try {
        const next = await fetchDashboard(accountKey, controller.signal);
        if (controller.signal.aborted || version !== mutationVersion.current)
          return;
        setDashboard(next);
        setPollError("");
        if (!settingsDirtyRef.current) setSettings(next.settings);
        if (!emailDirty.current && next.notifications) {
          setEmailEnabled(next.notifications.enabled);
          setEmailRecipients(next.notifications.recipients.join("\n"));
        }
      } catch (e) {
        if (!controller.signal.aborted && version === mutationVersion.current)
          setPollError(
            e instanceof Error
              ? e.message
              : "Unable to refresh the staging dashboard.",
          );
      } finally {
        pending = false;
      }
    }
    void poll();
    const interval = window.setInterval(() => void poll(), 5000);
    return () => {
      window.clearInterval(interval);
      controller.abort();
      activeController.current = null;
    };
  }, [accountKey]);

  useEffect(() => {
    if (dashboard?.connection.status !== "verification_required") setCode("");
  }, [dashboard?.connection.status]);

  function updateSettings(patch: Partial<Settings>) {
    settingsDirtyRef.current = true;
    setSettingsDirty(true);
    setSettings((old) => ({ ...old, ...patch }));
  }

  async function request(action: string, input: object = {}, key = action) {
    const controller = activeController.current;
    if (
      mutationBusy.current ||
      !dashboard ||
      !controller ||
      controller.signal.aborted
    )
      return;
    mutationBusy.current = true;
    mutationVersion.current++;
    setBusy(key);
    setError("");
    setNotice("");
    try {
      const { ok, result: next } = await postAction(
        accountKey,
        action,
        input,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (next.status && ["start", "verify", "disconnect"].includes(action))
        setDashboard((old) =>
          old
            ? {
                ...old,
                connection: {
                  status: next.status!,
                  checkedAt: new Date().toISOString(),
                },
              }
            : old,
        );
      if (!ok || next.error)
        throw new Error(next.error || "The request could not be completed.");
      if (action === "settings") {
        settingsDirtyRef.current = false;
        setSettingsDirty(false);
        setDashboard((old) =>
          old ? { ...old, settings: input as Settings } : old,
        );
        setNotice(`${accountLabel} staging schedule saved.`);
      } else if (action === "notifications") {
        emailDirty.current = false;
        setNotice(
          `${accountLabel} notification recipients saved. Check the email readiness status below.`,
        );
      } else if (action === "test-email") {
        setNotice(
          `${accountLabel}: ${next.message || "Test email queued. Check Email history for delivery status."}`,
        );
      } else if (action === "cancel-dry-run") {
        setNotice(`${accountLabel} dry run cancelled before starting.`);
      } else if (action === "runs") {
        setNotice(
          `${accountLabel} extraction queued${next.runId ? ` · Run ${next.runId}` : ""}. You can close this page; the staging worker will continue the job.`,
        );
      } else if (action === "resume") {
        setNotice(
          `${accountLabel} run queued to resume. Progress will update automatically.`,
        );
      } else if (action === "acknowledge") {
        const { alertId } = input as { alertId: string };
        setDashboard((old) =>
          old
            ? {
                ...old,
                alerts: old.alerts.map((alert) =>
                  alert.id === alertId
                    ? { ...alert, resolvedAt: new Date().toISOString() }
                    : alert,
                ),
              }
            : old,
        );
        setNotice(
          `${accountLabel} alert acknowledged. Any paused run still needs attention.`,
        );
      } else {
        setNotice(
          `${accountLabel}: ${
            next.message ||
            (action === "disconnect"
              ? "Staging connection cleared."
              : "Connection updated.")
          }`,
        );
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof Error
            ? e.message
            : "Unable to reach the backend. Please try again.",
        );
    } finally {
      if (!controller.signal.aborted) {
        if (
          action === "verify" ||
          action === "start" ||
          action === "disconnect"
        )
          setCode("");
        mutationVersion.current++;
        mutationBusy.current = false;
        setBusy("");
      }
    }
  }

  const status = dashboard?.connection.status || "unknown";
  const activeAlerts =
    dashboard?.alerts.filter((alert) => !alert.resolvedAt) || [];
  const rangeDays =
    (Date.parse(dates.endDate) - Date.parse(dates.startDate)) / 86400000 + 1;
  const invalidDates =
    !Number.isFinite(rangeDays) || rangeDays < 1 || rangeDays > 31;

  return {
    accountLabel,
    isMutationPending: () => mutationBusy.current,
    hasUnsavedChanges: () => settingsDirtyRef.current || emailDirty.current,
    dashboard,
    status,
    busy,
    request,
    code,
    setCode,
    remember,
    setRemember,
    settings,
    settingsDirty,
    updateSettings,
    emailEnabled,
    setEmailEnabled,
    emailRecipients,
    setEmailRecipients,
    emailDirty,
    dates,
    setDates,
    dryRun,
    setDryRun,
    runLater,
    setRunLater,
    runDate,
    setRunDate,
    runTime,
    setRunTime,
    runTimezone,
    setRunTimezone,
    invalidDates,
    rangeDays,
    activeAlerts,
    error,
    pollError,
    notice,
  };
}

export type EzcaterDashboardState = ReturnType<typeof useEzcaterDashboard>;
