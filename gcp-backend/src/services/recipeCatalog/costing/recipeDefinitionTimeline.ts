import { applyNominalSauceYields } from "../rules/recipes/nominalSauceYields";
import { attachAcceptedRecipeAssumptions } from "../rules/recipes/acceptedRecipeAssumptions";
import type { IngredientMeasurement } from "../ingredientMeasurements";
import {
  applyRecipeUnitConversions,
  type RecipeUnitConversion,
} from "../recipeUnitConversions";
import {
  applyPrepBatchMeasurements,
  type PrepBatchMeasurement,
} from "../prepBatchMeasurements";
import {
  calculateRecipeCostHistory,
  prepFraction,
  type HistoryComponent,
  type HistoryRecipe,
  type CatalogPriceYear,
  type MonthlyPurchase,
} from "./recipeCostHistory";

import { prepFormulationKey, resolvedBatchYield } from "./prepYieldTimeline";

export type CostVersion = {
  sequence?: number;
  effectiveDate: string;
  baseline: boolean;
  name: string;
  kind: string;
  batchYieldOz: number | null;
  alternativeIngredientId?: string | null;
  alternativeIngredientName?: string | null;
  batchYieldFlOz?: number | null;
  components: HistoryComponent[];
};

export type CostRecipeRow = HistoryRecipe & {
  sourceSystem?: string;
  workbookFile?: string | null;
  workbookSheet?: string | null;
  workbookSha256?: string | null;
  latestRevision?: string;
  editorCreated?: boolean;
  originRecipeId?: string | null;
  versions?: CostVersion[];
};

function sameQuantity(raw: string | null, value: string | null) {
  if (raw === value) return true;
  return (
    raw !== null &&
    value !== null &&
    raw.trim() !== "" &&
    value.trim() !== "" &&
    Number.isFinite(Number(raw)) &&
    Number(raw) === Number(value)
  );
}

function matchesSource(
  line: HistoryComponent,
  source: HistoryComponent | undefined,
): source is HistoryComponent {
  return (
    !!source &&
    source.ingredientId === line.ingredientId &&
    source.childId === line.childId &&
    (source.sourceUnit ?? source.unit) === line.unit &&
    sameQuantity(source.sourceQuantity ?? source.quantity, line.quantity)
  );
}

/** Identify the uninterrupted life of a workbook entry and its last recorded
 * portion. Recipe edits bound the window; recording or correcting the measured
 * equivalent of that same entry does not start a new formula. */
function workbookReviewWindow(
  versions: CostVersion[],
  selectedIndex: number,
  source: HistoryComponent,
): { measurement?: HistoryComponent; startsOn?: string; endsOn?: string } {
  let start: number | undefined;
  let carried: HistoryComponent | undefined;
  const answers: { index: number; measurement: HistoryComponent }[] = [];
  for (let i = versions.length - 1; i >= -1; i--) {
    const next = versions[i]?.components.find((line) => line.id === source.id);
    const raw =
      next &&
      !next.portionConfirmed &&
      !next.purchasePortion &&
      matchesSource(next, source);
    const sameTarget =
      next &&
      next.ingredientId === source.ingredientId &&
      next.childId === source.childId;
    // A change in tea bag count is a dated formula edit, even when the
    // workbook editor marks the new count as confirmed.
    const countEdit =
      next &&
      (source.sourceUnit ?? source.unit) === "ea" &&
      next.unit === "ea" &&
      !sameQuantity(source.sourceQuantity ?? source.quantity, next.quantity);
    const confirmed =
      sameTarget &&
      next.portionConfirmed &&
      !countEdit &&
      (next.portionRecordedHere ||
        (carried &&
          next.unit === carried.unit &&
          sameQuantity(next.quantity, carried.quantity)));
    if ((!raw && !confirmed) || (raw && carried)) {
      if (start !== undefined && selectedIndex <= start && selectedIndex > i) {
        const endsOn = versions[i]?.effectiveDate;
        // The final same-day write wins, including a retraction or real edit.
        const surviving = answers.filter(
          ({ index }) => !endsOn || versions[index].effectiveDate < endsOn,
        );
        surviving.sort(
          (a, b) =>
            (versions[b.index].sequence ?? -b.index) -
            (versions[a.index].sequence ?? -a.index),
        );
        return {
          measurement: surviving[0]?.measurement,
          startsOn:
            start < versions.length - 1
              ? versions[start].effectiveDate
              : undefined,
          endsOn,
        };
      }
      start = undefined;
      carried = undefined;
      answers.length = 0;
    }
    if (raw || confirmed) {
      start ??= i;
      if (confirmed && next.portionRecordedHere) {
        carried = next;
        answers.push({ index: i, measurement: next });
      }
    }
  }
  return {};
}

