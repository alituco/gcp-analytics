import type { Request, Response } from "express";
import type { CatalogPriceYear } from "../services/recipeCatalog/costing/recipeCostHistory";
import {
  currentPricingRevision,
  readRecipeHistoryChart,
  sharePriceRead,
} from "../repositories/recipePriceSnapshots.repo";
import { getCatalogRecipeCostHistory } from "../repositories/recipeCatalogCostHistory.repo";
import { getRecipeWorkbook } from "../repositories/recipeFlags.repo";
import {
  getUserRecipeCatalogBrands,
  isRecipePlatformAdmin,
} from "../repositories/recipeCatalogAccess.repo";
import {
  getCatalogIngredient,
  getCatalogProduct,
  getCatalogRecipe,
  listCatalogRecipeIndex,
  listCatalogRecipes,
} from "../repositories/recipeCatalog.repo";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import type { RequestAuthContext } from "../services/auth/authorization.service";
import {
  getRecipeSales,
  RecipeSalesValidationError,
} from "../services/recipeCatalog/costing/recipeSales.service";
import {
  listCatalogProductMatches,
  ProductMatchReviewConflictError,
  ProductMatchReviewNotFoundError,
  saveCatalogProductMatchReview,
  type ProductMatchDecision,
} from "../repositories/recipeCatalogProductReviews.repo";

import {
  assertDate,
  centralToday,
} from "../services/dunn/itemSales/validation";

const BRANDS = new Set(["mooyah", "dunn_brothers"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getRecipeCatalogSales(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    // Catalog-only grants are not a blanket grant to store financials. This
    // first sales integration remains admin-only until sales-store ACLs exist.
    if (brandKey !== "mooyah" && auth.role !== "admin")
      return res.status(403).json({
        error: "forbidden",
        detail: "Recipe sales access requires an administrator.",
      });
    const id = param(req.params.recipeId);
    if (!UUID.test(id))
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Invalid recipe ID." });
    const allowed = [
      "salesStoreId",
      "startDate",
      "endDate",
      "purchasingLocationId",
      "asOf",
    ];
    if (Object.keys(req.query ?? {}).some((key) => !allowed.includes(key)))
      return res.status(400).json({
        error: "bad_request",
        detail: "Unsupported recipe sales filter.",
      });
    const options: Record<string, string> = {};
    for (const key of allowed) {
      const value = req.query?.[key];
      if (value === undefined) continue;
      if (
        typeof value !== "string" ||
        !value.length ||
        value.length > 160 ||
        [...value].some((character) => character.charCodeAt(0) < 32)
      )
        return res
          .status(400)
          .json({ error: "bad_request", detail: `Invalid ${key}.` });
      options[key] = value;
    }
    if (options.asOf) {
      const canSeeFuture =
        options.asOf > centralToday() &&
        (await canEditCatalogRecipes(brandKey, auth.user.id));
      if (requestedAsOf(req, res, canSeeFuture) === null) return;
    }
    const sales = await getRecipeSales(brandKey, id, options);
    return sales
      ? res.json({ sales })
      : res
          .status(404)
          .json({ error: "not_found", detail: "Recipe not found." });
  } catch (error) {
    if (error instanceof RecipeSalesValidationError)
      return res
        .status(400)
        .json({ error: "bad_request", detail: error.message });
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load recipe sales.",
    });
  }
}

function param(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function requestedLocation(
  req: Request,
  res: Response,
): string | null | undefined {
  const value = req.query?.locationId;
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 160 ||
    [...value].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  ) {
    res.status(400).json({
      error: "bad_request",
      detail: "Invalid purchasing location ID.",
    });
    return null;
  }
  return value;
}

function requestedPriceYear(
  req: Request,
  res: Response,
): CatalogPriceYear | undefined | null {
  const value = req.query?.priceYear;
  if (value === undefined) return undefined;
  if (value === "2025" || value === "2026")
    return Number(value) as CatalogPriceYear;
  res.status(400).json({
    error: "bad_request",
    detail: "Purchase price year must be 2025 or 2026.",
  });
  return null;
}

export async function requireCatalogAccess(
  req: Request,
  res: Response,
): Promise<string | null> {
  const brandKey = param(req.params.brandKey);
  if (!BRANDS.has(brandKey)) {
    res.status(400).json({
      error: "bad_request",
      detail: "Unsupported recipe catalog brand.",
    });
    return null;
  }
  const auth = await requireRequestAuthContext(req, res);
  if (!auth) return null;
  if (brandKey === "mooyah") {
    if (
      auth.accessProfile === "standard" &&
      (await isRecipePlatformAdmin(auth.user.id))
    ) {
      return brandKey;
    }
    res.status(403).json({
      error: "forbidden",
      detail: "MOOYAH recipes require a platform administrator.",
    });
    return null;
  }
  const grant = (await getUserRecipeCatalogBrands(auth.user.id)).includes(
    brandKey,
  );
  const storeAccess =
    auth.hasBrandAccess(brandKey) && auth.hasCapability("analytics.read");
  if (!grant && !storeAccess) {
    res.status(403).json({
      error: "forbidden",
      detail: "Recipe catalog access is required for this brand.",
    });
    return null;
  }
  return brandKey;
}

