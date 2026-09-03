import type { MetricReliabilityStatus } from "../dataQuality/types";

type CoverageStore = {
  storeName: string;
  labor: { qualityStatus: MetricReliabilityStatus };
  invoicePurchases: { qualityStatus: MetricReliabilityStatus };
};

export function metricCoverageStatusRank(
  status: MetricReliabilityStatus,
): number | null {
  if (status === "complete") return 0;
  if (status === "partial" || status === "stale") return 1;
  if (status === "insufficient" || status === "suspect_zero") return 2;
  if (status === "missing" || status === "unverified") return 3;
  if (status === "not_connected") return 4;
  // A metric that does not apply to a brand/store should not push an otherwise
  // healthy row to the bottom. If every metric is unsupported, it sorts last.
  return null;
}

function storeCoverageRank(store: CoverageStore): number {
  const ranks = [
    metricCoverageStatusRank(store.labor.qualityStatus),
    metricCoverageStatusRank(store.invoicePurchases.qualityStatus),
  ].filter((rank): rank is number => rank !== null);
  return ranks.length > 0 ? Math.max(...ranks) : 5;
}

export function compareMetricCoverageStores(
  left: CoverageStore,
  right: CoverageStore,
): number {
  const leftWorstStatus = storeCoverageRank(left);
  const rightWorstStatus = storeCoverageRank(right);
  return (
    leftWorstStatus - rightWorstStatus ||
    left.storeName.localeCompare(right.storeName, "en", {
      numeric: true,
      sensitivity: "base",
    })
  );
}
