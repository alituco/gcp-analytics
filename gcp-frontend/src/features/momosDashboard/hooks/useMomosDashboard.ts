import { useState, useEffect, useCallback } from "react";
import {
  fetchMomosScorecard,
  mapStore,
  type MomosStore,
  type BackendMomosSummary,
  type BackendMomosTrendPoint,
} from "../api/momosApi";

interface UseMomosDashboardState {
  loading: boolean;
  error: string | null;
  stores: MomosStore[];
  summary: BackendMomosSummary | null;
  trend: BackendMomosTrendPoint[];
}

export function useMomosDashboard(period?: string) {
  const [state, setState] = useState<UseMomosDashboardState>({
    loading: true,
    error: null,
    stores: [],
    summary: null,
    trend: [],
  });

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const { stores, summary, trend } = await fetchMomosScorecard(period);
      setState({
        loading: false,
        error: null,
        stores: stores.map(mapStore),
        summary,
        trend,
      });
    } catch (err) {
      setState((s) => ({
        ...s,
        loading: false,
        error: err instanceof Error ? err.message : "Failed to load Momos data",
      }));
    }
  }, [period]);

  useEffect(() => {
    void load();
  }, [load]);

  return { ...state, reload: load };
}
