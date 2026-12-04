import { accessFetch } from "@/src/lib/access/client";
import { ApiError, withBase } from "@/src/lib/api/client";
import type { EditorState, RecipeDefinition } from "./recipeEditorApi";

export type FlagKind = "portion" | "prep_yield" | "product_measurement";
export type FlagUnit = "oz" | "lb" | "fl oz" | "ea";
type RecipeKind = "menu" | "prep" | "recipe";
export type FlagSource = {
  id: string;
  sourceId: string | null;
  name: string;
  kind: RecipeKind | "ingredient";
  workbookName: string | null;
  workbookSourceId: string | null;
  workbookId: string | null;
};
export type FlagWorkbookLine = {
  cells:
    | { column: string; value: string | null; displayValue?: string }[]
    | null;
  quantity: string | null;
  unit: string | null;
  row: string | null;
  file: string | null;
  sheet: string | null;
};
export type WorkbookRecipeRow = FlagWorkbookLine & {
  id: string | null;
  kind: FlagSource["kind"];
};
export type WorkbookRecipe = {
  rows: WorkbookRecipeRow[];
  preps: { id: string; name: string; rows: WorkbookRecipeRow[] }[];
};

export async function getWorkbookRecipe(
  recipeId: string,
  signal: AbortSignal,
): Promise<WorkbookRecipe> {
  const response = await accessFetch(
    withBase(
      "/api/recipe-catalog/mooyah/recipes/" +
        encodeURIComponent(recipeId) +
        "/workbook",
    ),
    { credentials: "include", signal, cache: "no-store" },
  );
  if (!response.ok) {
    throw new ApiError(
      response.status === 403
        ? "You don’t have access to this workbook recipe."
        : "Couldn’t load the workbook recipe.",
      response.status,
    );
  }
  return response.json();
}
export type RecipeFlag = {
  id: string;
  kind: FlagKind;
  status: "missing" | "estimate";
  recipeId: string;
  recipeName: string;
  componentId: string | null;
  position: number | null;
  targetName: string;
  workbookAmount: string | null;
  currentAmount: string | null;
  estimate: string | null;
  question: string;
  relatedRecipes: { id: string; name: string }[];
  ingredientId: string | null;
  subRecipeId: string | null;
  allowedUnits: FlagUnit[];
  purchasePortion?: {
    ingredientId: string;
    ingredientName: string;
    workbookAmount: string | null;
    unit: "fl oz" | "oz" | "ea" | "lb";
  };
  portionGroup?: {
    mode?: "workbook_unit";
    sourceUnit: "ea" | "oz" | "fl oz" | "Batch";
    suggestedMeasurement?: {
      recipeName: string;
      sourceQuantity: number;
      purchaseQuantity: number;
      quantityPerUnit: number;
    };
    members: {
      flagId: string;
      recipeId: string;
      recipeName: string;
      workbookAmount: string;
      sourceQuantity: number;
      viaPrep?: { id: string; name: string; workbookAmount: string };
    }[];
  };
  expectedRevision: string;
  productId: string | null;
  productName: string | null;
  productPack?: { label: string; quantityFlOz: number };
  purchaseUnit: "fl_oz" | "each" | null;
  recipeSource: FlagSource & { kind: RecipeKind };
  targetSource: FlagSource;
  workbookLine: FlagWorkbookLine | null;
  prepInputs: (Pick<FlagSource, "name" | "kind" | "sourceId"> &
    FlagWorkbookLine & { id: string | null })[];
  workbookYield: string | null;
  estimateBasis: string | null;
};
export type ServingGroup = {
  perWorkbookUnit?: string;
  id: string;
  expectedRevision: string;
  memberIds: string[];
  needsYieldFor: FlagUnit[];
};

export type FlagAnswer = {
  id: string;
  questionId: string;
  category: "portion" | "yield" | "unit" | "weight";
  name: string;
  answer: string;
  effectiveDate: string;
  recipeId: string | null;
  ingredientId: string | null;
  componentId: string | null;
  memberIds: string[];
};