/** Resolve the formula in effect on the business date and the measured yield
 * for that formulation before applying portion rules. */
export function costGraphAt(
  brand: string,
  rows: CostRecipeRow[],
  date: string,
  conversions: RecipeUnitConversion[] = [],
  prepBatchMeasurements: PrepBatchMeasurement[] = [],
): HistoryRecipe[] {
  const originals = new Map(rows.map((row) => [row.id, row]));
  let hasNestedPurchasePortion = false;
  const measured = new Map<string, Map<string, HistoryComponent>>();
  const graph = rows.flatMap((row): HistoryRecipe[] => {
    let versions = row.versions ?? [];
    let version = versions.find((v) => v.baseline || v.effectiveDate <= date);
    if (!version) {
      if (row.editorCreated) return [];
      if (brand !== "mooyah" || !versions.length) return [row];
      // Imported recipes may predate their first stored version.
      version = {
        sequence: -Infinity,
        effectiveDate: "-infinity",
        baseline: true,
        kind: row.kind,
        name: row.name,
        batchYieldOz: row.batchYieldOz ?? null,
        batchYieldFlOz: row.batchYieldFlOz ?? null,
        components: row.components.map((line) => ({
          ...line,
          quantity: line.sourceQuantity ?? line.quantity,
          unit: line.sourceUnit ?? line.unit,
        })),
      };
      versions = [...versions, version];
    }
    const batchYield =
      brand === "mooyah" && version.kind === "prep"
        ? resolvedBatchYield(
            versions,
            version,
            (v) => v.effectiveDate,
            (v) => v,
            (v) => prepFormulationKey(v.kind, v.components),
            (v) => v.sequence ?? -versions.indexOf(v),
          )
        : version;
    const origin =
      (row.originRecipeId && originals.get(row.originRecipeId)) || row;
    const sourceLines = new Map(
      origin.components.map((line) => [line.id, line]),
    );
    const selectedIndex = versions.indexOf(version);
    const components = version.components.map((storedLine) => {
      const source = sourceLines.get(storedLine.id);
      const review =
        brand === "mooyah" &&
        !row.editorCreated &&
        !row.originRecipeId &&
        source &&
        !storedLine.purchasePortion &&
        (storedLine.portionConfirmed || matchesSource(storedLine, source))
          ? workbookReviewWindow(versions, selectedIndex, source)
          : undefined;
      const line = review?.measurement ?? storedLine;
      if (line.purchasePortion && line.childId) hasNestedPurchasePortion = true;
      if (line.portionConfirmed) {
        const inRecipe =
          measured.get(row.id) ?? new Map<string, HistoryComponent>();
        inRecipe.set(line.id, line);
        measured.set(row.id, inRecipe);
        return line;
      }
      return matchesSource(line, source)
        ? {
            ...source,
            name: line.name,
            workbookEntryStartsOn: review?.startsOn,
            workbookEntryEndsOn: review?.endsOn,
            ...(line.purchasePortion && {
              purchasePortion: line.purchasePortion,
            }),
          }
        : { ...line, sharedSourceIneligible: true };
    });
    const changed =
      version.components.length !== origin.components.length ||
      version.components.some(
        (line) => !matchesSource(line, sourceLines.get(line.id)),
      );
    return [
      {
        ...row,
        sourceId: origin.sourceId,
        name: version.name,
        kind: version.kind,
        components,
        batchYieldOz: batchYield.batchYieldOz,
        alternativeIngredientId: version.alternativeIngredientId ?? null,
        alternativeIngredientName: version.alternativeIngredientName,
        batchYieldFlOz: batchYield.batchYieldFlOz ?? null,
        evidence: changed ? {} : origin.evidence,
        definitionEdited:
          (changed && !version.baseline) ||
          batchYield.batchYieldOz != null ||
          batchYield.batchYieldFlOz != null,
      },
    ];
  });
  // An imported line's saved share of a batch ceases to establish a portion
  // when that batch changed. Re-run exact-input rules after removing stale evidence.
  const changed = new Set(
    graph
      .filter((recipe) => recipe.definitionEdited)
      .map((recipe) => recipe.id),
  );
  const clean = changed.size
    ? graph.map((recipe) => ({
        ...recipe,
        components: recipe.components.map((line) =>
          line.childId && changed.has(line.childId)
            ? {
                ...line,
                quantity: line.sourceQuantity ?? line.quantity,
                unit: line.sourceUnit ?? line.unit,
                evidence: {},
              }
            : line,
        ),
      }))
    : graph;
  // Source-specific rules expect each imported recipe to be unique. Never let
  // a duplicate recipe change the pricing of its original or a sibling copy.
  const copies = new Set(
    rows.filter((row) => row.originRecipeId).map((row) => row.id),
  );
  // Source rules can normalize a portion while enriching its price evidence.
  // An explicit measurement always wins for this line, even if its numeric
  // value happens to equal the previously estimated workbook portion.
  function applyRules(recipes: HistoryRecipe[]) {
    const result = attachAcceptedRecipeAssumptions(brand, recipes);
    if (!measured.size && !hasNestedPurchasePortion) return result;
    const graph = new Map(result.map((recipe) => [recipe.id, recipe]));
    return result.map((recipe) => ({
      ...recipe,
      components: recipe.components.map((derived) => {
        const line = measured.get(recipe.id)?.get(derived.id) ?? derived;
        const portion = line.purchasePortion;
        if (!portion || line.ingredientId === portion.ingredientId) return line;
        const child = line.childId && graph.get(line.childId);
        // A later prep revision may add other inputs, change the ingredient or
        // the allocation. Only substitute the single raw input originally reviewed.
        return child &&
          child.components.length === 1 &&
          child.components[0].ingredientId === portion.ingredientId &&
          prepFraction(recipe, line, child)?.fraction === 1
          ? line
          : { ...line, purchasePortion: null };
      }),
    }));
  }
  const applyMeasurements = (recipes: HistoryRecipe[]) =>
    applyCostMeasurements(
      brand,
      recipes,
      date,
      conversions,
      prepBatchMeasurements,
    );
  if (!copies.size) return applyMeasurements(applyRules(clean));
  const imported = clean.filter((recipe) => !copies.has(recipe.id));
  const costs = applyRules(imported);
  for (const copy of clean.filter((recipe) => copies.has(recipe.id))) {
    const originId = originals.get(copy.id)?.originRecipeId;
    const withCopy = applyRules([
      ...imported.filter((r) => r.id !== originId),
      copy,
    ]);
    costs.push(withCopy.find((r) => r.id === copy.id)!);
  }
  return applyMeasurements(costs);
}

