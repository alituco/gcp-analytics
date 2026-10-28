import type { HistoryRecipe } from "./recipeCostHistory";
import { posItemKey } from "../pos/importPosMappings";
import {
  posMappingAppliesToReceipt,
  type StoredPosRecipeMapping,
} from "../../../repositories/recipeCatalogPosMappings.repo";

export type MealRecipePrice = {
  complete: boolean;
  total: number | null;
  knownSubtotal: number | null;
  componentCosts: {
    componentId: string;
    complete: boolean;
    cost: number | null;
  }[];
  assumptions: string[];
  opsConfirmations: string[];
};
export type ReceiptChoice = {
  posId: string;
  name: string;
  role: "side" | "drink";
  contextKey: string;
  signedQuantity: number;
  journal: string;
};
export type RecipeReceipt = {
  id: string;
  brandKey: string;
  sourceSystem: string;
  storeId: string;
  businessDate: string;
  posId: string;
  name: string;
  role: StoredPosRecipeMapping["role"];
  contextKey: string;
  signedQuantity: number;
  netSalesCents: number;
  choices: ReceiptChoice[];
};
export type MealBreakdown = {
  kind: "base" | "side" | "drink" | "default_offset";
  recipeId: string;
  sourceId: string;
  name: string;
  signedQuantity: number;
  unitCost: number;
  knownCost: number;
  complete: boolean;
  assumptionBased: boolean;
  opsConfirmed: boolean;
};

// These are exact source meal signatures, not guessed universal meal defaults.
const DEFAULTS: Record<
  string,
  Partial<
    Record<
      "side" | "drink",
      {
        sourceId: string;
        quantity: number;
        unit: string;
        kind: "ingredient" | "recipe";
      }
    >
  >
> = {
  "936": {
    side: { sourceId: "1093", quantity: 12.6, unit: "oz", kind: "ingredient" },
    drink: {
      sourceId: "2030",
      quantity: 1,
      unit: "20 OZ FOUNTAIN",
      kind: "recipe",
    },
  },
  "75": {
    side: { sourceId: "1093", quantity: 3.15, unit: "oz", kind: "ingredient" },
    drink: {
      sourceId: "2032",
      quantity: 1,
      unit: "12 OZ FOUNTAIN",
      kind: "recipe",
    },
  },
  "77": {
    side: { sourceId: "1093", quantity: 3.15, unit: "oz", kind: "ingredient" },
    drink: {
      sourceId: "2032",
      quantity: 1,
      unit: "12 OZ FOUNTAIN",
      kind: "recipe",
    },
  },
  "79": {
    side: { sourceId: "1093", quantity: 3.15, unit: "oz", kind: "ingredient" },
    drink: {
      sourceId: "2032",
      quantity: 1,
      unit: "12 OZ FOUNTAIN",
      kind: "recipe",
    },
  },
  "1005": {
    side: { sourceId: "1093", quantity: 37.8, unit: "oz", kind: "ingredient" },
  },
};
const rounded = (n: number) => Number(n.toFixed(8));
const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