export type RecipeFlagsResponse = {
  answers?: FlagAnswer[];
  brandKey: "mooyah";
  asOf: string;
  canReview: boolean;
  flags: RecipeFlag[];
  servingGroups: ServingGroup[];
};
export const flagKindLabels: Record<FlagKind, string> = {
  portion: "Recipe portion",
  prep_yield: "Prep yield",
  product_measurement: "Product measurement",
};

export async function getRecipeFlags(
  date: string,
  signal: AbortSignal,
): Promise<RecipeFlagsResponse> {
  const response = await accessFetch(
    withBase(
      "/api/recipe-catalog/mooyah/flags?effectiveDate=" +
        encodeURIComponent(date),
    ),
    {
      credentials: "include",
      signal,
      cache: "no-store",
    },
  );
  if (!response.ok)
    throw new ApiError(
      response.status === 403
        ? "You don't have access to MOOYAH recipe flags."
        : "Couldn’t load the recipe flags. Please try again.",
      response.status,
    );
  return response.json();
}

export function findRecipeFlag(flags: RecipeFlag[], flagId: string) {
  return (
    flags.find((flag) => flag.id === flagId) ??
    flags.find((flag) =>
      flag.portionGroup?.members.some((member) => member.flagId === flagId),
    )
  );
}

export function portionGroupScope(
  group: NonNullable<RecipeFlag["portionGroup"]>,
) {
  const count = new Set(group.members.map((member) => member.recipeId)).size;
  return `${count} ${count === 1 ? "recipe" : "recipes"}`;
}

/** Ask about a real menu item's total. The persisted measurement is per workbook unit. */
export function prepBatchExample(
  flag: RecipeFlag,
  scope: Parameters<typeof ingredientMeasurementPrompt>[1] = {},
) {
  const group = flag.portionGroup;
  if (group?.sourceUnit !== "Batch") return undefined;
  const members = group.members.filter(
    (member) =>
      Number.isFinite(member.sourceQuantity) && member.sourceQuantity > 0,
  );
  const memberId = scope.componentId
    ? `portion:${scope.recipeId}:${scope.componentId}`
    : scope.flagId;
  return (
    members.find((member) => member.flagId === memberId) ??
    members.find((member) => member.recipeId === scope.recipeId) ??
    members.find(
      (m) => m.sourceQuantity === 128 && /\bgallon\b/i.test(m.recipeName),
    ) ??
    members.find(
      (m) => m.sourceQuantity === 1 && m.recipeName !== flag.targetName,
    ) ??
    members[0]
  );
}

export function ingredientMeasurementPrompt(
  flag: RecipeFlag,
  scope: {
    flagId?: string;
    recipeId?: string;
    componentId?: string;
    subRecipeId?: string;
  } = {},
) {
  const group = flag.portionGroup;
  const purchase = flag.purchasePortion;
  if (
    !purchase ||
    !group ||
    group.mode === "workbook_unit" ||
    group.sourceUnit === "Batch"
  )
    return undefined;
  const saved = group.suggestedMeasurement;
  const memberId = scope.componentId
    ? `portion:${scope.recipeId}:${scope.componentId}`
    : scope.flagId;
  const member =
    group.members.find((m) => m.flagId === memberId) ??
    group.members.find(
      (m) =>
        m.recipeId === scope.recipeId &&
        (!scope.subRecipeId || m.viaPrep?.id === scope.subRecipeId),
    ) ??
    group.members[0];
  const sourceQuantity = saved?.sourceQuantity ?? member.sourceQuantity;
  const workbookAmount = saved
    ? `${saved.sourceQuantity} ${group.sourceUnit}`
    : (member.viaPrep?.workbookAmount ?? member.workbookAmount);
  const ingredientAmount = `${workbookAmount} of ${purchase.ingredientName}`;
  let question =
    purchase.unit === "ea"
      ? `How many pieces make up ${ingredientAmount}?`
      : `How many ${purchase.unit} does ${ingredientAmount} ${purchase.unit === "fl oz" ? "measure" : "weigh as purchased"}?`;
  if (saved)
    question = `Use the measurement from ${saved.recipeName} for the other ${purchase.ingredientName} recipes?`;
  return { question, sourceQuantity, saved };
}

