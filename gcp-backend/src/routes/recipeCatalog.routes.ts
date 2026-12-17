import { Router, type RequestHandler } from "express";
import {
  getRecipePricingRevision,
  getRecipeCatalogCostHistory,
  getRecipeCatalogIngredient,
  getRecipeCatalogProduct,
  getRecipeCatalogRecipe,
  getRecipeCatalogWorkbook,
  listRecipeCatalog,
  listRecipeCatalogProductMatches,
  reviewRecipeCatalogProductMatch,
  getRecipeCatalogSales,
} from "../controllers/recipeCatalog.controller";
import { getRecipeFlags } from "../controllers/recipeFlags.controller";
import { requireAuth } from "../middleware/requireAuth";

import {
  editorOptions,
  recipeEditor,
  previewRecipe,
  previewFlagMeasurement,
  saveMeasurement,
  savePortionGroup,
  saveServingGroup,
  saveRecipe,
} from "../controllers/recipeEditor.controller";

export const recipeCatalogRoutes = Router();
recipeCatalogRoutes.param("brandKey", (_req, _res, next, brandKey) => {
  if (brandKey !== "mooyah") return next("router");
  next();
});
const privateResponse: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  next();
};
recipeCatalogRoutes.use("/recipe-catalog/:brandKey", privateResponse);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/pricing-revision",
  requireAuth,
  getRecipePricingRevision,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/editor/flag-cost-preview",
  requireAuth,
  previewFlagMeasurement,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/flags",
  requireAuth,
  getRecipeFlags,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/editor/options",
  requireAuth,
  editorOptions,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/recipes/:recipeId/editor",
  requireAuth,
  recipeEditor,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/editor/preview",
  requireAuth,
  previewRecipe,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/editor/portion-groups",
  requireAuth,
  savePortionGroup,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/editor/serving-groups",
  requireAuth,
  saveServingGroup,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/editor/measurements",
  requireAuth,
  saveMeasurement,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/recipes",
  requireAuth,
  saveRecipe,
);
recipeCatalogRoutes.post(
  "/recipe-catalog/:brandKey/recipes/:recipeId/versions",
  requireAuth,
  saveRecipe,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/recipes/:recipeId/sales",
  requireAuth,
  getRecipeCatalogSales,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/product-matches",
  requireAuth,
  listRecipeCatalogProductMatches,
);
recipeCatalogRoutes.put(
  "/recipe-catalog/:brandKey/product-matches/:ingredientId/:productId",
  requireAuth,
  reviewRecipeCatalogProductMatch,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/recipes/:recipeId/workbook",
  requireAuth,
  getRecipeCatalogWorkbook,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/recipes/:recipeId/cost-history",
  requireAuth,
  getRecipeCatalogCostHistory,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/recipes",
  requireAuth,
  listRecipeCatalog,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/recipes/:recipeId",
  requireAuth,
  getRecipeCatalogRecipe,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/ingredients/:ingredientId",
  requireAuth,
  getRecipeCatalogIngredient,
);
recipeCatalogRoutes.get(
  "/recipe-catalog/:brandKey/products/:productId",
  requireAuth,
  getRecipeCatalogProduct,
);