export function applyCostMeasurements(
  brand: string,
  recipes: HistoryRecipe[],
  date: string,
  conversions: RecipeUnitConversion[],
  batches: PrepBatchMeasurement[],
) {
  const measured = applyPrepBatchMeasurements(
    applyRecipeUnitConversions(recipes, conversions, date),
    batches,
    date,
  );
  return applyNominalSauceYields(brand, measured);
}

/** After the last invoice, effective definition and measurement changes can
 * still change today's cost using the last available supplier price. */
export function costHistoryThroughDate(
  rows: CostRecipeRow[],
  measurements: IngredientMeasurement[],
  date: string,
  sourceEnd: string | undefined,
  conversions: RecipeUnitConversion[] = [],
  prepBatchMeasurements: PrepBatchMeasurement[] = [],
) {
  if (!sourceEnd) return undefined;
  if (sourceEnd >= date) return date;
  const changed = (effective: string) =>
    effective > sourceEnd && effective <= date;
  return conversions.some((c) => changed(c.effectiveDate)) ||
    prepBatchMeasurements.some((m) => changed(m.effectiveDate)) ||
    measurements.some((m) => changed(m.effectiveDate)) ||
    rows.some((row) =>
      row.versions?.some((v) => !v.baseline && changed(v.effectiveDate)),
    )
    ? date
    : sourceEnd;
}

