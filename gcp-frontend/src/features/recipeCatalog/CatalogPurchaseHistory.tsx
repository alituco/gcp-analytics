import React, { useEffect, useMemo, useState } from "react";
import { PriceHistoryChart } from "../reciprofityRecipes/components/PriceHistoryChart";
import { ingredientPurchaseMetrics } from "./purchaseHistoryMetrics";
import { purchaseCutoffLabel } from "./costBasis";
import type { CatalogPurchasePriceSeries } from "./types";
import styles from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";

export function CatalogPurchaseHistory({
  series,
  loaded,
  asOf,
}: {
  series: CatalogPurchasePriceSeries[];
  loaded: boolean;
  asOf?: string | null;
}) {
  const [storeId, setStoreId] = useState<string | null>(null);
  const stores = useMemo(
    () =>
      [
        ...new Set(
          series.flatMap((s) =>
            s.points.flatMap((p) =>
              (p.stores ?? []).map((store) => store.storeId),
            ),
          ),
        ),
      ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [series],
  );
  useEffect(() => setStoreId(null), [series]);
  const metrics = useMemo(
    () => ingredientPurchaseMetrics(series, storeId),
    [series, storeId],
  );
  const cutoff = purchaseCutoffLabel(asOf);
  return (
    <PriceHistoryChart
      title="Ingredient price history"
      subtitle={`Average purchase price${cutoff ? ` · Through ${cutoff}` : ""}`}
      dateLabel="Purchase date"
      metricLabel="Unit"
      controls={
        stores.length > 0 ? (
          <label className={styles.metricSelect}>
            <span>Store</span>
            <select
              aria-label="Price history store"
              value={storeId === null ? "all" : `store:${storeId}`}
              onChange={(event) =>
                setStoreId(
                  event.target.value === "all"
                    ? null
                    : event.target.value.slice(6),
                )
              }
            >
              <option value="all">All stores ({stores.length})</option>
              {stores.map((id) => (
                <option key={id} value={`store:${id}`}>
                  {id || "Unknown store"}
                </option>
              ))}
            </select>
          </label>
        ) : null
      }
      metrics={metrics}
      emptyMessage={
        loaded
          ? "No eligible purchases are available for this ingredient’s linked products."
          : "Purchase history has not been loaded yet."
      }
    />
  );
}
