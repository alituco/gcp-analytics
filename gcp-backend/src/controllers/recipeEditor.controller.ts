import { previewFlagCosts } from "../repositories/recipeFlagCostPreview.repo";
import type { Request, Response } from "express";
import { requireCatalogAccess } from "./recipeCatalog.controller";
import { isRecipePlatformAdmin } from "../repositories/recipeCatalogAccess.repo";
import {
  saveRecipePortionGroup,
  saveRecipeServingGroup,
} from "../repositories/recipeFlags.repo";
import { previewCatalogRecipeCost } from "../repositories/recipeCatalogCostHistory.repo";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import { saveIngredientMeasurement } from "../services/recipeCatalog/ingredientMeasurements";
import { isPrepBatchReviewUnit } from "../services/recipeCatalog/prepBatchMeasurements";
import {
  getRecipeEditor,
  listRecipeChoices,
  parseRecipeDate,
  parseRecipeDefinition,
  RecipeVersionError,
  saveRecipeVersion,
  validateRecipeInput,
} from "../services/recipeCatalog/recipeVersions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new RecipeVersionError(400, `Invalid ${label}.`);
  }
  return value.toLowerCase();
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  ) {
    throw new RecipeVersionError(400, "Unrecognized recipe editor request.");
  }
  return value as Record<string, unknown>;
}

function editorHandler(
  operation: (req: Request, actorId: number) => Promise<unknown>,
) {
  return async (req: Request, res: Response) => {
    try {
      if (req.params.brandKey !== "mooyah") {
        return res.status(403).json({
          error: "forbidden",
          detail: "Recipe editing is available only for MOOYAH.",
        });
      }
      if (!(await requireCatalogAccess(req, res))) return;
      const auth = await requireRequestAuthContext(req, res);
      if (!auth) return;
      if (
        auth.accessProfile !== "standard" ||
        !(await isRecipePlatformAdmin(auth.user.id))
      ) {
        return res.status(403).json({
          error: "forbidden",
          detail: "Recipe editing requires a platform admin.",
        });
      }
      return res.json(await operation(req, auth.user.id));
    } catch (error) {
      if (error instanceof RecipeVersionError) {
        return res.status(error.status).json({
          error:
            error.status === 409
              ? "conflict"
              : error.status === 404
                ? "not_found"
                : "bad_request",
          detail: error.message,
        });
      }
      return res.status(500).json({
        error: "internal_error",
        detail: "Unable to complete this recipe request.",
      });
    }
  };
}

