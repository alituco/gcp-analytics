import { useEffect, useMemo, useState } from "react";

import type {
  DashboardResponse,
  HourlyPeriod,
  HourlyRow,
  Totals,
} from "../api/types";
import { fetchDashboard } from "../api/hourlySalesApi";
import { num, pct } from "@/src/lib/format/number";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";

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
  brand: AnalyticsBrand | null;
  asOf: string; // YYYY-MM-DD
  period: HourlyPeriod;
  refreshKey: number;
  selectedStoreId: string;
  weekday: string;
}) {
  const { selectedStoreId } = params;
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dash, setDash] = useState<DashboardResponse | null>(null);

  // load dashboard when params change
  useEffect(() => {
    const brand = params.brand;
    if (!brand) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErr(null);
      try {
        const d = await fetchDashboard({
          brand,
          store: selectedStoreId,
          weekday: params.weekday,
          period: params.period,
          asOf: params.asOf,
        });
        if (!cancelled) setDash(d);
      } catch (e: any) {
        if (!cancelled) {
          setErr(e?.message ?? "Failed to load dashboard");
          setDash(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    selectedStoreId,
    params.brand,
    params.period,
    params.asOf,
    params.refreshKey,
    params.weekday,
  ]);

  const curHourly = useMemo(
    () => (dash?.current?.hourly ?? []) as HourlyRow[],
    [dash],
  );
  const lyHourly = useMemo(
    () => (dash?.last_year?.hourly ?? []) as HourlyRow[],
    [dash],
  );

  const days = dash?.range.days ?? 0;
  const avgDivisor = Math.max(1, days);
  const priorDivisor = Math.max(1, dash?.range.lastYearDays ?? days);

  const cardTotals = useMemo(() => {
    const curTotals: Partial<Totals> | null = dash?.current?.totals ?? null;
    const lyTotals: Partial<Totals> | null = dash?.last_year?.totals ?? null;

    // totals are for the full range; convert to per-day average
    const curNetTotal =
      curTotals?.net_sales ?? curHourly.reduce((a, r) => a + salesValue(r), 0);
    const lyNetTotal =
      lyTotals?.net_sales ?? lyHourly.reduce((a, r) => a + salesValue(r), 0);

    const curAvg = num(curNetTotal) / avgDivisor;
    const lyAvg = num(lyNetTotal) / priorDivisor;

    const deltaNet = curAvg - lyAvg;
    const netPct = pct(deltaNet, lyAvg);

    return { curAvg, lyAvg, deltaNet, netPct, days };
  }, [dash, curHourly, lyHourly, avgDivisor, priorDivisor, days]);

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
      const lySales = (ly ? salesValue(ly) : 0) / priorDivisor;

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
  }, [curHourly, lyHourly, avgDivisor, priorDivisor]);

  return {
    loading,
    err,
    dash,

    days,
    curHourly,
    lyHourly,

    cardTotals,

    tableRows,
  };
}
