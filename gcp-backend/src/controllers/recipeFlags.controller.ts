import type { Request, Response } from "express";
import { isRecipePlatformAdmin } from "../repositories/recipeCatalogAccess.repo";
import { listFlagAnswers } from "../repositories/recipeFlags.repo";
import {
  readRecipeFlagQueue,
  sharePriceRead,
} from "../repositories/recipePriceSnapshots.repo";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { centralToday } from "../services/dunn/itemSales/validation";
import {
  parseRecipeDate,
  RecipeVersionError,
} from "../services/recipeCatalog/recipeVersions";
import { requireCatalogAccess } from "./recipeCatalog.controller";

export async function getRecipeFlags(req: Request, res: Response) {
  try {
    const brand = await requireCatalogAccess(req, res);
    if (!brand) return;
    if (brand !== "mooyah")
      return res.status(404).json({
        error: "not_found",
        detail: "Recipe flags are available for MOOYAH.",
      });
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    if (Object.keys(req.query ?? {}).some((key) => key !== "effectiveDate")) {
      return res.status(400).json({
        error: "bad_request",
        detail: "Unsupported recipe flag filter.",
      });
    }
    const today = centralToday();
    const asOf =
      req.query?.effectiveDate === undefined
        ? today
        : parseRecipeDate(req.query.effectiveDate);
    const canReview = await isRecipePlatformAdmin(auth.user.id);
    if (!canReview && asOf > today) {
      return res.status(400).json({
        error: "bad_request",
        detail: "Choose an effective date through today.",
      });
    }
    const { flags, servingGroups } = await sharePriceRead(
      res,
      brand,
      ["flags", asOf],
      () => readRecipeFlagQueue(brand, asOf),
    );
    const answers = await listFlagAnswers(brand, canReview ? null : today);
    return res.json({
      brandKey: brand,
      asOf,
      canReview,
      flags,
      answers,
      servingGroups,
    });
  } catch (e) {
    if (e instanceof RecipeVersionError)
      return res
        .status(e.status)
        .json({ error: "bad_request", detail: e.message });
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load recipe flags.",
    });
  }
}