async function canEditCatalogRecipes(brandKey: string, userId: number) {
  return brandKey === "mooyah" && (await isRecipePlatformAdmin(userId));
}

function requestedAsOf(
  req: Request,
  res: Response,
  canEdit: boolean,
): string | undefined | null {
  const value = req.query?.asOf;
  if (value === undefined) return undefined;
  try {
    if (typeof value !== "string" || req.query?.priceYear !== undefined)
      throw new Error();
    assertDate(value, "asOf");
    if (!canEdit && value > centralToday()) throw new Error();
    return value;
  } catch {
    res.status(400).json({
      error: "bad_request",
      detail: "Choose a valid costs-as-of date.",
    });
    return null;
  }
}

export async function getRecipePricingRevision(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    return res.json({ revision: await currentPricingRevision(brandKey) });
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to check recipe prices.",
    });
  }
}

export async function listRecipeCatalog(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    const priceYear = requestedPriceYear(req, res);
    if (priceYear === null) return;
    const locationId = requestedLocation(req, res);
    if (locationId === null) return;
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    const canEdit = await canEditCatalogRecipes(brandKey, auth.user.id);
    const asOf = requestedAsOf(req, res, canEdit);
    if (asOf === null) return;
    const dates: [string] | [] = asOf ? [asOf] : [];
    const catalog =
      req.query?.view === "index"
        ? await listCatalogRecipeIndex(brandKey, priceYear, canEdit, asOf, true)
        : await listCatalogRecipes(
            brandKey,
            locationId,
            priceYear,
            canEdit,
            ...dates,
          );
    return res.json({ ...catalog, canEdit });
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load the recipe catalog.",
    });
  }
}

export async function getRecipeCatalogRecipe(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    const priceYear = requestedPriceYear(req, res);
    if (priceYear === null) return;
    const id = param(req.params.recipeId);
    if (!UUID.test(id))
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Invalid recipe ID." });
    const locationId = requestedLocation(req, res);
    if (locationId === null) return;
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    const canEdit = await canEditCatalogRecipes(brandKey, auth.user.id);
    const asOf = requestedAsOf(req, res, canEdit);
    if (asOf === null) return;
    const result = await getCatalogRecipe(
      brandKey,
      id,
      locationId,
      priceYear,
      asOf,
      canEdit,
    );
    return result
      ? res.json({
          ...result,
          canEdit,
          canViewSales: canEdit || auth.role === "admin",
        })
      : res
          .status(404)
          .json({ error: "not_found", detail: "Recipe not found." });
  } catch {
    return res
      .status(500)
      .json({ error: "internal_error", detail: "Unable to load this recipe." });
  }
}

export async function getRecipeCatalogWorkbook(req: Request, res: Response) {
  try {
    const brand = await requireCatalogAccess(req, res);
    if (!brand) return;
    if (brand !== "mooyah")
      return res.status(404).json({
        error: "not_found",
        detail: "Recipe workbooks are available for MOOYAH.",
      });
    const id = param(req.params.recipeId);
    if (!UUID.test(id))
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Invalid recipe ID." });
    const workbook = await getRecipeWorkbook(brand, id);
    return workbook
      ? res.json(workbook)
      : res
          .status(404)
          .json({ error: "not_found", detail: "Recipe workbook not found." });
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load the recipe workbook.",
    });
  }
}

export async function getRecipeCatalogIngredient(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    const priceYear = requestedPriceYear(req, res);
    if (priceYear === null) return;
    const id = param(req.params.ingredientId);
    if (!UUID.test(id))
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Invalid ingredient ID." });
    const result = await sharePriceRead(
      res,
      brandKey,
      ["Ingredient", id, priceYear],
      (...signal) => getCatalogIngredient(brandKey, id, priceYear, ...signal),
    );
    return result
      ? res.json(result)
      : res
          .status(404)
          .json({ error: "not_found", detail: "Ingredient not found." });
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load this ingredient.",
    });
  }
}

export async function getRecipeCatalogProduct(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    const priceYear = requestedPriceYear(req, res);
    if (priceYear === null) return;
    const id = param(req.params.productId);
    if (!UUID.test(id))
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Invalid product ID." });
    const result = await sharePriceRead(
      res,
      brandKey,
      ["Product", id, priceYear],
      (...signal) => getCatalogProduct(brandKey, id, priceYear, ...signal),
    );
    return result
      ? res.json(result)
      : res
          .status(404)
          .json({ error: "not_found", detail: "Product not found." });
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load this product.",
    });
  }
}

