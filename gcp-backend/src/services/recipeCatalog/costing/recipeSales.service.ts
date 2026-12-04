import { pool } from "../../../config/db";
import {
  getRecipeSalesHeader,
  getRecipeSalesSources,
  getRecipeSalesReceipts,
} from "../../../repositories/recipeCatalogSales.repo";
import { listCatalogPosRecipeMappings } from "../../../repositories/recipeCatalogPosMappings.repo";
import { getCatalogMealRecipePrices } from "../../../repositories/recipeCatalogCostHistory.repo";
import { calculateRecipeSales } from "./recipeSales";
import { posItemKey } from "../pos/importPosMappings";
import type { RecipeSalesResult } from "./recipeSalesTypes";

export class RecipeSalesValidationError extends Error {}
function day(value: string | undefined, label: string) {
  if (value === undefined) return;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    throw new RecipeSalesValidationError(`Invalid ${label}. Use YYYY-MM-DD.`);
}
export async function getRecipeSales(
  brandKey: string,
  recipeId: string,
  options: {
    salesStoreId?: string;
    startDate?: string;
    endDate?: string;
    purchasingLocationId?: string;
    asOf?: string;
  } = {},
): Promise<RecipeSalesResult | null> {
  day(options.asOf, "pricing date");
  day(options.startDate, "start date");
  day(options.endDate, "end date");
  const [recipe, sources] = await Promise.all([
    getRecipeSalesHeader(brandKey, recipeId),
    getRecipeSalesSources(brandKey),
  ]);
  if (!recipe) return null;
  const salesStoreId = options.salesStoreId ?? "402";
  const source = sources.find((row) => row.storeId === salesStoreId);
  if (!source && options.salesStoreId && sources.length)
    throw new RecipeSalesValidationError(
      "No imported sales are available for this sales store.",
    );
  const startDate = options.startDate ?? source?.startDate ?? null,
    endDate = options.endDate ?? source?.endDate ?? null;
  if (
    source &&
    startDate &&
    endDate &&
    (startDate < source.startDate ||
      endDate > source.endDate ||
      startDate > endDate)
  )
    throw new RecipeSalesValidationError(
      `Choose dates from ${source.startDate} through ${source.endDate}.`,
    );
  const empty = calculateRecipeSales({
    recipeId,
    groups: [],
    mappings: [],
    recipes: [],
    prices: new Map(),
  });
  const result: RecipeSalesResult = {
    status: source ? "no_sales" : "not_available",
    currency: "USD",
    recipe,
    metadata: {
      salesStoreId,
      salesStoreName:
        source?.name ??
        (salesStoreId === "402" ? "Rockwall #356" : `Store ${salesStoreId}`),
      salesStores: sources.map((row) => ({
        id: row.storeId,
        name: row.name,
        startDate: row.startDate,
        endDate: row.endDate,
        partialDates: row.partialDates,
      })),
      availableStart: source?.startDate ?? null,
      availableEnd: source?.endDate ?? null,
      startDate,
      endDate,
      partialDates:
        source?.partialDates.filter(
          (date) =>
            (!startDate || date >= startDate) && (!endDate || date <= endDate),
        ) ?? [],
      finalDayPartial: Boolean(
        endDate && source?.partialDates.includes(endDate),
      ),
      receiptImportId: source?.id ?? null,
      posCatalogVersion: source?.sourceVersion ?? null,
    },
    costBasis: {
      purchasingLocationId: options.purchasingLocationId ?? null,
      asOf: null,
      purchaseStart: null,
      purchaseEnd: null,
      label:
        "Theoretical ingredient cost using recipe quantities and purchase prices as of the pricing date.",
      scope:
        "Nominal recipe plus selected sides/drinks. Topping additions, removals, substitutions and shake flavours are excluded. Packaging only when explicitly listed in a recipe.",
    },
    ...empty,
  };
  if (recipe.kind === "prep") {
    result.status = "prep_recipe";
    return result;
  }
  if (!source || !startDate || !endDate) return result;
  const [groups, mappings] = await Promise.all([
    getRecipeSalesReceipts(brandKey, recipeId, source, startDate, endDate),
    listCatalogPosRecipeMappings(pool, {
      brandKey,
      sourceSystem: source.sourceSystem,
      storeId: source.storeId,
      sourceVersion: source.sourceVersion,
    }),
  ]);
  if (!groups.length) return result;
  const usedKeys = new Set(
    groups.flatMap((group) => [
      posItemKey(group),
      ...group.choices.map(posItemKey),
    ]),
  );
  const priceIds = [
    ...new Set([
      recipeId,
      ...mappings.flatMap((mapping) =>
        mapping.recipeId && usedKeys.has(posItemKey(mapping))
          ? [mapping.recipeId]
          : [],
      ),
    ]),
  ];
  const prices = await getCatalogMealRecipePrices(
    brandKey,
    priceIds,
    options.purchasingLocationId,
    options.asOf,
  );
  const calculated = calculateRecipeSales({
    recipeId,
    groups,
    mappings,
    recipes: prices.recipes,
    prices: prices.prices,
  });
  return {
    ...result,
    ...calculated,
    status: calculated.sales.receipts
      ? "ready"
      : groups.length
        ? "not_available"
        : "no_sales",
    costBasis: {
      ...result.costBasis,
      asOf: prices.asOf,
      purchaseStart: prices.purchaseStart,
      purchaseEnd: prices.purchaseEnd,
    },
  };
}
