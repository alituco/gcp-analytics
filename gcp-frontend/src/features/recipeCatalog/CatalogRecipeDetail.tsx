import React, { useEffect, useState } from "react";

import {
  RecipeDetailPage,
  RecipeInfoCard,
  type RecipeDetailComponent,
} from "../recipes/components/RecipeDetailPage";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import { PurchasingProducts } from "./CatalogProducts";
import {
  costAmount,
  costingQuantityDiffers,
  recipeTypeLabel,
} from "./catalogDisplay";
import { MOOYAH_RECIPE_COST_BASIS, purchaseCutoffLabel } from "./costBasis";
import { getCatalogRecipeCostHistory } from "./api";
import styles from "./RecipeCatalog.module.css";
import {
  CostLineAssumptions,
  CostLineOpsConfirmations,
} from "./RecipeCostDetails";
import type {
  CatalogRecipe,
  CatalogRecipeSummary,
  CatalogRecipeCostHistory as History,
} from "./types";
import { CatalogRecipeCostHistory } from "./CatalogRecipeCostHistory";
import { nestedPrepBatchReference } from "./nestedRecipeCostDisplay";
import { recipeReviewStatus } from "./recipeReviewStatus";
import {
  acceptedComponentQuantity,
  componentCostAssumptions,
  recipeComponentQuantityLabel,
} from "./recipeCostHistoryDisplay";

