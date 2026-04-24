import { useState, useEffect, useCallback } from "react";
import {
  fetchOloKpis,
  fetchOloDailyTrend,
  fetchOloChannelMix,
  fetchOloStores,
  type OloKpis,
  type OloDailyPoint,
  type OloChannelRow,
  type OloStoreRow,
} from "../api/oloApi";

export type OloPeriod = "7" | "30" | "90" | "365";

export interface OloDashboardData {
  kpis: OloKpis | null;
  dailyTrend: OloDailyPoint[];
  channelMix: OloChannelRow[];
  stores: OloStoreRow[];
  loading: boolean;
  error: string | null;
  period: OloPeriod;
  setPeriod: (p: OloPeriod) => void;
  selectedStore: string;
  setSelectedStore: (s: string) => void;
  refresh: () => void;
}

const DEFAULT_KPIS: OloKpis = {
  totalOrders: 0,
  totalRevenue: 0,
  avgOrderValue: 0,
  deliveryPct: 0,
  thirdPartyPct: 0,
  optInPct: 0,
};

export function useOloDashboard(): OloDashboardData {
  const [period, setPeriod] = useState<OloPeriod>("30");
  const [selectedStore, setSelectedStore] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kpis, setKpis] = useState<OloKpis | null>(null);
  const [dailyTrend, setDailyTrend] = useState<OloDailyPoint[]>([]);
  const [channelMix, setChannelMix] = useState<OloChannelRow[]>([]);
  const [stores, setStores] = useState<OloStoreRow[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = { days: Number(period), store: selectedStore };
    const [k, d, c, s] = await Promise.allSettled([
      fetchOloKpis(params),
      fetchOloDailyTrend(params),
      fetchOloChannelMix(params),
      fetchOloStores(params),
    ]);
    setKpis(k.status === "fulfilled" ? k.value : null);
    setDailyTrend(d.status === "fulfilled" ? d.value : []);
    setChannelMix(c.status === "fulfilled" ? c.value : []);
    setStores(s.status === "fulfilled" ? s.value : []);
    const firstError = [k, d, c, s].find((r) => r.status === "rejected") as
      | PromiseRejectedResult
      | undefined;
    if (firstError)
      setError(
        firstError.reason instanceof Error
          ? firstError.reason.message
          : "Failed to load OLO data",
      );
    setLoading(false);
  }, [period, selectedStore]);

  useEffect(() => {
    load();
  }, [load]);

  return {
    kpis,
    dailyTrend,
    channelMix,
    stores,
    loading,
    error,
    period,
    setPeriod,
    selectedStore,
    setSelectedStore,
    refresh: load,
  };
}
