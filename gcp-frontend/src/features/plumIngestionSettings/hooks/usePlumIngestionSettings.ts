import { useCallback, useEffect, useRef, useState } from "react";

import {
  getPlumIngestionRuns,
  getPlumIngestionSettings,
  putPlumIngestionSettings,
  resolvePlumIngestionSalesAnomaly,
  triggerManualIngestion,
} from "../api/plumIngestionSettingsApi";
import type {
  PlumInvoiceIngestionRun,
  PlumIngestionRun,
  PlumIngestionSalesAnomaly,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
  PlumManualIngestionResponse,
} from "../api/types";

const DEFAULT_SETTINGS: PlumIngestionSettings = {
  brandKey: "rusty_taco",
  enabled: false,
  scheduleTimeLocal: "01:00",
  scheduleTimezone: "America/Los_Angeles",
  dryRunEnabled: true,
  dryRunTimesLocal: ["17:00", "20:00", "23:00"],
  primaryIngestionTimeLocal: "01:00",
  refreshIngestionTimeLocal: "03:00",
  alertRecipients: [],
  updatedAt: null,
};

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

export function usePlumIngestionSettings() {
  const [settings, setSettings] =
    useState<PlumIngestionSettings>(DEFAULT_SETTINGS);
  const [runs, setRuns] = useState<PlumIngestionRun[]>([]);
  const [invoiceRuns, setInvoiceRuns] = useState<PlumInvoiceIngestionRun[]>([]);
  const [salesAnomalies, setSalesAnomalies] = useState<
    PlumIngestionSalesAnomaly[]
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
      const payload = await getPlumIngestionSettings();
      setSettings(payload);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load ingestion settings: ${detail}`);
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  const loadRuns = useCallback(async (limit = 10) => {
    try {
      setRunsLoading(true);
      setError(null);
      const payload = await getPlumIngestionRuns(limit);
      const newRuns = Array.isArray(payload.runs) ? payload.runs : [];
      const newInvoiceRuns = Array.isArray(payload.invoiceRuns)
        ? payload.invoiceRuns
        : [];
      const newSalesAnomalies = Array.isArray(payload.salesAnomalies)
        ? payload.salesAnomalies
        : [];
      setRuns(newRuns);
      setInvoiceRuns(newInvoiceRuns);
      setSalesAnomalies(newSalesAnomalies);
      return newRuns;
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load ingestion runs: ${detail}`);
      return [];
    } finally {
      setRunsLoading(false);
    }
  }, []);

  // Start/stop polling based on whether any run is active
  const startPolling = useCallback(() => {
    if (pollRef.current) return; // already polling
    pollRef.current = setInterval(async () => {
      try {
        const payload = await getPlumIngestionRuns(10);
        const newRuns = Array.isArray(payload.runs) ? payload.runs : [];
        const newInvoiceRuns = Array.isArray(payload.invoiceRuns)
          ? payload.invoiceRuns
          : [];
        const newSalesAnomalies = Array.isArray(payload.salesAnomalies)
          ? payload.salesAnomalies
          : [];
        setRuns(newRuns);
        setInvoiceRuns(newInvoiceRuns);
        setSalesAnomalies(newSalesAnomalies);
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
  }, []);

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
        const payload = await putPlumIngestionSettings(body);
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
    [],
  );

  const runManualIngestion = useCallback(
    async (targetDate: string): Promise<PlumManualIngestionResponse> => {
      try {
        setManualIngestionLoading(true);
        setError(null);
        const payload = await triggerManualIngestion({ targetDate });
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
    [loadRuns, startPolling],
  );

  const resolveSalesAnomaly = useCallback(
    async (anomalyId: number): Promise<PlumIngestionSalesAnomaly> => {
      try {
        setResolvingSalesAnomalyIds((prev) =>
          prev.includes(anomalyId) ? prev : [...prev, anomalyId],
        );
        setError(null);
        const updated = await resolvePlumIngestionSalesAnomaly(anomalyId);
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
    [],
  );

  useEffect(() => {
    void loadSettings();
    void loadRuns(10);
  }, [loadRuns, loadSettings]);

  return {
    settings,
    runs,
    invoiceRuns,
    salesAnomalies,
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