export const previewFlagMeasurement = editorHandler(async (req) => {
  const b = fields(req.body, [
    "flagId",
    "expectedRevision",
    "effectiveDate",
    "quantity",
    "unit",
    "recipeIds",
    "groupId",
    "memberIds",
    "locationId",
  ]);
  const {
    flagId,
    expectedRevision,
    quantity,
    unit,
    recipeIds,
    groupId,
    memberIds,
    locationId,
  } = b;
  if (
    typeof flagId !== "string" ||
    typeof expectedRevision !== "string" ||
    typeof quantity !== "number" ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    (unit !== "oz" && unit !== "lb" && unit !== "ea" && unit !== "fl oz") ||
    !Array.isArray(recipeIds) ||
    !recipeIds.length ||
    recipeIds.length > 500 ||
    (groupId !== undefined && typeof groupId !== "string") ||
    (locationId !== undefined && typeof locationId !== "string") ||
    (memberIds !== undefined &&
      (!Array.isArray(memberIds) ||
        memberIds.length > 500 ||
        memberIds.some((id) => typeof id !== "string")))
  ) {
    throw new RecipeVersionError(
      400,
      "Enter a valid measurement to preview its costs.",
    );
  }
  return previewFlagCosts({
    flagId,
    expectedRevision,
    quantity,
    unit,
    effectiveDate: parseRecipeDate(b.effectiveDate),
    recipeIds: [...new Set(recipeIds.map((id) => uuid(id, "recipe")))],
    groupId,
    memberIds,
    locationId,
  });
});
export const editorOptions = editorHandler(async (req) =>
  listRecipeChoices(parseRecipeDate(req.query.effectiveDate)),
);
export const savePortionGroup = editorHandler(async (req, actorId) => {
  const {
    flagId,
    effectiveDate,
    expectedRevision,
    quantity,
    unit,
    workbookReview,
  } = fields(req.body, [
    "flagId",
    "effectiveDate",
    "expectedRevision",
    "quantity",
    "unit",
    "workbookReview",
  ]);
  const parts = typeof flagId === "string" ? flagId.split(":") : [];
  const units = ["ea", "oz", "fl oz"];
  const ingredient =
    (parts[0] === "portion_group" || parts[0] === "workbook_unit") &&
    parts.length === 4 &&
    units.includes(parts[2]) &&
    units.includes(parts[3]) &&
    parts[2] !== parts[3] &&
    unit === undefined;
  const ounce =
    parts[0] === "workbook_oz" &&
    parts.length === 2 &&
    isPrepBatchReviewUnit(unit);
  const batch = parts[0] === "prep_batch" && parts.length === 2;
  if (
    typeof flagId !== "string" ||
    (!ingredient && !batch && !ounce) ||
    (workbookReview !== undefined &&
      (parts[0] !== "workbook_unit" || workbookReview !== "measurement")) ||
    !UUID.test(parts[1]) ||
    typeof expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedRevision)
  ) {
    throw new RecipeVersionError(
      400,
      "Reopen the shared measurement before saving.",
    );
  }
  if (
    typeof quantity !== "number" ||
    !Number.isFinite(quantity) ||
    quantity <= 0
  ) {
    throw new RecipeVersionError(
      400,
      "Enter a positive measurement for one unit.",
    );
  }
  const prepUnit = isPrepBatchReviewUnit(unit) ? unit : undefined;
  if (batch && !prepUnit)
    throw new RecipeVersionError(
      400,
      "Measure one workbook Batch in oz or fl oz.",
    );
  return saveRecipePortionGroup(
    flagId,
    parseRecipeDate(effectiveDate),
    expectedRevision,
    quantity,
    actorId,
    prepUnit,
    workbookReview === "measurement" ? workbookReview : undefined,
  );
});
export const saveServingGroup = editorHandler(async (req, actorId) => {
  const body = fields(req.body, [
    "groupId",
    "expectedRevision",
    "memberIds",
    "quantity",
    "unit",
    "effectiveDate",
    "requestId",
  ]);
  const { groupId, expectedRevision, memberIds, quantity, unit } = body;
  if (
    typeof groupId !== "string" ||
    !/^serving:[a-f0-9]{64}$/.test(groupId) ||
    typeof expectedRevision !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedRevision)
  )
    throw new RecipeVersionError(
      400,
      "Reopen the matching recipes before saving.",
    );
  if (
    !Array.isArray(memberIds) ||
    !memberIds.length ||
    memberIds.length > 5000 ||
    !memberIds.every((member): member is string => {
      if (typeof member !== "string") return false;
      const [prefix, recipe, component, ...extra] = member.split(":");
      return (
        prefix === "portion" &&
        UUID.test(recipe) &&
        UUID.test(component) &&
        !extra.length
      );
    }) ||
    new Set(memberIds).size !== memberIds.length
  )
    throw new RecipeVersionError(400, "Select the recipe portions to confirm.");
  if (
    typeof quantity !== "number" ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    (unit !== "fl oz" && unit !== "oz" && unit !== "lb")
  )
    throw new RecipeVersionError(
      400,
      "Enter a positive amount in the selected unit.",
    );
  return saveRecipeServingGroup(
    {
      groupId,
      expectedRevision,
      memberIds,
      quantity,
      unit,
      effectiveDate: parseRecipeDate(body.effectiveDate),
      requestId: uuid(body.requestId, "save request ID"),
    },
    actorId,
  );
});
export const saveMeasurement = editorHandler(async (req, actorId) => {
  const body = fields(req.body, [
    "ingredientId",
    "productId",
    "purchaseUnit",
    "weightOz",
    "effectiveDate",
    "expectedWeightOz",
  ]);
  if (body.purchaseUnit !== "fl_oz" && body.purchaseUnit !== "each") {
    throw new RecipeVersionError(
      400,
      "Choose one US fluid ounce or one item to measure.",
    );
  }
  const validWeight = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  if (!validWeight(body.weightOz))
    throw new RecipeVersionError(
      400,
      "Enter a positive measured weight in ounces.",
    );
  if (body.expectedWeightOz !== null && !validWeight(body.expectedWeightOz)) {
    throw new RecipeVersionError(
      400,
      "Reload the current measurement before saving.",
    );
  }
  return saveIngredientMeasurement(
    "mooyah",
    {
      ingredientId: uuid(body.ingredientId, "ingredient ID"),
      productId: uuid(body.productId, "product ID"),
      purchaseUnit: body.purchaseUnit,
      weightOz: body.weightOz,
      effectiveDate: parseRecipeDate(body.effectiveDate),
    },
    body.expectedWeightOz,
    actorId,
  );
});
export const recipeEditor = editorHandler(async (req) => {
  const result = await getRecipeEditor(
    uuid(req.params.recipeId, "recipe ID"),
    parseRecipeDate(req.query.effectiveDate),
  );
  if (!result) throw new RecipeVersionError(404, "Recipe not found.");
  return result;
});

