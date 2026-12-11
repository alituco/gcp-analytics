import { createHash } from "node:crypto";
import { workbookPrepYieldUnit } from "../rules/recipes/prepMeasurementUnit";
import {
  hasIncorrectWorkbookPrep,
  prepBatchReviewSource,
} from "../prepBatchMeasurements";
import {
  sharedConversionSource,
  workbookOunceQuantity,
  workbookOunceRule,
  workbookUnitInterpretation,
  type RecipeUnit,
} from "../recipeUnitConversions";
import { costGraphAt, type CostRecipeRow } from "./recipeDefinitionTimeline";
import {
  calculateRecipeCostHistory,
  hasUnconfirmedPortionEstimate,
  needsUnsweetTeaBagCount,
  physicalPack,
  physicalPurchasePack,
  physicalQuantity,
  prepFraction,
  type HistoryComponent,
  type HistoryRecipe,
  type MonthlyPurchase,
  type MeasurementOption,
} from "./recipeCostHistory";
import type { IngredientMeasurement } from "../ingredientMeasurements";
import {
  portionReviewUnits,
  type recipePortionChoices,
} from "../recipePortions";

type Unit = "oz" | "lb" | "ea" | "fl oz";
type PurchaseUnit = "oz" | "fl oz" | "ea";
type DrainedPack = { label: string; quantityFlOz: number };
type PurchasePortion = {
  ingredientId: string;
  ingredientName: string;
  unit: PurchaseUnit;
  workbookAmount: string | null;
};
type EditorChoices = Awaited<ReturnType<typeof recipePortionChoices>>;
type Choices = Pick<EditorChoices, "ingredients" | "preps"> &
  Partial<Pick<EditorChoices, "menuItems">>;
type RecipeLink = { id: string; name: string };
type ViaPrep = RecipeLink & { workbookAmount: string };
type RecipeKind = "menu" | "prep" | "recipe";
type SuggestedMeasurement = {
  recipeName: string;
  sourceQuantity: number;
  purchaseQuantity: number;
  quantityPerUnit: number;
};
type SourceEntity<K extends string> = RecipeLink & {
  sourceId: string | null;
  kind: K;
  workbookSourceId: string | null;
  workbookId: string | null;
  workbookName: string | null;
};
const workbookColumns = [
  "Master ID",
  "Master Item Type",
  "Master Item Name",
  "Child ID",
  "Child Item Name",
  "Quantity",
  "Recipe Unit",
  "Item Type",
] as const;

// In this specific export every Quantity on sheet "in" is an Excel General number.
const numericQuantityWorkbook =
  "e64ca6958f616d71992b3a208843f501dbfaca2f81e55043b26893244c58d44d";

type WorkbookLine = {
  cells:
    | {
        column: (typeof workbookColumns)[number];
        value: string | null;
        displayValue?: string;
      }[]
    | null;
  quantity: string | null;
  unit: string | null;
  row: string | null;
  file: string | null;
  sheet: string | null;
};
type WorkbookInput = WorkbookLine & {
  id: string | null;
  kind: RecipeKind | "ingredient";
  sourceId: string | null;
  name: string;
};
type SourceEvidence = {
  recipeSource: SourceEntity<RecipeKind>;
  targetSource: SourceEntity<RecipeKind | "ingredient">;
  workbookLine: WorkbookLine | null;
  prepInputs: WorkbookInput[];
  // The MOOYAH workbook lists inputs, but has no finished-batch yield column.
  workbookYield: string | null;
  estimateBasis: string | null;
};
export type RecipeFlag = SourceEvidence & {
  id: string;
  kind: "portion" | "prep_yield" | "product_measurement";
  status: "missing" | "estimate";
  recipeId: string;
  recipeName: string;
  servingReview?: {
    ruleId: string;
    perWorkbookUnit?: string;
    prepRevision: string;
    needsYieldFor: Unit[];
  };
  componentId: string | null;
  position: number | null;
  expectedRevision: string;
  targetName: string;
  ingredientId: string | null;
  subRecipeId: string | null;
  productId: string | null;
  productName: string | null;
  productPack?: DrainedPack;
  purchaseUnit: "fl_oz" | "each" | null;
  purchasePortion?: PurchasePortion;
  portionGroup?: {
    mode?: "workbook_unit";
    sourceUnit: RecipeUnit | "Batch";
    suggestedMeasurement?: SuggestedMeasurement;
    members: {
      flagId: string;
      recipeId: string;
      recipeName: string;
      workbookAmount: string;
      sourceQuantity: number;
      batchBasis?: string;
      unitRule?: string;
      viaPrep?: ViaPrep;
    }[];
  };
  workbookAmount: string | null;
  currentAmount: string | null;
  estimate: string | null;
  allowedUnits: Unit[];
  question: string;
  relatedRecipes: RecipeLink[];
};

function amount(quantity: unknown, unit: unknown) {
  return quantity != null &&
    quantity !== "" &&
    typeof unit === "string" &&
    unit.trim()
    ? `${quantity} ${unit}`
    : null;
}

/** The importer preserves literal Excel cell strings; SQL JSON objects do not keep column order. */
export function workbookLine(
  line: Pick<
    HistoryComponent,
    "workbookRecord" | "sourceQuantity" | "sourceUnit"
  >,
  recipe?: Pick<
    CostRecipeRow,
    "workbookFile" | "workbookSheet" | "workbookSha256"
  >,
): WorkbookLine {
  const row = line.workbookRecord;
  const numericQuantity =
    recipe?.workbookSha256 === numericQuantityWorkbook &&
    row?._source_file === recipe.workbookFile &&
    row?._source_sheet === "in";
  const cells = workbookColumns.map((column) => {
    const value = row?.[column] ?? null;
    if (
      column === "Quantity" &&
      numericQuantity &&
      value?.trim() &&
      Number.isFinite(Number(value))
    ) {
      const displayValue = String(Number(value));
      if (displayValue !== value) return { column, value, displayValue };
    }
    return { column, value };
  });
  return {
    cells: cells.some((cell) => cell.value !== null) ? cells : null,
    quantity: row?.Quantity ?? line.sourceQuantity ?? null,
    unit: row?.["Recipe Unit"] ?? line.sourceUnit ?? null,
    row: row?._source_row ?? null,
    sheet: row?._source_sheet ?? recipe?.workbookSheet ?? null,
    file: row?._source_file ?? recipe?.workbookFile ?? null,
  };
}

