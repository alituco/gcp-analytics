import { recipeViewerTarget } from "@/src/features/recipeCatalog/brandViewerState";
import { useRouter } from "next/router";
import React, { Fragment, useEffect, useState } from "react";

import Seo from "@/shared/layouts-components/seo/seo";

import {
  getReciprofityIngredient,
  getReciprofityProduct,
  getReciprofityRecipe,
  listReciprofityRecipes,
  putReciprofityRecipeTags,
} from "../api/reciprofityRecipesApi";
import type {
  ReciprofityIngredientDetail,
  ReciprofityProductDetail,
  ReciprofityRecipeDetail,
  ReciprofityRecipeSummary,
  ReciprofityRecipeTag,
} from "../api/types";
import {
  IngredientDetailView,
  ProductDetailView,
  RecipeDetailView,
} from "./ReciprofityRecipeDetails";
import {
  ReciprofityRecipeList,
  type RecipeSortDirection,
  type RecipeSortKey,
  type RecipeTagFilter,
} from "./ReciprofityRecipeList";
import styles from "./ReciprofityRecipeViewer.module.css";

function parseCatalogId(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || !/^0*[1-9]\d*$/.test(value)) return null;
  return value.replace(/^0+(?=\d)/, "");
}

function LoadingView() {
  return (
    <main className={styles.loadingView} aria-label="Loading recipe catalog">
      <span className={styles.skeletonBack} />
      <span className={styles.skeletonTitle} />
      <span className={styles.skeletonMeta} />
      <div className={styles.skeletonGrid}>
        <span />
        <span />
      </div>
      <span className={styles.skeletonChart} />
    </main>
  );
}

function ErrorView({
  title,
  message,
  onBack,
  onRetry,
}: {
  title: string;
  message: string;
  onBack?: () => void;
  onRetry?: () => void;
}) {
  return (
    <main className={styles.errorView} role="alert">
      <i className="ri-error-warning-line" aria-hidden="true" />
      <h1>{title}</h1>
      <p>{message}</p>
      <div>
        {onBack ? (
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={onBack}
          >
            Go back
          </button>
        ) : null}
        {onRetry ? (
          <button
            type="button"
            className={styles.primaryButton}
            onClick={onRetry}
          >
            Try again
          </button>
        ) : null}
      </div>
    </main>
  );
}