export const previewRecipe = editorHandler(async (req) => {
  const body = fields(req.body, [
    "recipeId",
    "duplicateFromRecipeId",
    "effectiveDate",
    "definition",
  ]);
  const recipeId =
    body.recipeId == null ? undefined : uuid(body.recipeId, "recipe ID");
  const duplicateFromRecipeId =
    body.duplicateFromRecipeId == null
      ? undefined
      : uuid(body.duplicateFromRecipeId, "source recipe ID");
  if (recipeId && duplicateFromRecipeId)
    throw new RecipeVersionError(400, "Choose one source recipe.");
  const effectiveDate = parseRecipeDate(body.effectiveDate);
  const definition = parseRecipeDefinition(body.definition);
  const inheritedLines = await validateRecipeInput({
    recipeId,
    duplicateFromRecipeId,
    effectiveDate,
    definition,
  });
  return previewCatalogRecipeCost(
    "mooyah",
    definition,
    effectiveDate,
    recipeId ?? duplicateFromRecipeId,
    inheritedLines,
    duplicateFromRecipeId ? "duplicate" : "existing",
  );
});

export const saveRecipe = editorHandler(async (req, actorId) => {
  const recipeId =
    req.params.recipeId === undefined
      ? undefined
      : uuid(req.params.recipeId, "recipe ID");
  const body = fields(req.body, [
    "definition",
    "effectiveDate",
    "expectedRevision",
    "acknowledgedImpactIds",
    "confirmPortionPosition",
    "confirmPurchasePortion",
    "duplicateFromRecipeId",
    "requestId",
  ]);
  const duplicateFromRecipeId =
    body.duplicateFromRecipeId == null
      ? undefined
      : uuid(body.duplicateFromRecipeId, "source recipe ID");
  if (recipeId && duplicateFromRecipeId)
    throw new RecipeVersionError(400, "Duplication creates a new recipe.");
  const revision = body.expectedRevision;
  if (
    recipeId
      ? typeof revision !== "string" ||
        revision.length > 200 ||
        !revision.length
      : revision != null
  ) {
    throw new RecipeVersionError(
      400,
      "Reopen the recipe to get its current revision.",
    );
  }
  const impact = body.acknowledgedImpactIds;
  if (!Array.isArray(impact) || impact.length > 5000)
    throw new RecipeVersionError(400, "Invalid affected recipe list.");
  const position = body.confirmPortionPosition;
  if (
    position !== undefined &&
    (!recipeId ||
      typeof position !== "number" ||
      !Number.isInteger(position) ||
      position < 1 ||
      position > 500)
  )
    throw new RecipeVersionError(
      400,
      "Choose an existing recipe portion to confirm.",
    );
  let purchase;
  if (body.confirmPurchasePortion !== undefined) {
    const portion = fields(body.confirmPurchasePortion, [
      "position",
      "ingredientId",
      "quantity",
      "unit",
    ]);
    const { position: index, unit, quantity } = portion;
    if (
      !recipeId ||
      position !== undefined ||
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > 500 ||
      typeof quantity !== "number" ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      (unit !== "fl oz" && unit !== "oz" && unit !== "ea" && unit !== "lb")
    )
      throw new RecipeVersionError(
        400,
        "Enter a positive measured amount in the ingredient’s purchase unit.",
      );
    purchase = {
      position: index,
      ingredientId: uuid(portion.ingredientId, "ingredient ID"),
      quantity,
      unit,
    } as const;
  }
  return saveRecipeVersion({
    recipeId,
    duplicateFromRecipeId,
    actorId,
    effectiveDate: parseRecipeDate(body.effectiveDate),
    definition: parseRecipeDefinition(body.definition),
    expectedRevision: typeof revision === "string" ? revision : null,
    acknowledgedImpactIds: impact.map((id) => uuid(id, "affected recipe ID")),
    ...(typeof position === "number"
      ? { confirmPortionPosition: position }
      : {}),
    ...(purchase && { confirmPurchasePortion: purchase }),
    requestId: uuid(body.requestId, "save request ID"),
  });
});