function estimateText(line: HistoryComponent | undefined) {
  const portion = line?.evidence?.estimatedServingAllocation;
  // Drink evidence can describe the finished beverage; this line measures concentrate.
  if (line?.ingredientId && (portion || line.evidence?.acceptedQuantity))
    return amount(line.quantity, line.unit);
  return (
    amount(portion?.displayQuantity, portion?.displayUnit) ??
    (line?.evidence?.acceptedQuantity ? amount(line.quantity, line.unit) : null)
  );
}

/** A matched workbook rule can specify the measurement even while its amount is pending. */
function prepRulePortionUnit(line: HistoryComponent, child: HistoryRecipe) {
  const serving = line.evidence?.estimatedServingAllocation;
  if (
    serving?.ruleId &&
    serving.sourceRecipeUnit === line.unit &&
    Number(serving.sourceRecipeQuantity) === Number(line.quantity)
  ) {
    const display = physicalQuantity(
      serving.displayQuantity,
      serving.displayUnit,
    );
    if (display && display.quantity > 0) {
      if (display.unit === "fl oz") return "fl oz";
      if (display.unit === "lb") return "oz";
    }
  }
  const rule = line.evidence?.acceptedAllocation;
  if (
    rule?.acceptedBy &&
    rule.prepId === child.sourceId &&
    rule.sourceRecipeUnit === line.unit
  ) {
    if (Number(rule.flOzPerRecipeUnit) > 0) return "fl oz";
    if (Number(rule.weightOzPerRecipeUnit) > 0) return "oz";
  }
  return null;
}

// Require the original workbook amount even for older confirmed portions.
// An individually edited quantity is unsuitable as evidence for other recipes.
function sameWorkbookAmount(
  line: HistoryComponent,
  original?: HistoryComponent,
) {
  if (
    !original ||
    !line.sourceUnit ||
    original.id !== line.id ||
    original.childId !== line.childId ||
    original.ingredientId !== line.ingredientId
  )
    return false;
  const raw = workbookLine(original);
  return (
    raw.unit === line.sourceUnit &&
    raw.quantity != null &&
    Number(raw.quantity) > 0 &&
    Number(raw.quantity) === Number(line.sourceQuantity)
  );
}

function addUser(flag: RecipeFlag, recipe: HistoryRecipe) {
  if (!flag.relatedRecipes.some((r) => r.id === recipe.id)) {
    flag.relatedRecipes.push({ id: recipe.id, name: recipe.name });
  }
}

/** The snapshot contains the latest eligible invoices per product/store.
 * Use the actual packs: a provisional costing pack can change dimensions. */
function purchaseEvidence(
  purchases: Map<string, MonthlyPurchase[]>,
  measurements: IngredientMeasurement[],
  date: string,
) {
  const confirmed = new Set(
    measurements
      .filter((m) => m.effectiveDate <= date && m.weightOz > 0)
      .map((m) => `${m.ingredientId}:${m.productId}:${m.purchaseUnit}`),
  );
  const evidence = new Map<
    string,
    {
      unit: PurchaseUnit;
      dimension: string;
      converted: Set<string>;
    }
  >();
  type DrainedProduct = { name: string; pack: DrainedPack; measured: boolean };
  const drainedByIngredient = new Map<string, Map<string, DrainedProduct>>();
  const unit = { each: "ea", lb: "oz", "fl oz": "fl oz" } as const;
  for (const [ingredientId, rows] of purchases) {
    // Scoped patty estimates are available only inside their two named recipes.
    const ordinary = rows.filter((row) => !row.scoped_patty_sku);
    const dimensions = new Set<keyof typeof unit | undefined>();
    // A product-specific density/yield cannot cover other suppliers. A case
    // explicitly mapped to its stated number of pieces needs no measurement.
    const drainedPacks = new Map<string, DrainedProduct>();
    const capabilities = ordinary.map((row) => {
      const dimension = physicalPurchasePack(row)?.unit;
      dimensions.add(dimension);
      const units = new Set<string>();
      if (!dimension) return units;
      units.add(dimension);
      const costing = row.costing_pack && physicalPack(row.costing_pack);
      if (costing) {
        // For a known usable-yield estimate, request the drained weight for
        // this SKU once. A recipe-side density would also replace other SKUs’
        // verified yields with the same conversion.
        if (
          row.drained_pack_gallons &&
          row.product_id &&
          costing.unit === "lb" &&
          dimension === "fl oz"
        ) {
          const gallons = row.drained_pack_gallons;
          units.add("lb");
          drainedPacks.set(row.product_id, {
            name: row.product_name ?? row.product_id,
            pack: {
              label: `${gallons}-gallon container`,
              quantityFlOz: gallons * 128,
            },
            measured: confirmed.has(`${ingredientId}:${row.product_id}:fl_oz`),
          });
        }
        const caseCount = Number(
          /^\s*(\d+(?:\.\d+)?)\s*[x×]/i.exec(row.pack)?.[1],
        );
        const packCount =
          costing.unit === "each" && costing.quantity === caseCount;
        if (
          packCount ||
          row.conversion_confirmation ||
          /^Ops confirmed\b/i.test(row.conversion_reason ?? "")
        ) {
          units.add(costing.unit);
        }
      }
      const measureUnit = dimension === "each" ? "each" : "fl_oz";
      if (
        dimension !== "lb" &&
        row.product_id &&
        confirmed.has(`${ingredientId}:${row.product_id}:${measureUnit}`)
      )
        units.add("lb");
      return units;
    });
    // A supplier's drained yield can be measured even when another supplier
    // uses a different unit or has an unreadable pack.
    if (drainedPacks.size) drainedByIngredient.set(ingredientId, drainedPacks);
    const [dimension] = dimensions;
    if (dimensions.size !== 1 || !dimension) continue;
    const converted = new Set(
      [...capabilities[0]].filter((target) =>
        capabilities.every((units) => units.has(target)),
      ),
    );
    evidence.set(ingredientId, {
      unit: unit[dimension],
      dimension,
      converted,
    });
  }
  return { buying: evidence, drainedByIngredient };
}

