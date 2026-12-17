import { useRouter } from "next/router";
import React, { useEffect, useRef, useState } from "react";
import type { ParsedUrlQuery } from "querystring";
import { getCatalogIngredient, getCatalogProduct } from "./api";
import { recipeCatalogTarget } from "./brandViewerState";
import { parseCatalogId, parseCostLocation } from "./catalogDisplay";
import { CatalogDrawerContext } from "./CatalogDrawers";
import {
  CatalogIngredientDetailView,
  CatalogProductDetail,
} from "./CatalogProductDetail";
import { DetailDrawer } from "./RecipeDetailEvidence";
import RecipeSkeleton from "./RecipeSkeleton";
import { watchPricingRevision } from "./pricingRevision";
import type {
  CatalogIngredientDetail,
  CatalogProductDetail as Product,
} from "./types";

type DrawerKind = "product" | "ingredient";
type DrawerData =
  | { kind: "product"; value: Product }
  | { kind: "ingredient"; value: CatalogIngredientDetail };

const navigationOptions = { shallow: true, scroll: false };

function CatalogDrawer({
  kind,
  rawId,
  asOf,
  storeId,
  backLabel,
  onClose,
  onOpenIngredient,
  onOpenProduct,
  onOpenRecipe,
}: {
  kind: DrawerKind;
  rawId: ParsedUrlQuery[string];
  asOf?: string;
  storeId: string | null;
  backLabel: string;
  onClose: () => void;
  onOpenIngredient: (id: string) => void;
  onOpenProduct: (id: string) => void;
  onOpenRecipe: (id: string) => void;
}) {
  const id = parseCatalogId(rawId);
  const [data, setData] = useState<DrawerData>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const load = async (): Promise<DrawerData> => {
      if (kind === "product") {
        const { product } = await getCatalogProduct(id, controller.signal);
        return { kind, value: product };
      }
      const { ingredient } = await getCatalogIngredient(id, controller.signal);
      return { kind, value: ingredient };
    };
    void load().then(
      (value) => {
        if (!controller.signal.aborted) setData(value);
      },
      (reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Could not load details.",
          );
      },
    );
    return () => controller.abort();
  }, [kind, id, attempt]);

  const common = { onBack: onClose, backLabel, asOf, storeId };
  return (
    <DetailDrawer
      label={
        data?.value.name ??
        (kind === "product" ? "Supplier product" : "Ingredient")
      }
      onClose={onClose}
    >
      {!id ? (
        <p role="alert">Invalid {kind} link.</p>
      ) : error ? (
        <>
          <p role="alert">{error}</p>
          <button
            type="button"
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </>
      ) : data?.kind === "product" ? (
        <CatalogProductDetail
          {...common}
          product={data.value}
          onOpenIngredient={onOpenIngredient}
        />
      ) : data?.kind === "ingredient" ? (
        <CatalogIngredientDetailView
          {...common}
          ingredient={data.value}
          onOpenProduct={onOpenProduct}
          onOpenRecipe={onOpenRecipe}
        />
      ) : (
        <RecipeSkeleton variant="detail" />
      )}
    </DetailDrawer>
  );
}

export function CatalogDrawerProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { pathname, query } = router;
  const flags = query.view === "flags";
  // Flags already use ingredientId to filter the list under the drawer.
  const ingredientKey = flags ? "drawerIngredientId" : "ingredientId";
  const ingredient = query[ingredientKey];
  const product = query.productId;
  const effectiveDate = (flags && query.effectiveDate) || query.asOf;
  const asOf = typeof effectiveDate === "string" ? effectiveDate : undefined;
  const storeId = parseCostLocation(query.costStore);
  const openedEntries = useRef(new Set<string>());
  const previous = useRef<string | null>(null);
  const [priceVersion, setPriceVersion] = useState(0);
  const [localSaves, setLocalSaves] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const watchPrices =
    router.isReady && (flags || !query.editRecipe) && !reviewing;
  useEffect(() => {
    if (!watchPrices) return;
    return watchPricingRevision(previous, () => setPriceVersion((v) => v + 1));
  }, [watchPrices, localSaves]);
  function pricesSaved() {
    // Flags can save without leaving the viewer. Restart the baseline even
    // when the browser blocks BroadcastChannel notifications from this tab.
    previous.current = null;
    setLocalSaves((n) => n + 1);
    setPriceVersion((v) => v + 1);
  }

  const productHref = (id: string) => ({
    pathname,
    query: { ...query, brand: "mooyah", productId: id },
  });

  async function pushDrawer(nextQuery: ParsedUrlQuery) {
    const changed = await router.push(
      { pathname, query: nextQuery },
      undefined,
      navigationOptions,
    );
    const key = window.history.state?.key;
    if (changed && typeof key === "string") openedEntries.current.add(key);
  }
  function closeDrawer(kind: DrawerKind) {
    if (openedEntries.current.has(window.history.state?.key)) {
      router.back();
      return;
    }
    // A pasted or bookmarked link has no in-app opener to return to.
    const next = { ...query };
    delete next[kind === "product" ? "productId" : ingredientKey];
    void router.replace(
      { pathname, query: next },
      undefined,
      navigationOptions,
    );
  }
  function openProduct(id: string) {
    if (product !== id) void pushDrawer(productHref(id).query);
  }
  function openIngredient(id: string) {
    if (ingredient === id) {
      if (product !== undefined) closeDrawer("product");
      return;
    }
    const next = { ...query, brand: "mooyah", [ingredientKey]: id };
    delete next.productId;
    void pushDrawer(next);
  }
  function openRecipe(id: string) {
    void router.push(
      recipeCatalogTarget({
        recipeId: id,
        ...(asOf ? { asOf } : {}),
        ...(storeId ? { costStore: storeId } : {}),
      }),
      undefined,
      { shallow: true },
    );
  }
  const common = {
    asOf,
    storeId,
    onOpenIngredient: openIngredient,
    onOpenProduct: openProduct,
    onOpenRecipe: openRecipe,
  };
  const baseLabel = flags
    ? "Back to flags"
    : query.editRecipe
      ? "Back to editor"
      : query.recipeId
        ? "Back to recipe"
        : "Back to recipes";

  return (
    <CatalogDrawerContext.Provider
      value={{
        openProduct,
        openIngredient,
        productHref,
        priceVersion,
        pricesSaved,
        setReviewing,
      }}
    >
      {children}
      {ingredient !== undefined && (
        <CatalogDrawer
          key={`ingredient:${ingredient}:${priceVersion}`}
          {...common}
          kind="ingredient"
          rawId={ingredient}
          backLabel={baseLabel}
          onClose={() => closeDrawer("ingredient")}
        />
      )}
      {product !== undefined && (
        <CatalogDrawer
          key={`product:${product}:${priceVersion}`}
          {...common}
          kind="product"
          rawId={product}
          backLabel={
            ingredient !== undefined ? "Back to ingredient" : baseLabel
          }
          onClose={() => closeDrawer("product")}
        />
      )}
    </CatalogDrawerContext.Provider>
  );
}
