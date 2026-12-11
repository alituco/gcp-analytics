import Link from "next/link";
import { useRouter } from "next/router";
import React, { useCallback, useEffect, useMemo, useState } from "react";

import Seo from "@/shared/layouts-components/seo/seo";
import { ApiError } from "@/src/lib/api/client";
import {
  getMooyahReportStores,
  type MooyahReportStore,
} from "../dailyReports/mooyahStoreSettingsApi";

import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  getCatalogRecipe,
  listCatalogRecipeIndex,
  listCatalogRecipes,
} from "./api";
import { recipeCatalogTarget } from "./brandViewerState";
import { useCatalogDrawers } from "./CatalogDrawers";
import listStyles from "./CatalogList.module.css";
import RecipeSkeleton from "./RecipeSkeleton";
import {
  mooyahRecipeStores,
  purchasingStoreNumber,
} from "./mooyahRecipeStores";
import { RecipeEditor } from "./RecipeEditor";
import { businessDate, dateLabel } from "./recipeEditorDisplay";
import {
  CatalogRecipeDetail,
  type CatalogDetailTab,
} from "./CatalogRecipeDetail";
import {
  costAmount,
  filterCatalogRecipes,
  parseCatalogId,
  parseCostLocation,
  recipeTypeLabel,
  type CatalogSortDirection,
  type CatalogSortKey,
} from "./catalogDisplay";
import styles from "./RecipeCatalog.module.css";
import { BaseMixScope, CostStatus } from "./RecipeCostDetails";
import type {
  CatalogRecipe,
  CatalogRecipeListResponse,
  CatalogRecipeSummary,
} from "./types";

type LoadResult<T> =
  | { key: string; value: T; error?: undefined }
  | { key: string; error: string; value?: undefined };
const emptyRecipes: CatalogRecipeSummary[] = [];
function useRecipeList(
  active: boolean,
  key: string,
  load: (signal: AbortSignal) => Promise<CatalogRecipeListResponse>,
) {
  const [result, setResult] = useState<
    (LoadResult<CatalogRecipeListResponse> & { denied?: boolean }) | null
  >(null);
  const current = result?.key === key ? result : null;
  const pending = active && !current;
  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    void load(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setResult({ key, value });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const denied =
          error instanceof ApiError && [401, 403].includes(error.status);
        setResult({
          key,
          denied,
          error: denied
            ? "You do not have access to these recipes."
            : "The recipe list could not be loaded.",
        });
      },
    );
    return () => controller.abort();
  }, [pending, key, load]);
  return current;
}

function BackButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={shared.backButton} onClick={onClick}>
      <i className="ri-arrow-left-line" aria-hidden="true" />
      {label}
    </button>
  );
}

