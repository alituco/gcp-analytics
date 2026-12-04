import React, { useEffect, useState } from "react";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import RecipeSkeleton from "./RecipeSkeleton";
import { costingNotes } from "./catalogDisplay";
import { purchaseCutoffLabel } from "./costBasis";
import { getCatalogRecipeSales } from "./recipeSalesApi";
import {
  breakdownCostPerItem,
  DEFAULT_RECIPE_SALES_FILTERS,
  ingredientMarginPerItem,
  salesDateError,
  salesGapLabel,
  salesMoney,
  salesPercent,
} from "./recipeSalesDisplay";
import type { RecipeSalesFilters, RecipeSalesResult } from "./recipeSalesTypes";
import styles from "./RecipeSales.module.css";

const kindLabels = {
  base: "Recipe as listed",
  side: "Selected side",
  drink: "Selected drink",
  default_offset: "Included in recipe — removed once",
};

export function CatalogRecipeSales({
  recipeId,
  purchasingLocationId,
  asOf,
  onOpenRecipe,
}: {
  recipeId: string;
  purchasingLocationId: string | null;
  asOf?: string;
  onOpenRecipe: (id: string) => void;
}) {
  const [filters, setFilters] = useState<RecipeSalesFilters>(
    DEFAULT_RECIPE_SALES_FILTERS,
  );
  const [draft, setDraft] = useState<RecipeSalesFilters>(
    DEFAULT_RECIPE_SALES_FILTERS,
  );
  const [validation, setValidation] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{
    key: string;
    sales: RecipeSalesResult;
  } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([recipeId, purchasingLocationId, asOf, filters]);
  const sales = loaded?.key === key ? loaded.sales : null;
  const failed = failedKey === key;
  const estimates = costingNotes(sales?.assumptions);
  const measurements = costingNotes(sales?.opsConfirmations);

  useEffect(() => {
    let active = true;
    setFailedKey(null);
    getCatalogRecipeSales(recipeId, filters, purchasingLocationId, asOf)
      .then(({ sales: result }) => {
        if (active) setLoaded({ key, sales: result });
      })
      .catch(() => {
        if (active) setFailedKey(key);
      });
    return () => {
      active = false;
    };
  }, [recipeId, purchasingLocationId, asOf, filters, key, retry]);

  const stores =
    sales?.metadata.salesStores ?? loaded?.sales.metadata.salesStores ?? [];
  const storeOptions = stores.length
    ? stores
    : [
        {
          id: DEFAULT_RECIPE_SALES_FILTERS.salesStoreId,
          name: "Rockwall #356",
        },
      ];

  return (
    <section
      className={`${shared.dataCard} ${styles.section}`}
      aria-labelledby="recipe-sales-title"
    >
      <div className={shared.cardHeading}>
        <div>
          <h2 id="recipe-sales-title">Sales and ingredient cost</h2>
          <p>
            Matched standalone sales for this recipe. Combos include their
            recorded sides and drinks.
          </p>
        </div>
      </div>
      <div className={styles.body}>
        <form
          className={styles.filters}
          onSubmit={(event) => {
            event.preventDefault();
            const error = salesDateError(draft.startDate, draft.endDate);
            setValidation(error);
            if (!error) setFilters({ ...draft });
          }}
        >
          <label>
            <span>Sales store</span>
            <select
              aria-label="Sales store"
              value={draft.salesStoreId}
              onChange={(event) =>
                setDraft({ ...draft, salesStoreId: event.target.value })
              }
            >
              {storeOptions.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Start date</span>
            <input
              type="date"
              aria-label="Sales start date"
              required
              value={draft.startDate}
              min={sales?.metadata.availableStart ?? undefined}
              max={sales?.metadata.availableEnd ?? undefined}
              onChange={(event) =>
                setDraft({ ...draft, startDate: event.target.value })
              }
            />
          </label>
          <label>
            <span>End date</span>
            <input
              type="date"
              aria-label="Sales end date"
              required
              value={draft.endDate}
              min={sales?.metadata.availableStart ?? undefined}
              max={sales?.metadata.availableEnd ?? undefined}
              onChange={(event) =>
                setDraft({ ...draft, endDate: event.target.value })
              }
            />
          </label>
          <button type="submit">Update sales</button>
        </form>
        {validation ? (
          <p role="alert" className={styles.warning}>
            {validation}
          </p>
        ) : null}
        {failed ? (
          <p role="alert">
            Unable to load sales.{" "}
            <button
              type="button"
              className={styles.link}
              onClick={() => setRetry((value) => value + 1)}
            >
              Try again
            </button>
          </p>
        ) : !sales ? (
          <RecipeSkeleton variant="cards" label="Loading recipe sales" />
        ) : sales.status === "no_sales" ? (
          <p>
            No matched standalone sales in this period. Purchase costs and
            history are still available.
          </p>
        ) : sales.status === "not_available" ||
          sales.status === "prep_recipe" ? (
          <p>Sales data is unavailable for this recipe and period.</p>
        ) : (
          <>
            <p className={styles.scope}>
              {sales.metadata.salesStoreName} ·{" "}
              {purchaseCutoffLabel(sales.metadata.startDate)}–
              {purchaseCutoffLabel(sales.metadata.endDate)}
              {sales.metadata.partialDates.length
                ? " · Includes a partial sales day"
                : ""}
              <br />
              {sales.sales.signedUnits.toLocaleString()} net items ·{" "}
              {salesMoney(sales.sales.netSales)} net sales
            </p>
            <dl className={styles.metrics}>
              <div>
                <dt>Sold</dt>
                <dd>{sales.sales.signedUnits.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Average net selling price</dt>
                <dd>{salesMoney(sales.sales.averageNetSellingPrice)}</dd>
              </div>
              <div>
                <dt>Ingredient cost / item</dt>
                <dd>{salesMoney(sales.priced.averageMealCost)}</dd>
              </div>
              <div>
                <dt>Food cost</dt>
                <dd>{salesPercent(sales.priced.foodCostPct)}</dd>
              </div>
            </dl>
            <p className={styles.scope}>
              {ingredientMarginPerItem(sales) !== null && (
                <>
                  Estimated ingredient margin per item{" "}
                  {salesMoney(ingredientMarginPerItem(sales))}.{" "}
                </>
              )}
              {sales.priced.netSalesCoveragePct === null
                ? "Cost comparisons use fully priced sales entries."
                : `Cost and margin cover ${salesPercent(sales.priced.netSalesCoveragePct)} of matched net sales.`}
              {sales.priced.incompleteReceipts > 0
                ? ` ${sales.priced.incompleteReceipts.toLocaleString()} sales entries still need a complete cost.`
                : ""}
              {sales.priced.incompleteReceipts > 0 &&
              sales.priced.averageNetSellingPrice !== null
                ? ` Comparable average net selling price: ${salesMoney(sales.priced.averageNetSellingPrice)}.`
                : ""}
              <br />
              Purchasing store:{" "}
              {sales.costBasis.purchasingLocationId ?? "All stores"} · Latest
              prices
              {sales.costBasis.asOf
                ? ` as of ${purchaseCutoffLabel(sales.costBasis.asOf)}`
                : ""}
              . Sales dates change the sales mix; costs use those latest
              purchase prices.
            </p>
            {sales.priced.averageMealCost === null ? (
              <p className={styles.warning}>
                An average ingredient cost is unavailable for this selection.
              </p>
            ) : sales.breakdown.some((line) => line.kind !== "base") ? (
              <div className={shared.tableScroll}>
                <table className={styles.breakdown}>
                  <caption>
                    Average ingredient cost per item, using the fully priced
                    sales
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Component</th>
                      <th scope="col">How counted</th>
                      <th scope="col">Average cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sales.breakdown.map((line, index) => (
                      <tr key={`${line.kind}:${line.recipeId}:${index}`}>
                        <td>
                          {line.kind === "default_offset" ? (
                            line.name
                          ) : (
                            <>
                              <button
                                type="button"
                                className={styles.link}
                                onClick={() => onOpenRecipe(line.recipeId)}
                              >
                                {line.name}
                              </button>
                              <small>Recipe #{line.sourceId}</small>
                            </>
                          )}
                        </td>
                        <td>
                          {kindLabels[line.kind]}
                          <small>
                            Avg.{" "}
                            {(
                              line.signedQuantity / sales.priced.signedUnits
                            ).toLocaleString("en-US", {
                              maximumFractionDigits: 3,
                            })}{" "}
                            per item
                          </small>
                        </td>
                        <td>
                          {salesMoney(
                            breakdownCostPerItem(
                              line.knownCost,
                              sales.priced.signedUnits,
                            ),
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th colSpan={2} scope="row">
                        Full ingredient cost
                      </th>
                      <td>{salesMoney(sales.priced.averageMealCost)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : null}
            <p className={styles.scope}>
              Topping changes are paused; the listed recipe ingredients are
              kept. Additional packaging and operating costs are separate.
            </p>
            {estimates.length || measurements.length || sales.gaps.length ? (
              <details className={styles.evidence}>
                <summary>Cost details</summary>
                {estimates.length ? (
                  <>
                    <h3>Estimates used</h3>
                    <ul>
                      {estimates.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {measurements.length ? (
                  <>
                    <h3>Measurements</h3>
                    <ul>
                      {measurements.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {sales.gaps.length ? (
                  <>
                    <h3>Missing information</h3>
                    <ul>
                      {sales.gaps.map((gap, index) => (
                        <li key={`${gap.reason}:${gap.posId}:${index}`}>
                          {gap.name}: {salesGapLabel(gap.reason)} (
                          {gap.receipts.toLocaleString()} sales entries).
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </details>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