// Only the source adapter differs by brand. The page, component table and
// pricing/details cards are the same presentation used by Dunn recipes.
export function CatalogRecipeDetail({
  recipe,
  recipeSummaries,
  onBack,
  onOpenRecipe,
  onOpenIngredient,
  onOpenProduct,
}: {
  recipe: CatalogRecipe;
  recipeSummaries: ReadonlyMap<string, CatalogRecipeSummary>;
  onBack: () => void;
  onOpenRecipe: (id: string) => void;
  onOpenIngredient: (id: string) => void;
  onOpenProduct: (productId: string, ingredientId?: string) => void;
}) {
  const [history, setHistory] = useState<History | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [storeId, setStoreId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setHistory(null);
    setHistoryError(false);
    getCatalogRecipeCostHistory(recipe.recipeId)
      .then(({ history: result }) => {
        if (
          result.basis !== MOOYAH_RECIPE_COST_BASIS.basis ||
          !result.histories.every((scope) =>
            Array.isArray(scope.summary?.componentCosts),
          )
        )
          throw new Error("Unexpected recipe price basis");
        if (active) setHistory(result);
      })
      .catch(() => {
        if (active) setHistoryError(true);
      });
    return () => {
      active = false;
    };
  }, [recipe.recipeId, retry]);
  // Card, ingredient rows and chart all follow this one store selection and
  // the same latest purchase response. Never fall back to a saved reference cost.
  const summary = history?.histories.find(
    (h) => h.storeId === storeId,
  )?.summary;
  const complete = Boolean(summary?.complete && summary.total !== null);
  const reviewStatus = recipeReviewStatus(summary);
  const amount = (value: number | null | undefined) =>
    costAmount(value == null ? null : String(value));
  const isPrep = recipe.recipeType === "prep";
  const isDrinkServing = Boolean(history?.servingEstimate);
  const totalLabel = isPrep
    ? isDrinkServing
      ? "Latest serving cost"
      : "Latest batch cost"
    : "Latest recipe cost";
  const totalValue = historyError
    ? "Unavailable"
    : !history
      ? "Loading…"
      : complete
        ? amount(summary?.total)
        : "Incomplete";
  const components: RecipeDetailComponent[] = recipe.components.map(
    (component) => {
      const entity =
        component.componentType === "recipe"
          ? component.recipe
          : component.ingredient;
      const line = recipe.cost?.lines.find(
        (candidate) => candidate.componentId === component.componentId,
      );
      const historicalCost = summary?.componentCosts.find(
        (candidate) => candidate.componentId === component.componentId,
      );
      const acceptedQuantity = acceptedComponentQuantity(historicalCost);
      const servingNeeded =
        component.componentType === "recipe" &&
        historicalCost?.missingReason === "Portion conversion needed";
      const batchReference = nestedPrepBatchReference(
        component,
        historicalCost,
        component.recipe
          ? recipeSummaries.get(component.recipe.recipeId)
          : undefined,
        history,
        storeId,
      );
      const open = component.recipe
        ? () => onOpenRecipe(component.recipe!.recipeId)
        : component.ingredient
          ? () => onOpenIngredient(component.ingredient!.ingredientId)
          : undefined;
      return {
        id: component.componentId,
        kind: component.componentType,
        name: entity?.name || "Unavailable input",
        reference: entity
          ? `${component.componentType === "recipe" ? "Recipe" : "Ingredient"} #${entity.sourceId}`
          : undefined,
        quantity: recipeComponentQuantityLabel(
          acceptedQuantity?.quantity ?? component.quantity,
          acceptedQuantity?.unit ?? component.unit,
        ),
        quantityNote:
          !acceptedQuantity &&
          line &&
          costingQuantityDiffers(
            component.quantity,
            component.unit,
            line.quantity,
            line.unit,
          )
            ? `Costed as ${recipeComponentQuantityLabel(line.quantity, line.unit)}`
            : undefined,
        onOpen: open,
        products: component.recipe ? (
          <button
            type="button"
            className={shared.openRecipeLink}
            onClick={open}
          >
            View recipe
            <i className="ri-arrow-right-line" aria-hidden="true" />
          </button>
        ) : (
          <PurchasingProducts
            products={component.ingredient?.products}
            onOpenProduct={(id) =>
              onOpenProduct(id, component.ingredient?.ingredientId)
            }
          />
        ),
        cost: (
          <>
            <span>
              {historicalCost?.complete ? amount(historicalCost.cost) : "—"}
            </span>
            {batchReference !== null ? (
              <small className={styles.baseMixScope}>
                Prep batch estimate: {amount(batchReference)}
              </small>
            ) : null}
            {history && !historicalCost?.complete ? (
              <small className={styles.costWarning}>
                {servingNeeded
                  ? "Serving amount needed"
                  : (historicalCost?.missingReason ??
                    "No linked purchase price")}
              </small>
            ) : null}
            <CostLineAssumptions
              line={componentCostAssumptions(historicalCost, line)}
            />
            <CostLineOpsConfirmations
              confirmations={historicalCost?.opsConfirmations}
            />
          </>
        ),
      };
    },
  );

  return (
    <RecipeDetailPage
      recipeId={recipe.sourceId}
      name={recipe.name}
      meta={[recipeTypeLabel(recipe.recipeType), recipe.category].filter(
        (value): value is string => Boolean(value),
      )}
      onBack={onBack}
      afterHeader={
        <section className={shared.filters} aria-label="Recipe price basis">
          <p className={styles.source}>
            <strong>Latest purchase prices</strong> · Latest available
            {purchaseCutoffLabel(history?.asOf ?? history?.sourceEnd)
              ? ` as of ${purchaseCutoffLabel(history?.asOf ?? history?.sourceEnd)}`
              : ""}
            .
          </p>
          {history ? (
            <label className={shared.metricSelect}>
              <span>Purchasing store</span>
              <select
                aria-label="Recipe cost store"
                value={storeId === null ? "all" : `store:${storeId}`}
                onChange={(event) =>
                  setStoreId(
                    event.target.value === "all"
                      ? null
                      : event.target.value.slice(6),
                  )
                }
              >
                <option value="all">
                  All stores ({history.stores.length})
                </option>
                {history.stores.map((store) => (
                  <option key={store} value={`store:${store}`}>
                    {store}
                  </option>
                ))}
              </select>
            </label>
          ) : historyError ? (
            <div role="alert">
              Unable to load purchase costs.{" "}
              <button type="button" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </button>
            </div>
          ) : (
            <p role="status">Loading purchase costs…</p>
          )}
        </section>
      }
      components={components}
      costColumn={{ label: "Latest cost", totalLabel, total: totalValue }}
      pricing={
        <RecipeInfoCard
          title="Recipe pricing"
          rows={[
            {
              label: totalLabel,
              value: totalValue,
              available: true,
            },
            {
              label: "Inputs priced",
              value: `${summary?.pricedInputs ?? 0} of ${summary?.requiredInputs ?? 0}`,
              available: Boolean(summary),
            },
            {
              label: "Serving estimate",
              value: history?.servingEstimate ? (
                <>
                  {recipeComponentQuantityLabel(
                    history.servingEstimate.quantity,
                    history.servingEstimate.unit,
                  )}
                  {history.servingEstimate.includesRefills
                    ? ", including refills"
                    : ""}
                  <small className={styles.costWarning}>
                    {history.servingEstimate.label}
                  </small>
                </>
              ) : null,
              available: Boolean(history?.servingEstimate),
            },
            {
              label: "Scope",
              value: recipe.cost?.baseMixOnly
                ? "Base mix only"
                : isPrep
                  ? isDrinkServing
                    ? "One estimated drink"
                    : "Whole listed batch"
                  : "Listed recipe inputs",
              available: true,
            },
            {
              label: "Purchasing stores",
              value: storeId ?? "All stores",
              available: Boolean(history),
            },
            {
              label: "Cost checks",
              value: reviewStatus?.label,
              available: Boolean(reviewStatus),
            },
            {
              label: "Ops confirmations",
              value: "Specific portions confirmed",
              available: Boolean(reviewStatus?.confirmations.length),
            },
          ]}
        />
      }
      details={
        <RecipeInfoCard
          title="Recipe details"
          rows={[
            {
              label: "Type",
              value: recipeTypeLabel(recipe.recipeType),
              available: true,
            },
            {
              label: "Category",
              value: recipe.category,
              available: Boolean(recipe.category),
            },
            {
              label: "Recipe ID",
              value: `#${recipe.sourceId}`,
              available: true,
            },
          ]}
        />
      }
      footer={
        <>
          {history ? (
            <CatalogRecipeCostHistory history={history} storeId={storeId} />
          ) : null}
          {recipe.source.fileName ? (
            <p className={styles.source}>Source: {recipe.source.fileName}</p>
          ) : null}
        </>
      }
    />
  );
}
