import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
  Card,
  Form,
  Modal,
  OverlayTrigger,
  Spinner,
  Table,
  Tooltip,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { fetchStores, type Store } from "@/src/lib/api/stores";

import {
  getRustyPlumSettings,
  putRustyPlumStoreComp,
  putRustyPlumSettings,
} from "../api/rustyPlumDailySalesApi";
import type { RustyPlumSettingsPutBody } from "../api/types";
import { useRustyPlumDailySales } from "../hooks/useRustyPlumDailySales";
import {
  getPlumIngestionSettings,
  putPlumIngestionSettings,
} from "@/src/features/plumIngestionSettings/api/plumIngestionSettingsApi";
import type { PlumIngestionSettingsPutBody } from "@/src/features/plumIngestionSettings/api/types";

function displayValue(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return "-";
  }
  return String(value);
}

function isValidEmail(value: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function formatTimestamp(value: string | null): string {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function runStatusVariant(
  status: string,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "succeeded") return "success";
  if (status === "running" || status === "queued") return "warning";
  if (status === "failed") return "danger";
  return "secondary";
}

function defaultSettings(): RustyPlumSettingsPutBody {
  return {
    storeMode: "include",
    selectedStoreIds: [],
    recipients: [],
    schedule: {
      enabled: false,
      frequency: "daily",
      dayOfWeek: 1,
      dayOfMonth: 1,
      timeLocal: "04:00",
      timezone: "America/Los_Angeles",
      manualSendEnabled: true,
    },
    emailTemplate: {
      subject: "Rusty Taco Daily Reports ({asOf})",
      body: "Attached are the Rusty Taco Daily Sales Report and Rusty Taco Daily Traffic Report for {asOf}. Stores included: {storeCount}.",
    },
  };
}

function defaultIngestionSettings(): PlumIngestionSettingsPutBody {
  return {
    enabled: false,
    scheduleTimeLocal: "01:00",
    scheduleTimezone: "America/Los_Angeles",
    dryRunEnabled: true,
    dryRunTimesLocal: ["17:00", "20:00", "23:00"],
    primaryIngestionTimeLocal: "01:00",
    refreshIngestionTimeLocal: "03:00",
    alertRecipients: [],
  };
}

const US_TIMEZONE_OPTIONS = [
  { value: "America/New_York", label: "America/New_York" },
  { value: "America/Detroit", label: "America/Detroit" },
  { value: "America/Chicago", label: "America/Chicago" },
  { value: "America/Denver", label: "America/Denver" },
  { value: "America/Phoenix", label: "America/Phoenix" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles" },
  { value: "America/Anchorage", label: "America/Anchorage" },
  { value: "America/Adak", label: "America/Adak" },
  { value: "Pacific/Honolulu", label: "Pacific/Honolulu" },
  { value: "America/Puerto_Rico", label: "America/Puerto_Rico" },
] as const;

function normalizeTimezone(value: string) {
  return US_TIMEZONE_OPTIONS.some((tz) => tz.value === value)
    ? value
    : "America/Phoenix";
}

function toSettingsBody(
  payload:
    | RustyPlumSettingsPutBody
    | (RustyPlumSettingsPutBody & { [k: string]: unknown }),
): RustyPlumSettingsPutBody {
  return {
    storeMode: payload.storeMode,
    selectedStoreIds: [...payload.selectedStoreIds],
    recipients: [...payload.recipients],
    schedule: {
      ...payload.schedule,
      timezone: normalizeTimezone(payload.schedule.timezone),
    },
    emailTemplate: {
      subject:
        typeof payload.emailTemplate?.subject === "string" &&
        payload.emailTemplate.subject.trim()
          ? payload.emailTemplate.subject
          : "Rusty Taco Daily Reports ({asOf})",
      body:
        typeof payload.emailTemplate?.body === "string" &&
        payload.emailTemplate.body.trim()
          ? payload.emailTemplate.body
          : "Attached are the Rusty Taco Daily Sales Report and Rusty Taco Daily Traffic Report for {asOf}. Stores included: {storeCount}.",
    },
  };
}

function toIngestionSettingsBody(
  payload: PlumIngestionSettingsPutBody,
): PlumIngestionSettingsPutBody {
  const fallback = defaultIngestionSettings();
  const primaryTime =
    typeof payload.primaryIngestionTimeLocal === "string" &&
    payload.primaryIngestionTimeLocal
      ? payload.primaryIngestionTimeLocal
      : payload.scheduleTimeLocal || fallback.primaryIngestionTimeLocal;
  return {
    enabled: payload.enabled,
    scheduleTimeLocal: primaryTime,
    scheduleTimezone: normalizeTimezone(
      payload.scheduleTimezone || fallback.scheduleTimezone,
    ),
    dryRunEnabled:
      typeof payload.dryRunEnabled === "boolean"
        ? payload.dryRunEnabled
        : fallback.dryRunEnabled,
    dryRunTimesLocal: Array.isArray(payload.dryRunTimesLocal)
      ? [...payload.dryRunTimesLocal]
      : [...fallback.dryRunTimesLocal],
    primaryIngestionTimeLocal: primaryTime,
    refreshIngestionTimeLocal:
      payload.refreshIngestionTimeLocal || fallback.refreshIngestionTimeLocal,
    alertRecipients: Array.isArray(payload.alertRecipients)
      ? [...payload.alertRecipients]
      : [],
  };
}

export default function RustyPlumDailySalesDashboard() {
  const {
    loading,
    trafficPdfLoading,
    pdfLoading,
    manualSendLoading,
    runsLoading,
    error,
    result,
    runs,
    busiDate,
    setBusiDate,
    runReport,
    downloadTrafficPdf,
    downloadPdf,
    sendManual,
    loadRuns,
    setError,
  } = useRustyPlumDailySales();

  const [stores, setStores] = useState<
    Array<{ idNum: number; label: string; comp: boolean }>
  >([]);
  const [storeCompDraftById, setStoreCompDraftById] = useState<
    Record<number, boolean>
  >({});
  const [storeCompInitialById, setStoreCompInitialById] = useState<
    Record<number, boolean>
  >({});
  const [settings, setSettings] =
    useState<RustyPlumSettingsPutBody>(defaultSettings());
  const [ingestionSettings, setIngestionSettings] =
    useState<PlumIngestionSettingsPutBody>(defaultIngestionSettings());
  const [storesLoading, setStoresLoading] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [ingestionSettingsLoading, setIngestionSettingsLoading] =
    useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [storeCompSaving, setStoreCompSaving] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [storeCompMessage, setStoreCompMessage] = useState<string | null>(null);
  const [manualSendMessage, setManualSendMessage] = useState<string | null>(
    null,
  );
  const [recipientInput, setRecipientInput] = useState("");
  const [oneOffRecipientInput, setOneOffRecipientInput] = useState("");
  const [alertRecipientInput, setAlertRecipientInput] = useState("");
  const [dryRunTimeInput, setDryRunTimeInput] = useState("17:00");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const allStoreIds = useMemo(() => stores.map((s) => s.idNum), [stores]);
  const selectedStoreSet = useMemo(
    () => new Set(settings.selectedStoreIds),
    [settings.selectedStoreIds],
  );
  const allStoresSelected = useMemo(
    () =>
      stores.length > 0 &&
      stores.every((store) => selectedStoreSet.has(store.idNum)),
    [selectedStoreSet, stores],
  );

  const effectiveStoreIds = useMemo(() => {
    const selectedSet = new Set(settings.selectedStoreIds);
    return allStoreIds.filter((id) => selectedSet.has(id));
  }, [allStoreIds, settings.selectedStoreIds]);

  const hasStoreCompChanges = useMemo(
    () =>
      stores.some(
        (store) =>
          (storeCompDraftById[store.idNum] ?? store.comp) !==
          (storeCompInitialById[store.idNum] ?? store.comp),
      ),
    [storeCompDraftById, storeCompInitialById, stores],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setStoresLoading(true);
        const list = await fetchStores("rusty_taco");
        if (cancelled) return;
        const parsed = list
          .map((s: Store) => {
            const idNum = Number.parseInt(String(s.store_key), 10);
            if (!Number.isFinite(idNum) || idNum <= 0) return null;
            return {
              idNum,
              label: `${s.display_name} (${s.store_key})`,
              comp: s.comp !== false,
            };
          })
          .filter(
            (x): x is { idNum: number; label: string; comp: boolean } =>
              x !== null,
          )
          .sort((a, b) => a.idNum - b.idNum);
        setStores(parsed);
        const compMap: Record<number, boolean> = {};
        for (const store of parsed) {
          compMap[store.idNum] = store.comp;
        }
        setStoreCompDraftById(compMap);
        setStoreCompInitialById(compMap);
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setSettingsMessage(`Failed to load Rusty stores: ${detail}`);
      } finally {
        if (!cancelled) setStoresLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void loadRuns(10);
  }, [loadRuns]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setSettingsLoading(true);
        const payload = await getRustyPlumSettings();
        if (cancelled) return;
        setSettings(
          toSettingsBody({
            storeMode: "include",
            selectedStoreIds: payload.selectedStoreIds,
            recipients: payload.recipients,
            schedule: payload.schedule,
            emailTemplate: payload.emailTemplate,
          }),
        );
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setSettingsMessage(`Failed to load settings: ${detail}`);
      } finally {
        if (!cancelled) setSettingsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setIngestionSettingsLoading(true);
        const payload = await getPlumIngestionSettings();
        if (cancelled) return;
        setIngestionSettings(
          toIngestionSettingsBody({
            enabled: payload.enabled,
            scheduleTimeLocal: payload.scheduleTimeLocal,
            scheduleTimezone: payload.scheduleTimezone,
            dryRunEnabled: payload.dryRunEnabled,
            dryRunTimesLocal: payload.dryRunTimesLocal,
            primaryIngestionTimeLocal: payload.primaryIngestionTimeLocal,
            refreshIngestionTimeLocal: payload.refreshIngestionTimeLocal,
            alertRecipients: payload.alertRecipients,
          }),
        );
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setSettingsMessage(`Failed to load ingestion settings: ${detail}`);
      } finally {
        if (!cancelled) setIngestionSettingsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (stores.length === 0) return;
    const allowed = new Set(allStoreIds);
    setSettings((prev) => {
      const nextSelected = prev.selectedStoreIds.filter((id) =>
        allowed.has(id),
      );
      if (nextSelected.length === prev.selectedStoreIds.length) {
        return prev;
      }
      return { ...prev, selectedStoreIds: nextSelected };
    });
  }, [stores, allStoreIds]);

  useEffect(() => {
    if (stores.length === 0) return;
    const allowed = new Set(allStoreIds);

    setStoreCompDraftById((prev) => {
      const next: Record<number, boolean> = {};
      for (const store of stores) {
        if (!allowed.has(store.idNum)) continue;
        next[store.idNum] = prev[store.idNum] ?? store.comp;
      }
      return next;
    });
    setStoreCompInitialById((prev) => {
      const next: Record<number, boolean> = {};
      for (const store of stores) {
        if (!allowed.has(store.idNum)) continue;
        next[store.idNum] = prev[store.idNum] ?? store.comp;
      }
      return next;
    });
  }, [stores, allStoreIds]);

  const toggleStore = useCallback((storeId: number) => {
    setSettings((prev) => {
      const selected = new Set(prev.selectedStoreIds);
      if (selected.has(storeId)) {
        selected.delete(storeId);
      } else {
        selected.add(storeId);
      }
      return {
        ...prev,
        selectedStoreIds: [...selected].sort((a, b) => a - b),
      };
    });
  }, []);

  const toggleSelectAllStores = useCallback(() => {
    setSettings((prev) => ({
      ...prev,
      selectedStoreIds:
        prev.selectedStoreIds.length === allStoreIds.length
          ? []
          : [...allStoreIds],
    }));
  }, [allStoreIds]);

  const toggleStoreComp = useCallback((storeId: number) => {
    setStoreCompDraftById((prev) => ({
      ...prev,
      [storeId]: !(prev[storeId] ?? true),
    }));
  }, []);

  const saveStoreComp = useCallback(async () => {
    if (stores.length === 0) return;

    try {
      setStoreCompSaving(true);
      setStoreCompMessage(null);
      const payload = await putRustyPlumStoreComp({
        stores: stores.map((store) => ({
          storeIdNum: store.idNum,
          comp: storeCompDraftById[store.idNum] ?? store.comp,
        })),
      });

      const nextMap: Record<number, boolean> = {};
      for (const store of stores) {
        nextMap[store.idNum] = storeCompDraftById[store.idNum] ?? store.comp;
      }

      setStores((prev) =>
        prev.map((store) => ({
          ...store,
          comp: nextMap[store.idNum] ?? store.comp,
        })),
      );
      setStoreCompInitialById(nextMap);
      setStoreCompDraftById(nextMap);
      setStoreCompMessage(
        `Comp flags saved (${payload.updatedCount} updated).`,
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setStoreCompMessage(`Failed to save comp flags: ${detail}`);
    } finally {
      setStoreCompSaving(false);
    }
  }, [storeCompDraftById, stores]);

  const addRecipient = useCallback(() => {
    const normalized = recipientInput.trim().toLowerCase();
    if (!normalized) return;
    if (!isValidEmail(normalized)) {
      setSettingsMessage(`Invalid email: ${normalized}`);
      return;
    }
    setSettings((prev) => {
      if (prev.recipients.includes(normalized)) return prev;
      return { ...prev, recipients: [...prev.recipients, normalized] };
    });
    setRecipientInput("");
    setSettingsMessage(null);
  }, [recipientInput]);

  const removeRecipient = useCallback((email: string) => {
    setSettings((prev) => ({
      ...prev,
      recipients: prev.recipients.filter((x) => x !== email),
    }));
  }, []);

  const addAlertRecipient = useCallback(() => {
    const normalized = alertRecipientInput.trim().toLowerCase();
    if (!normalized) return;
    if (!isValidEmail(normalized)) {
      setSettingsMessage(`Invalid alert email: ${normalized}`);
      return;
    }
    setIngestionSettings((prev) => {
      if (prev.alertRecipients.includes(normalized)) return prev;
      return {
        ...prev,
        alertRecipients: [...prev.alertRecipients, normalized],
      };
    });
    setAlertRecipientInput("");
    setSettingsMessage(null);
  }, [alertRecipientInput]);

  const removeAlertRecipient = useCallback((email: string) => {
    setIngestionSettings((prev) => ({
      ...prev,
      alertRecipients: prev.alertRecipients.filter((x) => x !== email),
    }));
  }, []);

  const addDryRunTime = useCallback(() => {
    const time = dryRunTimeInput.trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setSettingsMessage("Invalid dry-run time");
      return;
    }
    setIngestionSettings((prev) => {
      if (prev.dryRunTimesLocal.includes(time)) return prev;
      return {
        ...prev,
        dryRunTimesLocal: [...prev.dryRunTimesLocal, time].sort(),
      };
    });
    setSettingsMessage(null);
  }, [dryRunTimeInput]);

  const removeDryRunTime = useCallback((time: string) => {
    setIngestionSettings((prev) => ({
      ...prev,
      dryRunTimesLocal: prev.dryRunTimesLocal.filter((x) => x !== time),
    }));
  }, []);

  const saveSettings = useCallback(async () => {
    try {
      setSettingsSaving(true);
      setSettingsMessage(null);
      const payload = await putRustyPlumSettings({
        ...settings,
        storeMode: "include",
      });
      setSettings(
        toSettingsBody({
          storeMode: "include",
          selectedStoreIds: payload.selectedStoreIds,
          recipients: payload.recipients,
          schedule: payload.schedule,
          emailTemplate: payload.emailTemplate,
        }),
      );
      setSettingsMessage("Settings saved");
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setSettingsMessage(`Failed to save settings: ${detail}`);
    } finally {
      setSettingsSaving(false);
    }
  }, [settings]);

  const saveAdvancedConfig = useCallback(async () => {
    try {
      setSettingsSaving(true);
      setSettingsMessage(null);
      const [reportPayload, ingestionPayload] = await Promise.all([
        putRustyPlumSettings({
          ...settings,
          storeMode: "include",
        }),
        putPlumIngestionSettings(toIngestionSettingsBody(ingestionSettings)),
      ]);
      setSettings(
        toSettingsBody({
          storeMode: "include",
          selectedStoreIds: reportPayload.selectedStoreIds,
          recipients: reportPayload.recipients,
          schedule: reportPayload.schedule,
          emailTemplate: reportPayload.emailTemplate,
        }),
      );
      setIngestionSettings(
        toIngestionSettingsBody({
          enabled: ingestionPayload.enabled,
          scheduleTimeLocal: ingestionPayload.scheduleTimeLocal,
          scheduleTimezone: ingestionPayload.scheduleTimezone,
          dryRunEnabled: ingestionPayload.dryRunEnabled,
          dryRunTimesLocal: ingestionPayload.dryRunTimesLocal,
          primaryIngestionTimeLocal: ingestionPayload.primaryIngestionTimeLocal,
          refreshIngestionTimeLocal: ingestionPayload.refreshIngestionTimeLocal,
          alertRecipients: ingestionPayload.alertRecipients,
        }),
      );
      setSettingsMessage("Advanced config saved");
      setAdvancedOpen(false);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setSettingsMessage(`Failed to save advanced config: ${detail}`);
    } finally {
      setSettingsSaving(false);
    }
  }, [ingestionSettings, settings]);

  const runReportWithFilters = useCallback(async () => {
    if (effectiveStoreIds.length === 0) {
      setError("Store filter resolves to zero stores. Update your settings.");
      return;
    }
    setManualSendMessage(null);
    await runReport(effectiveStoreIds);
  }, [effectiveStoreIds, runReport, setError]);

  const runPdfWithFilters = useCallback(async () => {
    if (effectiveStoreIds.length === 0) {
      setError("Store filter resolves to zero stores. Update your settings.");
      return;
    }
    setManualSendMessage(null);
    await downloadPdf(effectiveStoreIds);
  }, [downloadPdf, effectiveStoreIds, setError]);

  const runTrafficPdfWithFilters = useCallback(async () => {
    if (effectiveStoreIds.length === 0) {
      setError("Store filter resolves to zero stores. Update your settings.");
      return;
    }
    setManualSendMessage(null);
    await downloadTrafficPdf(effectiveStoreIds);
  }, [downloadTrafficPdf, effectiveStoreIds, setError]);

  const handleManualSend = useCallback(async () => {
    if (effectiveStoreIds.length === 0) {
      setError("Store filter resolves to zero stores. Update your settings.");
      return;
    }
    setManualSendMessage(null);
    try {
      const payload = await sendManual(effectiveStoreIds);
      const recipientCount = payload.recipients.length;
      const attachmentCount = payload.filenames?.length ?? 2;
      setManualSendMessage(
        `Email sent with ${attachmentCount} PDF${
          attachmentCount === 1 ? "" : "s"
        } to ${recipientCount} recipient${
          recipientCount === 1 ? "" : "s"
        }. Run ID: ${payload.runId}`,
      );
      await loadRuns(10);
    } catch {
      // Error state is already handled in hook.
    }
  }, [effectiveStoreIds, loadRuns, sendManual, setError]);

  const handleOneOffManualSend = useCallback(async () => {
    const normalized = oneOffRecipientInput.trim().toLowerCase();
    if (!isValidEmail(normalized)) {
      setError("Enter a valid one-off recipient email.");
      return;
    }
    if (effectiveStoreIds.length === 0) {
      setError("Store filter resolves to zero stores. Update your settings.");
      return;
    }
    setManualSendMessage(null);
    try {
      const payload = await sendManual(effectiveStoreIds, normalized);
      const attachmentCount = payload.filenames?.length ?? 2;
      setManualSendMessage(
        `Email sent with ${attachmentCount} PDF${
          attachmentCount === 1 ? "" : "s"
        } to ${normalized}. Run ID: ${payload.runId}`,
      );
      setOneOffRecipientInput("");
      await loadRuns(10);
    } catch {
      // Error state is already handled in hook.
    }
  }, [effectiveStoreIds, loadRuns, oneOffRecipientInput, sendManual, setError]);

  return (
    <Fragment>
      <Seo title="Rusty Plum Daily Sales Report" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Rusty Plum Daily Sales Report
          </h1>
          <div className="text-muted fs-13">
            Configure stores/recipients and run Plum table or hybrid PDF output.
          </div>
        </div>
      </div>

      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Brand</Card.Title>
          <ButtonGroup>
            <Button variant="primary" disabled>
              Rusty
            </Button>
            <OverlayTrigger
              placement="top"
              overlay={<Tooltip id="dunn-tooltip">In Development</Tooltip>}
            >
              <span className="d-inline-block">
                <Button
                  variant="outline-secondary"
                  disabled
                  style={{ pointerEvents: "none" }}
                >
                  Dunn
                </Button>
              </span>
            </OverlayTrigger>
          </ButtonGroup>
        </Card.Header>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Last 10 Runs</Card.Title>
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={() => void loadRuns(10)}
            disabled={runsLoading}
          >
            {runsLoading ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Refreshing...
              </>
            ) : (
              "Refresh"
            )}
          </Button>
        </Card.Header>
        <Card.Body>
          <div className="table-responsive">
            <Table bordered hover size="sm" className="mb-0">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Trigger</th>
                  <th>As Of</th>
                  <th>Status</th>
                  <th>Requested By</th>
                  <th>Created</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="text-center text-muted">
                      {runsLoading ? "Loading runs..." : "No runs yet."}
                    </td>
                  </tr>
                ) : (
                  runs.map((run) => (
                    <tr key={run.id}>
                      <td>{run.id}</td>
                      <td>{run.triggerType}</td>
                      <td>{run.asOfDate}</td>
                      <td>
                        <Badge bg={runStatusVariant(run.status)}>
                          {run.status}
                        </Badge>
                      </td>
                      <td>{run.requestedByEmail ?? "-"}</td>
                      <td>{formatTimestamp(run.createdAt)}</td>
                      <td>{formatTimestamp(run.startedAt)}</td>
                      <td>{formatTimestamp(run.finishedAt)}</td>
                      <td>
                        {run.errorText
                          ? String(run.errorText).slice(0, 120)
                          : "-"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Dashboard Settings</Card.Title>
          <div className="d-flex gap-2">
            <Button
              variant="outline-secondary"
              size="sm"
              disabled={settingsLoading || ingestionSettingsLoading}
              onClick={() => setAdvancedOpen(true)}
            >
              Advanced Admin Config
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={settingsLoading || settingsSaving}
              onClick={saveSettings}
            >
              {settingsSaving ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Saving...
                </>
              ) : (
                "Save Settings"
              )}
            </Button>
          </div>
        </Card.Header>
        <Card.Body>
          {settingsMessage ? (
            <Alert
              variant={
                settingsMessage.toLowerCase().startsWith("failed")
                  ? "danger"
                  : "success"
              }
              className="mb-3"
            >
              {settingsMessage}
            </Alert>
          ) : null}

          <div className="row g-3">
            <div className="col-12">
              <Form.Label className="mb-1">Recipients</Form.Label>
              <div className="d-flex gap-2 mb-2">
                <Form.Control
                  type="email"
                  placeholder="name@example.com"
                  value={recipientInput}
                  onChange={(e) => setRecipientInput(e.target.value)}
                  disabled={settingsLoading}
                />
                <Button
                  variant="outline-primary"
                  disabled={settingsLoading}
                  onClick={addRecipient}
                >
                  Add
                </Button>
              </div>
              <div className="d-flex flex-wrap gap-2">
                {settings.recipients.length === 0 ? (
                  <span className="text-muted fs-13">
                    No recipients configured.
                  </span>
                ) : (
                  settings.recipients.map((email) => (
                    <Badge
                      bg="light"
                      text="dark"
                      key={email}
                      className="d-flex align-items-center gap-2 border"
                    >
                      <span>{email}</span>
                      <button
                        type="button"
                        className="btn btn-sm p-0 border-0 bg-transparent text-danger"
                        onClick={() => removeRecipient(email)}
                        aria-label={`Remove ${email}`}
                      >
                        x
                      </button>
                    </Badge>
                  ))
                )}
              </div>
            </div>

            <div className="col-12">
              <Form.Label>Store Checklist</Form.Label>
              <div
                className="border rounded p-2"
                style={{ maxHeight: 240, overflowY: "auto" }}
              >
                {storesLoading || settingsLoading ? (
                  <div className="text-muted fs-13">
                    <Spinner animation="border" size="sm" className="me-2" />
                    Loading stores...
                  </div>
                ) : stores.length === 0 ? (
                  <div className="text-muted fs-13">
                    No Rusty stores available.
                  </div>
                ) : (
                  <>
                    <Form.Check
                      id="stores-select-all"
                      type="checkbox"
                      label={
                        <span className="fw-semibold">Select all stores</span>
                      }
                      checked={allStoresSelected}
                      onChange={toggleSelectAllStores}
                      disabled={settingsLoading || stores.length === 0}
                      className="mb-2 pb-1 border-bottom"
                    />
                    {stores.map((store) => (
                      <Form.Check
                        key={store.idNum}
                        id={`store-${store.idNum}`}
                        type="checkbox"
                        label={
                          <span className="d-inline-flex align-items-center gap-2">
                            <span>{store.label}</span>
                            <Badge
                              bg={
                                (storeCompDraftById[store.idNum] ?? store.comp)
                                  ? "primary"
                                  : "secondary"
                              }
                            >
                              {(storeCompDraftById[store.idNum] ?? store.comp)
                                ? "Comp"
                                : "Non-Comp"}
                            </Badge>
                          </span>
                        }
                        checked={selectedStoreSet.has(store.idNum)}
                        onChange={() => toggleStore(store.idNum)}
                        disabled={settingsLoading}
                        className="mb-1"
                      />
                    ))}
                  </>
                )}
              </div>
              <div className="text-muted fs-13 mt-2">
                Effective run set: {effectiveStoreIds.length} store
                {effectiveStoreIds.length === 1 ? "" : "s"}.
              </div>
            </div>

            <div className="col-12">
              <Form.Label>Comp Store Classification</Form.Label>
              <div
                className="border rounded p-2"
                style={{ maxHeight: 240, overflowY: "auto" }}
              >
                {storesLoading || settingsLoading ? (
                  <div className="text-muted fs-13">
                    <Spinner animation="border" size="sm" className="me-2" />
                    Loading stores...
                  </div>
                ) : stores.length === 0 ? (
                  <div className="text-muted fs-13">
                    No Rusty stores available.
                  </div>
                ) : (
                  stores.map((store) => (
                    <Form.Check
                      key={`store-comp-${store.idNum}`}
                      id={`store-comp-${store.idNum}`}
                      type="switch"
                      label={store.label}
                      checked={storeCompDraftById[store.idNum] ?? store.comp}
                      onChange={() => toggleStoreComp(store.idNum)}
                      disabled={storeCompSaving}
                      className="mb-1"
                    />
                  ))
                )}
              </div>
              <div className="d-flex align-items-center gap-2 mt-2">
                <Button
                  size="sm"
                  variant="outline-primary"
                  disabled={
                    storeCompSaving ||
                    storesLoading ||
                    settingsLoading ||
                    stores.length === 0 ||
                    !hasStoreCompChanges
                  }
                  onClick={() => void saveStoreComp()}
                >
                  {storeCompSaving ? (
                    <>
                      <Spinner animation="border" size="sm" className="me-2" />
                      Saving Comp Flags...
                    </>
                  ) : (
                    "Save Comp Flags"
                  )}
                </Button>
                {storeCompMessage ? (
                  <span
                    className={
                      storeCompMessage.toLowerCase().startsWith("failed")
                        ? "text-danger fs-13"
                        : "text-success fs-13"
                    }
                  >
                    {storeCompMessage}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="col-12">
              <div className="border rounded p-3">
                <h6 className="mb-3">Schedule (Configuration Only)</h6>
                <div className="row g-3">
                  <div className="col-md-3">
                    <Form.Check
                      id="schedule-enabled"
                      type="switch"
                      label="Schedule Enabled"
                      checked={settings.schedule.enabled}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          schedule: {
                            ...prev.schedule,
                            enabled: e.target.checked,
                          },
                        }))
                      }
                    />
                  </div>
                  <div className="col-md-3">
                    <Form.Group controlId="schedule-frequency">
                      <Form.Label>Frequency</Form.Label>
                      <Form.Select
                        value={settings.schedule.frequency}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            schedule: {
                              ...prev.schedule,
                              frequency:
                                e.target.value === "weekly" ||
                                e.target.value === "monthly"
                                  ? e.target.value
                                  : "daily",
                            },
                          }))
                        }
                      >
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="monthly">Monthly</option>
                      </Form.Select>
                    </Form.Group>
                  </div>
                  <div className="col-md-3">
                    <Form.Group controlId="schedule-time-local">
                      <Form.Label>Time</Form.Label>
                      <Form.Control
                        type="time"
                        value={settings.schedule.timeLocal}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            schedule: {
                              ...prev.schedule,
                              timeLocal: e.target.value,
                            },
                          }))
                        }
                      />
                    </Form.Group>
                  </div>

                  <div className="col-md-6">
                    <Form.Group controlId="schedule-timezone">
                      <Form.Label>Timezone</Form.Label>
                      <Form.Select
                        value={settings.schedule.timezone}
                        onChange={(e) =>
                          setSettings((prev) => ({
                            ...prev,
                            schedule: {
                              ...prev.schedule,
                              timezone: e.target.value,
                            },
                          }))
                        }
                      >
                        {US_TIMEZONE_OPTIONS.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </Form.Select>
                    </Form.Group>
                  </div>

                  {settings.schedule.frequency === "weekly" ? (
                    <div className="col-md-3">
                      <Form.Group controlId="schedule-day-of-week">
                        <Form.Label>Day of Week</Form.Label>
                        <Form.Select
                          value={settings.schedule.dayOfWeek ?? 1}
                          onChange={(e) =>
                            setSettings((prev) => ({
                              ...prev,
                              schedule: {
                                ...prev.schedule,
                                dayOfWeek: Number.parseInt(e.target.value, 10),
                              },
                            }))
                          }
                        >
                          <option value={0}>Sunday</option>
                          <option value={1}>Monday</option>
                          <option value={2}>Tuesday</option>
                          <option value={3}>Wednesday</option>
                          <option value={4}>Thursday</option>
                          <option value={5}>Friday</option>
                          <option value={6}>Saturday</option>
                        </Form.Select>
                      </Form.Group>
                    </div>
                  ) : null}

                  {settings.schedule.frequency === "monthly" ? (
                    <div className="col-md-3">
                      <Form.Group controlId="schedule-day-of-month">
                        <Form.Label>Day of Month</Form.Label>
                        <Form.Control
                          type="number"
                          min={1}
                          max={31}
                          value={settings.schedule.dayOfMonth ?? 1}
                          onChange={(e) =>
                            setSettings((prev) => ({
                              ...prev,
                              schedule: {
                                ...prev.schedule,
                                dayOfMonth: Number.parseInt(e.target.value, 10),
                              },
                            }))
                          }
                        />
                      </Form.Group>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </Card.Body>
      </Card>

      <Modal
        show={advancedOpen}
        onHide={() => setAdvancedOpen(false)}
        size="lg"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>Advanced Admin Config</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div className="row g-4">
            <div className="col-12">
              <h6 className="mb-3">Scraper Monitoring</h6>
              <div className="row g-3">
                <div className="col-md-4">
                  <Form.Check
                    id="advanced-ingestion-enabled"
                    type="switch"
                    label="Ingestion Enabled"
                    checked={ingestionSettings.enabled}
                    onChange={(e) =>
                      setIngestionSettings((prev) => ({
                        ...prev,
                        enabled: e.target.checked,
                      }))
                    }
                  />
                </div>
                <div className="col-md-4">
                  <Form.Check
                    id="advanced-dry-run-enabled"
                    type="switch"
                    label="Dry Runs Enabled"
                    checked={ingestionSettings.dryRunEnabled}
                    onChange={(e) =>
                      setIngestionSettings((prev) => ({
                        ...prev,
                        dryRunEnabled: e.target.checked,
                      }))
                    }
                  />
                </div>
                <div className="col-md-4">
                  <Form.Group controlId="advanced-ingestion-timezone">
                    <Form.Label>Timezone</Form.Label>
                    <Form.Select
                      value={ingestionSettings.scheduleTimezone}
                      onChange={(e) =>
                        setIngestionSettings((prev) => ({
                          ...prev,
                          scheduleTimezone: e.target.value,
                        }))
                      }
                    >
                      {US_TIMEZONE_OPTIONS.map((tz) => (
                        <option key={tz.value} value={tz.value}>
                          {tz.label}
                        </option>
                      ))}
                    </Form.Select>
                  </Form.Group>
                </div>

                <div className="col-md-6">
                  <Form.Group controlId="advanced-primary-ingestion-time">
                    <Form.Label>First Real Ingestion</Form.Label>
                    <Form.Control
                      type="time"
                      value={ingestionSettings.primaryIngestionTimeLocal}
                      onChange={(e) =>
                        setIngestionSettings((prev) => ({
                          ...prev,
                          primaryIngestionTimeLocal: e.target.value,
                          scheduleTimeLocal: e.target.value,
                        }))
                      }
                    />
                  </Form.Group>
                </div>
                <div className="col-md-6">
                  <Form.Group controlId="advanced-refresh-ingestion-time">
                    <Form.Label>Updated Ingestion</Form.Label>
                    <Form.Control
                      type="time"
                      value={ingestionSettings.refreshIngestionTimeLocal}
                      onChange={(e) =>
                        setIngestionSettings((prev) => ({
                          ...prev,
                          refreshIngestionTimeLocal: e.target.value,
                        }))
                      }
                    />
                  </Form.Group>
                </div>

                <div className="col-12">
                  <Form.Label>Dry Run Times</Form.Label>
                  <div className="d-flex gap-2 mb-2">
                    <Form.Control
                      type="time"
                      value={dryRunTimeInput}
                      onChange={(e) => setDryRunTimeInput(e.target.value)}
                      style={{ maxWidth: 160 }}
                    />
                    <Button variant="outline-primary" onClick={addDryRunTime}>
                      Add
                    </Button>
                  </div>
                  <div className="d-flex flex-wrap gap-2">
                    {ingestionSettings.dryRunTimesLocal.length === 0 ? (
                      <span className="text-muted fs-13">
                        No dry-run times configured.
                      </span>
                    ) : (
                      ingestionSettings.dryRunTimesLocal.map((time) => (
                        <Badge
                          bg="light"
                          text="dark"
                          key={time}
                          className="d-flex align-items-center gap-2 border"
                        >
                          <span>{time}</span>
                          <button
                            type="button"
                            className="btn btn-sm p-0 border-0 bg-transparent text-danger"
                            onClick={() => removeDryRunTime(time)}
                            aria-label={`Remove dry-run time ${time}`}
                          >
                            x
                          </button>
                        </Badge>
                      ))
                    )}
                  </div>
                </div>

                <div className="col-12">
                  <Form.Label>Dry Run Alert Recipients</Form.Label>
                  <div className="d-flex gap-2 mb-2">
                    <Form.Control
                      type="email"
                      placeholder="admin@example.com"
                      value={alertRecipientInput}
                      onChange={(e) => setAlertRecipientInput(e.target.value)}
                    />
                    <Button
                      variant="outline-primary"
                      onClick={addAlertRecipient}
                    >
                      Add
                    </Button>
                  </div>
                  <div className="d-flex flex-wrap gap-2">
                    {ingestionSettings.alertRecipients.length === 0 ? (
                      <span className="text-muted fs-13">
                        Default ops-alert recipients.
                      </span>
                    ) : (
                      ingestionSettings.alertRecipients.map((email) => (
                        <Badge
                          bg="light"
                          text="dark"
                          key={email}
                          className="d-flex align-items-center gap-2 border"
                        >
                          <span>{email}</span>
                          <button
                            type="button"
                            className="btn btn-sm p-0 border-0 bg-transparent text-danger"
                            onClick={() => removeAlertRecipient(email)}
                            aria-label={`Remove ${email}`}
                          >
                            x
                          </button>
                        </Badge>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="col-12">
              <h6 className="mb-3">Email Delivery</h6>
              <div className="row g-3">
                <div className="col-md-4">
                  <Form.Check
                    id="advanced-email-schedule-enabled"
                    type="switch"
                    label="Scheduled Send Enabled"
                    checked={settings.schedule.enabled}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        schedule: {
                          ...prev.schedule,
                          enabled: e.target.checked,
                        },
                      }))
                    }
                  />
                </div>
                <div className="col-md-4">
                  <Form.Check
                    id="advanced-manual-send-enabled"
                    type="switch"
                    label="Manual Send Enabled"
                    checked={settings.schedule.manualSendEnabled}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        schedule: {
                          ...prev.schedule,
                          manualSendEnabled: e.target.checked,
                        },
                      }))
                    }
                  />
                </div>
                <div className="col-md-4">
                  <Form.Group controlId="advanced-email-time">
                    <Form.Label>Email Send Time</Form.Label>
                    <Form.Control
                      type="time"
                      value={settings.schedule.timeLocal}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          schedule: {
                            ...prev.schedule,
                            timeLocal: e.target.value,
                          },
                        }))
                      }
                    />
                  </Form.Group>
                </div>
                <div className="col-md-6">
                  <Form.Group controlId="advanced-email-timezone">
                    <Form.Label>Email Timezone</Form.Label>
                    <Form.Select
                      value={settings.schedule.timezone}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          schedule: {
                            ...prev.schedule,
                            timezone: e.target.value,
                          },
                        }))
                      }
                    >
                      {US_TIMEZONE_OPTIONS.map((tz) => (
                        <option key={tz.value} value={tz.value}>
                          {tz.label}
                        </option>
                      ))}
                    </Form.Select>
                  </Form.Group>
                </div>
                <div className="col-md-6">
                  <Form.Group controlId="advanced-email-frequency">
                    <Form.Label>Frequency</Form.Label>
                    <Form.Select
                      value={settings.schedule.frequency}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          schedule: {
                            ...prev.schedule,
                            frequency:
                              e.target.value === "weekly" ||
                              e.target.value === "monthly"
                                ? e.target.value
                                : "daily",
                          },
                        }))
                      }
                    >
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </Form.Select>
                  </Form.Group>
                </div>
                <div className="col-12">
                  <Form.Group controlId="advanced-email-subject">
                    <Form.Label>Email Subject</Form.Label>
                    <Form.Control
                      type="text"
                      value={settings.emailTemplate.subject}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          emailTemplate: {
                            ...prev.emailTemplate,
                            subject: e.target.value,
                          },
                        }))
                      }
                    />
                  </Form.Group>
                </div>
                <div className="col-12">
                  <Form.Group controlId="advanced-email-body">
                    <Form.Label>Email Text</Form.Label>
                    <Form.Control
                      as="textarea"
                      rows={5}
                      value={settings.emailTemplate.body}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          emailTemplate: {
                            ...prev.emailTemplate,
                            body: e.target.value,
                          },
                        }))
                      }
                    />
                  </Form.Group>
                </div>
              </div>
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-secondary"
            onClick={() => setAdvancedOpen(false)}
          >
            Close
          </Button>
          <Button
            variant="primary"
            disabled={settingsSaving || ingestionSettingsLoading}
            onClick={() => void saveAdvancedConfig()}
          >
            {settingsSaving ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Saving...
              </>
            ) : (
              "Save Advanced Config"
            )}
          </Button>
        </Modal.Footer>
      </Modal>

      <Card className="custom-card">
        <Card.Body>
          <div className="d-flex align-items-end gap-3 flex-wrap">
            <Form.Group controlId="busiDateInput">
              <Form.Label className="mb-1">busi_date</Form.Label>
              <Form.Control
                type="date"
                value={busiDate}
                onChange={(e) => setBusiDate(e.target.value)}
                disabled={loading || trafficPdfLoading}
              />
            </Form.Group>

            <Button
              variant="primary"
              disabled={
                loading ||
                trafficPdfLoading ||
                pdfLoading ||
                manualSendLoading ||
                storesLoading ||
                settingsLoading
              }
              onClick={runReportWithFilters}
            >
              {loading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Running...
                </>
              ) : (
                "rusty_plum_daily_sales_report"
              )}
            </Button>

            <Button
              variant="success"
              disabled={
                loading ||
                trafficPdfLoading ||
                pdfLoading ||
                manualSendLoading ||
                storesLoading ||
                settingsLoading
              }
              onClick={runPdfWithFilters}
            >
              {pdfLoading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Generating PDF...
                </>
              ) : (
                "Generate Rusty Taco Daily Sales Report PDF"
              )}
            </Button>

            <Button
              variant="outline-info"
              disabled={
                loading ||
                trafficPdfLoading ||
                pdfLoading ||
                manualSendLoading ||
                storesLoading ||
                settingsLoading
              }
              onClick={runTrafficPdfWithFilters}
            >
              {trafficPdfLoading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Generating PDF...
                </>
              ) : (
                "Generate Rusty Taco Daily Traffic Report PDF"
              )}
            </Button>

            <Button
              variant="outline-primary"
              disabled={
                loading ||
                trafficPdfLoading ||
                pdfLoading ||
                manualSendLoading ||
                storesLoading ||
                settingsLoading
              }
              onClick={handleManualSend}
            >
              {manualSendLoading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Sending...
                </>
              ) : (
                "Manual Send"
              )}
            </Button>

            <Form.Group controlId="oneOffRecipientInput">
              <Form.Label className="mb-1">One-Off Recipient</Form.Label>
              <Form.Control
                type="email"
                placeholder="name@example.com"
                value={oneOffRecipientInput}
                onChange={(e) => setOneOffRecipientInput(e.target.value)}
                disabled={
                  loading ||
                  trafficPdfLoading ||
                  pdfLoading ||
                  manualSendLoading ||
                  storesLoading ||
                  settingsLoading
                }
                style={{ minWidth: 240 }}
              />
            </Form.Group>

            <Button
              variant="outline-primary"
              disabled={
                loading ||
                trafficPdfLoading ||
                pdfLoading ||
                manualSendLoading ||
                storesLoading ||
                settingsLoading ||
                !oneOffRecipientInput.trim()
              }
              onClick={handleOneOffManualSend}
            >
              {manualSendLoading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Sending...
                </>
              ) : (
                "Send One-Off"
              )}
            </Button>
          </div>

          {manualSendMessage ? (
            <Alert variant="info" className="mt-3 mb-0">
              {manualSendMessage}
            </Alert>
          ) : null}
        </Card.Body>
      </Card>

      {error ? (
        <Alert variant="danger" className="mt-3 mb-0">
          {error}
        </Alert>
      ) : null}

      {result ? (
        <>
          <Card className="custom-card mt-3">
            <Card.Header>
              <Card.Title className="mb-0">Net Sales By Store</Card.Title>
            </Card.Header>
            <Card.Body>
              <div className="mb-2 text-muted fs-13">
                Business date: <strong>{result.busiDate || busiDate}</strong>
                {result.reportType ? (
                  <span className="ms-3">
                    Source: <Badge bg="info">{result.reportType}</Badge>
                  </span>
                ) : null}
              </div>
              <div className="table-responsive">
                <Table bordered hover size="sm" className="mb-0">
                  <thead>
                    <tr>
                      <th>Store ID</th>
                      <th>Net Sales</th>
                      <th>Gross Sales</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.stores.map((row) => (
                      <tr key={`${row.ssPK}-${row.store_id}`}>
                        <td>{displayValue(row.store_id)}</td>
                        <td>{displayValue(row.net_sales)}</td>
                        <td>{displayValue(row.gross_sales)}</td>
                        <td>
                          <Badge
                            bg={
                              String(row.status_code) === "200"
                                ? "success"
                                : String(row.status_code) === "no_data"
                                  ? "secondary"
                                  : "warning"
                            }
                          >
                            {displayValue(row.status_code)}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>
        </>
      ) : null}
    </Fragment>
  );
}
