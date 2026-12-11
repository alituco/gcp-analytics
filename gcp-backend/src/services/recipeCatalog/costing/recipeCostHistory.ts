import {
  applyScopedPattyCountEstimates,
  isScopedPattyRecipe,
} from "../rules/purchases/scopedPattyCountEstimates";
import { sourceWholePrepFraction } from "../rules/recipes/sourceWholePrepAllocations";
import { workbookPrepYieldUnit } from "../rules/recipes/prepMeasurementUnit";
import type { PrepVolumeYield } from "../rules/recipes/workbookPrepVolumeYield";
import type { RecipeUnitConversion } from "../recipeUnitConversions";
import {
  hasIncorrectWorkbookPrep,
  prepBatchReviewSource,
  type PrepBatchMeasurement,
} from "../prepBatchMeasurements";
import type { IngredientMeasurement } from "../ingredientMeasurements";

const storeIdOrder = new Intl.Collator(undefined, { numeric: true });

export type CatalogPriceYear = 2025 | 2026;
type AllocationEvidence = Record<string, unknown> & {
  id?: string;
  ruleId?: string;
  acceptedBy?: string;
  assumption?: string;
  batchSource?: string;
  confirmation?: string;
  interpretation?: string;
  operationsApproval?: string;
  referenceScope?: string;
  sourceRefs?: string[];
};
type HistoryEvidence = Record<string, unknown> & {
  assumptionLabel?: string;
  portionInferences?: AllocationEvidence[];
  inferredPortion?: AllocationEvidence;
  acceptedAllocation?: AllocationEvidence;
  acceptedQuantity?: AllocationEvidence;
  sourceWholePrepAllocation?: AllocationEvidence;
  opsConfirmedAllocation?: AllocationEvidence;
  estimatedServingAllocation?: AllocationEvidence;
  runtimeDrinkContentLink?: AllocationEvidence;
  servingEstimate?: AllocationEvidence;
  preparedBatchYield?: AllocationEvidence;
};
export type PurchasePortion = {
  ingredientId: string;
  quantity: number;
  unit: "ea" | "oz" | "lb" | "fl oz";
};

type PortionReview = {
  recipeId: string;
  componentId: string;
  flagId?: string;
  yieldUnit?: "oz" | "fl oz";
};

export type HistoryComponent = {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  ingredientId: string | null;
  ingredientSourceId?: string | null;
  workbookRecord?: Record<string, string | null> | null;
  sourceQuantity?: string | null;
  sourceUnit?: string | null;
  portionConfirmed?: boolean;
  portionRecordedHere?: boolean;
  sharedSourceIneligible?: boolean;
  /** Date range of this uninterrupted workbook entry. */
  workbookEntryStartsOn?: string;
  workbookEntryEndsOn?: string;
  workbookUnitConfirmed?: boolean;
  // Computed on the effective graph only when a complete costing rule matches.
  calculatedForCosting?: boolean;
  sharedConversion?: RecipeUnitConversion;
  prepBatchMeasurement?: PrepBatchMeasurement;
  purchasePortion?: PurchasePortion | null;
  childId: string | null;
  evidence?: HistoryEvidence;
};
export type HistoryRecipe = {
  id: string;
  brandKey?: string;
  originRecipeId?: string | null;
  definitionImportId?: string;
  sourceId: string;
  name: string;
  kind: string;
  batchYieldOz?: number | null;
  alternativeIngredientId?: string | null;
  alternativeIngredientName?: string | null;
  batchYieldFlOz?: number | null;
  workbookVolumeYield?: PrepVolumeYield | null;
  workbookWeightYield?: { oz: number; assumption: string } | null;
  definitionEdited?: boolean;
  evidence?: HistoryEvidence;
  components: HistoryComponent[];
};
export type MonthlyPurchase = {
  ingredient_id: string;
  month: string;
  date?: string;
  product_id?: string;
  product_name?: string;
  store_id: string;
  pack: string;
  spend: string;
  cases: string;
  costing_pack?: string | null;
  drained_pack_gallons?: number;
  conversion_reason?: string | null;
  mapping_note?: string | null;
  conversion_confirmation?: string | null;
  scoped_patty_sku?: string;
  scoped_patty_rule?: string;
};

type Physical = { unit: "lb" | "fl oz" | "each"; quantity: number };
const physicalUnits = new Map<string, Physical>();
const conversions: [Physical["unit"], number, string[]][] = [
  ["lb", 1 / 16, ["oz", "ounce", "ounces"]],
  ["lb", 1, ["lb", "lbs", "pound", "pounds"]],
  ["lb", 1000 / 453.59237, ["kg", "kilogram", "kilograms"]],
  ["lb", 1 / 453.59237, ["g", "gr", "grm", "gram", "grams"]],
  [
    "fl oz",
    1,
    ["fl oz", "fl. oz.", "fo", "floz", "fluid ounce", "fluid ounces"],
  ],
  ["fl oz", 128, ["gal", "ga", "gl", "gallon", "gallons"]],
  [
    "fl oz",
    1000 / 29.5735295625,
    ["l", "lt", "ltr", "liter", "liters", "litre", "litres"],
  ],
  [
    "fl oz",
    1 / 29.5735295625,
    ["ml", "milliliter", "milliliters", "millilitre", "millilitres"],
  ],
  ["fl oz", 32, ["qt", "quart", "quarts"]],
  ["fl oz", 16, ["pt", "pint", "pints"]],
  ["each", 1, ["ea", "each", "ct", "count", "piece", "pieces"]],
];
for (const [unit, quantity, labels] of conversions) {
  for (const label of labels) physicalUnits.set(label, { unit, quantity });
}
export function physicalQuantity(
  quantity: unknown,
  unit: unknown,
): Physical | null {
  if (quantity === null || quantity === undefined || quantity === "")
    return null;
  const n = Number(quantity);
  const conversion = physicalUnits.get(
    String(unit ?? "")
      .trim()
      .toLowerCase(),
  );
  return conversion && Number.isFinite(n) && n >= 0
    ? { unit: conversion.unit, quantity: n * conversion.quantity }
    : null;
}
export function physicalPack(pack: string): Physical | null {
  const m =
    /^\s*(\d+(?:\.\d+)?|\.\d+)\s*[x×]\s*(\d+(?:\.\d+)?|\.\d+)\s*([a-z. ]+)\s*$/i.exec(
      pack,
    );
  if (!m) return null;
  const result = physicalQuantity(Number(m[1]) * Number(m[2]), m[3]);
  return result && result.quantity > 0 ? result : null;
}

/** Some supplier OZ labels are verified by manufacturer/GTIN as fluid ounces.
 * Density and yield conversions never establish the physical package unit. */
export function physicalPurchasePack(row: MonthlyPurchase) {
  const raw = physicalPack(row.pack);
  if (
    raw?.unit !== "lb" ||
    !/OZ\s*$/i.test(row.pack) ||
    !row.costing_pack ||
    !row.conversion_reason?.startsWith(
      "Manufacturer/GTIN-verified fluid volume:",
    )
  )
    return raw;
  const verified = physicalPack(row.costing_pack);
  return verified?.unit === "fl oz" &&
    Math.abs(verified.quantity - raw.quantity * 16) < 1e-8
    ? verified
    : raw;
}

