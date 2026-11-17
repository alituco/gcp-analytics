import { useEffect, useState } from "react";

import { fetchHotColdAnalysis } from "../api/dunnHotColdApi";
import type { HotColdAnalysisResponse } from "../api/types";

export function useDunnHotColdAnalysis(params: {
  view: "week" | "period";
  weekStart: string | null;
  periodStart: string | null;
  storeId: string;
}) {
  const [data, setData] = useState<HotColdAnalysisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void fetchHotColdAnalysis({
      weeks: 12,
      signal: controller.signal,
      view: params.view,
      weekStart: params.weekStart,
      periodStart: params.periodStart,
      storeId: params.storeId === "ALL" ? null : params.storeId,
    })
      .then((response) => {
        if (!controller.signal.aborted) setData(response);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to load hot / cold analysis.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    params.periodStart,
    params.storeId,
    params.view,
    params.weekStart,
    refreshKey,
  ]);

  return {
    data,
    loading,
    error,
    retry: () => setRefreshKey((value) => value + 1),
  };
}
