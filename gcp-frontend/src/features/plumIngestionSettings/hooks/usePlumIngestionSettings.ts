import { useCallback, useEffect, useRef, useState } from "react";

import {
  getPlumIngestionRuns,
  getPlumIngestionSettings,
  putPlumIngestionSettings,
  resolvePlumIngestionSalesAnomaly,
  triggerManualIngestion,
} from "../api/plumIngestionSettingsApi";
import type {
  DunnLaborIngestionSummary,
  PlumInvoiceIngestionRun,
  PlumIngestionBrandKey,
  PlumIngestionRun,
  PlumIngestionSalesAnomaly,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
  PlumManualIngestionResponse,
} from "../api/types";

function defaultSettings(
  brandKey: PlumIngestionBrandKey,
): PlumIngestionSettings {
  return {
    brandKey,
    enabled: false,
    scheduleTimeLocal: "01:00",
    scheduleTimezone: "America/Los_Angeles",
    dryRunEnabled: brandKey === "rusty_taco",
    dryRunTimesLocal: ["17:00", "20:00", "23:00"],
    primaryIngestionTimeLocal: "01:00",
    refreshIngestionTimeLocal: "03:00",
    alertRecipients: [],
    updatedAt: null,
  };
}

const POLL_INTERVAL_MS = 3_000;

function isActiveStatus(status: string): boolean {
  return status === "pending" || status === "running";
}

function hasAnyActiveRuns(
  runs: PlumIngestionRun[],
  invoiceRuns: PlumInvoiceIngestionRun[],
): boolean {
  return (
    runs.some((r) => isActiveStatus(r.status)) ||
    invoiceRuns.some((r) => isActiveStatus(r.status))
  );
}

