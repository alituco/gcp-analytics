import { useCallback, useEffect, useRef, useState } from "react";

import {
  getPlumIngestionRuns,
  getPlumIngestionSettings,
  getRustyPosSourceRouting,
  putPlumIngestionSettings,
  resolvePlumIngestionSalesAnomaly,
  triggerManualIngestion,
  triggerManualDryIngestion,
} from "../api/plumIngestionSettingsApi";
import type {
  DunnItemMappingRun,
  DunnLaborIngestionSummary,
  PlumInvoiceIngestionRun,
  PlumIngestionBrandKey,
  PlumIngestionRun,
  PlumIngestionSalesAnomaly,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
  PlumManualIngestionResponse,
  PosIngestionRunStep,
  PosStoreSourceRoute,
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
  itemMappingRuns: DunnItemMappingRun[],
): boolean {
  return (
    runs.some((r) => isActiveStatus(r.status)) ||
    invoiceRuns.some((r) => isActiveStatus(r.status)) ||
    itemMappingRuns.some((r) => r.status === "running")
  );
}

export function usePlumIngestionSettings(
  brandKey: PlumIngestionBrandKey = "rusty_taco",
  enabled = true,
) {
  const [settings, setSettings] = useState<PlumIngestionSettings>(() =>
    defaultSettings(brandKey),
  );
  const [runs, setRuns] = useState<PlumIngestionRun[]>([]);
  const [itemMappingRuns, setItemMappingRuns] = useState<DunnItemMappingRun[]>(
    [],
  );
  const [invoiceRuns, setInvoiceRuns] = useState<PlumInvoiceIngestionRun[]>([]);
  const [salesAnomalies, setSalesAnomalies] = useState<
    PlumIngestionSalesAnomaly[]
  >([]);
  const [laborSummaries, setLaborSummaries] = useState<
    DunnLaborIngestionSummary[]
  >([]);
  const [sourceSteps, setSourceSteps] = useState<PosIngestionRunStep[]>([]);
  const [sourceRouting, setSourceRouting] = useState<PosStoreSourceRoute[]>([]);

  const [settingsLoading, setSettingsLoading] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [manualIngestionLoading, setManualIngestionLoading] = useState(false);
  const [manualDryIngestionLoading, setManualDryIngestionLoading] =
    useState(false);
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
        const newSourceSteps = Array.isArray(payload.sourceSteps)
          ? payload.sourceSteps
          : [];
        const newItemMappingRuns = payload.itemMappingRuns ?? [];
        setItemMappingRuns(newItemMappingRuns);
        setRuns(newRuns);
        setInvoiceRuns(newInvoiceRuns);
        setSalesAnomalies(newSalesAnomalies);
        setLaborSummaries(newLaborSummaries);
        setSourceSteps(newSourceSteps);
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
        const newSourceSteps = Array.isArray(payload.sourceSteps)
          ? payload.sourceSteps
          : [];
        const newItemMappingRuns = payload.itemMappingRuns ?? [];
        setItemMappingRuns(newItemMappingRuns);
        setRuns(newRuns);
        setInvoiceRuns(newInvoiceRuns);
        setSalesAnomalies(newSalesAnomalies);
        setLaborSummaries(newLaborSummaries);
        setSourceSteps(newSourceSteps);
        if (!hasAnyActiveRuns(newRuns, newInvoiceRuns, newItemMappingRuns)) {
          if (brandKey === "rusty_taco") {
            try {
              const routingPayload = await getRustyPosSourceRouting();
              setSourceRouting(
                Array.isArray(routingPayload.routes)
                  ? routingPayload.routes
                  : [],
              );
            } catch {
              // The completed run remains visible even if status refresh fails.
            }
          }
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
    if (hasAnyActiveRuns(runs, invoiceRuns, itemMappingRuns)) {
      startPolling();
    }
  }, [runs, invoiceRuns, itemMappingRuns, startPolling]);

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

  const runManualDryIngestion = useCallback(
    async (targetDate: string): Promise<PlumManualIngestionResponse> => {
      try {
        setManualDryIngestionLoading(true);
        setError(null);
        const payload = await triggerManualDryIngestion(targetDate);
        await loadRuns(10);
        startPolling();
        return payload;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Manual dry ingestion failed: ${detail}`);
        throw err;
      } finally {
        setManualDryIngestionLoading(false);
      }
    },
    [loadRuns, startPolling],
  );

  const loadSourceRouting = useCallback(async () => {
    if (brandKey !== "rusty_taco") {
      setSourceRouting([]);
      return;
    }
    try {
      const payload = await getRustyPosSourceRouting();
      setSourceRouting(Array.isArray(payload.routes) ? payload.routes : []);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load POS source routing: ${detail}`);
    }
  }, [brandKey]);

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
    setItemMappingRuns([]);
    setSalesAnomalies([]);
    setLaborSummaries([]);
    setSourceSteps([]);
    setSourceRouting([]);
    if (!enabled) return;
    void loadSettings();
    void loadRuns(10);
    void loadSourceRouting();
  }, [
    brandKey,
    enabled,
    loadRuns,
    loadSettings,
    loadSourceRouting,
    stopPolling,
  ]);

  return {
    settings,
    runs,
    itemMappingRuns,
    invoiceRuns,
    salesAnomalies,
    laborSummaries,
    sourceSteps,
    sourceRouting,
    settingsLoading,
    runsLoading,
    settingsSaving,
    manualIngestionLoading,
    manualDryIngestionLoading,
    resolvingSalesAnomalyIds,
    error,
    setError,
    loadSettings,
    loadRuns,
    saveSettings,
    runManualIngestion,
    runManualDryIngestion,
    loadSourceRouting,
    resolveSalesAnomaly,
  };
}