// A recorded yield determines compatible units. With no yield, homogeneous
// inputs suggest the measuring unit without asserting a finished amount.
function batchPortionUnits(brand: string, prep: HistoryRecipe): Unit[] {
  if (prep.batchYieldOz) return ["oz"];
  const unit = workbookPrepYieldUnit(brand, prep.sourceId);
  if (unit) return [unit];
  if (prep.batchYieldFlOz || prep.workbookVolumeYield) return ["fl oz"];
  const inputUnits = new Set(
    prep.components.map((input) => physicalQuantity(1, input.unit)?.unit),
  );
  if (inputUnits.size === 1 && inputUnits.has("fl oz")) return ["fl oz"];
  if (inputUnits.size === 1 && inputUnits.has("lb")) return ["oz"];
  return ["oz", "fl oz"];
}

function ingredientUsedElsewhere(
  recipe: HistoryRecipe,
  line: HistoryComponent,
  ingredientId: string,
  recipes: Map<string, HistoryRecipe>,
) {
  const remaining = recipe.components.filter((other) => other.id !== line.id);
  const visited = new Set([recipe.id]);
  while (remaining.length) {
    const input = remaining.pop()!;
    if (input.ingredientId === ingredientId) return true;
    if (input.childId && !visited.has(input.childId)) {
      visited.add(input.childId);
      remaining.push(...(recipes.get(input.childId)?.components ?? []));
    }
  }
  return false;
}

function recipeAmount(recipe: HistoryRecipe) {
  return recipe.kind === "prep"
    ? `one batch of ${recipe.name}`
    : `one ${recipe.name}`;
}

function purchaseQuestion(
  portion: PurchasePortion,
  recipe: HistoryRecipe,
  linePosition?: number,
) {
  const unit = portion.unit === "ea" ? "pieces" : portion.unit;
  const target = recipeAmount(recipe);
  return linePosition
    ? `For line ${linePosition}, how many ${unit} of ${portion.ingredientName} go into ${target}?`
    : `How many ${unit} of ${portion.ingredientName} go into ${target}?`;
}

