import { useEffect, useMemo, useState } from "react";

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
  { value: "all_comp", label: "Comp Stores" },
  { value: "similar_sqft", label: "Similar Square Feet" },
  { value: "net_sales_quartile", label: "Net Sales Quartile" },
  { value: "labor_hours_quartile", label: "Labor Hours Quartile" },
  {
    value: "cogs_quartile",
    label: "Food & Beverage Purchases Peers",
  },
];

// All peer types we prefetch in parallel so cohort-tab switching is instant.
const ALL_PEER_TYPES: ScorecardPeerType[] = [
  "system_avg",
  "all_comp",
  "similar_sqft",
  "net_sales_quartile",
  "labor_hours_quartile",
  "cogs_quartile",
  "invoice_quartile",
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
    useState<ScorecardPeerType>("system_avg");
  const [storeOptions, setStoreOptions] = useState<StoreOption[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);

  // Cache: one entry per (asOf + storeId + period) → map of peerType → response
  const [scorecardCache, setScorecardCache] = useState<
    Map<string, Map<ScorecardPeerType, RustyFranchiseeScorecardResponse>>
  >(() => new Map());

  const [loadingStores, setLoadingStores] = useState(true);
  // True only while the initial parallel prefetch for a store/period/asOf is in-flight
  const [loadingScorecard, setLoadingScorecard] = useState(false);
  const [loadingScorecardMode, setLoadingScorecardMode] = useState<
    "full" | "benchmark" | "idle"
  >("idle");
  const [error, setError] = useState<string | null>(null);

  const asOf = useMemo(() => toYMDLocal(selectedDate), [selectedDate]);

  // Derived: the currently-visible scorecard (instant from cache once loaded)
  const cacheKey = selectedStoreId
    ? `${asOf}|${selectedStoreId}|${selectedPeriod}`
    : null;
  const scorecard: RustyFranchiseeScorecardResponse | null = useMemo(() => {
    if (!cacheKey) return null;
    return scorecardCache.get(cacheKey)?.get(selectedPeerType) ?? null;
  }, [cacheKey, scorecardCache, selectedPeerType]);

  // Load store list once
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

  // Prefetch ALL peer types in parallel whenever store / period / asOf changes
  useEffect(() => {
    if (!selectedStoreId) {
      setLoadingScorecardMode("idle");
      return;
    }

    const key = `${asOf}|${selectedStoreId}|${selectedPeriod}`;

    // Already cached — nothing to do
    if (scorecardCache.has(key)) return;

    let cancelled = false;
    (async () => {
      try {
        setLoadingScorecard(true);
        setLoadingScorecardMode("full");
        setError(null);

        // Fire all peer-type requests simultaneously
        const results = await Promise.all(
          ALL_PEER_TYPES.map((peerType) =>
            fetchRustyFranchiseeScorecard({
              asOf,
              storeId: selectedStoreId,
              period: selectedPeriod,
              peerType,
            }).then((data) => ({ peerType, data })),
          ),
        );

        if (cancelled) return;

        const peerMap = new Map<
          ScorecardPeerType,
          RustyFranchiseeScorecardResponse
        >();
        for (const { peerType, data } of results) {
          peerMap.set(peerType, data);
        }

        setScorecardCache((prev) => {
          const next = new Map(prev);
          next.set(key, peerMap);
          return next;
        });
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
    // scorecardCache intentionally omitted — we only want this to re-run when
    // the "identity" of the query changes, not when the cache itself updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asOf, selectedPeriod, selectedStoreId]);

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