export function datedCostHistory(
  brand: string,
  recipeId: string,
  rows: CostRecipeRow[],
  current: HistoryRecipe[],
  purchases: MonthlyPurchase[],
  loaded: boolean,
  date: string,
  options: {
    year?: CatalogPriceYear;
    sourceStart?: string;
    sourceEnd?: string;
    measurements?: IngredientMeasurement[];
    conversions?: RecipeUnitConversion[];
    prepBatchMeasurements?: PrepBatchMeasurement[];
    throughDate?: string;
    skipMonths?: boolean;
    storeIds?: string[];
  },
) {
  // There is a new graph at each distinct effective date. Price each month with
  // precisely one graph, including nested edits whose parent never changed.
  const boundaries = [
    ...new Set([
      ...rows.flatMap(
        (row) =>
          row.versions?.flatMap((v) =>
            !v.baseline && v.effectiveDate <= date ? [v.effectiveDate] : [],
          ) ?? [],
      ),
      ...[
        ...(options.conversions ?? []),
        ...(options.prepBatchMeasurements ?? []),
      ].flatMap((c) => (c.effectiveDate <= date ? [c.effectiveDate] : [])),
    ]),
  ].sort();
  const throughDate =
    options.throughDate ??
    costHistoryThroughDate(
      rows,
      options.measurements ?? [],
      date,
      options.sourceEnd,
      options.conversions,
      options.prepBatchMeasurements,
    );
  if (!boundaries.length)
    return calculateRecipeCostHistory(recipeId, current, purchases, loaded, {
      ...options,
      throughDate,
    });
  const cutoffs = ["", ...boundaries];
  const histories = cutoffs.flatMap((start, index) => {
    const end = cutoffs[index + 1];
    if (end && options.sourceStart && end <= options.sourceStart) return [];
    const graph = !end
      ? current
      : costGraphAt(
          brand,
          rows,
          start,
          options.conversions,
          options.prepBatchMeasurements,
        );
    if (!graph.some((r) => r.id === recipeId)) return [];
    return [
      calculateRecipeCostHistory(recipeId, graph, purchases, loaded, {
        ...options,
        throughDate,
        // Earlier graphs contribute store choices even when only current prices are shown.
        summaryOnly: options.skipMonths && Boolean(end),
        includeMonth: (cutoff) => cutoff >= start && (!end || cutoff < end),
      }),
    ];
  });
  const latest = histories.at(-1)!;
  const stores = [...new Set(histories.flatMap((h) => h.stores))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  return {
    ...latest,
    stores,
    histories: [null, ...stores].map((storeId) => {
      const currentScope =
        latest.histories.find((scope) => scope.storeId === storeId) ??
        calculateRecipeCostHistory(recipeId, current, purchases, loaded, {
          ...options,
          throughDate,
          storeId,
          summaryOnly: true,
        }).histories[0];
      const months = histories.flatMap(
        (h) => h.histories.find((s) => s.storeId === storeId)?.months ?? [],
      );
      return { ...currentScope, months };
    }),
  };
}
