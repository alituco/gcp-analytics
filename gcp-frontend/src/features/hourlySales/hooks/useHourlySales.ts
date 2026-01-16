import { useEffect, useMemo, useState } from "react";

import type {
  DashboardResponse,
  DunnStore,
  HourlyRow,
  Totals,
} from "../api/types";
import { fetchDashboard, fetchStores } from "../api/hourlySalesApi";
import { num, pct } from "@/src/lib/format/number";
import { weekdayFromYMD } from "@/src/lib/dates/ymd";

export type CardMode = "week" | "day";

export type HourlyTableRow = {
  hourLabel: string;
  curSales: number;
  lySales: number;
  delta: number;
  pct: number | null;
};

function hourLabel(h: HourlyRow["hour"]) {
  const n = typeof h === "number" ? h : parseInt(String(h), 10);
  if (!Number.isFinite(n)) return String(h);
  const hour = ((n % 24) + 24) % 24;
  const suffix = hour >= 12 ? "PM" : "AM";
  const display = ((hour + 11) % 12) + 1;
  return `${display}${suffix}`;
}

function salesValue(r: HourlyRow) {
  return num(r.net_sales);
}

export function useHourlySales(params: {
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD
  refreshKey: number;
}) {
  const [stores, setStores] = useState<DunnStore[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>("ALL");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dash, setDash] = useState<DashboardResponse | null>(null);

  // load stores on mount
  useEffect(() => {
    (async () => {
      try {
        setErr(null);
        const s = await fetchStores();
        setStores(s);
        setSelectedStoreId((prev) => prev || s[0]?.id || "ALL");
      } catch (e: any) {
        setErr(e?.message ?? "Failed to load stores");
      }
    })();
  }, []);

  const daysInfo = useMemo(() => {
    const s = new Date(`${params.start}T00:00:00Z`).getTime();
    const e = new Date(`${params.end}T00:00:00Z`).getTime();
    if (!Number.isFinite(s) || !Number.isFinite(e)) {
      return { selectedDays: 1, requestedDays: 1, capped: false };
    }
    const diffDays = Math.floor((e - s) / 86400000) + 1;
    const selectedDays = Math.max(1, diffDays);
    const requestedDays = selectedDays;
    return { selectedDays, requestedDays, capped: false };
  }, [params.start, params.end]);

  const days = daysInfo.requestedDays;

  // load dashboard when params change
  useEffect(() => {
    (async () => {
      setLoading(true);
      setErr(null);
      try {
        const d = await fetchDashboard({
          store: selectedStoreId,
          days,
          asOf: params.end,
        });
        setDash(d);
      } catch (e: any) {
        setErr(e?.message ?? "Failed to load dashboard");
        setDash(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [selectedStoreId, days, params.end, params.refreshKey]);

  const curHourly = useMemo(
    () => (dash?.current?.hourly ?? []) as HourlyRow[],
    [dash],
  );
  const lyHourly = useMemo(
    () => (dash?.last_year?.hourly ?? []) as HourlyRow[],
    [dash],
  );

  const selectedStore = useMemo(
    () =>
      stores.find((s) => s.id === selectedStoreId) ?? {
        id: selectedStoreId,
        name: selectedStoreId,
      },
    [stores, selectedStoreId],
  );

  const avgDivisor = useMemo(() => Math.max(1, days), [days]);

  const cardTotals = useMemo(() => {
    const curTotals: Partial<Totals> | null = dash?.current?.totals ?? null;
    const lyTotals: Partial<Totals> | null = dash?.last_year?.totals ?? null;

    // totals are for the full range; convert to per-day average
    const curNetTotal =
      curTotals?.net_sales ?? curHourly.reduce((a, r) => a + salesValue(r), 0);
    const lyNetTotal =
      lyTotals?.net_sales ?? lyHourly.reduce((a, r) => a + salesValue(r), 0);

    const curAvg = num(curNetTotal as any) / avgDivisor;
    const lyAvg = num(lyNetTotal as any) / avgDivisor;

    const deltaNet = curAvg - lyAvg;
    const netPct = pct(deltaNet, lyAvg);

    return { curAvg, lyAvg, deltaNet, netPct, days };
  }, [dash, curHourly, lyHourly, avgDivisor, days]);

  const tableRows: HourlyTableRow[] = useMemo(() => {
    // Ensure we always render 24 rows (0-23)
    const curMap = new Map<number, HourlyRow>();
    const lyMap = new Map<number, HourlyRow>();

    for (const r of curHourly) {
      const h =
        typeof r.hour === "number" ? r.hour : parseInt(String(r.hour), 10);
      if (Number.isFinite(h)) curMap.set(h, r);
    }
    for (const r of lyHourly) {
      const h =
        typeof r.hour === "number" ? r.hour : parseInt(String(r.hour), 10);
      if (Number.isFinite(h)) lyMap.set(h, r);
    }

    const rows: HourlyTableRow[] = [];
    for (let h = 0; h < 24; h++) {
      const cur = curMap.get(h);
      const ly = lyMap.get(h);

      const curSales = (cur ? salesValue(cur) : 0) / avgDivisor;
      const lySales = (ly ? salesValue(ly) : 0) / avgDivisor;

      const delta = curSales - lySales;
      const p = pct(delta, lySales);

      rows.push({
        hourLabel: hourLabel(h),
        curSales,
        lySales,
        delta,
        pct: p,
      });
    }

    return rows;
  }, [curHourly, lyHourly, avgDivisor]);

  return {
    stores,
    selectedStore,
    selectedStoreId,
    setSelectedStoreId,

    loading,
    err,
    dash,

    days,
    daysInfo,
    curHourly,
    lyHourly,

    cardTotals,

    tableRows,
  };
}
