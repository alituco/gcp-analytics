import type { PriceHistoryMetric } from "../reciprofityRecipes/components/PriceHistoryChart";
import { costingNote } from "./catalogDisplay";
import type { CatalogPurchasePriceSeries } from "./types";

/** Physical quantities only: never equate fluid ounces with weight ounces. */
const units: Record<string, [string, number]> = {
  LB: ["lb", 1],
  OZ: ["lb", 1 / 16],
  KG: ["lb", 1000 / 453.59237],
  G: ["lb", 1 / 453.59237],
  GR: ["lb", 1 / 453.59237],
  GRM: ["lb", 1 / 453.59237],
  "FL OZ": ["fl oz", 1],
  GAL: ["fl oz", 128],
  GA: ["fl oz", 128],
  GL: ["fl oz", 128],
  FO: ["fl oz", 1],
  L: ["fl oz", 1000 / 29.5735295625],
  LT: ["fl oz", 1000 / 29.5735295625],
  LTR: ["fl oz", 1000 / 29.5735295625],
  ML: ["fl oz", 1 / 29.5735295625],
  QT: ["fl oz", 32],
  PT: ["fl oz", 16],
  CT: ["each", 1],
  EA: ["each", 1],
};

export function comparableUnit(unit: string): [string, number] | undefined {
  return units[unit.trim().replace(/\s+/g, " ").toUpperCase()];
}

export function comparablePack(
  pack: string,
): { unit: string; quantity: number } | null {
  const match =
    /^\s*(\d+(?:\.\d+)?|\.\d+)\s*[x×]\s*(\d+(?:\.\d+)?|\.\d+)\s*([a-z ]+)\s*$/i.exec(
      pack,
    );
  if (!match) return null;
  const conversion = comparableUnit(match[3]);
  const quantity = Number(match[1]) * Number(match[2]) * (conversion?.[1] ?? 0);
  return conversion && Number.isFinite(quantity) && quantity > 0
    ? { unit: conversion[0], quantity }
    : null;
}

export function ingredientPurchaseMetrics(
  series: CatalogPurchasePriceSeries[],
  storeId: string | null = null,
): PriceHistoryMetric[] {
  const groups = new Map<string, PriceHistoryMetric>();
  const totals = new Map<
    string,
    Map<
      string,
      {
        spend: number;
        quantity: number;
        stores: Set<string>;
        suppliers: Set<string>;
        observations: number;
        assumptions: Set<string>;
      }
    >
  >();
  for (const s of series) {
    if (s.reviewDecision === "bad") continue;
    const pack = comparablePack(s.costingPack ?? s.pack);
    const uncertain =
      s.reviewDecision !== "good" && s.mappingStatus === "needs_review";
    // Unknown packs and tentative matches never enter the comparable group.
    const key = JSON.stringify([
      s.ingredientId ?? "product",
      pack?.unit ?? s.id,
      uncertain ? (s.productId ?? s.id) : "linked",
    ]);
    let metric = groups.get(key);
    if (!metric) {
      metric = {
        key,
        label: `${s.ingredientName ?? "Purchasing product"}${uncertain ? " · Match needs review" : ""}${!pack ? ` · ${s.pack} (not converted)` : ""}`,
        unit: pack?.unit ?? "case",
        compare: false,
        note: `${s.ingredientName ?? "Product"} · $/${pack?.unit ?? "case"}. ${pack ? "Packs converted to the same unit." : "Pack cannot be converted; shown separately per case."} ${storeId === null ? "All stores" : storeId || "Unknown store"} · Daily average weighted by quantity purchased across linked supplier products. Only stores with purchases on that date contribute.${uncertain ? " This product match needs review and is shown separately." : ""}`,
        points: [],
      };
      groups.set(key, metric);
    }
    let dates = totals.get(key);
    if (!dates) {
      dates = new Map();
      totals.set(key, dates);
    }
    for (const p of s.points) {
      // Store totals preserve the exact same spend/quantity weighting as All stores.
      // Older responses without breakdowns can still display All stores only.
      const purchases = p.stores?.length
        ? p.stores.filter(
            (store) => storeId === null || store.storeId === storeId,
          )
        : storeId === null
          ? [
              {
                storeId: "",
                totalSpend: p.totalSpend,
                totalCases: p.totalCases,
                observationCount: p.observationCount,
              },
            ]
          : [];
      for (const purchase of purchases) {
        const spend = Number(purchase.totalSpend);
        const quantity = Number(purchase.totalCases) * (pack?.quantity ?? 1);
        if (
          !Number.isFinite(spend) ||
          !Number.isFinite(quantity) ||
          spend <= 0 ||
          quantity <= 0
        )
          continue;
        let day = dates.get(p.date);
        if (!day) {
          day = {
            spend: 0,
            quantity: 0,
            stores: new Set(),
            suppliers: new Set(),
            observations: 0,
            assumptions: new Set(),
          };
          dates.set(p.date, day);
        }
        day.spend += spend;
        day.quantity += quantity;
        day.stores.add(purchase.storeId);
        day.suppliers.add(`${s.supplier}${s.sku ? ` #${s.sku}` : ""}`);
        day.observations += purchase.observationCount;
        if (
          s.costingPack &&
          s.conversionReason &&
          /^Assumption\b/i.test(s.conversionReason)
        ) {
          const note = costingNote(s.conversionReason);
          if (note) day.assumptions.add(note);
        }
      }
    }
  }
  for (const [key, metric] of groups) {
    metric.points = [...(totals.get(key) ?? [])]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, day]) => ({
        id: `${key}:${storeId ?? "all"}:${date}`,
        date,
        value: day.spend / day.quantity,
        description: `${day.stores.size} purchasing store${day.stores.size === 1 ? "" : "s"} · ${day.quantity.toLocaleString()} ${metric.unit} · ${day.spend.toLocaleString("en-US", { style: "currency", currency: "USD" })} purchased · ${[...day.suppliers].join(", ")}${day.assumptions.size ? ` · ${[...day.assumptions].join("; ")}` : ""}`,
      }));
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a.label.includes("needs review")) -
        Number(b.label.includes("needs review")) ||
      b.points.length - a.points.length,
  );
}
