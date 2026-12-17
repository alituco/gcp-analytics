import Link from "next/link";
import React, { useEffect, useMemo, useState } from "react";

import { getCatalogRecipe, getCatalogRecipeCostHistory } from "./api";
import { recipeCatalogTarget } from "./brandViewerState";
import { costAmount, recipeTypeLabel } from "./catalogDisplay";
import { MOOYAH_RECIPE_COST_BASIS, purchaseCutoffLabel } from "./costBasis";
import { nestedPrepBatchReference } from "./nestedRecipeCostDisplay";
import {
  acceptedComponentQuantity,
  recipeComponentQuantityLabel,
} from "./recipeCostHistoryDisplay";
import { businessDate, dateLabel } from "./recipeEditorDisplay";
import { nextScheduledMeasurement } from "./recipeFlagSubjects";
import {
  CatalogRecipeCostHistory,
  CatalogRecipeCostHistorySkeleton,
} from "./CatalogRecipeCostHistory";
import RecipeLineFlagDialog from "./RecipeLineFlagDialog";
import {
  recipeLineQuestions,
  type RecipeLineQuestion,
} from "./recipeLineFlags";
import { getRecipeFlags, type RecipeFlagsResponse } from "./recipeFlagsApi";
import RecipeSkeleton from "./RecipeSkeleton";
import { CatalogRecipeHistory, WorkbookDrawer } from "./RecipeDetailEvidence";
import type {
  CatalogHistoricalCost,
  CatalogRecipe,
  CatalogRecipeCostHistory as History,
  CatalogRecipeSummary,
} from "./types";
import css from "./CatalogDetail.module.css";

export type CatalogDetailTab = "ingredients" | "history";

type Props = {
  activeTab?: CatalogDetailTab;
  onTabChange?: (tab: CatalogDetailTab) => void;
  recipe: CatalogRecipe;
  recipeSummaries: ReadonlyMap<string, CatalogRecipeSummary>;
  action?: React.ReactNode;
  canEdit?: boolean;
  asOf?: string;
  onAsOfChange?: (date: string) => void;
  onMeasurementSaved?: (message: string) => void;
  onReviewChange?: (reviewing: boolean) => void;
  initialStoreId?: string | null;
  onStoreChange?: (id: string | null) => void;
  onBack: () => void;
  onOpenRecipe: (id: string) => void;
  onOpenIngredient: (id: string) => void;
  onOpenProduct: (productId: string, ingredientId?: string) => void;
};

const money = (value?: number | null) =>
  costAmount(value == null ? null : String(value));

function batchYield(recipe: CatalogRecipe) {
  if (recipe.batchYieldFlOz != null) return `${recipe.batchYieldFlOz} fl oz`;
  if (recipe.batchYieldOz != null) return `${recipe.batchYieldOz} oz`;
  return null;
}

function validCurrentCosts(value?: History | null): value is History {
  return (
    value?.basis === MOOYAH_RECIPE_COST_BASIS.basis &&
    Array.isArray(value.stores) &&
    Array.isArray(value.histories) &&
    value.histories.every((entry) =>
      Array.isArray(entry.summary?.componentCosts),
    )
  );
}

function ScheduledCost({
  recipeId,
  storeId,
  asOf,
}: {
  recipeId: string;
  storeId: string | null;
  asOf: string;
}) {
  const [cost, setCost] = useState<string | null>(null);
  useEffect(() => {
    const request = new AbortController();
    getCatalogRecipe(recipeId, storeId, request.signal, asOf)
      .then(({ recipe }) => {
        if (request.signal.aborted) return;
        const data = recipe.currentCosts;
        const summary = validCurrentCosts(data)
          ? data.histories.find((row) => row.storeId === storeId)?.summary
          : undefined;
        setCost(
          summary
            ? `${summary.complete ? "Cost" : "Known subtotal"} ${money(summary.complete ? summary.total : summary.knownSubtotal)}`
            : "Cost unavailable",
        );
      })
      .catch(() => {
        if (!request.signal.aborted) setCost("Cost unavailable");
      });
    return () => request.abort();
  }, [recipeId, storeId, asOf]);
  return (
    cost ?? <RecipeSkeleton variant="line" label="Loading scheduled cost" />
  );
}

type Review = NonNullable<
  CatalogHistoricalCost["componentCosts"][number]["portionReview"]