/** A conversion to a different physical dimension needs supplier evidence or a
 * measured conversion. Case counts printed on the pack are directly usable. */
function supplierCostPack(
  row: MonthlyPurchase,
  measuredDrainedWeight: boolean,
) {
  const costing = physicalPack(row.costing_pack ?? row.pack);
  const physical = physicalPurchasePack(row);
  if (
    !costing ||
    !physical ||
    physical.unit === costing.unit ||
    measuredDrainedWeight ||
    row.conversion_confirmation ||
    /^Ops confirmed\b/i.test(row.conversion_reason ?? "")
  )
    return costing;
  const count = Number(/^\s*(\d+(?:\.\d+)?)\s*[x×]/i.exec(row.pack)?.[1]);
  return costing.unit === "each" && costing.quantity === count
    ? costing
    : physical;
}

export type MeasurementOption = Pick<
  IngredientMeasurement,
  "ingredientId" | "productId" | "purchaseUnit"
> & {
  productName: string;
  weightOz: number | null;
};

function measurementUnit(
  unit: string,
): IngredientMeasurement["purchaseUnit"] | null {
  if (unit === "fl oz") return "fl_oz";
  if (unit === "each") return "each";
  return null;
}

type PurchaseRate = {
  spend: number;
  quantity: number;
  stores: Set<string>;
  dates: Set<string>;
  assumptions: Set<string>;
  confirmations: Set<string>;
};