export function flagsInScope(
  flags: RecipeFlag[],
  recipeId?: string,
  componentId?: string,
  subRecipeId?: string,
  ingredientId?: string,
) {
  if (!recipeId) return flags;
  const forRecipe = flags.filter(
    (f) =>
      f.recipeId === recipeId ||
      f.portionGroup?.members.some((member) => member.recipeId === recipeId) ||
      f.relatedRecipes.some((r) => r.id === recipeId),
  );
  if (!componentId && !subRecipeId && !ingredientId) return forRecipe;
  return forRecipe.filter((f) => {
    const group = f.portionGroup;
    if (group) {
      return group.members.some((member) => {
        if (member.recipeId !== recipeId) return false;
        if (componentId)
          return member.flagId === `portion:${recipeId}:${componentId}`;
        if (subRecipeId)
          return (
            (group.sourceUnit === "Batch"
              ? f.subRecipeId
              : member.viaPrep?.id) === subRecipeId
          );
        return (
          !!ingredientId &&
          group.sourceUnit !== "Batch" &&
          (f.purchasePortion?.ingredientId ?? f.ingredientId) === ingredientId
        );
      });
    }
    return (
      (!!componentId && f.componentId === componentId) ||
      (!componentId &&
        f.kind === "portion" &&
        f.recipeId === recipeId &&
        ((!!subRecipeId && f.subRecipeId === subRecipeId) ||
          (!!ingredientId &&
            (f.ingredientId === ingredientId ||
              f.purchasePortion?.ingredientId === ingredientId)))) ||
      (f.kind === "prep_yield" && f.recipeId === subRecipeId) ||
      (f.kind === "product_measurement" &&
        !!ingredientId &&
        f.ingredientId === ingredientId)
    );
  });
}

export function measuredDefinition(
  flag: RecipeFlag,
  state: EditorState,
  quantity: number,
  unit: FlagUnit,
): RecipeDefinition {
  if (
    !state.definition ||
    state.revision !== flag.expectedRevision ||
    state.recipeId !== flag.recipeId
  )
    throw new Error(
      "This recipe has changed. Refresh the flags before reviewing it.",
    );
  if (
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !flag.allowedUnits.includes(unit)
  )
    throw new Error("Enter a positive measurement in one of the listed units.");
  const def = state.definition;
  if (flag.kind === "prep_yield" && def.kind === "prep" && unit !== "ea") {
    return {
      ...def,
      batchYieldOz:
        unit === "fl oz" ? null : quantity * (unit === "lb" ? 16 : 1),
      batchYieldFlOz: unit === "fl oz" ? quantity : null,
    };
  }
  const index = (flag.position ?? 0) - 1;
  const line = def.lines[index];
  if (
    flag.kind !== "portion" ||
    !line ||
    (line.sourceComponentId && line.sourceComponentId !== flag.componentId) ||
    line.ingredientId !== flag.ingredientId ||
    line.subRecipeId !== flag.subRecipeId
  )
    throw new Error(
      "This recipe line has changed. Refresh the flags before reviewing it.",
    );
  // The purchased quantity is sent separately. Preserve the workbook's prep
  // link and portion, including units such as "20 OZ SHAKE".
  if (flag.purchasePortion) {
    if (flag.purchasePortion.unit !== unit)
      throw new Error("Use the purchase unit shown on this flag.");
    return def;
  }
  return {
    ...def,
    lines: def.lines.map((l, i) =>
      i === index ? { ...l, quantity, unit } : l,
    ),
  };
}
