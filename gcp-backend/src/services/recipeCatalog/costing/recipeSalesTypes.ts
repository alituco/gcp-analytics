import type { MealBreakdown } from "./recipeSales";

export type RecipeSalesResult = {
  status: "ready" | "no_sales" | "prep_recipe" | "not_available";
  currency: "USD";
  recipe: { recipeId: string; sourceId: string; name: string; kind: string };
  metadata: {
    salesStoreId: string;
    salesStoreName: string;
    salesStores: {
      id: string;
      name: string;
      startDate: string;
      endDate: string;
      partialDates: string[];
    }[];
    availableStart: string | null;
    availableEnd: string | null;
    startDate: string | null;
    endDate: string | null;
    partialDates: string[];
    finalDayPartial: boolean;
    receiptImportId: string | null;
    posCatalogVersion: string | null;
  };
  costBasis: {
    purchasingLocationId: string | null;
    asOf: string | null;
    purchaseStart: string | null;
    purchaseEnd: string | null;
    label: string;
    scope: string;
  };
  sales: {
    receipts: number;
    signedUnits: number;
    netSales: number;
    averageNetSellingPrice: number | null;
  };
  priced: {
    receipts: number;
    signedUnits: number;
    netSales: number;
    averageNetSellingPrice: number | null;
    totalIngredientCost: number | null;
    averageMealCost: number | null;
    foodCostPct: number | null;
    estimatedIngredientMargin: number | null;
    estimatedIngredientMarginPct: number | null;
    netSalesCoveragePct: number | null;
    incompleteReceipts: number;
  };
  breakdown: MealBreakdown[];
  gaps: { reason: string; posId: string; name: string; receipts: number }[];
  assumptions: string[];
  opsConfirmations: string[];
};
