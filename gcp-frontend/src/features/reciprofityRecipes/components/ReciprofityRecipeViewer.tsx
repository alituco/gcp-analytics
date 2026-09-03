import { useRouter } from "next/router";
import React, { Fragment, useEffect, useMemo, useState } from "react";

import Seo from "@/shared/layouts-components/seo/seo";

import {
  getReciprofityRecipe,
  listReciprofityRecipes,
} from "../api/reciprofityRecipesApi";
import type {
  ReciprofityProduct,
  ReciprofityRecipeComponent,
  ReciprofityRecipeDetail,
  ReciprofityRecipeSummary,
} from "../api/types";
import styles from "./ReciprofityRecipeViewer.module.css";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function parseRecipeId(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !/^0*[1-9]\d*$/.test(value)) return null;
  return value.replace(/^0+(?=\d)/, "");
}

function formatMoney(value: string | number | null): string {
  if (value === null || value === "") return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? USD.format(parsed) : String(value);
}

function formatPackage(product: ReciprofityProduct): string {
  const unit = product.unitRaw;
  const quantity = product.unitsPerPack;
  const amount = quantity && unit ? `${quantity} × ${unit}` : quantity || unit;
  return [amount, product.packDescription].filter(Boolean).join(" · ") || "—";
}

function ProductTable({ products }: { products: ReciprofityProduct[] }) {
  if (products.length === 0) {
    return (
      <p className={styles.noProducts}>No purchasing products recorded.</p>
    );
  }

  return (
    <div className={styles.tableScroll}>
      <table className={styles.productTable}>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Vendor</th>
            <th scope="col">Item code</th>
            <th scope="col">Package</th>
            <th scope="col">Price</th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr key={product.productId}>
              <td>
                <div className={styles.productName}>
                  {product.name || `Product #${product.productId}`}
                </div>
                <div className={styles.productFlags}>
                  {product.preferred ? <span>Preferred</span> : null}
                  {product.usedInRecipe ? <span>Recipe cost</span> : null}
                </div>
              </td>
              <td>{product.vendorName || "—"}</td>
              <td>{product.itemCode || "—"}</td>
              <td>{formatPackage(product)}</td>
              <td className={styles.moneyCell}>
                {formatMoney(product.asPurchasedPriceAmount)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ComponentTree({
  components,
  path,
}: {
  components: ReciprofityRecipeComponent[];
  path: string;
}) {
  if (components.length === 0) {
    return <p className={styles.emptyComponents}>No components recorded.</p>;
  }

  return (
    <ol className={styles.componentList}>
      {components.map((component) => {
        const componentKey = `${path}-${component.lineId}`;
        const isIngredient = component.componentType === "ingredient";
        const name = isIngredient
          ? component.ingredient.name
          : component.recipe.name;
        const id = isIngredient
          ? component.ingredient.ingredientId
          : component.recipe.recipeId;

        return (
          <li className={styles.componentItem} key={componentKey}>
            <article className={styles.componentCard}>
              <div className={styles.componentHeader}>
                <div className={styles.componentIdentity}>
                  <span
                    className={
                      isIngredient ? styles.ingredientBadge : styles.recipeBadge
                    }
                  >
                    {isIngredient ? "Ingredient" : "Recipe"}
                  </span>
                  <div>
                    <h3>{name}</h3>
                    <p>#{id}</p>
                  </div>
                </div>
                <div className={styles.componentMeasure}>
                  <strong>{component.amountRaw || "—"}</strong>
                  {component.prep ? <span>{component.prep}</span> : null}
                </div>
              </div>

              {isIngredient ? (
                <ProductTable products={component.ingredient.products} />
              ) : (
                <div className={styles.nestedRecipe}>
                  <p className={styles.nestedLabel}>
                    Components of {component.recipe.name}
                  </p>
                  <ComponentTree
                    components={component.recipe.components}
                    path={componentKey}
                  />
                </div>
              )}
            </article>
          </li>
        );
      })}
    </ol>
  );
}

function ListSkeleton() {
  return (
    <div className={styles.skeletonList} aria-label="Loading recipes">
      {Array.from({ length: 8 }).map((_, index) => (
        <div className={styles.skeletonRow} key={index}>
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className={styles.detailSkeleton} aria-label="Loading recipe">
      <span className={styles.skeletonBack} />
      <span className={styles.skeletonTitle} />
      <span className={styles.skeletonMeta} />
      {Array.from({ length: 4 }).map((_, index) => (
        <span className={styles.skeletonCard} key={index} />
      ))}
    </div>
  );
}

function RecipeList({
  recipes,
  total,
  query,
  onQueryChange,
  onSelect,
}: {
  recipes: ReciprofityRecipeSummary[];
  total: number;
  query: string;
  onQueryChange: (value: string) => void;
  onSelect: (recipeId: string) => void;
}) {
  return (
    <section className={styles.panel} aria-labelledby="recipe-list-title">
      <div className={styles.listHeader}>
        <div>
          <h2 id="recipe-list-title">Recipes</h2>
          <p>
            {recipes.length.toLocaleString()} of {total.toLocaleString()}
          </p>
        </div>
        <label className={styles.search}>
          <span className={styles.srOnly}>Search recipes</span>
          <i className="ri-search-line" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search by recipe name or ID"
            autoComplete="off"
          />
        </label>
      </div>

      {recipes.length === 0 ? (
        <div className={styles.emptyState}>
          <i className="ri-search-line" aria-hidden="true" />
          <strong>No recipes found</strong>
          <span>Try a different name or recipe ID.</span>
        </div>
      ) : (
        <ul className={styles.recipeList}>
          {recipes.map((recipe) => (
            <li key={recipe.recipeId}>
              <button
                type="button"
                className={styles.recipeRow}
                onClick={() => onSelect(recipe.recipeId)}
              >
                <span className={styles.recipeRowText}>
                  <strong>{recipe.name}</strong>
                  <span>
                    #{recipe.recipeId}
                    {recipe.recipeType ? ` · ${recipe.recipeType}` : ""}
                    {recipe.category ? ` · ${recipe.category}` : ""}
                  </span>
                </span>
                <span className={styles.recipeRowEnd}>
                  <span>
                    {recipe.componentCount.toLocaleString()}{" "}
                    {recipe.componentCount === 1 ? "component" : "components"}
                  </span>
                  <i className="ri-arrow-right-s-line" aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function ReciprofityRecipeViewer() {
  const router = useRouter();
  const selectedRecipeId = router.isReady
    ? parseRecipeId(router.query.recipeId)
    : null;
  const [recipes, setRecipes] = useState<ReciprofityRecipeSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReciprofityRecipeDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    setListError(null);

    void listReciprofityRecipes()
      .then((payload) => {
        if (cancelled) return;
        const nextRecipes = Array.isArray(payload.recipes)
          ? payload.recipes
          : [];
        setRecipes(nextRecipes);
        setTotal(payload.total ?? nextRecipes.length);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setListError(
          error instanceof Error ? error.message : "Failed to load recipes.",
        );
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!router.isReady || !selectedRecipeId) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    let cancelled = false;
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);

    void getReciprofityRecipe(selectedRecipeId)
      .then((payload) => {
        if (!cancelled) setDetail(payload.recipe);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setDetailError(
          error instanceof Error ? error.message : "Failed to load recipe.",
        );
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [detailReloadKey, router.isReady, selectedRecipeId]);

  const filteredRecipes = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return [...recipes]
      .filter((recipe) => {
        if (!normalized) return true;
        return [
          recipe.recipeId,
          recipe.name,
          recipe.recipeType,
          recipe.category,
        ]
          .filter((value) => value !== null && value !== undefined)
          .some((value) =>
            String(value).toLocaleLowerCase().includes(normalized),
          );
      })
      .sort((left, right) =>
        left.name.localeCompare(right.name, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      );
  }, [query, recipes]);

  const openRecipe = (recipeId: string) => {
    void router.push(
      {
        pathname: router.pathname,
        query: { recipeId: String(recipeId) },
      },
      undefined,
      { shallow: true },
    );
  };

  const closeRecipe = () => {
    void router.push(router.pathname, undefined, { shallow: true });
  };

  return (
    <Fragment>
      <Seo title="Dunn Brothers Recipes" />

      <main className={styles.shell}>
        <header className={styles.hero}>
          <p className={styles.eyebrow}>Dunn Brothers</p>
          <h1>Recipe Viewer</h1>
          <p>Browse the recipes, ingredients, and purchasing products.</p>
        </header>

        {!router.isReady || (selectedRecipeId && detailLoading) ? (
          <DetailSkeleton />
        ) : selectedRecipeId ? (
          <section className={styles.detailPanel}>
            <button
              type="button"
              className={styles.backButton}
              onClick={closeRecipe}
            >
              <i className="ri-arrow-left-line" aria-hidden="true" />
              Back to recipes
            </button>

            {detailError ? (
              <div className={styles.errorState} role="alert">
                <strong>Could not load this recipe.</strong>
                <span>{detailError}</span>
                <button
                  type="button"
                  onClick={() => setDetailReloadKey((value) => value + 1)}
                >
                  Try again
                </button>
              </div>
            ) : detail ? (
              <Fragment>
                <div className={styles.detailHeader}>
                  <div>
                    <p>Recipe #{detail.recipeId}</p>
                    <h2>{detail.name}</h2>
                  </div>
                  <div className={styles.detailMeta}>
                    {detail.recipeType ? (
                      <span>{detail.recipeType}</span>
                    ) : null}
                    {detail.category ? <span>{detail.category}</span> : null}
                  </div>
                </div>

                <div className={styles.componentsHeader}>
                  <h2>Ingredients and products</h2>
                  <span>
                    {detail.components.length.toLocaleString()} direct{" "}
                    {detail.components.length === 1
                      ? "component"
                      : "components"}
                  </span>
                </div>
                <ComponentTree
                  components={detail.components}
                  path={String(detail.recipeId)}
                />
              </Fragment>
            ) : null}
          </section>
        ) : listError ? (
          <section className={styles.panel}>
            <div className={styles.errorState} role="alert">
              <strong>Could not load recipes.</strong>
              <span>{listError}</span>
            </div>
          </section>
        ) : listLoading ? (
          <section className={styles.panel}>
            <ListSkeleton />
          </section>
        ) : (
          <RecipeList
            recipes={filteredRecipes}
            total={total}
            query={query}
            onQueryChange={setQuery}
            onSelect={openRecipe}
          />
        )}
      </main>
    </Fragment>
  );
}
