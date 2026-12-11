import Link from "next/link";
import { useRouter } from "next/router";
import React from "react";

import { analyticsBrandLabel } from "@/src/lib/api/analyticsBrands";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";

import { ReciprofityRecipeViewer } from "../reciprofityRecipes";
import styles from "./BrandRecipeViewer.module.css";
import {
  invalidRecipeBrand,
  isRecipeViewerBrand,
  recipeViewerTarget,
  requestedRecipeBrand,
} from "./brandViewerState";
import RecipeCatalogViewer from "./RecipeCatalogViewer";
import { CatalogDrawerProvider } from "./CatalogDrawerProvider";
import RecipeSkeleton from "./RecipeSkeleton";
import { RecipeFlags } from "./RecipeFlags";

export default function BrandRecipeViewer() {
  const router = useRouter();
  const invalidBrand = invalidRecipeBrand(router.query);
  const requestedBrand = requestedRecipeBrand(router.query);
  const auth = useRequireAnalyticsModule("reciprofity-recipes", {
    brandOverride: requestedBrand,
    requiredCapability: "analytics.read",
    unauthorizedRedirect: "/app/analytics",
  });
  const activeBrand = auth.moduleAccess.activeBrand;
  const availableBrands =
    auth.moduleAccess.availableBrands.filter(isRecipeViewerBrand);

  if (!router.isReady || auth.checking) {
    const { view, editRecipe, recipeId, ingredientId, productId } =
      router.query;
    const variant =
      view === "flags"
        ? "flags"
        : editRecipe
          ? "form"
          : recipeId || ingredientId || productId
            ? "detail"
            : "list";
    return (
      <main className="p-4">
        <RecipeSkeleton variant={variant} label="Loading recipes" />
      </main>
    );
  }
  if (!auth.moduleAccess.allowed || !isRecipeViewerBrand(activeBrand))
    return null;
  if (invalidBrand)
    return (
      <div className="p-4" role="alert">
        <p>This recipe brand is unavailable.</p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void router.replace(recipeViewerTarget(activeBrand))}
        >
          Back to recipes
        </button>
      </div>
    );

  const showFlags = activeBrand === "mooyah" && router.query.view === "flags";
  const context: Record<string, string> = {};
  for (const key of ["asOf", "costStore"]) {
    const value = router.query[key];
    if (typeof value === "string") context[key] = value;
  }
  if (showFlags && typeof router.query.effectiveDate === "string")
    context.asOf = router.query.effectiveDate;
  const navigation = (
    <nav className={styles.views} aria-label="MOOYAH recipe navigation">
      <Link
        href={recipeViewerTarget("mooyah", context)}
        shallow
        aria-current={showFlags ? undefined : "page"}
      >
        Recipes
      </Link>
      <Link
        href={recipeViewerTarget("mooyah", {
          ...context,
          view: "flags",
          ...(context.asOf ? { effectiveDate: context.asOf } : {}),
        })}
        shallow
        aria-current={showFlags ? "page" : undefined}
      >
        Flags
      </Link>
    </nav>
  );
  return (
    <>
      {availableBrands.length > 1 && (
        <div className={styles.toolbar}>
          <label className={styles.brand}>
            <span>Brand</span>
            <select
              aria-label="Recipe brand"
              value={activeBrand}
              onChange={(event) => {
                const brand = event.target.value;
                if (
                  !isRecipeViewerBrand(brand) ||
                  !availableBrands.includes(brand)
                )
                  return;
                // Switching starts at the list; IDs and filters belong to one catalog.
                void router.push(recipeViewerTarget(brand), undefined, {
                  shallow: true,
                });
              }}
            >
              {availableBrands.map((brand) => (
                <option key={brand} value={brand}>
                  {analyticsBrandLabel(brand)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {activeBrand === "mooyah" ? (
        <CatalogDrawerProvider key={auth.user?.id}>
          {showFlags ? (
            <RecipeFlags navigation={navigation} />
          ) : (
            <RecipeCatalogViewer navigation={navigation} />
          )}
        </CatalogDrawerProvider>
      ) : (
        <ReciprofityRecipeViewer
          key="dunn_brothers"
          readOnly={Boolean(
            auth.user?.access && !auth.user.access.canManagePlatform,
          )}
        />
      )}
    </>
  );
}
