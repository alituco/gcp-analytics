import React from "react";
import { PriceHistoryChart } from "../reciprofityRecipes/components/PriceHistoryChart";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  fullRecipeCostHistoryMetric,
  hasFullRecipeCost,
} from "./recipeCostHistoryDisplay";
import type { CatalogRecipeCostHistory as History } from "./types";
import { purchaseCutoffLabel } from "./costBasis";
import { recipeHistoryUnavailableMessage } from "./nestedRecipeCostDisplay";

export function CatalogRecipeCostHistory({
  history,
  storeId,
}: {
  history: History;
  storeId: string | null;
}) {
  const months =
    history.histories.find((entry) => entry.storeId === storeId)?.months ?? [];
  const cutoff = purchaseCutoffLabel(history.asOf ?? history.sourceEnd);
  const subtitle = `Latest available prices by month${cutoff ? ` · Through ${cutoff}` : ""}`;
  return months.some(hasFullRecipeCost) ? (
    <PriceHistoryChart
      title="Estimated full recipe cost history"
      subtitle={subtitle}
      metrics={[
        fullRecipeCostHistoryMetric(
          months,
          history.scope,
          Boolean(history.servingEstimate),
        ),
      ]}
      dateLabel="As of"
    />
  ) : (
    <section
      className={shared.historyCard}
      aria-label="Recipe cost history availability"
    >
      <h2>Estimated full recipe cost history</h2>
      <p className={shared.sourceNote}>{subtitle}</p>
      <p role="status">{recipeHistoryUnavailableMessage(history, storeId)}</p>
    </section>
  );
}
