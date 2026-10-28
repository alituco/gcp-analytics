import Link from "next/link";
import { useRouter } from "next/router";
import React, { useEffect, useMemo, useState } from "react";

import Seo from "@/shared/layouts-components/seo/seo";

import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  getCatalogIngredient,
  getCatalogProduct,
  getCatalogRecipe,
  listCatalogRecipes,
} from "./api";
import { recipeCatalogTarget } from "./brandViewerState";
import { PurchasingProducts } from "./CatalogProducts";
import { CatalogRecipeDetail } from "./CatalogRecipeDetail";
import { CatalogPurchaseHistory } from "./CatalogPurchaseHistory";
import { CatalogProductDetail } from "./CatalogProductDetail";
import {
  MOOYAH_RECIPE_COST_BASIS,
  hasPurchaseHistorySource,
} from "./costBasis";
import {
  costAmount,
  filterCatalogRecipes,
  parseCatalogId,
  recipeTypeLabel,
  type CatalogSortDirection,
  type CatalogSortKey,
} from "./catalogDisplay";
import styles from "./RecipeCatalog.module.css";
import { BaseMixScope, CostStatus } from "./RecipeCostDetails";
import type {
  CatalogIngredientDetail,
  CatalogProductDetail as Product,
  CatalogRecipe,
  CatalogRecipeSummary,
  CatalogSource,
} from "./types";

type Detail =
  | { kind: "recipe"; value: CatalogRecipe }
  | { kind: "product"; value: Product }
  | { kind: "ingredient"; value: CatalogIngredientDetail };

