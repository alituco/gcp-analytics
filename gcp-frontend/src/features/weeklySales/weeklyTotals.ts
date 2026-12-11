import type { Store } from "./types";

type WeeklyAmounts = Pick<
  Store,
  | "weeklySales"
  | "weeklyTraffic"
  | "salesChangePercent"
  | "trafficChangePercent"
  | "isComp"
  | "lastYearWeeklySales"
  | "lastYearWeeklyTraffic"
>;

export function weeklyTotals(
  stores: readonly WeeklyAmounts[],
  matchCompStores: boolean,
) {
  const totalSales = stores.reduce((sum, store) => sum + store.weeklySales, 0);
  const totalTraffic = stores.reduce(
    (sum, store) => sum + store.weeklyTraffic,
    0,
  );
  if (!matchCompStores) {
    const count = stores.length || 1;
    return {
      totalSales,
      totalTraffic,
      salesChangePercent:
        stores.reduce((sum, store) => sum + store.salesChangePercent, 0) /
        count,
      trafficChangePercent:
        stores.reduce((sum, store) => sum + store.trafficChangePercent, 0) /
        count,
      matchedCompStores: 0,
    };
  }

  let matchedCompStores = 0;
  let currentSales = 0;
  let priorSales = 0;
  let currentTraffic = 0;
  let priorTraffic = 0;
  for (const store of stores) {
    const priorStoreSales = store.lastYearWeeklySales;
    const priorStoreTraffic = store.lastYearWeeklyTraffic;
    if (
      !store.isComp ||
      priorStoreSales === undefined ||
      !Number.isFinite(priorStoreSales) ||
      priorStoreTraffic === undefined ||
      !Number.isFinite(priorStoreTraffic)
    )
      continue;
    matchedCompStores++;
    currentSales += store.weeklySales;
    priorSales += priorStoreSales;
    currentTraffic += store.weeklyTraffic;
    priorTraffic += priorStoreTraffic;
  }
  return {
    totalSales,
    totalTraffic,
    salesChangePercent: priorSales
      ? ((currentSales - priorSales) * 100) / Math.abs(priorSales)
      : NaN,
    trafficChangePercent: priorTraffic
      ? ((currentTraffic - priorTraffic) * 100) / Math.abs(priorTraffic)
      : NaN,
    matchedCompStores,
  };
}
