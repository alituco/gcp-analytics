import { useEffect, useMemo, useState } from "react";

import type {
  DashboardResponse,
  DailyRow,
  DunnStore,
  Totals,
} from "../api/types";
import { fetchDashboard, fetchStores } from "../api/netSalesApi";
import { num, pct } from "@/src/lib/format/number";
import {
  shiftYMDByYears,
  weekdayFromYMD,
  weekdayIndexFromYMD,
} from "@/src/lib/dates/ymd";

export type TableMode = "exact" | "comparative";
export type CardMode = "week" | "day";

export type TableRow = {
  curDayName: string;
  curDate: string;
  curNet: number;
  lyDayName: string;
  lyDate: string;
  lyNet: number;
  delta: number;
  pct: number | null;
};

const WEEKDAY_ORDER_SUN_START = [0, 1, 2, 3, 4, 5, 6] as const;

export function useNetSales(params: {
  asOf: string;
  days: number;
  tableMode: TableMode;
  cardMode: CardMode;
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

  // load dashboard when params change
  useEffect(() => {
    (async () => {
      setLoading(true);
      setErr(null);
      try {
        const d = await fetchDashboard({
          store: selectedStoreId,
          days: params.days,
          asOf: params.asOf,
        });
        setDash(d);
      } catch (e: any) {
        setErr(e?.message ?? "Failed to load dashboard");
        setDash(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [selectedStoreId, params.days, params.asOf, params.refreshKey]);

  const curDaily = useMemo(
    () => (dash?.current?.daily ?? []) as DailyRow[],
    [dash],
  );
  const lyDaily = useMemo(
    () => (dash?.last_year?.daily ?? []) as DailyRow[],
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

  // "Day" cards = last day in the window
  const cardDay = useMemo(() => {
    const cur = curDaily.length ? curDaily[curDaily.length - 1] : null;
    const ly = lyDaily.length ? lyDaily[lyDaily.length - 1] : null;
    const label = cur?.day
      ? `${weekdayFromYMD(cur.day, "short")} ${cur.day}`
      : "—";
    return { cur, ly, label };
  }, [curDaily, lyDaily]);

  const cardTotals = useMemo(() => {
    const curSrc: Partial<Totals> | null =
      params.cardMode === "week"
        ? (dash?.current?.totals ?? null)
        : (cardDay.cur as any);
    const lySrc: Partial<Totals> | null =
      params.cardMode === "week"
        ? (dash?.last_year?.totals ?? null)
        : (cardDay.ly as any);

    const curOrders = num(curSrc?.orders_count);
    const lyOrders = num(lySrc?.orders_count);

    const curNet = num(curSrc?.net_sales);
    const lyNet = num(lySrc?.net_sales);

    const deltaNet = curNet - lyNet;
    const netPct = pct(deltaNet, lyNet);

    return { curOrders, lyOrders, curNet, lyNet, deltaNet, netPct };
  }, [dash, params.cardMode, cardDay]);

  const tableRows: TableRow[] = useMemo(() => {
    if (!curDaily.length) return [];

    if (params.tableMode === "exact") {
      return curDaily.map((cur, i) => {
        const ly = lyDaily[i];
        const lyDate = ly?.day ?? shiftYMDByYears(cur.day, -1);

        const curNet = num(cur.net_sales);
        const lyNet = ly ? num(ly.net_sales) : 0;

        const delta = curNet - lyNet;
        const p = pct(delta, lyNet);

        return {
          curDayName: weekdayFromYMD(cur.day, "long"),
          curDate: cur.day,
          curNet,
          lyDayName: weekdayFromYMD(lyDate, "long"),
          lyDate,
          lyNet,
          delta,
          pct: p,
        };
      });
    }

    const curByWd = new Map<number, DailyRow>();
    const lyByWd = new Map<number, DailyRow>();
    for (const r of curDaily) curByWd.set(weekdayIndexFromYMD(r.day), r);
    for (const r of lyDaily) lyByWd.set(weekdayIndexFromYMD(r.day), r);

    const rows: TableRow[] = [];
    for (const wd of WEEKDAY_ORDER_SUN_START) {
      const cur = curByWd.get(wd);
      const ly = lyByWd.get(wd);

      const curDate = cur?.day ?? "—";
      const lyDate = ly?.day ?? "—";

      const curNet = cur ? num(cur.net_sales) : 0;
      const lyNet = ly ? num(ly.net_sales) : 0;

      const delta = curNet - lyNet;
      const p = pct(delta, lyNet);

      const wdName = (() => {
        const base = new Date(Date.UTC(2023, 0, 1 + wd));
        return base.toLocaleDateString("en-US", {
          weekday: "long",
          timeZone: "UTC",
        });
      })();

      rows.push({
        curDayName: wdName,
        curDate,
        curNet,
        lyDayName: wdName,
        lyDate,
        lyNet,
        delta,
        pct: p,
      });
    }

    return rows;
  }, [curDaily, lyDaily, params.tableMode]);

  return {
    stores,
    selectedStore,
    selectedStoreId,
    setSelectedStoreId,

    loading,
    err,
    dash,

    curDaily,
    lyDaily,
    cardDay,
    cardTotals,
    tableRows,
  };
}
