import React from "react";
import css from "./CatalogDetail.module.css";
import { costAmount } from "./catalogDisplay";
import { PriceHistoryChart } from "../reciprofityRecipes/components/PriceHistoryChart";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  fullRecipeCostHistoryMetric,
  hasFullRecipeCost,
} from "./recipeCostHistoryDisplay";
import type { CatalogRecipeCostHistory as History } from "./types";
import { purchaseCutoffLabel } from "./costBasis";
import { recipeHistoryUnavailableMessage } from "./nestedRecipeCostDisplay";
import RecipeSkeleton from "./RecipeSkeleton";

export function CatalogRecipeCostHistorySkeleton() {
  return (
    <div
      className={css.historyGrid}
      role="status"
      aria-label="Loading recipe cost history"
    >
      <section className={shared.historyCard} aria-hidden="true">
        <div className={shared.historyHeader}>
          <h2>Cost by month</h2>
          <RecipeSkeleton variant="line" />
        </div>
        <div className={shared.chart}>
          <RecipeSkeleton variant="chart" />
        </div>
      </section>
      <section className={css.historyTable} aria-hidden="true">
        <h2>Monthly cost</h2>
        <table className={css.simple}>
          <MonthlyCostTableHead />
          <tbody>
            {Array.from({ length: 6 }, (_, row) => (
              <tr key={row}>
                <td>
                  <RecipeSkeleton variant="line" />
                </td>
                <td>
                  <RecipeSkeleton variant="line" />
                </td>
                <td>
                  <RecipeSkeleton variant="line" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function MonthlyCostTableHead() {
  return (
    <thead>
      <tr>
        <th>Month</th>
        <th>Cost</th>
        <th>Change</th>
      </tr>
    </thead>
  );
}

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
  const fullCost = months.some(hasFullRecipeCost);
  const hasSubtotal = months.some(
    (m) => m.pricedInputs > 0 && m.knownSubtotal != null,
  );
  const metric = fullRecipeCostHistoryMetric(
    months,
    history.scope,
    Boolean(history.servingEstimate),
  );
  const chartMetric = fullCost
    ? metric
    : {
        ...metric,
        key: "known-subtotal",
        label: "Known subtotal",
        points: metric.points.map((point, i) => ({
          ...point,
          value: months[i].pricedInputs > 0 ? months[i].knownSubtotal : null,
        })),
      };
  return (
    <div className={css.historyGrid}>
      {fullCost || hasSubtotal ? (
        <PriceHistoryChart
          title={fullCost ? "Cost by month" : "Known subtotal by month"}
          subtitle={subtitle}
          metrics={[chartMetric]}
          dateLabel="As of"
        />
      ) : (
        <section
          className={shared.historyCard}
          aria-label="Recipe cost history availability"
        >
          <h2>Estimated full recipe cost history</h2>
          <p className={shared.sourceNote}>{subtitle}</p>
          <p role="status">
            {recipeHistoryUnavailableMessage(history, storeId)}
          </p>
        </section>
      )}
      {months.length > 0 && (
        <section className={css.historyTable}>
          <h2>Monthly cost</h2>
          <table className={css.simple}>
            <MonthlyCostTableHead />
            <tbody>
              {months
                .map((month, i) => {
                  const previous = months[i - 1];
                  const complete = hasFullRecipeCost(month);
                  const change =
                    complete &&
                    previous &&
                    hasFullRecipeCost(previous) &&
                    month.total !== null &&
                    previous.total !== null
                      ? month.total - previous.total
                      : null;
                  return (
                    <tr key={month.month}>
                      <td>
                        {new Date(
                          month.month + "-15T12:00:00Z",
                        ).toLocaleDateString("en-US", {
                          month: "short",
                          year: "numeric",
                          timeZone: "UTC",
                        })}
                      </td>
                      <td>
                        {complete ? (
                          costAmount(String(month.total))
                        ) : month.knownSubtotal !== null &&
                          month.pricedInputs > 0 ? (
                          <>
                            {costAmount(String(month.knownSubtotal))}
                            <small>Known subtotal</small>
                          </>
                        ) : (
                          "Pending"
                        )}
                      </td>
                      <td>
                        {change === null
                          ? "—"
                          : change.toLocaleString("en-US", {
                              style: "currency",
                              currency: "USD",
                              signDisplay: "exceptZero",
                            })}
                      </td>
                    </tr>
                  );
                })
                .reverse()}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