>;
function missingMeasurementLabel(review: Review, recipeId: string) {
  if (review.flagId?.startsWith("prep_yield:"))
    return "Finished batch yield needed";
  if (review.flagId?.startsWith("prep_batch:"))
    return "Batch measurement needed";
  if (review.flagId?.startsWith("product_measurement:"))
    return "Product measurement needed";
  return review.recipeId === recipeId
    ? "Portion measurement needed"
    : "A prep measurement is missing";
}

const measurementAction = {
  portion: "Add portion",
  weight: "Add weight",
  unit: "Add conversion",
  yield: "Add batch yield",
} as const;

function missingLineLabel(
  { flag, category }: RecipeLineQuestion,
  parentId: string,
) {
  const label = {
    portion: "Portion missing",
    weight: "Unit weight missing",
    unit: "Unit conversion missing",
    yield: "Batch yield missing",
  }[category.key];
  return flag.recipeId === parentId || category.key === "yield"
    ? label
    : `${label} · ${flag.targetName} in ${flag.recipeName}`;
}

export function CatalogRecipeDetail({
  recipe,
  recipeSummaries,
  canEdit = false,
  asOf,
  onAsOfChange,
  onMeasurementSaved,
  onReviewChange,
  initialStoreId,
  onStoreChange,
  activeTab,
  onTabChange,
  action,
  onBack,
  onOpenRecipe,
  onOpenIngredient,
}: Props) {
  const [localTab, setLocalTab] = useState<CatalogDetailTab>("ingredients");
  const tab = (activeTab ?? localTab) === "history" ? "history" : "ingredients";
  const selectTab = (next: CatalogDetailTab) => {
    setLocalTab(next);
    onTabChange?.(next);
  };
  const [workbook, setWorkbook] = useState(false);
  const [cachedHistory, setCachedHistory] = useState<{
    recipeId: string;
    asOf?: string;
    history: History;
  } | null>(null);
  const fullHistory =
    cachedHistory?.recipeId === recipe.recipeId && cachedHistory.asOf === asOf
      ? cachedHistory.history
      : null;
  const [historyError, setHistoryError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selectedStore, setSelectedStore] = useState<string | null>(
    initialStoreId ?? null,
  );
  useEffect(() => {
    if (tab !== "history" || fullHistory) return;
    const request = new AbortController();
    setHistoryError(false);
    getCatalogRecipeCostHistory(recipe.recipeId, request.signal, asOf)
      .then(({ history }) => {
        if (!validCurrentCosts(history)) throw new Error("Invalid price basis");
        if (!request.signal.aborted)
          setCachedHistory({ recipeId: recipe.recipeId, asOf, history });
      })
      .catch(() => {
        if (!request.signal.aborted) setHistoryError(true);
      });
    return () => request.abort();
  }, [tab, fullHistory, recipe.recipeId, asOf, retry]);
  const history =
    fullHistory ??
    (validCurrentCosts(recipe.currentCosts) ? recipe.currentCosts : null);
  const storeId = onStoreChange
    ? recipe.currentCosts?.selectedLocationId !== undefined
      ? recipe.currentCosts.selectedLocationId
      : (initialStoreId ?? null)
    : selectedStore;
  const summary = history?.histories.find(
    (h) => h.storeId === storeId,
  )?.summary;
  const complete = Boolean(summary?.complete && summary.total != null);
  const total = complete ? summary?.total : summary?.knownSubtotal;
  const missing = summary
    ? summary.requiredInputs - summary.pricedInputs
    : null;
  const purchasedIngredient = summary?.lines?.find(
    (line) => line.purchasedForRecipeId === recipe.recipeId,
  );
  const ingredientRows = purchasedIngredient ? [] : recipe.components;
  const isPrep = recipe.recipeType === "prep";
  const per = isPrep ? (history?.servingEstimate ? "drink" : "batch") : "item";
  const basisDate = asOf || history?.definitionDate || businessDate();
  const [queue, setQueue] = useState<{
    date: string;
    data: RecipeFlagsResponse | null;
  } | null>(null);
  const [openedLine, setOpenedLine] = useState<string | null>(null);
  const needsFlags = Boolean(
    summary?.componentCosts.some((line) => !line.complete) ||
    (isPrep && !batchYield(recipe)),
  );
  const resolvedQueue = queue?.date === basisDate ? queue : null;
  useEffect(() => {
    if (tab !== "ingredients" || !needsFlags || resolvedQueue) return;
    const controller = new AbortController();
    getRecipeFlags(basisDate, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setQueue({ date: basisDate, data });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setQueue({ date: basisDate, data: null });
      });
    return () => controller.abort();
  }, [basisDate, needsFlags, resolvedQueue, tab]);
  const flags = useMemo(() => {
    const data = resolvedQueue?.data;
    return data?.canReview && !canEdit ? { ...data, canReview: false } : data;
  }, [resolvedQueue, canEdit]);
  const questionsByLine = useMemo(() => {
    const byLine = new Map<string, RecipeLineQuestion[]>();
    if (!flags) return byLine;
    for (const line of recipe.components) {
      const cost = summary?.componentCosts.find(
        (entry) => entry.componentId === line.componentId,
      );
      if (!cost || cost.complete) continue;
      byLine.set(
        line.componentId,
        recipeLineQuestions(flags, {
          recipeId: recipe.recipeId,
          componentId: line.componentId,
          ingredientId: line.ingredient?.ingredientId,
          subRecipeId: line.recipe?.recipeId,
          review: cost.portionReview,
          reviews: cost.portionReviews,
        }),
      );
    }
    if (isPrep && !batchYield(recipe))
      byLine.set(
        "yield",
        recipeLineQuestions(flags, {
          recipeId: recipe.recipeId,
          yieldRecipeId: recipe.recipeId,
        }),
      );
    return byLine;
  }, [flags, isPrep, recipe, summary]);
  const activeQuestions = openedLine ? questionsByLine.get(openedLine) : null;
  const reviewing = Boolean(activeQuestions?.length && flags);
  useEffect(() => {
    if (!reviewing) return;
    onReviewChange?.(true);
    return () => onReviewChange?.(false);
  }, [reviewing, onReviewChange]);
  const yieldQuestions = questionsByLine.get("yield");
  const canReview = canEdit && flags?.canReview === true;
  const futureMeasurement = useMemo(() => {
    if (!canReview || !flags?.answers) return undefined;
    const ids = new Set<string>([`prep_yield:${recipe.recipeId}`]);
    for (const line of recipe.components) {
      ids.add(`portion:${recipe.recipeId}:${line.componentId}`);
      if (line.recipe) ids.add(`prep_yield:${line.recipe.recipeId}`);
    }
    for (const questions of questionsByLine.values()) {
      for (const { flag, question } of questions) {
        ids.add(flag.id);
        ids.add(question.id);
      }
    }
    return nextScheduledMeasurement(flags.answers, basisDate, ids);
  }, [basisDate, canReview, flags, questionsByLine, recipe]);
  const cutoff = purchaseCutoffLabel(history?.asOf ?? history?.sourceEnd);
  const hasWorkbook = Boolean(recipe.source.fileName);
  const recipeChangeDate =
    canEdit && recipe.nextEffectiveDate && recipe.nextEffectiveDate > basisDate
      ? recipe.nextEffectiveDate
      : null;
  const scheduled = [recipeChangeDate, futureMeasurement?.effectiveDate]
    .filter((date): date is string => Boolean(date))
    .sort()[0];
  return (
    <main className={css.page}>
      <button type="button" className={css.back} onClick={onBack}>
        ← All recipes
      </button>
      <header className={css.hero}>
        <div>
          <p className={css.eyebrow}>
            {[
              recipeTypeLabel(recipe.recipeType),
              `#${recipe.sourceId}`,
              recipe.category,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <h1>{recipe.name}</h1>
          <div className={css.chips}>
            <span>
              {recipe.components.length} ingredient
              {recipe.components.length === 1 ? "" : "s"}
            </span>
            {hasWorkbook && (
              <button type="button" onClick={() => setWorkbook(true)}>
                Original workbook rows
              </button>
            )}
            {basisDate !== businessDate() && (
              <span>
                Viewing {dateLabel(basisDate)}
                {onAsOfChange && (
                  <>
                    {" "}
                    ·{" "}
                    <button
                      type="button"
                      className={css.link}
                      onClick={() => onAsOfChange(businessDate())}
                    >
                      Back to today
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
        </div>
        <div className={css.costHero}>
          {action}
          <strong>{money(total)}</strong>
          <span>
            {!summary
              ? "Cost unavailable"
              : complete
                ? `per ${per}`
                : `Known subtotal per ${per}`}
          </span>
          {missing != null && missing > 0 && (
            <small className={css.warning}>
              {missing} unpriced input{missing === 1 ? "" : "s"}
            </small>
          )}
        </div>
      </header>
      {scheduled && (
        <div className={css.schedule}>
          <div>
            <strong>Scheduled for {dateLabel(scheduled)}</strong>
            <div>
              {[
                scheduled === recipeChangeDate ? "Recipe change" : null,
                scheduled === futureMeasurement?.effectiveDate
                  ? futureMeasurement.name + " measurement"
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              {" · "}
              <ScheduledCost
                key={JSON.stringify([recipe.recipeId, storeId, scheduled])}
                recipeId={recipe.recipeId}
                storeId={storeId}
                asOf={scheduled}
              />
            </div>
          </div>
          {onAsOfChange && (
            <button
              type="button"
              className={css.link}
              onClick={() => onAsOfChange(scheduled)}
            >
              View on {dateLabel(scheduled)} →
            </button>
          )}
        </div>
      )}
      <div className={css.context}>
        {history ? (
          <label>
            Purchasing store{" "}
            <select
              aria-label="Recipe cost store"
              value={storeId ? `store:${storeId}` : "all"}
              onChange={(e) => {
                const id =
                  e.target.value === "all" ? null : e.target.value.slice(6);
                setSelectedStore(id);
                onStoreChange?.(id);
              }}
            >
              <option value="all">All stores ({history.stores.length})</option>
              {(
                history.costLocations ??
                history.stores.map((locationId) => ({
                  locationId,
                  name: locationId,
                }))
              ).map(({ locationId, name }) => (
                <option key={locationId} value={`store:${locationId}`}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span role="status">Current purchase costs are unavailable.</span>
        )}
        {summary?.prepCostSource && (
          <span>Prep cost · {summary.prepCostSource}</span>
        )}
        {cutoff && <span>Latest purchase prices through {cutoff}</span>}
        {recipe.cost?.baseMixOnly && <span>Base mix only</span>}
        {history?.servingEstimate && (
          <span>
            {recipeComponentQuantityLabel(
              history.servingEstimate.quantity,
              history.servingEstimate.unit,
            )}{" "}
            per drink
            {history.servingEstimate.includesRefills
              ? ", including refills"
              : ""}
          </span>
        )}
      </div>
      <nav className={css.tabs} aria-label="Recipe detail">
        <button
          type="button"
          aria-current={tab === "ingredients" ? "page" : undefined}
          onClick={() => selectTab("ingredients")}
        >
          What’s in it
        </button>
        <button
          type="button"
          aria-current={tab === "history" ? "page" : undefined}
          aria-controls="recipe-cost-history"
          onClick={() => selectTab("history")}
        >
          Cost over time
        </button>
      </nav>
      {tab === "ingredients" && (
        <>
          {summary?.fountainEstimates?.map((mix, index) => {
            const counted = mix.flavors.filter((f) => f.share > 0);
            const excluded = mix.flavors.filter((f) => f.share === 0);
            return (
              <section className={css.fountainEstimate} key={mix.name + index}>
                <strong>{mix.name} · store estimate</strong>
                <p>
                  {counted.length
                    ? "Counted flavors · share of the syrup mix"
                    : "No flavors have a usable store price"}
                </p>
                {counted.length > 0 && (
                  <ul>
                    {counted.map((f) => (
                      <li key={f.name}>
                        {f.name}{" "}
                        <strong>
                          {f.share.toLocaleString(undefined, {
                            style: "percent",
                            maximumFractionDigits: 1,
                          })}
                        </strong>
                      </li>
                    ))}
                  </ul>
                )}
                {excluded.length > 0 && (
                  <p>
                    <b>Excluded · no usable store price</b>
                    <br />
                    {excluded.map((f) => f.name).join(", ")}
                  </p>
                )}
              </section>
            );
          })}
          <div className={css.card}>
            <table className={css.lines}>
              <thead>
                <tr>
                  <th>Amount</th>
                  <th>Ingredient</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {purchasedIngredient && (
                  <tr>
                    <td>
                      {purchasedIngredient.quantity} {purchasedIngredient.unit}
                    </td>
                    <td>
                      <button
                        type="button"
                        className={css.name}
                        onClick={() =>
                          onOpenIngredient(purchasedIngredient.ingredientId)
                        }
                      >
                        {purchasedIngredient.name}
                      </button>{" "}
                      <small>
                        {money(purchasedIngredient.unitPrice)} per{" "}
                        {purchasedIngredient.unit}
                      </small>
                    </td>
                    <td>{money(purchasedIngredient.cost)}</td>
                  </tr>
                )}
                {ingredientRows.map((line) => {
                  const cost = summary?.componentCosts.find(
                    (c) => c.componentId === line.componentId,
                  );
                  const purchasedNames = [
                    ...new Set(
                      summary?.lines
                        .filter(
                          (part) =>
                            part.componentId === line.componentId &&
                            part.purchasedForRecipeId,
                        )
                        .map((part) => part.name),
                    ),
                  ];
                  const accepted = acceptedComponentQuantity(cost);
                  const review = cost?.portionReview;
                  const questions = questionsByLine.get(line.componentId);
                  const first = questions?.[0];
                  const direct =
                    review &&
                    !review.flagId?.startsWith("prep_yield:") &&
                    review.recipeId === recipe.recipeId &&
                    review.componentId === line.componentId;
                  const item = line.recipe ?? line.ingredient;
                  const batchRef = nestedPrepBatchReference(
                    line,
                    cost,
                    line.recipe?.cost === undefined && line.recipe
                      ? recipeSummaries.get(line.recipe.recipeId)
                      : line.recipe,
                    history,
                    storeId,
                  );
                  return (
                    <tr
                      key={line.componentId}
                      className={review || first ? css.needsInput : undefined}
                    >
                      <td>
                        {cost?.fountainScale === 0 ? (
                          "Excluded"
                        ) : cost?.fountainScale != null && accepted ? (
                          recipeComponentQuantityLabel(
                            String(
                              Number(accepted.quantity) * cost.fountainScale,
                            ),
                            accepted.unit,
                          )
                        ) : direct && line.unit && line.quantity ? (
                          <>
                            {line.quantity} × {line.unit}
                            <small>Workbook quantity</small>
                          </>
                        ) : (
                          recipeComponentQuantityLabel(
                            accepted?.quantity ?? line.quantity,
                            accepted?.unit ?? line.unit,
                          )
                        )}
                      </td>
                      <td>
                        {item ? (
                          <button
                            type="button"
                            className={css.name}
                            onClick={() =>
                              line.recipe
                                ? onOpenRecipe(line.recipe.recipeId)
                                : onOpenIngredient(
                                    line.ingredient!.ingredientId,
                                  )
                            }
                          >
                            {item.name}
                          </button>
                        ) : (
                          "Unavailable input"
                        )}
                        {purchasedNames.length > 0 && (
                          <small>
                            Purchased alternative · {purchasedNames.join(", ")}
                          </small>
                        )}
                        {accepted &&
                          !direct &&
                          recipeComponentQuantityLabel(
                            accepted.quantity,
                            accepted.unit,
                          ) !==
                            recipeComponentQuantityLabel(
                              line.quantity,
                              line.unit,
                            ) && (
                            <small>
                              Workbook ·{" "}
                              {recipeComponentQuantityLabel(
                                line.quantity,
                                line.unit,
                              )}
                            </small>
                          )}
                        {first && questions ? (
                          <small className={css.warning}>
                            {[
                              ...new Set(
                                questions.map((q) =>
                                  missingLineLabel(q, recipe.recipeId),
                                ),
                              ),
                            ].join(" · ")}{" "}
                            <button
                              type="button"
                              className={css.link}
                              onClick={() => setOpenedLine(line.componentId)}
                            >
                              {canReview
                                ? measurementAction[first.category.key]
                                : "View details"}
                              {questions.length > 1 &&
                                ` + ${questions.length - 1} more`}{" "}
                              →
                            </button>
                          </small>
                        ) : (
                          cost &&
                          !cost.complete && (
                            <small className={css.warning}>
                              {review
                                ? missingMeasurementLabel(
                                    review,
                                    recipe.recipeId,
                                  )
                                : (cost.missingReason ??
                                  "Cost unavailable")}{" "}
                              {review && (
                                <Link
                                  shallow
                                  className={css.link}
                                  onClick={(event) => {
                                    if (
                                      !resolvedQueue &&
                                      !event.metaKey &&
                                      !event.ctrlKey &&
                                      !event.shiftKey &&
                                      !event.altKey
                                    ) {
                                      event.preventDefault();
                                      setOpenedLine(line.componentId);
                                    }
                                  }}
                                  href={recipeCatalogTarget({
                                    view: "flags",
                                    ...(review.flagId
                                      ? { flagId: review.flagId }
                                      : {
                                          openSingle: "1",
                                          recipeId: review.recipeId,
                                          componentId: review.componentId,
                                        }),
                                    effectiveDate: basisDate,
                                    ...(storeId ? { costStore: storeId } : {}),
                                    ...(asOf ? { asOf } : {}),
                                  })}
                                >
                                  {canEdit
                                    ? "Enter measurement"
                                    : "View measurement"}{" "}
                                  →
                                </Link>
                              )}
                            </small>
                          )
                        )}
                        {openedLine === line.componentId &&
                          !first &&
                          !resolvedQueue && (
                            <RecipeSkeleton
                              variant="line"
                              label="Loading measurement"
                            />
                          )}
                        {openedLine === line.componentId &&
                          !first &&
                          resolvedQueue && (
                            <small role="status">
                              Inline measurement unavailable. Open the
                              measurement link for details.
                            </small>
                          )}
                        {!review && batchRef != null && (
                          <small>Prep batch estimate · {money(batchRef)}</small>
                        )}
                      </td>
                      <td>{cost?.complete ? money(cost.cost) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td />
                  <td>
                    {complete ? "Total" : "Known subtotal"} per {per}
                  </td>
                  <td>{money(total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {isPrep && (
            <div className={css.yield}>
              <strong>
                {batchYield(recipe)
                  ? `One batch makes ${batchYield(recipe)}`
                  : "Finished batch yield unavailable"}
              </strong>
              {yieldQuestions?.length ? (
                <button
                  type="button"
                  className={css.link}
                  onClick={() => setOpenedLine("yield")}
                >
                  {canReview ? "Add batch yield" : "View details"} →
                </button>
              ) : (
                !batchYield(recipe) &&
                canEdit && (
                  <Link
                    shallow
                    className={css.link}
                    onClick={(event) => {
                      if (
                        !resolvedQueue &&
                        !event.metaKey &&
                        !event.ctrlKey &&
                        !event.shiftKey &&
                        !event.altKey
                      ) {
                        event.preventDefault();
                        setOpenedLine("yield");
                      }
                    }}
                    href={recipeCatalogTarget({
                      recipeId: recipe.recipeId,
                      editRecipe: "edit",
                      effectiveDate: basisDate,
                      ...(storeId ? { costStore: storeId } : {}),
                      ...(asOf ? { asOf } : {}),
                    })}
                  >
                    Add batch yield →
                  </Link>
                )
              )}
              {openedLine === "yield" && !resolvedQueue && (
                <RecipeSkeleton
                  variant="line"
                  label="Loading batch yield measurement"
                />
              )}
              {batchYield(recipe) &&
                !history?.servingEstimate &&
                complete &&
                total != null && (
                  <span>
                    {money(
                      total / (recipe.batchYieldFlOz ?? recipe.batchYieldOz)!,
                    )}{" "}
                    per {recipe.batchYieldFlOz != null ? "fl oz" : "oz"}
                  </span>
                )}
            </div>
          )}
          <CatalogRecipeHistory
            recipe={recipe}
            asOf={basisDate}
            canEdit={canEdit}
          />
        </>
      )}
      {tab === "history" && (
        <div id="recipe-cost-history">
          {fullHistory ? (
            <CatalogRecipeCostHistory history={fullHistory} storeId={storeId} />
          ) : historyError ? (
            <p role="alert">
              Couldn’t load cost history.{" "}
              <button
                type="button"
                className={css.link}
                onClick={() => setRetry((n) => n + 1)}
              >
                Try again
              </button>
            </p>
          ) : (
            <CatalogRecipeCostHistorySkeleton />
          )}
        </div>
      )}
      {activeQuestions?.length && flags ? (
        <RecipeLineFlagDialog
          data={flags}
          questions={activeQuestions}
          recipeId={recipe.recipeId}
          recipeName={recipe.name}
          asOf={basisDate}
          locationId={storeId ?? undefined}
          onClose={() => setOpenedLine(null)}
          onSaved={(message) => {
            setOpenedLine(null);
            setQueue(null);
            setCachedHistory(null);
            onMeasurementSaved?.(message);
          }}
        />
      ) : null}
      {workbook && (
        <WorkbookDrawer recipe={recipe} onClose={() => setWorkbook(false)} />
      )}
    </main>
  );
}