export function calculateRecipeSales(input: {
  recipeId: string;
  groups: RecipeReceipt[];
  mappings: StoredPosRecipeMapping[];
  recipes: HistoryRecipe[];
  prices: Map<string, MealRecipePrice>;
}) {
  const definitions = new Map(
    input.recipes.map((recipe) => [recipe.id, recipe]),
  );
  const byKey = new Map(
    input.mappings.map((mapping) => [posItemKey(mapping), mapping]),
  );
  const bySource = new Map(
    input.recipes.map((recipe) => [recipe.id, recipe.sourceId]),
  );
  const resolve = (
    group: RecipeReceipt,
    row: Pick<RecipeReceipt, "posId" | "name" | "role" | "contextKey">,
  ) => {
    const mapping = byKey.get(posItemKey(row));
    const definition = mapping?.recipeId
      ? definitions.get(mapping.recipeId)
      : undefined;
    if (
      definition?.definitionImportId &&
      definition.definitionImportId !== mapping?.definitionImportId
    )
      return null;
    return mapping &&
      posMappingAppliesToReceipt(mapping, {
        ...row,
        brandKey: group.brandKey,
        sourceSystem: group.sourceSystem,
        storeId: group.storeId,
        businessDate: group.businessDate,
      })
      ? mapping.recipeId
      : null;
  };
  const gaps = new Map<
    string,
    { reason: string; posId: string; name: string; receipts: number }
  >();
  const ledger = new Map<string, MealBreakdown>();
  const assumptions = new Set<string>(),
    confirmations = new Set<string>();
  let receipts = 0,
    signedUnits = 0,
    netSalesCents = 0,
    completeReceipts = 0,
    completeUnits = 0,
    completeSalesCents = 0,
    ingredientCost = 0;
  const gap = (
    group: RecipeReceipt,
    reason: string,
    row: { posId: string; name: string } = group,
  ) => {
    const key = JSON.stringify([reason, row.posId, row.name]);
    const old = gaps.get(key) ?? {
      reason,
      posId: row.posId,
      name: row.name,
      receipts: 0,
    };
    old.receipts++;
    gaps.set(key, old);
  };
  for (const group of input.groups) {
    const rootId = resolve(group, group);
    if (rootId !== input.recipeId) {
      gap(group, "Root mapping unavailable or stale");
      continue;
    }
    receipts++;
    signedUnits += group.signedQuantity;
    netSalesCents += group.netSalesCents;
    const definition = definitions.get(rootId),
      base = input.prices.get(rootId);
    let complete = Boolean(definition && base?.complete && base.total !== null);
    const terms: MealBreakdown[] = [];
    const term = (
      id: string,
      quantity: number,
      kind: MealBreakdown["kind"],
      unitOverride?: number,
      nameOverride?: string,
    ) => {
      const price = input.prices.get(id),
        recipe = definitions.get(id);
      const unit = unitOverride ?? price?.total;
      if (
        !recipe ||
        unit === null ||
        unit === undefined ||
        !Number.isFinite(unit)
      ) {
        complete = false;
        return;
      }
      terms.push({
        kind,
        recipeId: id,
        sourceId: recipe.sourceId,
        name: nameOverride ?? recipe.name,
        signedQuantity: quantity,
        unitCost: unit,
        knownCost: quantity * unit,
        complete: true,
        assumptionBased: Boolean(price?.assumptions.length),
        opsConfirmed: Boolean(price?.opsConfirmations.length),
      });
    };
    if (complete) term(rootId, group.signedQuantity, "base");
    else gap(group, "Recipe ingredients are not fully priced");
    const hasSourceDefaults =
      group.brandKey === "mooyah" &&
      Boolean(definition && DEFAULTS[definition.sourceId]);
    const defaults =
      hasSourceDefaults && definition ? DEFAULTS[definition.sourceId]! : {};
    const handled = new Set<string>(),
      seen = new Set<string>();
    const choices = group.choices.filter((choice) => {
      if (!["side", "drink"].includes(choice.role)) return false;
      if (seen.has(choice.journal)) {
        complete = false;
        gap(group, "Duplicate physical choice", choice);
        return false;
      }
      seen.add(choice.journal);
      return true;
    });
    if (group.role === "combo" && !hasSourceDefaults)
      for (const role of ["side", "drink"] as const)
        if (!choices.some((choice) => choice.role === role)) {
          complete = false;
          gap(group, `Combo ${role} was not observed`);
        }
    for (const role of ["side", "drink"] as const) {
      const expected = defaults[role];
      if (!expected || !definition) continue;
      const selected = choices.filter((choice) => choice.role === role);
      if (!selected.length) continue;
      selected.forEach((choice) => handled.add(choice.journal));
      const selectedRecipes = selected.map((choice) => ({
        choice,
        id: resolve(group, choice),
      }));
      const quantitiesMatch =
        Math.abs(
          selected.reduce((sum, choice) => sum + choice.signedQuantity, 0) -
            group.signedQuantity,
        ) < 1e-8 &&
        selected.every(
          (choice) =>
            !choice.signedQuantity ||
            !group.signedQuantity ||
            Math.sign(choice.signedQuantity) ===
              Math.sign(group.signedQuantity),
        );
      if (!quantitiesMatch) {
        complete = false;
        gap(group, "Choice quantities do not cover the included default");
        continue;
      }
      if (
        selectedRecipes.some(
          ({ id }) =>
            !id ||
            !input.prices.get(id)?.complete ||
            input.prices.get(id)?.total == null,
        )
      ) {
        complete = false;
        gap(group, "Selected replacement is unmapped or unpriced");
        continue;
      }
      const components = definition.components.filter((component) => {
        const sid =
          component.ingredientSourceId ??
          (component.childId ? bySource.get(component.childId) : undefined);
        return (
          sid === expected.sourceId &&
          (expected.kind === "recipe"
            ? Boolean(component.childId)
            : Boolean(component.ingredientId)) &&
          Math.abs(
            Number(component.sourceQuantity ?? component.quantity) -
              expected.quantity,
          ) < 1e-8 &&
          (component.sourceUnit ?? component.unit) === expected.unit
        );
      });
      const offset =
        components.length === 1
          ? base?.componentCosts.find(
              (component) => component.componentId === components[0]!.id,
            )
          : undefined;
      if (
        !offset?.complete ||
        offset.cost === null ||
        offset.cost === undefined
      ) {
        complete = false;
        gap(group, "Included default definition or price needs review");
        continue;
      }
      term(
        rootId,
        -group.signedQuantity,
        "default_offset",
        offset.cost,
        `Included ${role} — removed once`,
      );
      selectedRecipes.forEach(({ choice, id }) =>
        term(id!, choice.signedQuantity, role),
      );
    }
    for (const choice of choices) {
      if (handled.has(choice.journal)) continue;
      if (
        group.signedQuantity &&
        choice.signedQuantity &&
        Math.sign(group.signedQuantity) !== Math.sign(choice.signedQuantity)
      ) {
        complete = false;
        gap(group, "Parent and choice signs disagree", choice);
        continue;
      }
      const id = resolve(group, choice),
        price = id ? input.prices.get(id) : undefined;
      if (!id || !price?.complete || price.total === null) {
        complete = false;
        gap(group, "Selected side/drink is unmapped or unpriced", choice);
        continue;
      }
      if (id === rootId) {
        complete = false;
        gap(group, "Choice duplicates the root identity", choice);
        continue;
      }
      term(id, choice.signedQuantity, choice.role);
    }
    if (!complete) continue;
    completeReceipts++;
    completeUnits += group.signedQuantity;
    completeSalesCents += group.netSalesCents;
    for (const entry of terms) {
      ingredientCost += entry.knownCost;
      const key = JSON.stringify([
        entry.kind,
        entry.recipeId,
        entry.name,
        entry.unitCost,
      ]);
      const old = ledger.get(key);
      if (old) {
        old.signedQuantity += entry.signedQuantity;
        old.knownCost += entry.knownCost;
      } else ledger.set(key, { ...entry });
      const price = input.prices.get(entry.recipeId);
      price?.assumptions.forEach((value) => assumptions.add(value));
      price?.opsConfirmations.forEach((value) => confirmations.add(value));
    }
  }
  const netSales = netSalesCents / 100,
    pricedSales = completeSalesCents / 100;
  const available = completeReceipts > 0;
  return {
    sales: {
      receipts,
      signedUnits: rounded(signedUnits),
      netSales,
      averageNetSellingPrice: ratio(netSales, signedUnits),
    },
    priced: {
      receipts: completeReceipts,
      signedUnits: rounded(completeUnits),
      netSales: pricedSales,
      averageNetSellingPrice: ratio(pricedSales, completeUnits),
      totalIngredientCost: available ? rounded(ingredientCost) : null,
      averageMealCost: available ? ratio(ingredientCost, completeUnits) : null,
      foodCostPct:
        available && pricedSales > 0 && completeUnits > 0
          ? (ingredientCost / pricedSales) * 100
          : null,
      estimatedIngredientMargin:
        available && pricedSales > 0 && completeUnits > 0
          ? rounded(pricedSales - ingredientCost)
          : null,
      estimatedIngredientMarginPct:
        available && pricedSales > 0 && completeUnits > 0
          ? ((pricedSales - ingredientCost) / pricedSales) * 100
          : null,
      netSalesCoveragePct: ratio(pricedSales * 100, netSales),
      incompleteReceipts: receipts - completeReceipts,
    },
    breakdown: [...ledger.values()].map((entry) => ({
      ...entry,
      signedQuantity: rounded(entry.signedQuantity),
      knownCost: rounded(entry.knownCost),
    })),
    gaps: [...gaps.values()],
    assumptions: [...assumptions],
    opsConfirmations: [...confirmations],
  };
}
