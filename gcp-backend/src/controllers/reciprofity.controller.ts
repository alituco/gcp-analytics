import { auditUser } from "../services/auth/impersonation";
import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
  type RequestAuthContext,
} from "../services/auth/authorization.service";
import {
  getReciprofityIngredient,
  getReciprofityProduct,
  getReciprofityRecipe,
  getReciprofityRecipeAudit,
  listReciprofityRecipes,
  putReciprofityRecipeTags,
  ReciprofityRecipeValidationError,
} from "../services/reciprofity/reciprofityRecipe.service";

const DUNN_BRAND_KEY = "dunn_brothers";
const RECIPE_ID_PATTERN = /^[1-9][0-9]{0,18}$/;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;
const DEFAULT_AUDIT_LIMIT = 100;
const MAX_AUDIT_LIMIT = 200;

async function requireDunnRecipeAccess(
  req: Request,
  res: Response,
): Promise<RequestAuthContext | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const capability = requireCapability(authz, "analytics.read");
  if (!capability.ok) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }

  if (!authz.hasBrandAccess(DUNN_BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return null;
  }
  return authz;
}

function requestParam(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

function validRecipeId(value: string): boolean {
  return RECIPE_ID_PATTERN.test(value) && BigInt(value) <= POSTGRES_BIGINT_MAX;
}

function requestBody(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function auditLimit(value: unknown): number | null {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_AUDIT_LIMIT;
  }
  const text = requestParam(value).trim();
  if (!/^[1-9][0-9]*$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed <= MAX_AUDIT_LIMIT
    ? parsed
    : null;
}

/** GET /api/dunn/reciprofity/recipes */
export async function listDunnReciprofityRecipes(req: Request, res: Response) {
  if (!(await requireDunnRecipeAccess(req, res))) return;

  try {
    return res.status(200).json(await listReciprofityRecipes(DUNN_BRAND_KEY));
  } catch (error) {
    console.error("[dunn/reciprofity/recipes] list failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load recipes.",
    });
  }
}

/** GET /api/dunn/reciprofity/recipes/:recipeId */
export async function getDunnReciprofityRecipe(req: Request, res: Response) {
  if (!(await requireDunnRecipeAccess(req, res))) return;

  const recipeId = requestParam(req.params.recipeId).trim();
  if (!validRecipeId(recipeId)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "recipeId must be a positive integer",
    });
  }

  try {
    const detail = await getReciprofityRecipe({
      brandKey: DUNN_BRAND_KEY,
      recipeId,
    });
    if (!detail) {
      return res.status(404).json({
        error: "not_found",
        detail: "Recipe not found.",
      });
    }
    return res.status(200).json(detail);
  } catch (error) {
    console.error("[dunn/reciprofity/recipes] detail failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load the recipe.",
    });
  }
}

/** GET /api/dunn/reciprofity/recipes/:recipeId/audit */
export async function getDunnReciprofityRecipeAudit(
  req: Request,
  res: Response,
) {
  if (!(await requireDunnRecipeAccess(req, res))) return;

  const recipeId = requestParam(req.params.recipeId).trim();
  if (!validRecipeId(recipeId)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "recipeId must be a positive integer",
    });
  }
  const limit = auditLimit(req.query?.limit);
  if (limit === null) {
    return res.status(400).json({
      error: "bad_request",
      detail: `limit must be an integer between 1 and ${MAX_AUDIT_LIMIT}`,
    });
  }

  try {
    const audit = await getReciprofityRecipeAudit({
      brandKey: DUNN_BRAND_KEY,
      recipeId,
      limit,
    });
    if (!audit) {
      return res.status(404).json({
        error: "not_found",
        detail: "Recipe not found.",
      });
    }
    return res.status(200).json(audit);
  } catch (error) {
    console.error("[dunn/reciprofity/recipes] audit failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load the recipe audit trail.",
    });
  }
}

/** PUT /api/dunn/reciprofity/recipes/:recipeId/tags */
export async function putDunnReciprofityRecipeTags(
  req: Request,
  res: Response,
) {
  const authz = await requireDunnRecipeAccess(req, res);
  if (!authz) return;

  const recipeId = requestParam(req.params.recipeId).trim();
  if (!validRecipeId(recipeId)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "recipeId must be a positive integer",
    });
  }

  try {
    const saved = await putReciprofityRecipeTags({
      brandKey: DUNN_BRAND_KEY,
      recipeId,
      tags: requestBody(req.body).tags,
      userId: auditUser(req, authz.user).id,
    });
    if (!saved) {
      return res.status(404).json({
        error: "not_found",
        detail: "Recipe not found.",
      });
    }
    return res.status(200).json(saved);
  } catch (error) {
    if (error instanceof ReciprofityRecipeValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[dunn/reciprofity/recipes] tag update failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to update recipe tags.",
    });
  }
}

/** GET /api/dunn/reciprofity/ingredients/:ingredientId */
export async function getDunnReciprofityIngredient(
  req: Request,
  res: Response,
) {
  if (!(await requireDunnRecipeAccess(req, res))) return;

  const ingredientId = requestParam(req.params.ingredientId).trim();
  if (!validRecipeId(ingredientId)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "ingredientId must be a positive integer",
    });
  }

  try {
    const detail = await getReciprofityIngredient({
      brandKey: DUNN_BRAND_KEY,
      ingredientId,
    });
    if (!detail) {
      return res.status(404).json({
        error: "not_found",
        detail: "Ingredient not found.",
      });
    }
    return res.status(200).json(detail);
  } catch (error) {
    console.error("[dunn/reciprofity/ingredients] detail failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load the ingredient.",
    });
  }
}

/** GET /api/dunn/reciprofity/products/:productId */
export async function getDunnReciprofityProduct(req: Request, res: Response) {
  if (!(await requireDunnRecipeAccess(req, res))) return;

  const productId = requestParam(req.params.productId).trim();
  if (!validRecipeId(productId)) {
    return res.status(400).json({
      error: "bad_request",
      detail: "productId must be a positive integer",
    });
  }

  try {
    const detail = await getReciprofityProduct({
      brandKey: DUNN_BRAND_KEY,
      productId,
    });
    if (!detail) {
      return res.status(404).json({
        error: "not_found",
        detail: "Product not found.",
      });
    }
    return res.status(200).json(detail);
  } catch (error) {
    console.error("[dunn/reciprofity/products] detail failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load the product.",
    });
  }
}