export default function ReciprofityRecipeViewer({
  readOnly = false,
}: {
  readOnly?: boolean;
}) {
  const router = useRouter();
  const selectedRecipeId = router.isReady
    ? parseCatalogId(router.query.recipeId)
    : null;
  const selectedIngredientId = router.isReady
    ? parseCatalogId(router.query.ingredientId)
    : null;
  const selectedProductId = router.isReady
    ? parseCatalogId(router.query.productId)
    : null;

  const [recipes, setRecipes] = useState<ReciprofityRecipeSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [listReloadKey, setListReloadKey] = useState(0);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [tag, setTag] = useState<RecipeTagFilter>("all");
  const [recipeType, setRecipeType] = useState("all");
  const [sortKey, setSortKey] = useState<RecipeSortKey>("name");
  const [sortDirection, setSortDirection] =
    useState<RecipeSortDirection>("asc");

  const [recipe, setRecipe] = useState<ReciprofityRecipeDetail | null>(null);
  const [recipeLoading, setRecipeLoading] = useState(false);
  const [recipeError, setRecipeError] = useState<string | null>(null);
  const [ingredient, setIngredient] =
    useState<ReciprofityIngredientDetail | null>(null);
  const [ingredientLoading, setIngredientLoading] = useState(false);
  const [ingredientError, setIngredientError] = useState<string | null>(null);
  const [product, setProduct] = useState<ReciprofityProductDetail | null>(null);
  const [productLoading, setProductLoading] = useState(false);
  const [productError, setProductError] = useState<string | null>(null);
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
  }, [listReloadKey]);

  useEffect(() => {
    if (!router.isReady || !selectedRecipeId) {
      setRecipe(null);
      setRecipeError(null);
      setRecipeLoading(false);
      return;
    }

    let cancelled = false;
    setRecipe(null);
    setRecipeLoading(true);
    setRecipeError(null);

    void getReciprofityRecipe(selectedRecipeId)
      .then((payload) => {
        if (!cancelled) setRecipe(payload.recipe);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setRecipeError(
          error instanceof Error ? error.message : "Failed to load recipe.",
        );
      })
      .finally(() => {
        if (!cancelled) setRecipeLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [detailReloadKey, router.isReady, selectedRecipeId]);

  useEffect(() => {
    if (!router.isReady || !selectedIngredientId) {
      setIngredient(null);
      setIngredientError(null);
      setIngredientLoading(false);
      return;
    }

    let cancelled = false;
    setIngredient(null);
    setIngredientLoading(true);
    setIngredientError(null);
    void getReciprofityIngredient(selectedIngredientId)
      .then((payload) => {
        if (!cancelled) setIngredient(payload.ingredient);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setIngredientError(
          error instanceof Error ? error.message : "Failed to load ingredient.",
        );
      })
      .finally(() => {
        if (!cancelled) setIngredientLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [detailReloadKey, router.isReady, selectedIngredientId]);

  useEffect(() => {
    if (!router.isReady || !selectedProductId) {
      setProduct(null);
      setProductError(null);
      setProductLoading(false);
      return;
    }

    let cancelled = false;
    setProduct(null);
    setProductLoading(true);
    setProductError(null);
    void getReciprofityProduct(selectedProductId)
      .then((payload) => {
        if (!cancelled) setProduct(payload.product);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setProductError(
          error instanceof Error ? error.message : "Failed to load product.",
        );
      })
      .finally(() => {
        if (!cancelled) setProductLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [detailReloadKey, router.isReady, selectedProductId]);

  const navigate = (nextQuery: Record<string, string>) => {
    void router.push(
      recipeViewerTarget("dunn_brothers", nextQuery),
      undefined,
      { shallow: true },
    );
  };

  const openRecipe = (recipeId: string) => {
    navigate({ recipeId: String(recipeId) });
  };

  const openIngredient = (ingredientId: string) => {
    if (!selectedRecipeId) return;
    navigate({ recipeId: selectedRecipeId, ingredientId });
  };

  const openProduct = (ingredientId: string, productId: string) => {
    if (!selectedRecipeId) return;
    navigate({ recipeId: selectedRecipeId, ingredientId, productId });
  };

  const closeRecipe = () => navigate({});
  const closeIngredient = () => {
    if (selectedRecipeId) navigate({ recipeId: selectedRecipeId });
  };
  const closeProduct = () => {
    if (!selectedRecipeId) return;
    navigate({
      recipeId: selectedRecipeId,
      ...(selectedIngredientId ? { ingredientId: selectedIngredientId } : {}),
    });
  };

  const saveTags = async (nextTags: ReciprofityRecipeTag[]) => {
    if (!selectedRecipeId) return;
    const response = await putReciprofityRecipeTags(selectedRecipeId, nextTags);
    setRecipe((current) =>
      current && current.recipeId === response.recipeId
        ? { ...current, tags: response.tags }
        : current,
    );
    setRecipes((current) =>
      current.map((item) =>
        item.recipeId === response.recipeId
          ? { ...item, tags: response.tags }
          : item,
      ),
    );
  };

  const changeSort = (nextKey: RecipeSortKey) => {
    if (nextKey === sortKey) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(nextKey);
    setSortDirection("asc");
  };

  const retryDetail = () => setDetailReloadKey((value) => value + 1);

  let content: React.ReactNode;
  if (!router.isReady) {
    content = <LoadingView />;
  } else if (!selectedRecipeId) {
    if (listLoading) {
      content = <LoadingView />;
    } else if (listError) {
      content = (
        <ErrorView
          title="Could not load recipes"
          message={listError}
          onRetry={() => setListReloadKey((value) => value + 1)}
        />
      );
    } else {
      content = (
        <ReciprofityRecipeList
          recipes={recipes}
          total={total}
          query={query}
          category={category}
          tag={tag}
          recipeType={recipeType}
          sortKey={sortKey}
          sortDirection={sortDirection}
          onQueryChange={setQuery}
          onCategoryChange={setCategory}
          onTagChange={setTag}
          onRecipeTypeChange={setRecipeType}
          onSortChange={changeSort}
          onSelect={openRecipe}
        />
      );
    }
  } else if (
    recipeLoading ||
    (selectedIngredientId && ingredientLoading) ||
    (selectedProductId && productLoading)
  ) {
    content = <LoadingView />;
  } else if (recipeError || !recipe) {
    content = (
      <ErrorView
        title="Could not load this recipe"
        message={recipeError || "The recipe is unavailable."}
        onBack={closeRecipe}
        onRetry={retryDetail}
      />
    );
  } else if (selectedProductId) {
    content =
      productError || !product ? (
        <ErrorView
          title="Could not load this product"
          message={productError || "The product is unavailable."}
          onBack={closeProduct}
          onRetry={retryDetail}
        />
      ) : (
        <ProductDetailView product={product} onBack={closeProduct} />
      );
  } else if (selectedIngredientId) {
    content =
      ingredientError || !ingredient ? (
        <ErrorView
          title="Could not load this ingredient"
          message={ingredientError || "The ingredient is unavailable."}
          onBack={closeIngredient}
          onRetry={retryDetail}
        />
      ) : (
        <IngredientDetailView
          ingredient={ingredient}
          recipeName={recipe.name}
          onBack={closeIngredient}
          onOpenProduct={(productId) =>
            openProduct(ingredient.ingredientId, productId)
          }
        />
      );
  } else {
    content = (
      <RecipeDetailView
        recipe={recipe}
        onBack={closeRecipe}
        onOpenRecipe={openRecipe}
        onOpenIngredient={openIngredient}
        onOpenProduct={openProduct}
        onSaveTags={readOnly ? undefined : saveTags}
      />
    );
  }

  return (
    <Fragment>
      <Seo title="Dunn Brothers Recipes" />
      <div className={styles.shell}>{content}</div>
    </Fragment>
  );
}
