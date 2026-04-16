import { useEffect, useMemo, useRef, useState } from "react";

import {
  fetchRustyFranchiseeScorecard,
  fetchRustyStoreOptions,
} from "../api/franchiseeScorecardApi";
import type {
  RustyFranchiseeScorecardResponse,
  ScorecardPeerType,
  ScorecardPeriod,
  StoreOption,
} from "../api/types";

const PERIOD_OPTIONS: ScorecardPeriod[] = ["WTD", "PTD", "QTD", "YTD"];
const PEER_TYPE_OPTIONS: Array<{
  value: ScorecardPeerType;
  label: string;
}> = [
  { value: "all_comp", label: "All Open Comp Stores" },
  { value: "similar_sqft", label: "Similar Square Feet" },
  { value: "net_sales_quartile", label: "Net Sales Quartile" },
  { value: "labor_hours_quartile", label: "Labor Hours Quartile" },
  { value: "cogs_quartile", label: "COGS (Food + Bev) Peers" },
];
const SCORECARD_AS_OF_TIMEZONE = "America/Los_Angeles";
const SCORECARD_AS_OF_UNLOCK_HOUR = 9;

function toYMDLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function shiftYmdDays(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function ymdToLocalDate(ymd: string): Date {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function ymdAndHourInTimezone(
  timeZone: string,
  now: Date = new Date(),
): { ymd: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  const hourRaw = parts.find((p) => p.type === "hour")?.value;
  const hour = Number.parseInt(hourRaw ?? "", 10);

  if (!year || !month || !day || !Number.isFinite(hour)) {
    throw new Error(`Failed to derive current date in timezone ${timeZone}`);
  }

  return { ymd: `${year}-${month}-${day}`, hour };
}

function defaultAsOfDate(): Date {
  const nowLocal = ymdAndHourInTimezone(SCORECARD_AS_OF_TIMEZONE);
  const shiftDays = nowLocal.hour >= SCORECARD_AS_OF_UNLOCK_HOUR ? -1 : -2;
  return ymdToLocalDate(shiftYmdDays(nowLocal.ymd, shiftDays));
}

export function useFranchiseeScorecard() {
  const [selectedDate, setSelectedDate] = useState<Date>(defaultAsOfDate);
  const [selectedPeriod, setSelectedPeriod] = useState<ScorecardPeriod>("PTD");
  const [selectedPeerType, setSelectedPeerType] =
    useState<ScorecardPeerType>("all_comp");
  const [storeOptions, setStoreOptions] = useState<StoreOption[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);
  const [scorecard, setScorecard] =
    useState<RustyFranchiseeScorecardResponse | null>(null);

  const [loadingStores, setLoadingStores] = useState(true);
  const [loadingScorecard, setLoadingScorecard] = useState(false);
  const [loadingScorecardMode, setLoadingScorecardMode] = useState<
    "full" | "benchmark" | "idle"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const previousQueryRef = useRef<{
    asOf: string;
    selectedPeriod: ScorecardPeriod;
    selectedPeerType: ScorecardPeerType;
    selectedStoreId: number;
  } | null>(null);

  const asOf = useMemo(() => toYMDLocal(selectedDate), [selectedDate]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoadingStores(true);
        setError(null);
        const options = await fetchRustyStoreOptions();
        if (cancelled) return;

        setStoreOptions(options);
        setSelectedStoreId((prev) => {
          if (prev && options.some((o) => o.storeIdNum === prev)) return prev;
          return options[0]?.storeIdNum ?? null;
        });
      } catch (err) {
        if (cancelled) return;
        const detail =
          err instanceof Error ? err.message : "Failed to load stores";
        setError(detail);
      } finally {
        if (!cancelled) setLoadingStores(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedStoreId) {
      setScorecard(null);
      setLoadingScorecardMode("idle");
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const previousQuery = previousQueryRef.current;
        const isBenchmarkOnlyRefresh =
          previousQuery !== null &&
          previousQuery.asOf === asOf &&
          previousQuery.selectedPeriod === selectedPeriod &&
          previousQuery.selectedStoreId === selectedStoreId &&
          previousQuery.selectedPeerType !== selectedPeerType;

        setLoadingScorecardMode(isBenchmarkOnlyRefresh ? "benchmark" : "full");
        setLoadingScorecard(true);
        setError(null);
        const payload = await fetchRustyFranchiseeScorecard({
          asOf,
          storeId: selectedStoreId,
          period: selectedPeriod,
          peerType: selectedPeerType,
        });
        if (cancelled) return;
        setScorecard(payload);
        previousQueryRef.current = {
          asOf,
          selectedPeriod,
          selectedPeerType,
          selectedStoreId,
        };
      } catch (err) {
        if (cancelled) return;
        const detail =
          err instanceof Error ? err.message : "Failed to load scorecard";
        setError(detail);
      } finally {
        if (!cancelled) {
          setLoadingScorecard(false);
          setLoadingScorecardMode("idle");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [asOf, selectedPeriod, selectedPeerType, selectedStoreId]);

  return {
    selectedDate,
    selectedPeriod,
    selectedPeerType,
    storeOptions,
    selectedStoreId,
    scorecard,
    loadingStores,
    loadingScorecard,
    loadingScorecardMode,
    error,
    periodOptions: PERIOD_OPTIONS,
    peerTypeOptions: PEER_TYPE_OPTIONS,
    setSelectedDate,
    setSelectedPeriod,
    setSelectedPeerType,
    setSelectedStoreId,
  };
}
