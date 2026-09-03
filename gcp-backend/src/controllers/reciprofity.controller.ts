import type { Request, Response } from "express";

import {
  requireCapability,
  requireRequestAuthContext,
} from "../services/auth/authorization.service";
import {
  getReciprofityRecipe,
  listReciprofityRecipes,
} from "../services/reciprofity/reciprofityRecipe.service";

const DUNN_BRAND_KEY = "dunn_brothers";
const RECIPE_ID_PATTERN = /^[1-9][0-9]{0,18}$/;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;

async function requireDunnRecipeAccess(
  req: Request,
  res: Response,
): Promise<boolean> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return false;

  const capability = requireCapability(authz, "analytics.read");
  if (!capability.ok) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return false;
  }

  if (!authz.hasBrandAccess(DUNN_BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return false;
  }
  return true;
}

function requestParam(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

function validRecipeId(value: string): boolean {
  return RECIPE_ID_PATTERN.test(value) && BigInt(value) <= POSTGRES_BIGINT_MAX;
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
