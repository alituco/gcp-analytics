import { useCallback, useEffect, useRef, useState } from "react";

import {
  getPlumIngestionRuns,
  getPlumIngestionSettings,
  putPlumIngestionSettings,
  triggerManualIngestion,
} from "../api/plumIngestionSettingsApi";
import type {
  PlumIngestionRun,
  PlumIngestionSettings,
  PlumIngestionSettingsPutBody,
  PlumManualIngestionResponse,
} from "../api/types";

const DEFAULT_SETTINGS: PlumIngestionSettings = {
  brandKey: "rusty_taco",
  enabled: false,
  scheduleTimeLocal: "03:30",
  scheduleTimezone: "America/Phoenix",
  updatedAt: null,
};

const POLL_INTERVAL_MS = 3_000;

function hasActiveRun(runs: PlumIngestionRun[]): boolean {
  return runs.some((r) => r.status === "pending" || r.status === "running");
}

export function usePlumIngestionSettings() {
  const [settings, setSettings] =
    useState<PlumIngestionSettings>(DEFAULT_SETTINGS);
  const [runs, setRuns] = useState<PlumIngestionRun[]>([]);

  const [settingsLoading, setSettingsLoading] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [manualIngestionLoading, setManualIngestionLoading] = useState(false);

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
      setRuns(newRuns);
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
        setRuns(newRuns);
        if (!hasActiveRun(newRuns)) {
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
    if (hasActiveRun(runs)) {
      startPolling();
    }
  }, [runs, startPolling]);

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

  useEffect(() => {
    void loadSettings();
    void loadRuns(10);
  }, [loadRuns, loadSettings]);

  return {
    settings,
    runs,
    settingsLoading,
    runsLoading,
    settingsSaving,
    manualIngestionLoading,
    error,
    setError,
    loadSettings,
    loadRuns,
    saveSettings,
    runManualIngestion,
  };
}