export function usePlumIngestionSettings(
  brandKey: PlumIngestionBrandKey = "rusty_taco",
) {
  const [settings, setSettings] = useState<PlumIngestionSettings>(() =>
    defaultSettings(brandKey),
  );
  const [runs, setRuns] = useState<PlumIngestionRun[]>([]);
  const [invoiceRuns, setInvoiceRuns] = useState<PlumInvoiceIngestionRun[]>([]);
  const [salesAnomalies, setSalesAnomalies] = useState<
    PlumIngestionSalesAnomaly[]
  >([]);
  const [laborSummaries, setLaborSummaries] = useState<
    DunnLaborIngestionSummary[]
  >([]);

  const [settingsLoading, setSettingsLoading] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [manualIngestionLoading, setManualIngestionLoading] = useState(false);
  const [resolvingSalesAnomalyIds, setResolvingSalesAnomalyIds] = useState<
    number[]
  >([]);

  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      setSettingsLoading(true);
      setError(null);
      const payload = await getPlumIngestionSettings(brandKey);
      setSettings(payload);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load ingestion settings: ${detail}`);
    } finally {
      setSettingsLoading(false);
    }
  }, [brandKey]);

  const loadRuns = useCallback(
    async (limit = 10) => {
      try {
        setRunsLoading(true);
        setError(null);
        const payload = await getPlumIngestionRuns(limit, { brandKey });
        const newRuns = Array.isArray(payload.runs) ? payload.runs : [];
        const newInvoiceRuns = Array.isArray(payload.invoiceRuns)
          ? payload.invoiceRuns
          : [];
        const newSalesAnomalies = Array.isArray(payload.salesAnomalies)
          ? payload.salesAnomalies
          : [];
        const newLaborSummaries = Array.isArray(payload.laborSummaries)
          ? payload.laborSummaries
          : [];
        setRuns(newRuns);
        setInvoiceRuns(newInvoiceRuns);
        setSalesAnomalies(newSalesAnomalies);
        setLaborSummaries(newLaborSummaries);
        return newRuns;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to load ingestion runs: ${detail}`);
        return [];
      } finally {
        setRunsLoading(false);
      }
    },
    [brandKey],
  );

  // Start/stop polling based on whether any run is active
  const startPolling = useCallback(() => {
    if (pollRef.current) return; // already polling
    pollRef.current = setInterval(async () => {
      try {
        const payload = await getPlumIngestionRuns(10, { brandKey });
        const newRuns = Array.isArray(payload.runs) ? payload.runs : [];
        const newInvoiceRuns = Array.isArray(payload.invoiceRuns)
          ? payload.invoiceRuns
          : [];
        const newSalesAnomalies = Array.isArray(payload.salesAnomalies)
          ? payload.salesAnomalies
          : [];
        const newLaborSummaries = Array.isArray(payload.laborSummaries)
          ? payload.laborSummaries
          : [];
        setRuns(newRuns);
        setInvoiceRuns(newInvoiceRuns);
        setSalesAnomalies(newSalesAnomalies);
        setLaborSummaries(newLaborSummaries);
        if (!hasAnyActiveRuns(newRuns, newInvoiceRuns)) {
          // All runs are terminal — stop polling
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
        }
      } catch {
        // Silently ignore poll errors
      }
    }, POLL_INTERVAL_MS);
  }, [brandKey]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // Clean up on unmount
  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  // After initial load or any refresh, start polling if there's an active run
  useEffect(() => {
    if (hasAnyActiveRuns(runs, invoiceRuns)) {
      startPolling();
    }
  }, [runs, invoiceRuns, startPolling]);

  const saveSettings = useCallback(
    async (
      body: PlumIngestionSettingsPutBody,
    ): Promise<PlumIngestionSettings> => {
      try {
        setSettingsSaving(true);
        setError(null);
        const payload = await putPlumIngestionSettings(brandKey, body);
        setSettings(payload);
        return payload;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to save ingestion settings: ${detail}`);
        throw err;
      } finally {
        setSettingsSaving(false);
      }
    },
    [brandKey],
  );

  const runManualIngestion = useCallback(
    async (targetDate: string): Promise<PlumManualIngestionResponse> => {
      try {
        setManualIngestionLoading(true);
        setError(null);
        const payload = await triggerManualIngestion({ brandKey, targetDate });
        // Refresh runs and start polling for progress
        await loadRuns(10);
        startPolling();
        return payload;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Manual ingestion failed: ${detail}`);
        throw err;
      } finally {
        setManualIngestionLoading(false);
      }
    },
    [brandKey, loadRuns, startPolling],
  );

  const resolveSalesAnomaly = useCallback(
    async (anomalyId: number): Promise<PlumIngestionSalesAnomaly> => {
      try {
        setResolvingSalesAnomalyIds((prev) =>
          prev.includes(anomalyId) ? prev : [...prev, anomalyId],
        );
        setError(null);
        const updated = await resolvePlumIngestionSalesAnomaly(
          anomalyId,
          brandKey,
        );
        setSalesAnomalies((prev) =>
          prev.filter((row) => row.id !== updated.id),
        );
        return updated;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to resolve sales flag: ${detail}`);
        throw err;
      } finally {
        setResolvingSalesAnomalyIds((prev) =>
          prev.filter((id) => id !== anomalyId),
        );
      }
    },
    [brandKey],
  );

  useEffect(() => {
    stopPolling();
    setSettings(defaultSettings(brandKey));
    setRuns([]);
    setInvoiceRuns([]);
    setSalesAnomalies([]);
    setLaborSummaries([]);
    void loadSettings();
    void loadRuns(10);
  }, [brandKey, loadRuns, loadSettings, stopPolling]);

  return {
    settings,
    runs,
    invoiceRuns,
    salesAnomalies,
    laborSummaries,
    settingsLoading,
    runsLoading,
    settingsSaving,
    manualIngestionLoading,
    resolvingSalesAnomalyIds,
    error,
    setError,
    loadSettings,
    loadRuns,
    saveSettings,
    runManualIngestion,
    resolveSalesAnomaly,
  };
}