function SourceNote({ source }: { source: CatalogSource }) {
  return source.fileName ? (
    <p className={styles.source}>Source: {source.fileName}</p>
  ) : null;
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

export default function RecipeCatalogViewer() {
  const router = useRouter();
  const recipeId = parseCatalogId(router.query.recipeId);
  const ingredientId = parseCatalogId(router.query.ingredientId);
  const productId = parseCatalogId(router.query.productId);
  const hasSelection =
    router.query.recipeId !== undefined ||
    router.query.ingredientId !== undefined ||
    router.query.productId !== undefined;
  const invalidSelection =
    hasSelection &&
    ((router.query.recipeId !== undefined && !recipeId) ||
      (router.query.ingredientId !== undefined && !ingredientId) ||
      (router.query.productId !== undefined && !productId));

  const [recipes, setRecipes] = useState<CatalogRecipeSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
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
  }, [router.isReady, router.query.locationId, router.query.priceYear]);

  useEffect(() => {
    if (!router.isReady) return;
    let active = true;
    setListLoading(true);
    setListError(null);
    void listCatalogRecipes()
      .then((payload) => {
        if (!active) return;
        setRecipes(payload.recipes);
        setTotal(payload.total);
      })
      .catch((error: unknown) => {
        if (active)
          setListError(
            error instanceof Error ? error.message : "Please try again.",
          );
      })
      .finally(() => {
        if (active) setListLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router.isReady, reload]);

  useEffect(() => {
    setDetail(null);
    setDetailError(null);
    if (
      !router.isReady ||
      invalidSelection ||
      (!recipeId && !ingredientId && !productId)
    ) {
      setDetailLoading(false);
      return;
    }
    let active = true;
    setDetailLoading(true);
    const request: Promise<Detail> = productId
      ? getCatalogProduct(productId).then((result) => ({
          kind: "product",
          value: result.product,
        }))
      : ingredientId
        ? getCatalogIngredient(ingredientId).then((result) => ({
            kind: "ingredient",
            value: result.ingredient,
          }))
        : getCatalogRecipe(recipeId!).then((result) => ({
            kind: "recipe",
            value: result.recipe,
          }));
    void request
      .then((result) => {
        if (active) setDetail(result);
      })
      .catch((error: unknown) => {
        if (active)
          setDetailError(
            error instanceof Error ? error.message : "Please try again.",
          );
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    productId,
    ingredientId,
    invalidSelection,
    recipeId,
    reload,
    router.isReady,
  ]);

  const visible = useMemo(
    () => filterCatalogRecipes(recipes, query, recipeType, sortKey, direction),
    [recipes, query, recipeType, sortKey, direction],
  );
  const recipeSummaries = useMemo(
    () => new Map(recipes.map((recipe) => [recipe.recipeId, recipe])),
    [recipes],
  );
  const navigate = (nextQuery: Record<string, string>) => {
    void router.push(recipeCatalogTarget(nextQuery), undefined, {
      shallow: true,
    });
  };
  const openRecipe = (id: string) => navigate({ recipeId: id });
  const openIngredient = (id: string) =>
    navigate({ ...(recipeId ? { recipeId } : {}), ingredientId: id });
  const backToList = () => navigate({});
  const openProduct = (id: string, parentIngredientId?: string) =>
    navigate({
      ...(recipeId ? { recipeId } : {}),
      ...(parentIngredientId ? { ingredientId: parentIngredientId } : {}),
      productId: id,
    });
  const sort = (key: CatalogSortKey) => {
    setSortKey(key);
    setDirection(key === sortKey && direction === "asc" ? "desc" : "asc");
  };
  const headings: { key: CatalogSortKey; label: string }[] = [
    { key: "name", label: "Recipe" },
    { key: "recipeType", label: "Type" },
    { key: "cost", label: "Latest cost" },
    { key: "componentCount", label: "Inputs" },
    { key: "sourceId", label: "Recipe ID" },
  ];
  let content: React.ReactNode;
  if (
    !router.isReady ||
    (!invalidSelection &&
      (hasSelection
        ? detailLoading || (!detail && !detailError && !invalidSelection)
        : listLoading))
  ) {
    content = (
      <main className={shared.loadingView} role="status" aria-live="polite">
        <span className={shared.skeletonTitle} />
        <span className={shared.skeletonMeta} />
        <div className={shared.skeletonGrid}>
          <span />
          <span />
        </div>
        <span className={shared.srOnly}>Loading recipes…</span>
      </main>
    );
  } else if (invalidSelection) {
    content = (
      <main className={shared.errorView} role="alert">
        <h1>Invalid recipe link</h1>
        <BackButton label="Back to recipes" onClick={backToList} />
      </main>
    );
  } else if (hasSelection && detailError) {
    content = (
      <>
        <BackButton label="Back to recipes" onClick={backToList} />
        <ErrorView
          message={detailError}
          onRetry={() => setReload((value) => value + 1)}
        />
      </>
    );
  } else if (hasSelection && detail?.kind === "product") {
    content = (
      <CatalogProductDetail
        product={detail.value}
        backLabel={
          ingredientId
            ? "Back to ingredient"
            : recipeId
              ? "Back to recipe"
              : "Recipe list"
        }
        onBack={
          ingredientId
            ? () => openIngredient(ingredientId)
            : recipeId
              ? () => openRecipe(recipeId)
              : backToList
        }
        onOpenIngredient={openIngredient}
      />
    );
  } else if (hasSelection && detail?.kind === "recipe") {
    content = (
      <CatalogRecipeDetail
        key={`${detail.value.recipeId}:latest`}
        recipe={detail.value}
        recipeSummaries={recipeSummaries}
        onBack={backToList}
        onOpenRecipe={openRecipe}
        onOpenIngredient={openIngredient}
        onOpenProduct={openProduct}
      />
    );
  } else if (hasSelection && detail?.kind === "ingredient") {
    content = (
      <main className={`${shared.detailView} ${styles.detailContent}`}>
        <BackButton
          label={recipeId ? "Back to recipe" : "Back to recipes"}
          onClick={recipeId ? () => openRecipe(recipeId) : backToList}
        />
        <header className={shared.entityHeader}>
          <div className={shared.entityHeading}>
            <p>Ingredient #{detail.value.sourceId}</p>
            <h1>{detail.value.name}</h1>
            <div className={shared.entityMeta}>
              {detail.value.category ? (
                <span>{detail.value.category}</span>
              ) : null}
              {detail.value.baseUnit ? (
                <span>Source unit: {detail.value.baseUnit}</span>
              ) : null}
            </div>
          </div>
        </header>
        <section
          className={`${shared.infoCard} ${styles.productCard}`}
          aria-label="Purchasing products"
        >
          <h2 className={styles.heading}>Purchasing products</h2>
          <PurchasingProducts
            products={detail.value.products}
            showPack
            onOpenProduct={(id) => openProduct(id, ingredientId!)}
          />
        </section>
        <CatalogPurchaseHistory
          series={detail.value.priceHistory ?? []}
          loaded={hasPurchaseHistorySource(detail.value.priceHistoryMetadata)}
          asOf={detail.value.priceHistoryMetadata?.sourceEnd}
        />
        <h2 className={styles.heading}>
          Used in {detail.value.usedIn.length} recipes
        </h2>
        <section
          className={shared.dataCard}
          aria-label="Recipes using this ingredient"
        >
          <div className={shared.tableScroll}>
            <table className={`${shared.componentTable} ${styles.table}`}>
              <thead>
                <tr>
                  <th scope="col">Recipe</th>
                  <th scope="col">Type</th>
                  <th scope="col">Recipe ID</th>
                </tr>
              </thead>
              <tbody>
                {detail.value.usedIn.map((recipe) => (
                  <tr key={recipe.recipeId}>
                    <td>
                      <button
                        type="button"
                        className={shared.componentLink}
                        onClick={() => openRecipe(recipe.recipeId)}
                      >
                        {recipe.name}
                      </button>
                    </td>
                    <td>{recipeTypeLabel(recipe.recipeType)}</td>
                    <td>#{recipe.sourceId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {detail.value.usedIn.length === 0 ? (
            <p className={shared.compactEmpty}>
              No linked recipes in this export.
            </p>
          ) : null}
        </section>

        <SourceNote source={detail.value.source} />
      </main>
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
      <main className={shared.listView}>
        <header className={shared.pageHeader}>
          <div>
            <h1>MOOYAH recipes</h1>
            <p>
              {recipes.filter((recipe) => recipe.recipeType === "menu").length}{" "}
              menu recipes ·{" "}
              {recipes.filter((recipe) => recipe.recipeType === "prep").length}{" "}
              prep recipes
            </p>
          </div>
          <Link href="/app/analytics" className={shared.dashboardLink}>
            <i className="ri-arrow-left-line" aria-hidden="true" />
            Dashboard
          </Link>
        </header>
        <p className={styles.source}>
          {MOOYAH_RECIPE_COST_BASIS.label}. Current recipe quantities.
        </p>
        <section className={shared.filters} aria-label="Recipe filters">
          <label className={shared.search}>
            <span className={shared.srOnly}>Search recipes</span>
            <i className="ri-search-line" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search by name or recipe ID…"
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
          <div className={shared.filterRow}>
            <span>Type</span>
            <div className={shared.filterPills}>
              {[
                { key: "all", label: "All" },
                { key: "menu", label: "Menu recipes" },
                { key: "prep", label: "Prep recipes" },
              ].map((type) => (
                <button
                  type="button"
                  key={type.key}
                  aria-pressed={recipeType === type.key}
                  className={
                    recipeType === type.key ? shared.filterPillActive : ""
                  }
                  onClick={() => setRecipeType(type.key)}
                >
                  {type.label}
                </button>
              ))}
            </div>
          </div>
        </section>
        <section className={shared.recipeTableCard} aria-label="Recipes">
          <div className={shared.recipeTableScroll}>
            <table className={`${shared.recipeTable} ${styles.table}`}>
              <thead>
                <tr>
                  {headings.map((heading) => (
                    <th
                      key={heading.key}
                      scope="col"
                      aria-sort={
                        sortKey === heading.key
                          ? direction === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <button type="button" onClick={() => sort(heading.key)}>
                        {heading.label}
                        <i
                          aria-hidden="true"
                          className={
                            sortKey !== heading.key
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
                  <tr key={recipe.recipeId}>
                    <td>
                      <button
                        type="button"
                        className={shared.recipeNameButton}
                        onClick={() => openRecipe(recipe.recipeId)}
                      >
                        {recipe.name}
                        <i
                          className="ri-arrow-right-up-line"
                          aria-hidden="true"
                        />
                      </button>
                    </td>
                    <td>{recipeTypeLabel(recipe.recipeType)}</td>
                    <td>
                      <span className={styles.listCost}>
                        {recipe.cost?.complete
                          ? costAmount(recipe.cost.total)
                          : "—"}
                        {recipe.recipeType === "prep" &&
                        recipe.cost?.complete ? (
                          <small> / batch</small>
                        ) : null}
                      </span>
                      {recipe.cost?.baseMixOnly ? <BaseMixScope /> : null}
                      <CostStatus cost={recipe.cost} />
                    </td>
                    <td>{recipe.componentCount}</td>
                    <td className={shared.idCell}>#{recipe.sourceId}</td>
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
      <div className={shared.shell}>{content}</div>
    </>
  );
}
