import { Router } from "express";
import {
  getRecipeCatalogCostHistory,
  getRecipeCatalogIngredient,
  getRecipeCatalogProduct,
  getRecipeCatalogRecipe,
  listRecipeCatalog,
  listRecipeCatalogProductMatches,
  reviewRecipeCatalogProductMatch,
  getRecipeCatalogSales,
} from "../controllers/recipeCatalog.controller";
import { requireAuth } from "../middleware/requireAuth";

export const recipeCatalogRoutes = Router();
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