function addPurchaseRate(
  rates: Map<string, PurchaseRate>,
  key: string,
  row: MonthlyPurchase & { date: string },
  spend: number,
  quantity: number,
  measurementNote?: string,
) {
  const rate = rates.get(key) ?? {
    spend: 0,
    quantity: 0,
    stores: new Set<string>(),
    dates: new Set<string>(),
    assumptions: new Set<string>(),
    confirmations: new Set<string>(),
  };
  rate.spend += spend;
  rate.quantity += quantity;
  rate.stores.add(row.store_id);
  rate.dates.add(row.date);
  if (row.mapping_note) rate.assumptions.add(row.mapping_note);
  if (row.conversion_confirmation)
    rate.confirmations.add(row.conversion_confirmation);
  if (
    row.costing_pack &&
    row.conversion_reason &&
    /^Assumption\b/i.test(row.conversion_reason)
  )
    rate.assumptions.add(row.conversion_reason);
  if (measurementNote) rate.confirmations.add(measurementNote);
  rates.set(key, rate);
}
function validFraction(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
/** Price a previously reviewed workbook serving against a newly recorded output. */
function reviewedVolumePortion(
  line: HistoryComponent,
  child: HistoryRecipe,
  output: number,
) {
  const portion =
    line.evidence?.estimatedServingAllocation ??
    line.evidence?.opsConfirmedAllocation;
  const display = physicalQuantity(
    portion?.displayQuantity,
    portion?.displayUnit === "fl oz prepared" ? "fl oz" : portion?.displayUnit,
  );
  if (display?.unit === "fl oz")
    return {
      fraction: display.quantity / output,
      assumption: portion?.assumption ?? null,
    };
  const qty = validFraction(line.quantity);
  if (qty === null) return null;
  const accepted = line.evidence?.acceptedAllocation;
  const volumePerUnit = Number(accepted?.flOzPerRecipeUnit);
  if (
    accepted?.prepId === child.sourceId &&
    accepted.sourceRecipeUnit === line.unit &&
    accepted.acceptedBy &&
    Number.isFinite(volumePerUnit) &&
    volumePerUnit > 0
  )
    return {
      fraction: (qty * volumePerUnit) / output,
      assumption: `${line.name}: ${qty * volumePerUnit} fl oz from the reviewed serving estimate (Ops pending)`,
    };
  if (
    line.unit?.trim().toLowerCase() === "batch" &&
    line.evidence?.allocationFraction == null &&
    !accepted
  ) {
    // Brew yield alone cannot tell us what a workbook tea portion such as 128 BATCH means.
    if (
      !line.portionConfirmed &&
      workbookPrepYieldUnit(child.brandKey, child.sourceId) === "fl oz"
    )
      return null;
    return { fraction: qty, assumption: null };
  }
  return null;
}
/** Replay only saved portion rules. No cost ratios, pan sizes or new yields. */
export function prepFraction(
  parent: HistoryRecipe,
  line: HistoryComponent,
  child: HistoryRecipe,
): {
  fraction: number;
  assumption: string | null;
  opsConfirmation?: string;
} | null {
  if (child.kind === "prep" && line.prepBatchMeasurement?.unit === "batch") {
    const fraction = validFraction(line.quantity);
    return fraction === null ? null : { fraction, assumption: null };
  }
  // The reviewed count in heads already determines a share of the three-head prep.
  const headPortion = line.evidence?.opsConfirmedAllocation;
  if (
    headPortion?.workbookHeadPortion &&
    !line.portionConfirmed &&
    !line.sharedConversion
  ) {
    const fraction = validFraction(line.evidence?.allocationFraction);
    if (fraction !== null)
      return {
        fraction,
        assumption: null,
        opsConfirmation: headPortion.confirmation,
      };
  }
  if (child.kind === "prep" && child.batchYieldOz && child.batchYieldOz > 0) {
    const portion =
      line.evidence?.opsConfirmedAllocation ??
      line.evidence?.estimatedServingAllocation;
    const amount = physicalQuantity(line.quantity, line.unit);
    const weight =
      amount?.unit === "lb"
        ? amount
        : physicalQuantity(portion?.displayQuantity, portion?.displayUnit);
    if (weight?.unit === "lb")
      return {
        fraction: (weight.quantity * 16) / child.batchYieldOz,
        assumption:
          amount?.unit === "lb"
            ? null
            : (line.evidence?.estimatedServingAllocation?.assumption ?? null),
      };
    const quantity = validFraction(line.quantity);
    if (quantity !== null && line.unit?.trim().toLowerCase() === "batch")
      return { fraction: quantity, assumption: null };
    if (!line.evidence?.sourceWholePrepAllocation) return null;
  }
  if (child.kind === "prep" && child.batchYieldOz == null) {
    const amount = physicalQuantity(line.quantity, line.unit);
    const explicit = child.batchYieldFlOz;
    if (
      explicit != null &&
      explicit > 0 &&
      !line.evidence?.sourceWholePrepAllocation
    ) {
      if (amount?.unit === "fl oz")
        return { fraction: amount.quantity / explicit, assumption: null };
      return reviewedVolumePortion(line, child, explicit);
    }
    const weight = child.workbookWeightYield;
    if (
      weight &&
      amount?.unit === "lb" &&
      line.evidence?.allocationFraction == null
    ) {
      return {
        fraction: (amount.quantity * 16) / weight.oz,
        assumption: weight.assumption,
      };
    }
    const output = child.workbookVolumeYield;
    if (
      output &&
      amount?.unit === "fl oz" &&
      line.evidence?.allocationFraction == null
    ) {
      return {
        fraction: amount.quantity / output.flOz,
        assumption: output.assumption,
        ...(output.opsConfirmation && {
          opsConfirmation: output.opsConfirmation,
        }),
      };
    }
  }
  // Keep an explicitly measured serving pending until there is a compatible
  // batch yield. An inherited pan/serving estimate cannot price a new measurement.
  if (line.portionConfirmed && child.kind !== "menu") return null;
  // Source allocations depend on the original batch. A changed prep needs
  // a measured yield for a weight portion, or an explicit fraction of a batch.
  if (child.definitionEdited && child.kind === "prep") {
    const quantity = validFraction(line.quantity);
    if (quantity !== null && line.unit?.trim().toLowerCase() === "batch")
      return { fraction: quantity, assumption: null };
    // Some imported batches are measured in portions or volume. A rule
    // revalidated against the effective inputs below can still allocate them.
    if (
      !line.evidence?.opsConfirmedAllocation &&
      !line.evidence?.acceptedAllocation &&
      !line.evidence?.sourceWholePrepAllocation &&
      !line.evidence?.estimatedServingAllocation
    )
      return null;
  }
  if (line.evidence?.sourceWholePrepAllocation) {
    const fraction = sourceWholePrepFraction(parent, line, child);
    return fraction === null ? null : { fraction, assumption: null };
  }
  const explicit = validFraction(line.evidence?.allocationFraction);
  if (explicit !== null) {
    const confirmed = line.evidence?.opsConfirmedAllocation;
    if (
      confirmed?.operationsApproval ===
        "Confirmed for the specific portion or yield only" &&
      confirmed.confirmation
    )
      return {
        fraction: explicit,
        assumption:
          line.evidence?.estimatedServingAllocation?.assumption ?? null,
        opsConfirmation: confirmed.confirmation,
      };
    return {
      fraction: explicit,
      assumption:
        line.evidence?.assumptionLabel ||
        `${line.name}: saved prep allocation (Ops pending)`,
    };
  }
  const q = validFraction(line.quantity);
  if (q === null) return null;
  if (child.kind === "menu" && physicalQuantity(q, line.unit)?.unit === "each")
    return { fraction: q, assumption: null };
  const rules = [
    ...(Array.isArray(parent.evidence?.portionInferences)
      ? parent.evidence!.portionInferences
      : []),
    parent.evidence?.inferredPortion,
    line.evidence?.acceptedAllocation,
  ].filter((rule): rule is AllocationEvidence => Boolean(rule));
  for (const r of rules) {
    if (
      r.prepId !== child.sourceId ||
      r.sourceRecipeUnit !== line.unit ||
      !r.acceptedBy
    )
      continue;
    let fraction: number | null = null;
    if (r.weightOzPerRecipeUnit && r.nominalBatchInputWeightOz)
      fraction =
        (q * Number(r.weightOzPerRecipeUnit)) /
        Number(r.nominalBatchInputWeightOz);
    else if (r.flOzPerRecipeUnit && r.nominalBatchVolumeFlOz)
      fraction =
        (q * Number(r.flOzPerRecipeUnit)) / Number(r.nominalBatchVolumeFlOz);
    else if (
      r.recipeUnitsPerAddon &&
      r.addonWeightGrams &&
      r.nominalBatchInputWeightOz &&
      r.gramsPerWeightOz
    )
      fraction =
        ((q / Number(r.recipeUnitsPerAddon)) * Number(r.addonWeightGrams)) /
        (Number(r.nominalBatchInputWeightOz) * Number(r.gramsPerWeightOz));
    else if (
      r.weightOzPerRecipeUnit &&
      r.mayonnaiseVolumeFlOz &&
      r.tablespoonsPerFlOz &&
      r.mayonnaiseGramsPerTablespoon &&
      r.gramsPerWeightOz
    ) {
      const batch =
        Number(r.mayonnaiseVolumeFlOz) *
          Number(r.tablespoonsPerFlOz) *
          Number(r.mayonnaiseGramsPerTablespoon) +
        (Number(r.mustardWeightOz) + Number(r.seasoningWeightOz)) *
          Number(r.gramsPerWeightOz);
      fraction =
        (q * Number(r.weightOzPerRecipeUnit) * Number(r.gramsPerWeightOz)) /
        batch;
    }
    if (fraction !== null && Number.isFinite(fraction) && fraction >= 0)
      return {
        fraction,
        assumption: `${line.name}: ${r.portionDescription ?? r.id} (Ops pending)`,
      };
  }
  return null;
}

/** The workbook's unsweet tea count matches a single bag's printed weight.
 * The measured count on Sweet Tea does not establish the count on Unsweet Tea. */
export function needsUnsweetTeaBagCount(
  recipe: HistoryRecipe,
  line: HistoryComponent,
) {
  if (
    recipe.kind !== "prep" ||
    recipe.sourceId !== "2034" ||
    recipe.originRecipeId ||
    line.ingredientSourceId !== "1132" ||
    line.portionConfirmed ||
    line.purchasePortion
  )
    return false;
  const amount = physicalQuantity(line.quantity, line.unit);
  return (
    (line.sourceUnit ?? line.unit) === "ea" &&
    Number(line.sourceQuantity ?? line.quantity) === 2.75 &&
    amount?.unit === "each" &&
    amount.quantity === 2.75
  );
}

/** An accepted reporting allowance is usable for costing. A proposed physical
 * portion stays available as provenance, until an actual measurement replaces it. */
export function hasUnconfirmedPortionEstimate(
  line: HistoryComponent,
  child?: HistoryRecipe,
  allocation?: ReturnType<typeof prepFraction>,
): boolean {
  if (
    line.portionConfirmed ||
    line.purchasePortion ||
    line.workbookUnitConfirmed ||
    line.prepBatchMeasurement ||
    line.calculatedForCosting
  )
    return false;
  const evidence = line.evidence;
  if (evidence?.opsConfirmedAllocation && !evidence.estimatedServingAllocation)
    return false;
  if (!child)
    return Boolean(evidence?.assumptionBased && evidence.acceptedQuantity);
  if (
    child.kind !== "prep" ||
    evidence?.sourceWholePrepAllocation ||
    evidence?.runtimeDrinkContentLink
  )
    return false;
  if (evidence?.estimatedServingAllocation) return true;
  if (
    child.workbookVolumeYield &&
    physicalQuantity(line.quantity, line.unit)?.unit === "fl oz"
  )
    return false;
  return Boolean(allocation?.assumption);
}

export function calculateRecipeCostHistory(
  rootId: string,
  recipes: HistoryRecipe[],
  purchases: MonthlyPurchase[],
  sourceLoaded: boolean,
  options: {
    summaryOnly?: boolean;
    skipMonths?: boolean;
    storeIds?: string[];
    storeId?: string | null;
    year?: CatalogPriceYear;
    sourceStart?: string | null;
    sourceEnd?: string | null;
    // For versioned recipes the latest definition can change after the last purchase.
    throughDate?: string;
    includeMonth?: (cutoff: string) => boolean;
    measurements?: IngredientMeasurement[];
    includeMeasurementOptions?: boolean;
  } = {},
) {
  const year = options.year ?? null;
  const validDate = (date: string) =>
    /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(date) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  const yearStart = year === null ? null : `${year}-01-01`;
  const yearEnd = year === null ? null : `${year}-12-31`;
  const inferStart = year === null && options.sourceStart == null;
  const inferEnd = year === null && options.sourceEnd == null;
  let sourceStart = yearStart
    ? options.sourceStart && options.sourceStart > yearStart
      ? options.sourceStart
      : yearStart
    : (options.sourceStart ?? null);
  let sourceEnd = yearEnd
    ? options.sourceEnd && options.sourceEnd < yearEnd
      ? options.sourceEnd
      : yearEnd
    : (options.sourceEnd ?? null);
  const graph = new Map(recipes.map((r) => [r.id, r]));
  const root = graph.get(rootId)!;
  const reviewedCosts = root.brandKey === "mooyah";
  const inputs: {
    ingredientId: string;
    componentId: string;
    name: string;
    unit: string;
    quantity: number;
    rawPack?: boolean;
    confirmedVolume?: boolean;
    sharedRateKey?: string;
    source: PortionReview;
  }[] = [];
  // Count-priced and weight-priced cases can coexist after a supplier pack change.
  const sharedRateConversions = new Map<
    string,
    Map<string, { source: Physical; target: Physical }>
  >();
  const issues: {
    message: string;
    componentId: string | null;
    review?: PortionReview;
    fountainFlavor?: boolean;
  }[] = [];
  function addReview(reviews: PortionReview[], review: PortionReview) {
    if (
      !reviews.some(
        (existing) =>
          existing.recipeId === review.recipeId &&
          existing.componentId === review.componentId &&
          existing.flagId === review.flagId,
      )
    )
      reviews.push(review);
  }
  const workbookIssues = new Set<string>();
  function block(
    message: string,
    componentId: string | null,
    review?: PortionReview,
  ) {
    issues.push({ message, componentId, review });
  }
  const assumptions = new Set<string>();
  const componentAssumptions = new Map<string, Set<string>>();
  const opsConfirmations = new Set<string>();
  const componentConfirmations = new Map<string, Set<string>>();
  function componentConfirmation(componentId: string, note: string) {
    opsConfirmations.add(note);
    const notes = componentConfirmations.get(componentId) ?? new Set<string>();
    notes.add(note);
    componentConfirmations.set(componentId, notes);
  }
  function componentAssumption(componentId: string, note: string) {
    assumptions.add(note);
    const notes = componentAssumptions.get(componentId) ?? new Set<string>();
    notes.add(note);
    componentAssumptions.set(componentId, notes);
  }
  const alternativeBatches: {
    start: number;
    end: number;
    input: (typeof inputs)[number];
  }[] = [];
  type FountainFlavor = {
    componentId: string;
    name: string;
    weight: number;
    issueStart: number;
    blocked: boolean;
    start: number;
  };
  const fountainMixes: {
    recipeId: string;
    name: string;
    flavors: FountainFlavor[];
    end: number;
  }[] = [];
  function expand(
    id: string,
    factor: number,
    visiting: Set<string>,
    rootComponentId: string | null = null,
  ) {
    if (factor === 0) return;
    if (visiting.has(id)) {
      block("Recipe dependency cycle", rootComponentId);
      return;
    }
    const recipe = graph.get(id);
    if (!recipe) {
      block("A nested recipe is unavailable", rootComponentId);
      return;
    }
    if (!recipe.components.length) {
      block(`${recipe.name}: no ingredient definition`, rootComponentId);
      return;
    }
    const firstInput = inputs.length;
    const initialBlocks = issues.length;
    const path = new Set([...visiting, id]);
    if (recipe.evidence?.baseMixOnly)
      assumptions.add(
        `${recipe.name}: base mix only; flavour additions are separate`,
      );
    // The workbook policy identifies generic fountain mixes, including Tractor
    // preps whose workbook batch amounts are weighted concentrate volumes.
    const fountain =
      reviewedCosts &&
      recipe.kind === "prep" &&
      recipe.components.every((line) =>
        line.evidence?.estimatedServingAllocation?.ruleId?.startsWith(
          `composite-fountain-${recipe.sourceId}-`,
        ),
      );
    const flavors: FountainFlavor[] = [];
    for (const line of recipe.components) {
      const componentId = rootComponentId ?? line.id;
      if (fountain) {
        const allocation = line.evidence?.estimatedServingAllocation;
        flavors.push({
          componentId,
          name: line.name,
          start: inputs.length,
          issueStart: issues.length,
          blocked: false,
          weight: Number(
            line.childId ? allocation?.weightedConcentrateFlOz : line.quantity,
          ),
        });
      }
      const source = { recipeId: id, componentId: line.id };
      if (!line.purchasePortion && validFraction(line.quantity) === 0) continue;
      if (line.purchasePortion) {
        const portion = line.purchasePortion;
        const amount = physicalQuantity(portion.quantity, portion.unit)!;
        const ingredientName = line.ingredientId
          ? line.name
          : graph.get(line.childId!)!.components[0].name;
        const conversion = line.sharedConversion;
        let sharedRateKey: string | undefined;
        if (conversion) {
          const source = physicalQuantity(1, conversion.sourceUnit)!;
          const target = physicalQuantity(
            conversion.quantity,
            conversion.purchaseUnit,
          )!;
          sharedRateKey = `${portion.ingredientId}:${source.unit}:${target.unit}:${target.quantity}`;
          const byKey =
            sharedRateConversions.get(portion.ingredientId) ?? new Map();
          byKey.set(sharedRateKey, { source, target });
          sharedRateConversions.set(portion.ingredientId, byKey);
        }
        inputs.push({
          source,
          ingredientId: portion.ingredientId,
          componentId,
          name: ingredientName,
          unit: amount.unit,
          quantity: amount.quantity * factor,
          rawPack: true,
          sharedRateKey,
        });
        if (
          conversion &&
          line.calculatedForCosting &&
          line.evidence?.estimatedServingAllocation
        )
          componentAssumption(
            componentId,
            line.evidence.assumptionLabel ||
              `${line.name}: estimated drink allocation`,
          );
        componentConfirmation(
          componentId,
          conversion
            ? `Shared measurement for ${ingredientName}: 1 ${conversion.sourceUnit} = ${conversion.quantity} ${conversion.purchaseUnit}.`
            : `Confirmed for ${recipe.name}: ${portion.quantity} ${portion.unit} of ${ingredientName} per recipe.`,
        );
      } else if (line.ingredientId) {
        const amount = physicalQuantity(line.quantity, line.unit);
        const reviewedBagCount =
          line.evidence?.acceptedQuantity?.bagWeightOz != null &&
          amount?.unit === "each";
        if (
          reviewedCosts &&
          (needsUnsweetTeaBagCount(recipe, line) ||
            (!reviewedBagCount && hasUnconfirmedPortionEstimate(line)))
        ) {
          block(
            `${line.name}: portion measurement needed`,
            componentId,
            source,
          );
          continue;
        }
        if (!amount) {
          block(
            `${line.name}: portion/unit conversion missing`,
            componentId,
            reviewedCosts ? source : undefined,
          );
          continue;
        }
        inputs.push({
          source,
          ingredientId: line.ingredientId,
          componentId,
          name: line.name,
          unit: amount.unit,
          quantity: amount.quantity * factor,
          confirmedVolume:
            line.workbookUnitConfirmed && amount.unit === "fl oz",
        });
        if (line.workbookUnitConfirmed)
          componentConfirmation(
            componentId,
            `Workbook unit confirmed for ${line.name}: ${line.sourceUnit} means ${line.unit}.`,
          );
        if (
          line.evidence?.assumptionBased &&
          (!line.workbookUnitConfirmed ||
            line.evidence?.estimatedServingAllocation)
        )
          componentAssumption(
            componentId,
            line.evidence?.assumptionLabel ||
              `${line.name}: saved assumption — Ops pending`,
          );
      } else if (line.childId) {
        const child = graph.get(line.childId);
        const allocation = child && prepFraction(recipe, line, child);
        if (reviewedCosts && child && child.kind === "prep") {
          if (hasIncorrectWorkbookPrep(recipe, line, child)) {
            workbookIssues.add(componentId);
            block(
              `${line.name}: workbook prep link needs correction`,
              componentId,
            );
            continue;
          }
          const batch = prepBatchReviewSource(recipe, line, child);
          const amount = physicalQuantity(line.quantity, line.unit);
          if (
            hasUnconfirmedPortionEstimate(line, child, allocation) ||
            (batch && !allocation)
          ) {
            block(
              `${line.name}: portion measurement needed`,
              componentId,
              batch ? { ...source, flagId: `prep_batch:${child.id}` } : source,
            );
            continue;
          }
          const nominal = child.workbookVolumeYield;
          const missingYield =
            !child.batchYieldOz &&
            !child.batchYieldFlOz &&
            ((!allocation &&
              (amount?.unit === "lb" || amount?.unit === "fl oz")) ||
              (amount?.unit === "fl oz" &&
                nominal?.assumption &&
                !nominal.opsConfirmation &&
                !nominal.summedInputVolumes &&
                !line.calculatedForCosting));
          if (missingYield) {
            block(`${line.name}: finished batch yield needed`, componentId, {
              ...source,
              flagId: `prep_yield:${child.id}`,
              yieldUnit:
                workbookPrepYieldUnit(root.brandKey, child.sourceId) ??
                (amount?.unit === "fl oz" ? "fl oz" : "oz"),
            });
            continue;
          }
        }
        if (line.prepBatchMeasurement)
          componentConfirmation(
            componentId,
            `Shared measurement for ${line.name}: 1 workbook Batch = ${line.prepBatchMeasurement.quantity} ${line.prepBatchMeasurement.unit}.`,
          );
        if (!allocation) {
          block(
            `${line.name}: prep serving/yield conversion missing`,
            componentId,
            reviewedCosts && child?.kind === "prep" ? source : undefined,
          );
          continue;
        }
        if (allocation.assumption)
          componentAssumption(componentId, allocation.assumption);
        if (allocation.opsConfirmation)
          componentConfirmation(componentId, allocation.opsConfirmation);
        expand(line.childId, factor * allocation.fraction, path, componentId);
      } else block(`${line.name}: ingredient link missing`, componentId);
    }
    if (
      flavors.length &&
      flavors.every(
        (flavor) => Number.isFinite(flavor.weight) && flavor.weight > 0,
      )
    ) {
      for (const [index, flavor] of flavors.entries()) {
        flavor.blocked =
          flavor.issueStart < (flavors[index + 1]?.issueStart ?? issues.length);
      }
      for (const issue of issues.slice(initialBlocks))
        issue.fountainFlavor = true;
      fountainMixes.push({
        recipeId: id,
        name: recipe.name,
        flavors,
        end: inputs.length,
      });
    }
    const volume = recipe.batchYieldFlOz ?? recipe.workbookVolumeYield?.flOz;
    const weight = recipe.batchYieldOz ?? recipe.workbookWeightYield?.oz;
    const useWeight =
      recipe.batchYieldOz != null || (!volume && weight != null);
    const output = useWeight ? (weight ?? 0) / 16 : volume;
    if (
      recipe.kind === "prep" &&
      recipe.alternativeIngredientId &&
      output &&
      output > 0 &&
      issues.length === initialBlocks &&
      inputs.length > firstInput
    ) {
      const componentId = rootComponentId ?? recipe.id;
      alternativeBatches.push({
        start: firstInput,
        end: inputs.length,
        input: {
          ingredientId: recipe.alternativeIngredientId,
          componentId,
          name: recipe.alternativeIngredientName ?? "Purchased ingredient",
          unit: useWeight ? "lb" : "fl oz",
          quantity: output * factor,
          source: { recipeId: id, componentId },
        },
      });
    }
  }
  expand(rootId, 1, new Set());
  const relevant = new Set(inputs.map((i) => i.ingredientId));
  for (const batch of alternativeBatches)
    relevant.add(batch.input.ingredientId);
  const rawIngredients = new Set(
    inputs.filter((i) => i.rawPack).map((i) => i.ingredientId),
  );
  const weighted = new Set(
    inputs
      .filter((i) => i.unit === "lb" && !i.rawPack)
      .map((i) => i.ingredientId),
  );
  for (const batch of alternativeBatches)
    if (batch.input.unit === "lb") weighted.add(batch.input.ingredientId);
  const confirmedVolumes = new Set(
    inputs.filter((i) => i.confirmedVolume).map((i) => i.ingredientId),
  );
  const measuredProducts = new Map<string, IngredientMeasurement[]>();
  for (const measurement of options.measurements ?? []) {
    if (
      !weighted.has(measurement.ingredientId) &&
      !confirmedVolumes.has(measurement.ingredientId)
    )
      continue;
    const key = `${measurement.ingredientId}:${measurement.productId}:${measurement.purchaseUnit}`;
    const versions = measuredProducts.get(key) ?? [];
    versions.push(measurement);
    measuredProducts.set(key, versions);
  }
  const scopedPattyRecipe =
    !root.components[0]?.purchasePortion && isScopedPattyRecipe(root);
  const datedRows: (MonthlyPurchase & { date: string })[] = [];
  for (const row of purchases) {
    const relevantRow =
      sourceLoaded &&
      relevant.has(row.ingredient_id) &&
      (!row.scoped_patty_sku || scopedPattyRecipe);
    // Catalog imports already supply their bounds. In that common path, an
    // unrelated ingredient needs no date parsing, copying, or sorting per recipe.
    if (!relevantRow && !inferStart && !inferEnd) continue;
    const date = row.date ?? `${row.month}-01`;
    if (!validDate(date)) continue;
    if (inferStart && (sourceStart === null || date < sourceStart))
      sourceStart = date;
    if (inferEnd && (sourceEnd === null || date > sourceEnd)) sourceEnd = date;
    if (relevantRow) datedRows.push({ ...row, date });
  }
  // Prices carry forward across years, but never from after the source cutoff.
  // An explicitly requested historical year remains a bounded compatibility view.
  const rows = datedRows.filter(
    (p) =>
      (sourceStart === null || p.date >= sourceStart) &&
      (sourceEnd === null || p.date <= sourceEnd),
  );
  const stores =
    options.storeIds ??
    [...new Set(rows.map((p) => p.store_id))].sort(storeIdOrder.compare);
  function scope(storeId: string | null) {
    const blockers = new Set<string>();
    const componentBlockers = new Set<string>();
    const componentReviews = new Map<string, PortionReview[]>();
    for (const issue of issues) {
      if (storeId !== null && issue.fountainFlavor) continue;
      blockers.add(issue.message);
      if (!issue.componentId) continue;
      componentBlockers.add(issue.componentId);
      if (issue.review) {
        const reviews = componentReviews.get(issue.componentId) ?? [];
        addReview(reviews, issue.review);
        componentReviews.set(issue.componentId, reviews);
      }
    }
    const scopeRows = rows.filter(
      (row) => storeId === null || row.store_id === storeId,
    );
    function periodCost(month: string, asOf: string | null) {
      // Select the latest observed purchase date separately for each linked
      // product/store. Same-day rows are pooled; older purchases are replaced.
      const latest = new Map<
        string,
        { date: string; rows: typeof scopeRows }
      >();
      const observedRows = scopeRows.filter(
        (row) => asOf !== null && row.date <= asOf,
      );
      const effectiveRows = scopedPattyRecipe
        ? applyScopedPattyCountEstimates(root, observedRows)
        : observedRows;
      for (const row of effectiveRows) {
        const key = `${row.ingredient_id}:${row.product_id ?? row.pack}:${row.store_id}`;
        const previous = latest.get(key);
        if (!previous || row.date > previous.date)
          latest.set(key, { date: row.date, rows: [row] });
        else if (row.date === previous.date) previous.rows.push(row);
      }
      const rates = new Map<string, PurchaseRate>();
      const rawRates = new Map<string, PurchaseRate>();
      const sharedRates = new Map<string, PurchaseRate>();
      const measuredRates = new Map<string, PurchaseRate>();
      const candidates = new Map<string, Map<string, MeasurementOption>>();
      const observedIngredients = new Set<string>();
      const missingPackMeasurements = new Map<string, string>();
      for (const selected of latest.values())
        for (const row of selected.rows) {
          if (!reviewedCosts) observedIngredients.add(row.ingredient_id);
          const spend = Number(row.spend),
            cases = Number(row.cases);
          if (
            !Number.isFinite(spend) ||
            !Number.isFinite(cases) ||
            spend <= 0 ||
            cases <= 0
          )
            continue;
          // A portion measured in the purchase unit uses the supplier's physical
          // pack. An estimated usable weight or density is irrelevant to this rate.
          if (rawIngredients.has(row.ingredient_id)) {
            const raw = physicalPurchasePack(row);
            if (raw) {
              observedIngredients.add(row.ingredient_id);
              const physicalRow = {
                ...row,
                costing_pack: null,
                conversion_confirmation: null,
              };
              for (const [key, conversion] of sharedRateConversions.get(
                row.ingredient_id,
              ) ?? []) {
                const factor =
                  raw.unit === conversion.target.unit
                    ? 1
                    : raw.unit === conversion.source.unit
                      ? conversion.target.quantity / conversion.source.quantity
                      : 0;
                if (factor > 0)
                  addPurchaseRate(
                    sharedRates,
                    key,
                    physicalRow,
                    spend,
                    cases * raw.quantity * factor,
                  );
              }
              addPurchaseRate(
                rawRates,
                `${row.ingredient_id}:${raw.unit}`,
                physicalRow,
                spend,
                cases * raw.quantity,
              );
            }
          }
          // For provisional drained yields, the dated measurement supersedes only
          // this product’s estimate. Pool the measured usable weight with other
          // suppliers’ confirmed weights when calculating the brand rate.
          const drainedMeasurement =
            row.drained_pack_gallons && row.product_id
              ? measuredProducts
                  .get(`${row.ingredient_id}:${row.product_id}:fl_oz`)
                  ?.find(
                    (m) =>
                      asOf !== null &&
                      m.effectiveDate <= asOf &&
                      m.weightOz > 0,
                  )
              : undefined;
          const rawPack = drainedMeasurement ? physicalPack(row.pack) : null;
          const useDrainedWeight =
            drainedMeasurement && rawPack?.unit === "fl oz";
          const pack = reviewedCosts
            ? supplierCostPack(row, Boolean(useDrainedWeight))
            : physicalPack(row.costing_pack ?? row.pack);
          if (!pack) continue;
          observedIngredients.add(row.ingredient_id);
          if (
            reviewedCosts &&
            row.drained_pack_gallons &&
            row.product_id &&
            !useDrainedWeight
          )
            missingPackMeasurements.set(
              row.ingredient_id,
              `product_measurement:${row.ingredient_id}:${row.product_id}:fl_oz`,
            );
          const quantity =
            cases *
            (useDrainedWeight
              ? (rawPack.quantity * drainedMeasurement.weightOz) / 16
              : pack.quantity);
          const usePhysicalPack =
            reviewedCosts &&
            row.costing_pack &&
            physicalPack(row.costing_pack)?.unit !== pack.unit;
          addPurchaseRate(
            rates,
            `${row.ingredient_id}:${pack.unit}`,
            useDrainedWeight || usePhysicalPack
              ? { ...row, conversion_reason: null }
              : row,
            spend,
            quantity,
            useDrainedWeight
              ? `Measured drained yield for ${row.product_name ?? row.product_id} (effective ${drainedMeasurement.effectiveDate})`
              : undefined,
          );
          const weightToVolume =
            pack.unit === "lb" &&
            confirmedVolumes.has(row.ingredient_id) &&
            physicalPurchasePack(row)?.unit === "lb" &&
            !row.drained_pack_gallons;
          if (!weightToVolume && !weighted.has(row.ingredient_id)) continue;
          // A count conversion on individually weighed pieces preserves the case's
          // explicit weight. Other overrides can correct ambiguous raw OZ labels.
          const raw =
            row.costing_pack && pack.unit === "each"
              ? physicalPack(row.pack)
              : null;
          if (raw?.unit === "lb") {
            addPurchaseRate(
              rates,
              `${row.ingredient_id}:lb`,
              row,
              spend,
              cases * raw.quantity,
            );
            continue;
          }
          const purchaseUnit = weightToVolume
            ? "fl_oz"
            : measurementUnit(pack.unit);
          if (
            !row.product_id ||
            !purchaseUnit ||
            (!measuredProducts.size && !options.includeMeasurementOptions)
          )
            continue;
          const key = `${row.ingredient_id}:${row.product_id}:${purchaseUnit}`;
          const measurement = measuredProducts
            .get(key)
            ?.find((m) => asOf !== null && m.effectiveDate <= asOf);
          const weightOz = measurement?.weightOz ?? null;
          const productName = row.product_name ?? row.product_id;
          const targetKey =
            row.ingredient_id + (weightToVolume ? ":fl oz" : ":lb");
          if (options.includeMeasurementOptions) {
            const byProduct =
              candidates.get(targetKey) ?? new Map<string, MeasurementOption>();
            byProduct.set(key, {
              ingredientId: row.ingredient_id,
              productId: row.product_id,
              productName,
              purchaseUnit,
              weightOz,
            });
            candidates.set(targetKey, byProduct);
          }
          if (
            measurement &&
            Number.isFinite(measurement.weightOz) &&
            measurement.weightOz > 0
          ) {
            const basis = purchaseUnit === "fl_oz" ? "1 US fl oz" : "1 each";
            addPurchaseRate(
              measuredRates,
              targetKey,
              row,
              spend,
              weightToVolume
                ? (quantity * 16) / measurement.weightOz
                : (quantity * measurement.weightOz) / 16,
              `Measured ${productName}: ${basis} weighs ${measurement.weightOz} oz (effective ${measurement.effectiveDate})`,
            );
          }
        }
      const missing = new Set(blockers);
      let subtotal = 0,
        priced = 0;
      const periodStores = new Set<string>();
      const periodDates = new Set<string>();
      const periodAssumptions = new Set(assumptions);
      function inputRate(input: (typeof inputs)[number]) {
        const native = rates.get(`${input.ingredientId}:${input.unit}`);
        return input.sharedRateKey
          ? sharedRates.get(input.sharedRateKey)
          : input.rawPack
            ? rawRates.get(`${input.ingredientId}:${input.unit}`)
            : (native ??
              (input.unit === "lb" || input.confirmedVolume
                ? measuredRates.get(`${input.ingredientId}:${input.unit}`)
                : undefined));
      }
      let chosenInputs = inputs;
      let rootPurchased: (typeof inputs)[number] | undefined;
      const purchasedInputs = new Set<(typeof inputs)[number]>();
      if (storeId !== null && alternativeBatches.length) {
        // Children are recorded before their parent. Keep original offsets so
        // a parent sees any priced child substitution in its house-made cost.
        const parts = inputs.map((input, index) => ({ input, index }));
        for (const batch of alternativeBatches) {
          const start = parts.findIndex((part) => part.index >= batch.start);
          const next = parts.findIndex((part) => part.index >= batch.end);
          const count = (next < 0 ? parts.length : next) - start;
          if (
            start < 0 ||
            count <= 0 ||
            parts
              .slice(start, start + count)
              .every((part) => inputRate(part.input))
          )
            continue;
          if (!inputRate(batch.input)) continue;
          parts.splice(start, count, {
            index: batch.start,
            input: batch.input,
          });
          purchasedInputs.add(batch.input);
          if (batch.input.source.recipeId === rootId)
            rootPurchased = batch.input;
        }
        chosenInputs = parts.map((part) => part.input);
      }
      const fountainEstimates: {
        name: string;
        flavors: { name: string; share: number }[];
      }[] = [];
      const rootFlavorScale = new Map<string, number>();
      const unpricedFountainComponents = new Set<string>();
      let unpricedMixes = 0;
      if (storeId !== null && fountainMixes.length) {
        const chosen = new Set(chosenInputs);
        const scale = new Map<(typeof inputs)[number], number>();
        for (const mix of fountainMixes) {
          const flavors = mix.flavors.map((flavor, index) => {
            const parts = inputs.slice(
              flavor.start,
              mix.flavors[index + 1]?.start ?? mix.end,
            );
            return {
              ...flavor,
              parts,
              usable:
                !flavor.blocked &&
                parts.length > 0 &&
                parts.every((part) => inputRate(part)),
            };
          });
          // A purchased prep replacement already has an independent cost.
          if (flavors.some((f) => f.parts.some((p) => !chosen.has(p))))
            continue;
          const total = flavors.reduce((sum, f) => sum + f.weight, 0);
          const available = flavors.reduce(
            (sum, f) => sum + (f.usable ? f.weight : 0),
            0,
          );
          fountainEstimates.push({
            name: mix.name,
            flavors: flavors.map((f) => ({
              name: f.name,
              share: f.usable ? f.weight / available : 0,
            })),
          });
          if (!available) {
            missing.add(`${mix.name}: No flavors with a usable store price`);
            unpricedMixes++;
          }
          for (const f of flavors) {
            const factor = f.usable ? total / available : 0;
            for (const p of f.parts) scale.set(p, factor);
            if (!available) unpricedFountainComponents.add(f.componentId);
            else if (mix.recipeId === rootId)
              rootFlavorScale.set(f.componentId, factor);
          }
          if (available > 0 && available < total)
            periodAssumptions.add(
              "Fountain drink estimate uses the relative workbook amounts of flavors with a store price.",
            );
        }
        chosenInputs = chosenInputs.flatMap((input) => {
          const factor = scale.get(input) ?? 1;
          if (factor === 0) return [];
          return factor === 1
            ? [input]
            : [{ ...input, quantity: input.quantity * factor }];
        });
      }
      const lines = chosenInputs.map((input) => {
        const rate = inputRate(input);
        const cost = rate
          ? (input.quantity * rate.spend) / rate.quantity
          : null;
        const hasPurchases = observedIngredients.has(input.ingredientId);
        const packFlag =
          input.unit === "lb"
            ? missingPackMeasurements.get(input.ingredientId)
            : undefined;
        const portionReview =
          reviewedCosts && cost === null && hasPurchases
            ? { ...input.source, ...(packFlag ? { flagId: packFlag } : {}) }
            : undefined;
        const missingReason =
          cost !== null
            ? null
            : hasPurchases
              ? "Portion conversion needed"
              : year === null
                ? "No linked purchase price"
                : `No linked ${year} purchase price`;
        if (cost === null)
          missing.add(
            `${input.name}: ${missingReason}${asOf ? ` on or before ${asOf}` : ""}`,
          );
        else {
          subtotal += cost;
          priced++;
          for (const id of rate!.stores) periodStores.add(id);
          for (const date of rate!.dates) periodDates.add(date);
        }
        const dates = rate ? [...rate.dates].sort() : [];
        const lineAssumptions = [
          ...new Set([
            ...(componentAssumptions.get(input.componentId) ?? []),
            ...(rate?.assumptions ?? []),
          ]),
        ];
        for (const note of lineAssumptions) periodAssumptions.add(note);
        return {
          componentId: input.componentId,
          ingredientId: input.ingredientId,
          name: input.name,
          quantity: input.quantity,
          unit: input.unit,
          ...(purchasedInputs.has(input) && {
            purchasedForRecipeId: input.source.recipeId,
          }),
          unitPrice: rate ? rate.spend / rate.quantity : null,
          cost,
          assumptions: lineAssumptions,
          opsConfirmations: [
            ...new Set([
              ...(componentConfirmations.get(input.componentId) ?? []),
              ...(rate?.confirmations ?? []),
            ]),
          ],
          missingReason,
          ...(portionReview && { portionReview }),
          priceStart: dates[0] ?? null,
          priceEnd: dates.at(-1) ?? null,
          carriedForward: dates.some(
            (date) => asOf !== null && date.slice(0, 7) < asOf.slice(0, 7),
          ),
        };
      });
      const components = rootPurchased
        ? [
            {
              id: rootPurchased.componentId,
              ingredientId: rootPurchased.ingredientId,
              childId: null,
              name: rootPurchased.name,
              quantity: String(rootPurchased.quantity),
              unit: rootPurchased.unit,
              portionConfirmed: true,
            } as HistoryComponent,
          ]
        : root.components;
      const componentCosts = components.map((component) => {
        const componentLines = lines.filter(
          (line) => line.componentId === component.id,
        );
        const measurementOptions = options.includeMeasurementOptions
          ? [
              ...new Set(
                componentLines
                  .filter(
                    (line) =>
                      (line.unit === "lb" || line.unit === "fl oz") &&
                      !rates.has(`${line.ingredientId}:${line.unit}`),
                  )
                  .map((line) => `${line.ingredientId}:${line.unit}`),
              ),
            ]
              .flatMap((id) => [...(candidates.get(id)?.values() ?? [])])
              .sort(
                (a, b) =>
                  a.productName.localeCompare(b.productName) ||
                  a.productId.localeCompare(b.productId) ||
                  a.purchaseUnit.localeCompare(b.purchaseUnit),
              )
          : undefined;
        const zeroQuantity =
          !component.purchasePortion && validFraction(component.quantity) === 0;
        const complete =
          !componentBlockers.has(component.id) &&
          !unpricedFountainComponents.has(component.id) &&
          (zeroQuantity ||
            rootFlavorScale.get(component.id) === 0 ||
            (componentLines.length > 0 &&
              componentLines.every((line) => line.cost !== null)));
        const pricedLines = componentLines.filter((line) => line.cost !== null);
        const knownSubtotal = zeroQuantity
          ? 0
          : pricedLines.length
            ? pricedLines.reduce((sum, line) => sum + line.cost!, 0)
            : null;
        const dates = pricedLines
          .flatMap((line) => [line.priceStart, line.priceEnd])
          .filter((date): date is string => date !== null)
          .sort();
        const portionReviews = [...(componentReviews.get(component.id) ?? [])];
        for (const line of componentLines) {
          if (line.portionReview) addReview(portionReviews, line.portionReview);
        }
        const portionReview = portionReviews[0];
        const unmeasuredPortion =
          portionReview?.recipeId === rootId &&
          portionReview.componentId === component.id &&
          componentReviews.has(component.id) &&
          !portionReview.flagId?.startsWith("prep_yield:");
        return {
          componentId: component.id,
          ...(rootFlavorScale.has(component.id) && {
            fountainScale: rootFlavorScale.get(component.id)!,
          }),
          ...(measurementOptions && { measurementOptions }),
          recipeQuantity: unmeasuredPortion
            ? null
            : ((component.ingredientId && component.purchasePortion
                ? String(component.purchasePortion.quantity)
                : null) ??
              component.evidence?.sourceWholePrepAllocation?.displayQuantity ??
              component.evidence?.estimatedServingAllocation?.displayQuantity ??
              component.evidence?.opsConfirmedAllocation?.displayQuantity ??
              (component.portionConfirmed ||
              component.evidence?.acceptedQuantity
                ? component.quantity
                : null)),
          recipeUnit: unmeasuredPortion
            ? null
            : ((component.ingredientId
                ? component.purchasePortion?.unit
                : null) ??
              component.evidence?.sourceWholePrepAllocation?.displayUnit ??
              component.evidence?.estimatedServingAllocation?.displayUnit ??
              component.evidence?.opsConfirmedAllocation?.displayUnit ??
              (component.portionConfirmed ||
              component.evidence?.acceptedQuantity
                ? component.unit
                : null)),
          missingReason: complete
            ? null
            : unpricedFountainComponents.has(component.id)
              ? "No priced fountain flavors"
              : componentReviews.has(component.id)
                ? portionReview?.flagId?.startsWith("prep_yield:")
                  ? "Batch yield needed"
                  : "Portion measurement needed"
                : workbookIssues.has(component.id)
                  ? "Workbook links to the wrong prep"
                  : componentBlockers.has(component.id)
                    ? "Portion conversion needed"
                    : (componentLines.find((line) => line.missingReason)
                        ?.missingReason ?? "Recipe inputs missing"),
          ...(portionReview && { portionReview }),
          ...(portionReviews.length > 1 && { portionReviews }),
          complete,
          cost: complete ? knownSubtotal : null,
          knownSubtotal,
          priceStart: dates[0] ?? null,
          priceEnd: dates.at(-1) ?? null,
          carriedForward: pricedLines.some((line) => line.carriedForward),
          assumptions: [
            ...new Set([
              ...(componentAssumptions.get(component.id) ?? []),
              ...componentLines.flatMap((line) => line.assumptions),
            ]),
          ],
          opsConfirmations: [
            ...new Set([
              ...(componentConfirmations.get(component.id) ?? []),
              ...componentLines.flatMap((line) => line.opsConfirmations),
            ]),
          ],
        };
      });
      const complete = missing.size === 0 && chosenInputs.length > 0;
      const dates = [...periodDates].sort();
      return {
        month,
        asOf,
        total: complete ? subtotal : null,
        knownSubtotal: priced ? subtotal : null,
        complete,
        pricedInputs: priced,
        requiredInputs: chosenInputs.length + blockers.size + unpricedMixes,
        ...(fountainEstimates.length > 0 && { fountainEstimates }),
        ...(storeId &&
          root.alternativeIngredientId && {
            prepCostSource: rootPurchased
              ? ("Purchased" as const)
              : complete
                ? ("House-made" as const)
                : ("Incomplete" as const),
          }),
        storeCount: periodStores.size,
        missing: [...missing],
        lines,
        componentCosts,
        priceStart: dates[0] ?? null,
        priceEnd: dates.at(-1) ?? null,
        carriedForward: lines.some((line) => line.carriedForward),
        assumptions: [...periodAssumptions],
        opsConfirmations: [
          ...new Set([
            ...opsConfirmations,
            ...lines.flatMap((line) => line.opsConfirmations),
          ]),
        ],
      };
    }
    const months = [];
    const through = options.throughDate ?? sourceEnd;
    if (
      !options.summaryOnly &&
      !options.skipMonths &&
      sourceStart !== null &&
      through !== null
    ) {
      const firstMonth = sourceStart.slice(0, 7);
      const lastMonth = through.slice(0, 7);
      for (let month = firstMonth; month <= lastMonth; ) {
        const [monthYear, monthNumber] = month.split("-").map(Number);
        const monthEnd = new Date(Date.UTC(monthYear, monthNumber, 0))
          .toISOString()
          .slice(0, 10);
        const cutoff = monthEnd < through ? monthEnd : through;
        if (!options.includeMonth || options.includeMonth(cutoff))
          months.push(periodCost(month, cutoff));
        month = new Date(Date.UTC(monthYear, monthNumber, 1))
          .toISOString()
          .slice(0, 7);
      }
    }
    return {
      storeId,
      summary: periodCost(year === null ? "latest" : String(year), through),
      months,
    };
  }
  const scopes = options.summaryOnly
    ? [scope(options.storeId ?? null)]
    : [scope(null), ...stores.map(scope)];
  return {
    year,
    asOf: options.throughDate ?? sourceEnd,
    sourceStart,
    sourceEnd,
    basis:
      year === null
        ? ("latest_available_purchase_prices" as const)
        : (`latest_available_${year}_prices` as const),
    scope: root.kind === "prep" ? "prep_batch" : "listed_recipe_inputs",
    sourceLoaded,
    servingEstimate: root.evidence?.servingEstimate ?? null,
    assumptions: [
      ...new Set([
        ...assumptions,
        ...scopes.flatMap((entry) =>
          [entry.summary, ...entry.months].flatMap(
            (period) => period.assumptions,
          ),
        ),
      ]),
    ],
    opsConfirmations: [
      ...new Set([
        ...opsConfirmations,
        ...scopes.flatMap((entry) =>
          [entry.summary, ...entry.months].flatMap(
            (period) => period.opsConfirmations,
          ),
        ),
      ]),
    ],
    baseMixOnly: root.evidence?.baseMixOnly === true,
    stores,
    histories: scopes,
  };
}