function ErrorView({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className={shared.errorView} role="alert">
      <i className="ri-error-warning-line" aria-hidden="true" />
      <h1>Unable to load recipes</h1>
      <p>{message}</p>
      <button type="button" className={shared.primaryButton} onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

export default function RecipeCatalogViewer({
  navigation,
}: {
  navigation?: React.ReactNode;
}) {
  const router = useRouter();
  const recipeId = parseCatalogId(router.query.recipeId);
  const invalidRecipe = router.query.recipeId !== undefined && !recipeId;
  const { openProduct, openIngredient } = useCatalogDrawers();

  const [canEdit, setCanEdit] = useState<boolean | null>(null);
  const [selectedTab, setSelectedTab] = useState<{
    recipeId: string;
    tab: CatalogDetailTab;
  } | null>(null);
  const asOf =
    typeof router.query.asOf === "string" ? router.query.asOf : undefined;
  const [stores, setStores] = useState<MooyahReportStore[] | null>(null);
  useEffect(() => {
    const request = new AbortController();
    getMooyahReportStores(request.signal).then(
      ({ stores }) => {
        if (!request.signal.aborted) setStores(stores);
      },
      () => {
        if (!request.signal.aborted) setStores([]);
      },
    );
    return () => request.abort();
  }, []);
  const requestedLocationId = parseCostLocation(router.query.costStore);
  const locationId =
    requestedLocationId &&
    stores?.some(
      (store) =>
        store.included &&
        store.storeIdNum === purchasingStoreNumber(requestedLocationId),
    )
      ? requestedLocationId
      : null;
  const loadIndex = useCallback(
    (signal: AbortSignal) => listCatalogRecipeIndex(signal, asOf),
    [asOf],
  );
  const loadPriced = useCallback(
    (signal: AbortSignal) => listCatalogRecipes(locationId, signal, asOf),
    [locationId, asOf],
  );
  const editorMode = router.query.editRecipe;
  const editorRequest =
    !invalidRecipe &&
    ((editorMode === "create" && !recipeId) ||
      ((editorMode === "edit" || editorMode === "duplicate") && !!recipeId));
  const isEditor = editorRequest && canEdit !== false;
  const denyEditor = useCallback(() => setCanEdit(false), []);
  const [savedMessage, setSavedMessage] = useState("");
  const [reload, setReload] = useState(0);
  const [priceRetry, setPriceRetry] = useState(0);
  const [detailState, setDetailState] =
    useState<LoadResult<CatalogRecipe> | null>(null);
  const detailKey = recipeId
    ? `${recipeId}:${reload}:${asOf ?? ""}:${locationId ?? ""}`
    : null;
  const showingList =
    router.isReady && !recipeId && !invalidRecipe && !isEditor;
  const index = useRecipeList(
    showingList,
    `${reload}:${asOf ?? ""}`,
    loadIndex,
  );
  const priced = useRecipeList(
    showingList && !index?.denied,
    `${reload}:${priceRetry}:${asOf ?? ""}:${locationId ?? ""}`,
    loadPriced,
  );
  const denied = index?.denied || priced?.denied;
  const list = denied ? undefined : (priced?.value ?? index?.value);
  const listError = denied
    ? "You do not have access to these recipes."
    : index?.error && priced?.error;
  const loadingList = showingList && !list && !listError;
  const pricesReady = !!priced?.value;
  const pendingPriceCell = priced?.error ? (
    "—"
  ) : (
    <RecipeSkeleton variant="line" />
  );
  const needsDetail =
    router.isReady &&
    !isEditor &&
    !!detailKey &&
    detailState?.key !== detailKey;
  const recipes = list?.recipes ?? emptyRecipes;
  const total = list?.total ?? 0;
  const detail = detailState?.key === detailKey ? detailState.value : null;
  const detailError = detailState?.key === detailKey ? detailState.error : null;
  const [query, setQuery] = useState("");
  const [recipeType, setRecipeType] = useState("all");
  const [sortKey, setSortKey] = useState<CatalogSortKey>("name");
  const [direction, setDirection] = useState<CatalogSortDirection>("asc");
  useEffect(() => {
    if (
      !router.isReady ||
      (router.query.locationId === undefined &&
        router.query.priceYear === undefined)
    )
      return;
    const {
      locationId: _legacyLocation,
      priceYear: _legacyPriceYear,
      ...query
    } = router.query;
    void router.replace({ pathname: router.pathname, query }, undefined, {
      shallow: true,
    });
  }, [router]);

  useEffect(() => {
    if (editorRequest && canEdit === false) {
      void router.replace(
        recipeCatalogTarget(recipeId ? { recipeId } : {}),
        undefined,
        { shallow: true },
      );
    }
  }, [canEdit, editorRequest, recipeId, router]);

  useEffect(() => {
    if (denied) setCanEdit(false);
    else if (showingList && list) setCanEdit(list.canEdit === true);
  }, [denied, showingList, list]);

  useEffect(() => {
    if (!detailKey || isEditor) {
      setDetailState(null);
      return;
    }
    if (!needsDetail || !recipeId) return;
    const controller = new AbortController();
    const signal = controller.signal;
    void getCatalogRecipe(recipeId, locationId, signal, asOf)
      .then((result) => {
        if (signal.aborted) return;
        if (typeof result.canEdit === "boolean") setCanEdit(result.canEdit);
        setDetailState({ key: detailKey, value: result.recipe });
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          setDetailState({
            key: detailKey,
            error:
              error instanceof Error
                ? error.message
                : "Could not load this item.",
          });
      });
    return () => controller.abort();
  }, [detailKey, isEditor, needsDetail, recipeId, asOf, locationId]);

  const visibleSortKey = !pricesReady && sortKey === "cost" ? "name" : sortKey;
  const visible = useMemo(
    () =>
      filterCatalogRecipes(
        recipes,
        query,
        recipeType,
        visibleSortKey,
        direction,
      ),
    [recipes, query, recipeType, visibleSortKey, direction],
  );
  const recipeSummaries = useMemo(
    () => new Map(recipes.map((recipe) => [recipe.recipeId, recipe])),
    [recipes],
  );
  const navigate = (nextQuery: Record<string, string>) => {
    void router.push(
      recipeCatalogTarget({
        ...(asOf ? { asOf } : {}),
        ...(locationId ? { costStore: locationId } : {}),
        ...nextQuery,
      }),
      undefined,
      {
        shallow: true,
      },
    );
  };
  const changePriceFilter = (
    field: "asOf" | "costStore",
    value: string | null,
  ) => {
    const next = { ...router.query };
    if (value) next[field] = value;
    else delete next[field];
    void router.replace({ pathname: router.pathname, query: next }, undefined, {
      shallow: true,
      scroll: false,
    });
  };
  const openRecipe = (id: string) => {
    setSavedMessage("");
    const starts = recipeSummaries.get(id)?.effectiveFrom;
    if (
      (showingList ? list?.canEdit : canEdit) &&
      starts &&
      starts > (asOf ?? businessDate())
    ) {
      navigate({ recipeId: id, editRecipe: "edit", effectiveDate: starts });
      return;
    }
    navigate({ recipeId: id });
  };
  const backToList = () => navigate({});
  const sort = (key: CatalogSortKey) => {
    setSortKey(key);
    setDirection(key === sortKey && direction === "asc" ? "desc" : "asc");
  };
  const headings: { key: CatalogSortKey; label: string }[] = [
    { key: "name", label: "Recipe" },
    { key: "recipeType", label: "Type" },
    { key: "componentCount", label: "Ingredients" },
    { key: "cost", label: "Cost" },
  ];
  let content: React.ReactNode;
  if (
    isEditor &&
    (editorMode === "create" ||
      editorMode === "edit" ||
      editorMode === "duplicate")
  ) {
    const requestedDate = router.query.effectiveDate ?? asOf;
    content = (
      <RecipeEditor
        key={`${editorMode}:${recipeId ?? ""}:${requestedDate ?? ""}`}
        mode={editorMode}
        sourceId={recipeId}
        onForbidden={denyEditor}
        initialPosition={
          typeof router.query.line === "string" &&
          /^[1-9]\d*$/.test(router.query.line)
            ? Number(router.query.line)
            : undefined
        }
        initialDate={
          typeof requestedDate === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
            ? requestedDate
            : undefined
        }
        onBack={() =>
          recipeId &&
          !recipeSummaries.get(recipeId)?.effectiveFrom &&
          !(
            typeof requestedDate === "string" &&
            requestedDate > businessDate() &&
            !recipeSummaries.has(recipeId)
          )
            ? openRecipe(recipeId)
            : backToList()
        }
        onSaved={(id, date, yieldOnly) => {
          setReload((value) => value + 1);
          setSavedMessage(
            yieldOnly
              ? "Batch yield updated for every date that uses the same batch recipe."
              : "Recipe saved · Effective " + dateLabel(date),
          );
          navigate(
            date > businessDate()
              ? {}
              : { recipeId: id, ...(asOf ? { asOf: date } : {}) },
          );
        }}
        onMeasurementChanged={() => setReload((value) => value + 1)}
      />
    );
  } else if (!router.isReady || needsDetail || loadingList) {
    content = (
      <main className={listStyles.page}>
        <RecipeSkeleton
          variant={needsDetail ? "detail" : "list"}
          label={needsDetail ? "Loading recipe details" : "Loading recipes"}
        />
      </main>
    );
  } else if (invalidRecipe) {
    content = (
      <main className={shared.errorView} role="alert">
        <h1>Invalid recipe link</h1>
        <BackButton label="Back to recipes" onClick={backToList} />
      </main>
    );
  } else if (detailError) {
    content = (
      <>
        <BackButton label="Back to recipes" onClick={backToList} />
        <ErrorView
          message={detailError}
          onRetry={() => setReload((value) => value + 1)}
        />
      </>
    );
  } else if (detail) {
    content = (
      <CatalogRecipeDetail
        key={`${detail.recipeId}:latest`}
        recipe={detail}
        storeRoster={stores ?? []}
        recipeSummaries={recipeSummaries}
        onMeasurementSaved={(message) => {
          setSavedMessage(message);
          setReload((value) => value + 1);
        }}
        canEdit={canEdit === true}
        activeTab={
          selectedTab?.recipeId === detail.recipeId
            ? selectedTab.tab
            : "ingredients"
        }
        onTabChange={(tab) =>
          setSelectedTab({ recipeId: detail.recipeId, tab })
        }
        asOf={asOf ?? businessDate()}
        initialStoreId={locationId ?? undefined}
        onAsOfChange={(value) => changePriceFilter("asOf", value)}
        onStoreChange={(id) => changePriceFilter("costStore", id)}
        action={
          canEdit ? (
            <div className={styles.actions}>
              <button
                className={shared.primaryButton}
                type="button"
                onClick={() => {
                  setSavedMessage("");
                  navigate({
                    recipeId: detail.recipeId,
                    editRecipe: "edit",
                  });
                }}
              >
                Edit recipe
              </button>
              <button
                className={shared.secondaryButton}
                type="button"
                onClick={() => {
                  setSavedMessage("");
                  navigate({
                    recipeId: detail.recipeId,
                    editRecipe: "duplicate",
                  });
                }}
              >
                Duplicate
              </button>
            </div>
          ) : undefined
        }
        onBack={backToList}
        onOpenRecipe={openRecipe}
        onOpenIngredient={openIngredient}
        onOpenProduct={openProduct}
      />
    );
  } else if (listError) {
    content = (
      <ErrorView
        message={listError}
        onRetry={() => setReload((value) => value + 1)}
      />
    );
  } else {
    content = (
      <main className={listStyles.page}>
        <header className={listStyles.header}>
          <div>
            <h1>MOOYAH recipes</h1>
            <p>What goes into each item and what it costs.</p>
          </div>
          <div className={listStyles.controls}>
            <label>
              Costs as of{" "}
              <input
                type="date"
                value={asOf ?? businessDate()}
                max={canEdit ? undefined : businessDate()}
                onChange={(e) => changePriceFilter("asOf", e.target.value)}
              />
            </label>
            <select
              aria-label="Prices from"
              value={locationId ?? ""}
              onChange={(e) => changePriceFilter("costStore", e.target.value)}
            >
              <option value="">Prices: brand-wide</option>
              {mooyahRecipeStores(
                stores ?? [],
                list?.costLocations?.map((store) => store.locationId) ?? [],
                locationId,
              ).map((store) => (
                <option key={store.locationId} value={store.locationId}>
                  Prices: {store.name}
                </option>
              ))}
            </select>
            {list?.canEdit && (
              <button
                className={listStyles.newRecipe}
                type="button"
                onClick={() => {
                  setSavedMessage("");
                  navigate({ editRecipe: "create" });
                }}
              >
                + New recipe
              </button>
            )}
          </div>
        </header>
        {navigation}
        <section className={listStyles.tools} aria-label="Recipe filters">
          <label className={listStyles.search}>
            <span className={shared.srOnly}>Search recipes</span>
            <i className="ri-search-line" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by name or recipe number"
              autoComplete="off"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
              >
                <i className="ri-close-line" aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <div
            className={listStyles.segments}
            role="group"
            aria-label="Recipe type"
          >
            {[
              { key: "all", label: "All" },
              { key: "menu", label: "Menu items" },
              { key: "prep", label: "Prep recipes" },
            ].map((type) => (
              <button
                type="button"
                key={type.key}
                aria-pressed={recipeType === type.key}
                onClick={() => setRecipeType(type.key)}
              >
                {type.label}
              </button>
            ))}
          </div>
        </section>
        <section className={listStyles.tableCard} aria-label="Recipes">
          {!pricesReady &&
            (priced?.error ? (
              <p role="alert" className={styles.source}>
                Couldn’t load costs.{" "}
                <button
                  type="button"
                  className={shared.componentLink}
                  onClick={() => setPriceRetry((n) => n + 1)}
                >
                  Retry
                </button>
              </p>
            ) : (
              <span role="status" aria-label="Loading recipe costs" />
            ))}
          <div className={shared.recipeTableScroll}>
            <table className={listStyles.table}>
              <thead>
                <tr>
                  {headings.map((heading) => (
                    <th
                      key={heading.key}
                      scope="col"
                      aria-sort={
                        visibleSortKey === heading.key
                          ? direction === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        disabled={!pricesReady && heading.key === "cost"}
                        onClick={() => sort(heading.key)}
                      >
                        {heading.label}
                        <i
                          aria-hidden="true"
                          className={
                            visibleSortKey !== heading.key
                              ? "ri-expand-up-down-line"
                              : direction === "asc"
                                ? "ri-arrow-up-s-line"
                                : "ri-arrow-down-s-line"
                          }
                        />
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((recipe) => (
                  <tr
                    key={recipe.recipeId}
                    onClick={() => openRecipe(recipe.recipeId)}
                  >
                    <td>
                      <button
                        type="button"
                        className={shared.recipeNameButton}
                        onClick={(e) => {
                          e.stopPropagation();
                          openRecipe(recipe.recipeId);
                        }}
                      >
                        {recipe.name}
                      </button>
                      <small>
                        #{recipe.sourceId}
                        {recipe.category ? " · " + recipe.category : ""}
                        {!recipe.componentCountPending && (
                          <span className={listStyles.mobileCount}>
                            {" "}
                            · {recipe.componentCount}{" "}
                            {recipe.componentCount === 1
                              ? "ingredient"
                              : "ingredients"}
                          </span>
                        )}
                      </small>
                    </td>
                    <td>
                      {recipeTypeLabel(recipe.recipeType)}
                      {recipe.effectiveFrom &&
                        recipe.effectiveFrom > (asOf ?? businessDate()) && (
                          <small className={styles.type}>
                            Effective {dateLabel(recipe.effectiveFrom)}
                          </small>
                        )}
                      {list?.canEdit && recipe.nextEffectiveDate && (
                        <div className={styles.type}>
                          <Link
                            className={shared.openRecipeLink}
                            href={recipeCatalogTarget({
                              recipeId: recipe.recipeId,
                              editRecipe: "edit",
                              effectiveDate: recipe.nextEffectiveDate,
                              ...(asOf ? { asOf } : {}),
                              ...(locationId ? { costStore: locationId } : {}),
                            })}
                            shallow
                            onClick={(e) => {
                              e.stopPropagation();
                              setSavedMessage("");
                            }}
                          >
                            Scheduled change ·{" "}
                            {dateLabel(recipe.nextEffectiveDate)}
                            <i
                              className="ri-arrow-right-line"
                              aria-hidden="true"
                            />
                          </Link>
                        </div>
                      )}
                    </td>
                    <td>
                      {recipe.componentCountPending
                        ? pendingPriceCell
                        : recipe.componentCount}
                    </td>
                    <td>
                      {recipe.effectiveFrom &&
                      recipe.effectiveFrom > (asOf ?? businessDate()) ? (
                        `Starts ${dateLabel(recipe.effectiveFrom)}`
                      ) : pricesReady ? (
                        <>
                          <span className={styles.listCost}>
                            {recipe.cost?.complete
                              ? costAmount(recipe.cost.total)
                              : recipe.cost?.knownSubtotal != null
                                ? `Known subtotal ${costAmount(recipe.cost.knownSubtotal)}`
                                : "—"}
                            {recipe.cost?.complete ? (
                              <small>
                                per{" "}
                                {recipe.recipeType === "prep"
                                  ? "batch"
                                  : "item"}
                              </small>
                            ) : null}
                          </span>
                          {recipe.cost?.baseMixOnly ? <BaseMixScope /> : null}
                          <CostStatus cost={recipe.cost} />
                        </>
                      ) : (
                        pendingPriceCell
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length === 0 ? (
            <div className={shared.emptyState}>
              <strong>No recipes found</strong>
              <span>Try another name or recipe ID.</span>
            </div>
          ) : null}
        </section>
        <p className={styles.source}>
          {visible.length} of {total} recipes
        </p>
      </main>
    );
  }

  return (
    <>
      <Seo title="MOOYAH Recipes" />
      <div className={shared.shell}>
        {savedMessage && (
          <p role="status" className={styles.saved}>
            {savedMessage}
          </p>
        )}
        {content}
      </div>
    </>
  );
}
