import {
  applyScopedPattyCountEstimates,
  isScopedPattyRecipe,
} from "../rules/purchases/scopedPattyCountEstimates";
import { sourceWholePrepFraction } from "../rules/recipes/sourceWholePrepAllocations";

/** Reprice the current recipe definition; never claim historical recipe revisions. */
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
export type HistoryComponent = {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  ingredientId: string | null;
  ingredientSourceId?: string | null;
  sourceQuantity?: string | null;
  sourceUnit?: string | null;
  childId: string | null;
  evidence?: HistoryEvidence;
};
export type HistoryRecipe = {
  id: string;
  definitionImportId?: string;
  sourceId: string;
  name: string;
  kind: string;
  evidence?: HistoryEvidence;
  components: HistoryComponent[];
};
export type MonthlyPurchase = {
  ingredient_id: string;
  month: string;
  date?: string;
  product_id?: string;
  store_id: string;
  pack: string;
  spend: string;
  cases: string;
  costing_pack?: string | null;
  conversion_reason?: string | null;
  mapping_note?: string | null;
  conversion_confirmation?: string | null;
  scoped_patty_sku?: string;
  scoped_patty_rule?: string;
};

type Physical = { unit: string; quantity: number };
export function physicalQuantity(
  quantity: unknown,
  unit: unknown,
): Physical | null {
  if (quantity === null || quantity === undefined || quantity === "")
    return null;
  const n = Number(quantity);
  const units: Record<string, [string, number]> = {
    oz: ["lb", 1 / 16],
    lb: ["lb", 1],
    kg: ["lb", 1000 / 453.59237],
    g: ["lb", 1 / 453.59237],
    gr: ["lb", 1 / 453.59237],
    grm: ["lb", 1 / 453.59237],
    "fl oz": ["fl oz", 1],
    gal: ["fl oz", 128],
    ga: ["fl oz", 128],
    gl: ["fl oz", 128],
    fo: ["fl oz", 1],
    l: ["fl oz", 1000 / 29.5735295625],
    lt: ["fl oz", 1000 / 29.5735295625],
    ltr: ["fl oz", 1000 / 29.5735295625],
    ml: ["fl oz", 1 / 29.5735295625],
    qt: ["fl oz", 32],
    pt: ["fl oz", 16],
    ea: ["each", 1],
    ct: ["each", 1],
  };
  const conversion =
    units[
      String(unit ?? "")
        .trim()
        .toLowerCase()
    ];
  return conversion && Number.isFinite(n) && n >= 0
    ? { unit: conversion[0], quantity: n * conversion[1] }
    : null;
}
export function physicalPack(pack: string): Physical | null {
  const m =
    /^\s*(\d+(?:\.\d+)?|\.\d+)\s*[x×]\s*(\d+(?:\.\d+)?|\.\d+)\s*([a-z ]+)\s*$/i.exec(
      pack,
    );
  if (!m) return null;
  const result = physicalQuantity(Number(m[1]) * Number(m[2]), m[3]);
  return result && result.quantity > 0 ? result : null;
}
function validFraction(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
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
  if (
    child.kind === "menu" &&
    ["ea", "ct"].includes((line.unit ?? "").toLowerCase())
  )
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

export function calculateRecipeCostHistory(
  rootId: string,
  recipes: HistoryRecipe[],
  purchases: MonthlyPurchase[],
  sourceLoaded: boolean,
  options: {
    summaryOnly?: boolean;
    storeId?: string | null;
    year?: CatalogPriceYear;
    sourceStart?: string | null;
    sourceEnd?: string | null;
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
  const inputs: {
    ingredientId: string;
    componentId: string;
    name: string;
    unit: string;
    quantity: number;
  }[] = [];
  const blockers = new Set<string>();
  const componentBlockers = new Map<string, Set<string>>();
  function block(message: string, componentId: string | null) {
    blockers.add(message);
    if (componentId) {
      const existing = componentBlockers.get(componentId) ?? new Set<string>();
      existing.add(message);
      componentBlockers.set(componentId, existing);
    }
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
    const path = new Set([...visiting, id]);
    if (recipe.evidence?.baseMixOnly)
      assumptions.add(
        `${recipe.name}: base mix only; flavour additions are separate`,
      );
    for (const line of recipe.components) {
      const componentId = rootComponentId ?? line.id;
      if (validFraction(line.quantity) === 0) continue;
      if (line.ingredientId) {
        const amount = physicalQuantity(line.quantity, line.unit);
        if (!amount) {
          block(`${line.name}: portion/unit conversion missing`, componentId);
          continue;
        }
        inputs.push({
          ingredientId: line.ingredientId,
          componentId,
          name: line.name,
          unit: amount.unit,
          quantity: amount.quantity * factor,
        });
        if (line.evidence?.assumptionBased)
          componentAssumption(
            componentId,
            line.evidence?.assumptionLabel ||
              `${line.name}: saved assumption — Ops pending`,
          );
      } else if (line.childId) {
        const child = graph.get(line.childId);
        const allocation = child && prepFraction(recipe, line, child);
        if (!allocation) {
          block(
            `${line.name}: prep serving/yield conversion missing`,
            componentId,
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
  }
  expand(rootId, 1, new Set());
  const relevant = new Set(inputs.map((i) => i.ingredientId));
  const scopedPattyRecipe = isScopedPattyRecipe(root);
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
  const stores = [...new Set(rows.map((p) => p.store_id))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  function scope(storeId: string | null) {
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
      const rates = new Map<
        string,
        {
          spend: number;
          quantity: number;
          stores: Set<string>;
          dates: Set<string>;
          assumptions: Set<string>;
          confirmations: Set<string>;
        }
      >();
      const observedIngredients = new Set<string>();
      for (const selected of latest.values())
        for (const row of selected.rows) {
          observedIngredients.add(row.ingredient_id);
          const pack = physicalPack(row.costing_pack ?? row.pack),
            spend = Number(row.spend),
            cases = Number(row.cases);
          if (
            !pack ||
            !Number.isFinite(spend) ||
            !Number.isFinite(cases) ||
            spend <= 0 ||
            cases <= 0
          )
            continue;
          const key = `${row.ingredient_id}:${pack.unit}`;
          const rate = rates.get(key) ?? {
            spend: 0,
            quantity: 0,
            stores: new Set<string>(),
            dates: new Set<string>(),
            assumptions: new Set<string>(),
            confirmations: new Set<string>(),
          };
          rate.spend += spend;
          if (row.mapping_note) rate.assumptions.add(row.mapping_note);
          if (row.conversion_confirmation)
            rate.confirmations.add(row.conversion_confirmation);
          if (
            row.costing_pack &&
            row.conversion_reason &&
            /^Assumption\b/i.test(row.conversion_reason)
          )
            rate.assumptions.add(row.conversion_reason);
          rate.quantity += cases * pack.quantity;
          rate.stores.add(row.store_id);
          rate.dates.add(row.date);
          rates.set(key, rate);
        }
      const missing = new Set(blockers);
      let subtotal = 0,
        priced = 0;
      const periodStores = new Set<string>();
      const periodDates = new Set<string>();
      const periodAssumptions = new Set(assumptions);
      const lines = inputs.map((input) => {
        const rate = rates.get(`${input.ingredientId}:${input.unit}`);
        const cost = rate
          ? (input.quantity * rate.spend) / rate.quantity
          : null;
        const hasPurchases = observedIngredients.has(input.ingredientId);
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
          priceStart: dates[0] ?? null,
          priceEnd: dates.at(-1) ?? null,
          carriedForward: dates.some(
            (date) => asOf !== null && date.slice(0, 7) < asOf.slice(0, 7),
          ),
        };
      });
      const componentCosts = root.components.map((component) => {
        const componentLines = lines.filter(
          (line) => line.componentId === component.id,
        );
        const zeroQuantity = validFraction(component.quantity) === 0;
        const complete =
          !componentBlockers.has(component.id) &&
          (zeroQuantity ||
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
        return {
          componentId: component.id,
          recipeQuantity:
            component.evidence?.sourceWholePrepAllocation?.displayQuantity ??
            component.evidence?.estimatedServingAllocation?.displayQuantity ??
            component.evidence?.opsConfirmedAllocation?.displayQuantity ??
            (component.evidence?.acceptedQuantity ? component.quantity : null),
          recipeUnit:
            component.evidence?.sourceWholePrepAllocation?.displayUnit ??
            component.evidence?.estimatedServingAllocation?.displayUnit ??
            component.evidence?.opsConfirmedAllocation?.displayUnit ??
            (component.evidence?.acceptedQuantity ? component.unit : null),
          missingReason: complete
            ? null
            : componentBlockers.has(component.id)
              ? "Portion conversion needed"
              : (componentLines.find((line) => line.missingReason)
                  ?.missingReason ?? "Recipe inputs missing"),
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
      const complete = missing.size === 0 && inputs.length > 0;
      const dates = [...periodDates].sort();
      return {
        month,
        asOf,
        total: complete ? subtotal : null,
        knownSubtotal: priced ? subtotal : null,
        complete,
        pricedInputs: priced,
        requiredInputs: inputs.length + blockers.size,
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
    if (!options.summaryOnly && sourceStart !== null && sourceEnd !== null) {
      const firstMonth = sourceStart.slice(0, 7);
      const lastMonth = sourceEnd.slice(0, 7);
      for (let month = firstMonth; month <= lastMonth; ) {
        const [monthYear, monthNumber] = month.split("-").map(Number);
        const monthEnd = new Date(Date.UTC(monthYear, monthNumber, 0))
          .toISOString()
          .slice(0, 10);
        months.push(
          periodCost(month, monthEnd < sourceEnd ? monthEnd : sourceEnd),
        );
        month = new Date(Date.UTC(monthYear, monthNumber, 1))
          .toISOString()
          .slice(0, 7);
      }
    }
    return {
      storeId,
      summary: periodCost(year === null ? "latest" : String(year), sourceEnd),
      months,
    };
  }
  const scopes = options.summaryOnly
    ? [scope(options.storeId ?? null)]
    : [scope(null), ...stores.map(scope)];
  return {
    year,
    asOf: sourceEnd,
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
