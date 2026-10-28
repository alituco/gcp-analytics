import { useRouter } from "next/router";
import React, { useEffect } from "react";

import { getAnalyticsModule } from "@/src/config/analyticsRegistry";
import { analyticsBrandLabel } from "@/src/lib/api/analyticsBrands";
import {
  getSelectedBrand,
  setSelectedBrand,
} from "@/src/lib/auth/brandSelection";
import { getModuleAvailableBrands } from "@/src/lib/auth/moduleAccess";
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
  // The global brand limits navigation. The selector independently lists all
  // recipe catalogs this user is authorized to open.
  const availableBrands = getModuleAvailableBrands(
    getAnalyticsModule("reciprofity-recipes"),
    {
      role: auth.user?.role,
      accessibleBrands: auth.accessibleBrands,
      capabilities: auth.capabilities,
      recipeCatalogBrands: auth.user?.recipeCatalogBrands,
      selectedBrand: null,
    },
  ).filter(isRecipeViewerBrand);

  useEffect(() => {
    if (
      !router.isReady ||
      auth.checking ||
      invalidBrand ||
      !isRecipeViewerBrand(activeBrand)
    )
      return;
    if (getSelectedBrand() !== activeBrand) setSelectedBrand(activeBrand);
  }, [activeBrand, auth.checking, invalidBrand, router.isReady]);

  if (!router.isReady || auth.checking || !isRecipeViewerBrand(activeBrand))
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

  return (
    <>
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
      {activeBrand === "mooyah" ? (
        <RecipeCatalogViewer key="mooyah:latest" />
      ) : (
        <ReciprofityRecipeViewer key="dunn_brothers" />
      )}
    </>
  );
}
