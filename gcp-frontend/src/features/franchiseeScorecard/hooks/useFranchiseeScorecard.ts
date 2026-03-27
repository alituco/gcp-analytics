import { useEffect, useMemo, useState } from "react";

import {
  fetchRustyFranchiseeScorecard,
  fetchRustyStoreOptions,
} from "../api/franchiseeScorecardApi";
import type {
  RustyFranchiseeScorecardResponse,
  ScorecardPeriod,
  StoreOption,
} from "../api/types";

const PERIOD_OPTIONS: ScorecardPeriod[] = ["WTD", "PTD", "QTD", "YTD"];

function toYMDLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function defaultAsOfDate(): Date {
  const now = new Date();
  const localMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    0,
    0,
    0,
    0,
  );
  localMidnight.setDate(localMidnight.getDate() - 1);
  return localMidnight;
}

export function useFranchiseeScorecard() {
  const [selectedDate, setSelectedDate] = useState<Date>(defaultAsOfDate);
  const [selectedPeriod, setSelectedPeriod] = useState<ScorecardPeriod>("PTD");
  const [storeOptions, setStoreOptions] = useState<StoreOption[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);
  const [scorecard, setScorecard] =
    useState<RustyFranchiseeScorecardResponse | null>(null);

  const [loadingStores, setLoadingStores] = useState(true);
  const [loadingScorecard, setLoadingScorecard] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        setLoadingScorecard(true);
        setError(null);
        const payload = await fetchRustyFranchiseeScorecard({
          asOf,
          storeId: selectedStoreId,
          period: selectedPeriod,
        });
        if (cancelled) return;
        setScorecard(payload);
      } catch (err) {
        if (cancelled) return;
        const detail =
          err instanceof Error ? err.message : "Failed to load scorecard";
        setError(detail);
      } finally {
        if (!cancelled) setLoadingScorecard(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [asOf, selectedPeriod, selectedStoreId]);

  return {
    selectedDate,
    selectedPeriod,
    storeOptions,
    selectedStoreId,
    scorecard,
    loadingStores,
    loadingScorecard,
    error,
    periodOptions: PERIOD_OPTIONS,
    setSelectedDate,
    setSelectedPeriod,
    setSelectedStoreId,
  };
}