export async function getRecipeCatalogCostHistory(req: Request, res: Response) {
  try {
    const brandKey = await requireCatalogAccess(req, res);
    if (!brandKey) return;
    const priceYear = requestedPriceYear(req, res);
    if (priceYear === null) return;
    const id = param(req.params.recipeId);
    if (!UUID.test(id))
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Invalid recipe ID." });
    const auth = await requireRequestAuthContext(req, res);
    if (!auth) return;
    const canSeeFuture =
      req.query?.asOf !== undefined &&
      (await canEditCatalogRecipes(brandKey, auth.user.id));
    const asOf = requestedAsOf(req, res, canSeeFuture);
    if (asOf === null) return;
    const chart = req.query?.view === "chart" && brandKey === "mooyah";
    const history = await sharePriceRead(
      res,
      brandKey,
      ["history", id, priceYear, asOf, chart],
      async () =>
        chart
          ? readRecipeHistoryChart(brandKey, id, priceYear, asOf)
          : asOf
            ? getCatalogRecipeCostHistory(brandKey, id, priceYear, asOf)
            : getCatalogRecipeCostHistory(brandKey, id, priceYear),
    );
    return history
      ? res.json({ history })
      : res
          .status(404)
          .json({ error: "not_found", detail: "Recipe not found." });
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load recipe cost history.",
    });
  }
}

async function requireProductReviewAccess(req: Request, res: Response) {
  if (param(req.params.brandKey) !== "mooyah") {
    res.status(400).json({
      error: "bad_request",
      detail: "Product match reviews are available for the MOOYAH catalog.",
    });
    return null;
  }
  const brandKey = await requireCatalogAccess(req, res);
  if (!brandKey) return null;
  const auth =
    (req as Request & { authz?: RequestAuthContext }).authz ||
    (await requireRequestAuthContext(req, res));
  if (!auth) return null;
  return { brandKey, userId: auth.user.id };
}

export async function listRecipeCatalogProductMatches(
  req: Request,
  res: Response,
) {
  try {
    const access = await requireProductReviewAccess(req, res);
    if (!access) return;
    return res.json(await listCatalogProductMatches(access.brandKey, true));
  } catch {
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to load product matches.",
    });
  }
}

export async function reviewRecipeCatalogProductMatch(
  req: Request,
  res: Response,
) {
  try {
    const access = await requireProductReviewAccess(req, res);
    if (!access) return;
    const ingredientId = param(req.params.ingredientId);
    const productId = param(req.params.productId);
    if (!UUID.test(ingredientId) || !UUID.test(productId)) {
      return res.status(400).json({
        error: "bad_request",
        detail: "Invalid ingredient or product ID.",
      });
    }
    const body: unknown = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: "A review is required." });
    }
    const input = body as Record<string, unknown>;
    const allowed = new Set(["decision", "notes", "expectedVersion"]);
    if (Object.keys(input).some((key) => !allowed.has(key))) {
      return res
        .status(400)
        .json({ error: "bad_request", detail: "Unrecognized review fields." });
    }
    if (
      typeof input.decision !== "string" ||
      !["good", "bad", "unsure"].includes(input.decision)
    ) {
      return res.status(400).json({
        error: "bad_request",
        detail: "Choose Good match, Wrong match, or Unsure.",
      });
    }
    const notes = input.notes === undefined ? "" : input.notes;
    if (
      typeof notes !== "string" ||
      notes.length > 4000 ||
      notes.includes("\0")
    ) {
      return res.status(400).json({
        error: "bad_request",
        detail: "Notes must be text with no more than 4,000 characters.",
      });
    }
    if (
      !Number.isSafeInteger(input.expectedVersion) ||
      Number(input.expectedVersion) < 0
    ) {
      return res.status(400).json({
        error: "bad_request",
        detail: "Reload this match before saving a review.",
      });
    }
    const result = await saveCatalogProductMatchReview({
      brandKey: access.brandKey,
      ingredientId,
      productId,
      userId: access.userId,
      decision: input.decision as ProductMatchDecision,
      notes,
      expectedVersion: input.expectedVersion as number,
    });
    return res.json(result);
  } catch (error) {
    if (error instanceof ProductMatchReviewNotFoundError)
      return res
        .status(404)
        .json({ error: "not_found", detail: error.message });
    if (error instanceof ProductMatchReviewConflictError)
      return res.status(409).json({ error: "conflict", detail: error.message });
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to save this product match.",
    });
  }
}