export function collectRecipeFlags(
  brand: string,
  date: string,
  saved: CostRecipeRow[],
  graph: HistoryRecipe[],
  choices: Choices,
  purchases: MonthlyPurchase[],
  measurements: IngredientMeasurement[],
  source: { start: string; end: string } | null,
) {
  const flags = new Map<string, RecipeFlag>();
  const measuredExamples = new Map<
    string,
    { id: string; measurement: SuggestedMeasurement }[]
  >();
  type GroupMember = {
    flag: RecipeFlag;
    quantity: number;
    batchBasis?: string;
    unitRule?: string;
    viaPrep?: ViaPrep;
  };
  // A parent opens its ingredient's review only if that exact prep input is
  // eligible. The saved conversion belongs to the direct ingredient row.
  const parentsByInput = new Map<string, GroupMember[]>();
  const groups = new Map<
    string,
    {
      sourceUnit: RecipeUnit | "Batch";
      members: GroupMember[];
      hasUnresolved?: boolean;
    }
  >();

  const recipes = new Map(graph.map((r) => [r.id, r]));
  const originals = new Map(saved.map((r) => [r.id, r]));
  // A serving shared by multiple menu items can only be reviewed in bulk when
  // those items have no dependents of their own, including scheduled versions.
  const nestedRecipes = new Set<string>();
  for (const recipe of saved) {
    for (const definition of [recipe, ...(recipe.versions ?? [])]) {
      for (const line of definition.components) {
        if (line.childId) nestedRecipes.add(line.childId);
      }
    }
  }
  const fixedUnits = new Map(
    [
      ...choices.ingredients,
      ...choices.preps,
      ...(choices.menuItems ?? []),
    ].map((item) => [item.id, item.portionUnit]),
  );
  const importedGraph = new Map(
    costGraphAt(brand, saved, "").map((r) => [r.id, r]),
  );
  const purchasesByIngredient = new Map<string, MonthlyPurchase[]>();
  for (const row of purchases) {
    const observed = row.date ?? `${row.month}-01`;
    if (
      !source ||
      observed > date ||
      observed < source.start ||
      observed > source.end
    )
      continue;
    const existing = purchasesByIngredient.get(row.ingredient_id);
    if (existing) existing.push(row);
    else purchasesByIngredient.set(row.ingredient_id, [row]);
  }
  const { buying, drainedByIngredient } = purchaseEvidence(
    purchasesByIngredient,
    measurements,
    date,
  );
  const workbookFor = (id: string) => {
    const row = originals.get(id);
    const workbook = row?.originRecipeId
      ? originals.get(row.originRecipeId)
      : row;
    if (
      workbook?.editorCreated ||
      (workbook?.sourceSystem && workbook.sourceSystem !== "mooyah_workbook")
    )
      return undefined;
    return workbook;
  };
  const sourceIdentity = (recipe: HistoryRecipe): SourceEntity<RecipeKind> => {
    const workbook = workbookFor(recipe.id);
    return {
      id: recipe.id,
      name: recipe.name,
      sourceId: workbook?.id === recipe.id ? workbook.sourceId : null,
      workbookId: workbook?.id ?? null,
      workbookSourceId: workbook?.sourceId ?? null,
      workbookName: workbook?.name ?? null,
      kind:
        recipe.kind === "prep" || recipe.kind === "menu"
          ? recipe.kind
          : "recipe",
    };
  };
  const prepInputs = new Map<string, WorkbookInput[]>();
  function inputsFor(prep: HistoryRecipe | undefined) {
    if (!prep || prep.kind !== "prep") return [];
    const cached = prepInputs.get(prep.id);
    if (cached) return cached;
    const workbook = workbookFor(prep.id);
    const inputs = (workbook?.components ?? []).map((line): WorkbookInput => {
      const child = line.childId ? originals.get(line.childId) : undefined;
      return {
        id: line.ingredientId ?? line.childId,
        name: line.workbookRecord?.["Child Item Name"] || line.name,
        ...workbookLine(line, workbook),
        kind: line.ingredientId
          ? "ingredient"
          : child?.kind === "prep" || child?.kind === "menu"
            ? child.kind
            : "recipe",
        sourceId: line.ingredientId
          ? (line.ingredientSourceId ?? null)
          : (child?.sourceId ?? null),
      };
    });
    prepInputs.set(prep.id, inputs);
    return inputs;
  }
  const revision = (id: string) => {
    const original = originals.get(id);
    if (!original?.latestRevision)
      throw new Error("Missing recipe revision for flag review");
    return original.latestRevision;
  };

  // A purchase portion is an individual recipe decision. Offer it for review
  // only when the ingredient and the original amount behind it are unambiguous.
  function recordSavedMeasurement(
    recipe: HistoryRecipe,
    line: HistoryComponent,
    sourceLine: HistoryComponent | undefined,
    ingredient: HistoryComponent | undefined,
    child: HistoryRecipe | undefined,
  ) {
    const portion = line.purchasePortion;
    if (
      !portion ||
      !ingredient ||
      !sourceLine ||
      ingredient.ingredientId !== portion.ingredientId ||
      buying.get(portion.ingredientId)?.unit !== portion.unit ||
      !(portion.quantity > 0) ||
      line.sharedConversion ||
      line.sharedSourceIneligible ||
      line.prepBatchMeasurement ||
      child?.definitionEdited ||
      !sameWorkbookAmount(line, sourceLine) ||
      ingredientUsedElsewhere(recipe, line, portion.ingredientId, recipes)
    )
      return;
    const rawInput = child
      ? workbookFor(child.id)?.components.find(
          (input) => input.id === ingredient.id,
        )
      : sourceLine;
    if (!sameWorkbookAmount(ingredient, rawInput)) return;
    // A menu's saved measurement can outlive an intermediate prep edit.
    if (
      child &&
      originals
        .get(child.id)
        ?.versions?.some(
          (version) =>
            !version.baseline &&
            version.effectiveDate <= date &&
            (version.components.length !== 1 ||
              !sameWorkbookAmount(version.components[0], rawInput) ||
              version.batchYieldOz != null ||
              version.batchYieldFlOz != null),
        )
    )
      return;
    const source = sharedConversionSource(
      child ? ingredient : { ...ingredient, purchasePortion: null },
    );
    if (!source || source.unit === portion.unit) return;
    const quantityPerUnit = portion.quantity / source.quantity;
    if (!(quantityPerUnit > 0) || !Number.isFinite(quantityPerUnit)) return;
    const key = `portion_group:${portion.ingredientId}:${source.unit}:${portion.unit}`;
    const examples = measuredExamples.get(key) ?? [];
    examples.push({
      id: `${recipe.id}:${line.id}`,
      measurement: {
        recipeName: recipe.name,
        sourceQuantity: source.quantity,
        purchaseQuantity: portion.quantity,
        quantityPerUnit,
      },
    });
    measuredExamples.set(key, examples);
  }

  function yieldFlag(child: HistoryRecipe, parent: HistoryRecipe, unit: Unit) {
    const yieldUnit = workbookPrepYieldUnit(brand, child.sourceId) ?? unit;
    const id = `prep_yield:${child.id}`;
    const existing = flags.get(id);
    if (existing) return addUser(existing, parent);
    const flag: RecipeFlag = {
      id,
      kind: "prep_yield",
      recipeSource: sourceIdentity(child),
      targetSource: sourceIdentity(child),
      workbookLine: null,
      prepInputs: inputsFor(child),
      workbookYield: null,
      estimateBasis: null,
      status: "missing",
      recipeId: child.id,
      recipeName: child.name,
      componentId: null,
      position: null,
      expectedRevision: revision(child.id),
      targetName: child.name,
      ingredientId: null,
      subRecipeId: child.id,
      productId: null,
      productName: null,
      purchaseUnit: null,
      workbookAmount: null,
      currentAmount: null,
      estimate: null,
      allowedUnits:
        yieldUnit === "fl oz" ? ["fl oz", "oz", "lb"] : ["oz", "lb", "fl oz"],
      question: `How much finished ${child.name} does one batch produce?`,
      relatedRecipes: [],
    };
    addUser(flag, parent);
    flags.set(id, flag);
  }

  for (const recipe of graph) {
    const original = originals.get(recipe.id)!;
    const workbook = workbookFor(original.id);
    const workbookLines = new Map(workbook?.components.map((l) => [l.id, l]));
    const sourceRecipe = importedGraph.get(workbook?.id ?? "");
    // When suppliers use different units, retain the product-specific weight
    // review for ingredients whose prices actually require a conversion.
    const mixedIngredients = new Set(
      recipe.components.flatMap((line) =>
        line.ingredientId &&
        !buying.has(line.ingredientId) &&
        (physicalQuantity(line.quantity, line.unit)?.unit === "lb" ||
          (line.workbookUnitConfirmed && line.unit === "fl oz"))
          ? [line.ingredientId]
          : [],
      ),
    );
    const directPurchases = [...mixedIngredients].flatMap(
      (id) => purchasesByIngredient.get(id) ?? [],
    );
    const byStore = new Map<string, MonthlyPurchase[]>();
    for (const row of directPurchases) {
      const rows = byStore.get(row.store_id) ?? [];
      rows.push(row);
      byStore.set(row.store_id, rows);
    }
    const unresolved = new Map<string, MeasurementOption[]>();
    if (source)
      for (const [storeId, rows] of byStore) {
        const costs = calculateRecipeCostHistory(recipe.id, graph, rows, true, {
          throughDate: date,
          sourceStart: source.start,
          sourceEnd: source.end,
          storeId,
          summaryOnly: true,
          measurements,
          includeMeasurementOptions: true,
        }).histories[0].summary.componentCosts;
        for (const cost of costs) {
          if (
            cost.missingReason !== "Portion conversion needed" ||
            !cost.measurementOptions?.length
          )
            continue;
          const options = unresolved.get(cost.componentId) ?? [];
          options.push(...cost.measurementOptions);
          unresolved.set(cost.componentId, options);
        }
      }
    for (const [index, line] of recipe.components.entries()) {
      // Calculated fountain content is a generated graph edge, not an editable workbook row.
      if (line.evidence?.runtimeDrinkContentLink) continue;
      const child = line.childId ? recipes.get(line.childId) : undefined;
      if (!line.ingredientId && child?.kind !== "prep") continue;
      const raw = workbookLines.get(line.id);
      const sourceLine =
        raw &&
        raw.ingredientId === line.ingredientId &&
        raw.childId === line.childId
          ? raw
          : undefined;
      const recorded = sourceLine ? workbookLine(sourceLine, workbook) : null;
      if (
        brand === "mooyah" &&
        child &&
        workbook &&
        sourceLine &&
        hasIncorrectWorkbookPrep(workbook, sourceLine, child) &&
        hasIncorrectWorkbookPrep(recipe, line, child)
      )
        continue;
      const rawQuantity = recorded?.quantity;
      const rawUnit = recorded?.unit;
      const currentQuantity = line.sourceQuantity ?? line.quantity;
      const currentUnit = line.sourceUnit ?? line.unit;
      const current = amount(currentQuantity, currentUnit);
      const target = line.ingredientId ?? line.childId!;
      const fixed =
        fixedUnits.get(target) ??
        (child?.batchYieldOz
          ? null
          : (workbookPrepYieldUnit(brand, child?.sourceId) ??
            (child?.batchYieldFlOz ? "fl oz" : null)));
      const measured = physicalQuantity(line.quantity, line.unit);
      const allocation = child ? prepFraction(recipe, line, child) : null;
      const confirmed =
        line.portionConfirmed === true ||
        Boolean(
          line.evidence?.opsConfirmedAllocation &&
          !line.evidence?.estimatedServingAllocation,
        );
      const estimate = estimateText(line);
      const dimensionChanged =
        sourceLine &&
        rawQuantity != null &&
        currentQuantity != null &&
        rawUnit !== currentUnit &&
        physicalQuantity(1, rawUnit)?.unit !==
          physicalQuantity(1, currentUnit)?.unit &&
        Number(rawQuantity) === Number(currentQuantity);
      const sourceInterpretation =
        dimensionChanged && !child?.definitionEdited
          ? sourceRecipe?.components.find((l) => l.id === line.id)
          : undefined;
      const suggestedMeasurement =
        estimate ?? estimateText(sourceInterpretation);
      const targetSource: RecipeFlag["targetSource"] = child
        ? sourceIdentity(child)
        : {
            id: target,
            name: line.name,
            workbookName:
              sourceLine?.workbookRecord?.["Child Item Name"] ??
              sourceLine?.name ??
              null,
            workbookSourceId: sourceLine?.ingredientSourceId ?? null,
            workbookId: sourceLine?.ingredientId ?? null,
            sourceId: line.ingredientSourceId ?? null,
            kind: "ingredient",
          };
      // A serving estimate can label its volume "fl oz prepared". The quantity
      // being entered is a measured fluid ounce of that actual portion.
      const suggestedUnit =
        suggestedMeasurement &&
        /\bfl oz(?: prepared)?$/i.test(suggestedMeasurement)
          ? "fl oz"
          : currentUnit;
      const reviewUnit = line.ingredientId
        ? buying.get(line.ingredientId)?.unit
        : child && !fixed && !child.batchYieldOz
          ? prepRulePortionUnit(line, child)
          : null;
      const allowedUnits: Unit[] = reviewUnit
        ? [reviewUnit]
        : portionReviewUnits(
            fixed,
            suggestedUnit,
            Boolean(child?.batchYieldOz),
          );
      // A calculated flavor share, whole cup, or refill allowance has no physical
      // portion for Ops to measure. Unit, supplier and yield checks still run.
      const calculatedPortion =
        line.calculatedForCosting === true &&
        Boolean(child ? allocation : measured);
      const estimatedPortion = hasUnconfirmedPortionEstimate(
        line,
        child,
        allocation,
      );
      const unsupportedAmount = child
        ? !allocation &&
          (!measured ||
            measured.unit === "each" ||
            child.batchYieldOz != null ||
            child.batchYieldFlOz != null)
        : !measured;
      const recordedDimension = physicalQuantity(1, currentUnit)?.unit;
      // A later change to the prep yield can invalidate an earlier measured
      // portion. The new yield sets the dimension that can actually be costed.
      const incompatibleYield = Boolean(
        child &&
        !allocation &&
        ((child.batchYieldFlOz && recordedDimension !== "fl oz") ||
          (child.batchYieldOz && recordedDimension !== "lb")),
      );
      const missingNativePortion =
        (fixed === "fl oz" &&
          physicalQuantity(1, currentUnit)?.unit !== "fl oz") ||
        (fixed === "ea" && physicalQuantity(1, currentUnit)?.unit !== "each");
      const base: Omit<RecipeFlag, "id" | "status" | "kind" | "question"> = {
        recipeId: recipe.id,
        recipeName: recipe.name,
        recipeSource: sourceIdentity(recipe),
        targetSource,
        workbookLine: recorded,
        prepInputs: inputsFor(child),
        workbookYield: null,
        estimateBasis: null,
        componentId: line.id,
        position: index + 1,
        expectedRevision: revision(recipe.id),
        targetName: line.name,
        ingredientId: line.ingredientId,
        subRecipeId: line.childId,
        workbookAmount: amount(rawQuantity, rawUnit),
        currentAmount: current,
        estimate: null,
        productId: null,
        productName: null,
        purchaseUnit: null,
        allowedUnits,
        relatedRecipes: [],
      };
      if (
        line.ingredientId &&
        measured?.unit === "lb" &&
        measured.quantity > 0 &&
        !line.purchasePortion &&
        !line.sharedConversion
      ) {
        for (const [productId, product] of drainedByIngredient.get(
          line.ingredientId,
        ) ?? []) {
          if (product.measured) continue;
          const id = `product_measurement:${line.ingredientId}:${productId}:fl_oz`;
          const existing = flags.get(id);
          if (existing) {
            addUser(existing, recipe);
            continue;
          }
          const flag: RecipeFlag = {
            ...base,
            id,
            kind: "product_measurement",
            status: "missing",
            productId,
            productName: product.name,
            productPack: product.pack,
            purchaseUnit: "fl_oz",
            estimate: null,
            estimateBasis: null,
            allowedUnits: ["oz"],
            question: `How many oz of drained product are in one ${product.pack.label} of ${product.name}?`,
          };
          addUser(flag, recipe);
          flags.set(id, flag);
        }
      }
      const batchSource =
        brand === "mooyah" && child?.kind === "prep" && sourceLine
          ? prepBatchReviewSource(recipe, line, child)
          : null;
      // A whole prep with one ingredient is the only nested allocation for
      // which the ingredient's workbook amount also describes this serving.
      const fullPrep = allocation?.fraction === 1;
      const ingredient = line.ingredientId
        ? line
        : batchSource === null &&
            !line.prepBatchMeasurement &&
            fullPrep &&
            child?.components.length === 1
          ? child.components[0]
          : undefined;
      const ingredientId = ingredient?.ingredientId;
      const purchase = ingredientId ? buying.get(ingredientId) : undefined;
      if (
        brand === "mooyah" &&
        !confirmed &&
        sameWorkbookAmount(line, sourceLine) &&
        needsUnsweetTeaBagCount(recipe, line) &&
        purchase?.converted.has("each")
      ) {
        const id = `portion:${recipe.id}:${line.id}`;
        flags.set(id, {
          ...base,
          id,
          kind: "portion",
          status: "missing",
          estimate: null,
          allowedUnits: ["ea"],
          question: `How many tea bags go into one brew of ${recipe.name}?`,
        });
        continue;
      }
      const savedPortion = line.purchasePortion ?? ingredient?.purchasePortion;
      const unitMeaning =
        sourceLine &&
        recorded &&
        recorded.unit === line.sourceUnit &&
        Number(recorded.quantity) === Number(line.sourceQuantity)
          ? workbookUnitInterpretation(line)
          : null;
      const purchaseUsesInterpretedUnit =
        unitMeaning &&
        purchase &&
        physicalQuantity(1, unitMeaning.unit)?.unit === purchase.dimension;
      const ingredientAmount = physicalQuantity(
        savedPortion?.quantity ??
          ingredient?.sourceQuantity ??
          ingredient?.quantity,
        savedPortion?.unit ?? ingredient?.sourceUnit ?? ingredient?.unit,
      );
      const conversion = line.purchasePortion
        ? line.sharedConversion
        : ingredient?.sharedConversion;
      const conversionCoversPurchase =
        conversion &&
        physicalQuantity(1, conversion.sourceUnit)?.unit ===
          purchase?.dimension;
      if (
        line.purchasePortion &&
        (!purchase ||
          ingredientAmount?.unit === purchase.dimension ||
          conversionCoversPurchase)
      ) {
        recordSavedMeasurement(recipe, line, sourceLine, ingredient, child);
        continue;
      }
      const hasConfirmedUnit =
        ingredient?.evidence?.opsConfirmedAllocation &&
        !ingredient.evidence.estimatedServingAllocation &&
        physicalQuantity(ingredient.quantity, ingredient.unit)?.unit ===
          purchase?.dimension;
      if (
        ingredient &&
        ingredientId &&
        purchase &&
        ingredientAmount?.quantity !== 0 &&
        ingredientAmount?.unit !== purchase.dimension &&
        !conversionCoversPurchase &&
        !hasConfirmedUnit &&
        !purchaseUsesInterpretedUnit &&
        (line.purchasePortion ||
          !purchase.converted.has(ingredientAmount?.unit ?? ""))
      ) {
        const rawIngredient = child
          ? workbookFor(child.id)?.components.find(
              (input) =>
                input.id === ingredient.id &&
                input.ingredientId === ingredientId,
            )
          : sourceLine;
        const evidence =
          rawIngredient &&
          workbookLine(rawIngredient, child ? workbookFor(child.id) : workbook);
        const purchasePortion: PurchasePortion = {
          ingredientId,
          ingredientName: ingredient.name,
          unit: purchase.unit,
          workbookAmount: amount(evidence?.quantity, evidence?.unit),
        };
        const id = `portion:${recipe.id}:${line.id}`;
        const otherUse = ingredientUsedElsewhere(
          recipe,
          line,
          ingredientId,
          recipes,
        );
        const flag: RecipeFlag = {
          ...base,
          id,
          kind: "portion",
          status: "missing",
          purchasePortion,
          allowedUnits: [purchase.unit],
          targetName: ingredient.name,
          estimate: null,
          estimateBasis: null,
          question: purchaseQuestion(
            purchasePortion,
            recipe,
            otherUse ? index + 1 : undefined,
          ),
        };
        flags.set(id, flag);
        const source =
          brand === "mooyah" && sameWorkbookAmount(ingredient, rawIngredient)
            ? sharedConversionSource(ingredient)
            : null;
        if (
          source &&
          source.unit !== purchase.unit &&
          flag.workbookAmount &&
          purchasePortion.workbookAmount
        ) {
          if (child) {
            if (
              !line.purchasePortion &&
              !line.sharedSourceIneligible &&
              !line.portionConfirmed &&
              !child.definitionEdited &&
              sameWorkbookAmount(line, sourceLine) &&
              !otherUse
            ) {
              const key = `portion:${child.id}:${ingredient.id}`;
              const parents = parentsByInput.get(key) ?? [];
              parents.push({
                flag,
                quantity: source.quantity,
                viaPrep: {
                  id: child.id,
                  name: child.name,
                  workbookAmount: purchasePortion.workbookAmount,
                },
              });
              parentsByInput.set(key, parents);
            }
            continue;
          }
          const key = `portion_group:${ingredientId}:${source.unit}:${purchase.unit}`;
          const group = groups.get(key) ?? {
            sourceUnit: source.unit,
            members: [],
          };
          group.members.push({ flag, quantity: source.quantity });
          groups.set(key, group);
        }
        continue;
      }
      if (unitMeaning && !line.workbookUnitConfirmed) {
        const id = `workbook_unit:${line.ingredientId}:${unitMeaning.sourceUnit}:${unitMeaning.unit}`;
        const group = groups.get(id) ?? {
          sourceUnit: unitMeaning.sourceUnit,
          members: [],
        };
        const flag: RecipeFlag = {
          ...base,
          id: `portion:${recipe.id}:${line.id}`,
          kind: "portion",
          status: "estimate",
          estimate: null,
          estimateBasis: null,
          allowedUnits: [unitMeaning.unit],
          question: `Does “${unitMeaning.sourceUnit}” mean ${unitMeaning.unit} for ${line.name} in these workbook rows?`,
        };
        group.members.push({
          flag,
          quantity: unitMeaning.quantity,
          unitRule: unitMeaning.rule,
        });
        groups.set(id, group);
      }
      const reviewedBagCount =
        line.evidence?.acceptedQuantity?.bagWeightOz != null &&
        measured?.unit === "each" &&
        purchase?.converted.has("each");
      const needsPortion =
        incompatibleYield ||
        (!confirmed &&
          (((missingNativePortion || dimensionChanged) &&
            !calculatedPortion &&
            !(line.ingredientId && purchase)) ||
            (estimatedPortion && !unitMeaning && !reviewedBagCount) ||
            unsupportedAmount));
      if (
        (needsPortion || batchSource !== null) &&
        !line.prepBatchMeasurement
      ) {
        const id = `portion:${recipe.id}:${line.id}`;
        const flag: RecipeFlag = {
          ...base,
          id,
          kind: "portion",
          status: "missing",
          question: `How much ${child?.kind === "prep" ? `of the ${child.name} prep` : line.name} goes into ${recipeAmount(recipe)}?`,
        };
        const servingRule =
          line.evidence?.estimatedServingAllocation ??
          line.evidence?.acceptedAllocation;
        if (
          estimatedPortion &&
          recipe.kind === "menu" &&
          !nestedRecipes.has(recipe.id) &&
          child?.kind === "prep" &&
          sourceLine &&
          rawUnit === currentUnit &&
          rawQuantity != null &&
          currentQuantity != null &&
          Number(rawQuantity) === Number(currentQuantity) &&
          !line.portionConfirmed &&
          !line.purchasePortion &&
          !line.sharedSourceIneligible &&
          typeof servingRule?.ruleId === "string"
        ) {
          // This rule explicitly scales a weight by the workbook count. Other
          // inferred portions can only be shared between identical amounts.
          const perWorkbookUnit =
            typeof servingRule.weightOzPerRecipeUnit === "string" &&
            Number(servingRule.weightOzPerRecipeUnit) > 0 &&
            Number(rawQuantity) > 0 &&
            servingRule.sourceRecipeUnit === rawUnit &&
            Number(servingRule.sourceRecipeQuantity) === Number(rawQuantity) &&
            allowedUnits.includes("oz")
              ? rawUnit
              : null;
          if (perWorkbookUnit) flag.allowedUnits = ["oz"];
          flag.servingReview = {
            ruleId: servingRule.ruleId,
            ...(perWorkbookUnit && { perWorkbookUnit }),
            prepRevision: revision(child.id),
            needsYieldFor: flag.allowedUnits.filter(
              (unit) =>
                !prepFraction(
                  recipe,
                  {
                    id: line.id,
                    name: line.name,
                    childId: child.id,
                    ingredientId: null,
                    quantity: "1",
                    unit,
                    portionConfirmed: true,
                  },
                  child,
                ),
            ),
          };
          // A known measurement dimension lets Ops record the finished batch yield
          // once, even before the first menu portion has been weighed.
          const [firstUnit] = flag.allowedUnits;
          if (
            (firstUnit === "oz" || firstUnit === "fl oz") &&
            flag.allowedUnits.every(
              (unit) =>
                unit === firstUnit || (firstUnit === "oz" && unit === "lb"),
            ) &&
            flag.servingReview.needsYieldFor.includes(firstUnit) &&
            !child.batchYieldOz &&
            !child.batchYieldFlOz
          )
            yieldFlag(child, recipe, firstUnit);
        }
        if (needsPortion) flags.set(id, flag);
        if (batchSource !== null && child && flag.workbookAmount) {
          const key = `prep_batch:${child.id}`;
          const group = groups.get(key) ?? {
            sourceUnit: "Batch",
            members: [],
            hasUnresolved: false,
          };
          group.members.push({
            flag,
            quantity: batchSource.sourceQuantity,
            batchBasis: batchSource.basis,
          });
          group.hasUnresolved ||= needsPortion;
          groups.set(key, group);
        }
      }
      if (child) {
        if (
          child.workbookVolumeYield?.assumption &&
          !child.workbookVolumeYield.opsConfirmation &&
          !child.workbookVolumeYield.summedInputVolumes &&
          measured?.unit === "fl oz"
        ) {
          yieldFlag(child, recipe, "fl oz");
        } else if (
          line.prepBatchMeasurement &&
          !allocation &&
          line.prepBatchMeasurement.unit !== "batch"
        ) {
          yieldFlag(child, recipe, line.prepBatchMeasurement.unit);
        } else if (
          !allocation &&
          !child.batchYieldOz &&
          !child.batchYieldFlOz
        ) {
          const dim = measured?.unit;
          // A portion still expressed in pans, scoops, etc. determines the
          // dimension only after an admin measures it. Avoid guessing its yield.
          if (dim === "lb" && fixed !== "fl oz") yieldFlag(child, recipe, "oz");
          else if (dim === "fl oz" && !child.workbookVolumeYield)
            yieldFlag(child, recipe, "fl oz");
        }
        continue;
      }
      const options = unresolved.get(line.id);
      if (purchase || fixed || !options?.length) continue;
      const ounceQuantity = workbookOunceQuantity(line);
      if (
        !line.workbookUnitConfirmed &&
        ounceQuantity &&
        line.ingredientId &&
        sourceLine &&
        sameWorkbookAmount(line, sourceLine) &&
        options.some((p) => p.purchaseUnit === "fl_oz") &&
        !drainedByIngredient.has(line.ingredientId) &&
        (purchasesByIngredient.get(line.ingredientId) ?? []).some(
          (p) => physicalPurchasePack(p)?.unit === "lb",
        )
      ) {
        const id = `workbook_oz:${line.ingredientId}`;
        const group = groups.get(id) ?? { sourceUnit: "oz", members: [] };
        group.members.push({
          flag: {
            ...base,
            id: `portion:${recipe.id}:${line.id}`,
            kind: "portion",
            status: "missing",
            allowedUnits: ["oz", "fl oz"],
            question: `When the workbook says “oz” for ${line.name}, do you weigh it or measure its volume?`,
          },
          quantity: ounceQuantity,
          unitRule: workbookOunceRule,
        });
        groups.set(id, group);
        continue;
      }
      for (const product of options) {
        if (
          product.ingredientId !== line.ingredientId ||
          product.weightOz !== null ||
          (product.purchaseUnit === "fl_oz" &&
            drainedByIngredient
              .get(product.ingredientId)
              ?.has(product.productId))
        )
          continue;
        const id = `product_measurement:${product.ingredientId}:${product.productId}:${product.purchaseUnit}`;
        const existing = flags.get(id);
        if (existing) {
          addUser(existing, recipe);
          continue;
        }
        const flag: RecipeFlag = {
          ...base,
          id,
          kind: "product_measurement",
          status: "missing",
          productId: product.productId,
          productName: product.productName,
          purchaseUnit: product.purchaseUnit,
          estimate: null,
          estimateBasis: null,
          allowedUnits: ["oz"],
          question: `How many ounces does ${product.purchaseUnit === "each" ? "one item" : "one US fl oz"} of ${product.productName} weigh?`,
        };
        addUser(flag, recipe);
        flags.set(id, flag);
      }
    }
  }
  for (const recipe of graph) {
    for (const line of recipe.components) {
      const yieldIssue =
        line.childId && flags.get(`prep_yield:${line.childId}`);
      if (yieldIssue) addUser(yieldIssue, recipe);
    }
  }
  for (const [id, group] of groups) {
    const batch = group.sourceUnit === "Batch";
    const workbookUnit =
      id.startsWith("workbook_unit:") || id.startsWith("workbook_oz:");
    if (!batch && !workbookUnit) {
      const parents = group.members.flatMap(
        ({ flag }) => parentsByInput.get(flag.id) ?? [],
      );
      group.members.push(...parents);
    }
    if (
      batch ? !group.hasUnresolved : !workbookUnit && group.members.length < 2
    )
      continue;
    // Keep rows in separate reviews when the same prep has competing workbook
    // Batch interpretations. A single per-unit answer would be ambiguous.
    if (
      batch &&
      new Set(group.members.map((member) => member.batchBasis)).size !== 1
    )
      continue;
    group.members.sort((a, b) => a.flag.id.localeCompare(b.flag.id));
    const first = group.members.find((member) => !member.viaPrep)!.flag;
    const prep = batch ? recipes.get(first.subRecipeId!) : undefined;
    const physicalUnits = prep
      ? batchPortionUnits(brand, prep)
      : first.allowedUnits;
    const members = group.members
      .map(({ flag, quantity, batchBasis, unitRule, viaPrep }) => {
        if (!workbookUnit) flags.delete(flag.id);
        return {
          flagId: flag.id,
          recipeId: flag.recipeId,
          recipeName: flag.recipeName,
          workbookAmount: flag.workbookAmount!,
          sourceQuantity: quantity,
          ...(batchBasis && { batchBasis }),
          ...(unitRule && { unitRule }),
          ...(viaPrep && { viaPrep }),
        };
      })
      .sort(
        (a, b) =>
          a.recipeName.localeCompare(b.recipeName) ||
          a.flagId.localeCompare(b.flagId),
      );
    const examples = measuredExamples.get(id) ?? [];
    examples.sort((a, b) => a.id.localeCompare(b.id));
    const firstExample = examples[0];
    const suggested =
      firstExample &&
      examples.every(
        ({ measurement }) =>
          measurement.quantityPerUnit.toPrecision(12) ===
          firstExample.measurement.quantityPerUnit.toPrecision(12),
      )
        ? firstExample
        : undefined;
    const expectedRevision = createHash("sha256")
      .update(
        JSON.stringify([
          brand,
          date,
          id,
          ...(suggested ? [suggested] : []),
          ...(prep ? [revision(prep.id), physicalUnits] : []),
          group.members.map(
            ({ flag, quantity, batchBasis, unitRule, viaPrep }) => [
              flag.id,
              flag.expectedRevision,
              quantity,
              ...(batchBasis ? [batchBasis] : []),
              ...(unitRule ? [unitRule] : []),
              ...(viaPrep
                ? [viaPrep.id, viaPrep.workbookAmount, flag.workbookAmount]
                : []),
            ],
          ),
        ]),
      )
      .digest("hex");
    let question: string;
    if (workbookUnit) {
      question = first.question;
    } else if (prep) {
      question = `How many ${physicalUnits.join(" or ")} of ${prep.name} does 1 workbook Batch represent?`;
    } else {
      const { unit, ingredientName } = first.purchasePortion!;
      const perUnit =
        group.sourceUnit === "ea" ? "one item" : `1 ${group.sourceUnit}`;
      question =
        group.sourceUnit === "ea" && unit === "oz"
          ? `How many oz does one ${ingredientName} weigh as purchased?`
          : `For ${ingredientName}, how many ${unit === "ea" ? "pieces" : unit} are in ${perUnit}?`;
    }
    flags.set(id, {
      ...first,
      id,
      question,
      expectedRevision,
      ...(prep && { targetName: prep.name, allowedUnits: physicalUnits }),
      portionGroup: {
        sourceUnit: group.sourceUnit,
        members,
        ...(suggested && { suggestedMeasurement: suggested.measurement }),
        ...(workbookUnit && { mode: "workbook_unit" as const }),
      },
      relatedRecipes: [
        ...new Map(
          members.map((m) => [
            m.recipeId,
            { id: m.recipeId, name: m.recipeName },
          ]),
        ).values(),
      ],
    });
  }
  return [...flags.values()]
    .map((flag) => ({
      ...flag,
      relatedRecipes: flag.relatedRecipes.sort(
        (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
      ),
    }))
    .sort(
      (a, b) =>
        a.targetName.localeCompare(b.targetName) ||
        a.recipeName.localeCompare(b.recipeName) ||
        a.id.localeCompare(b.id),
    );
}
