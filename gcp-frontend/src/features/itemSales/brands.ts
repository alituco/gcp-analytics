import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";

export type ItemSalesBrand = AnalyticsBrand;

export const ITEM_SALES_BRANDS = {
  dunn_brothers: {
    label: "Dunn Brothers",
    apiRoot: "/api/dunn/item-sales",
    filenamePrefix: "Dunn_Brothers",
    minDate: "2026-01-19",
  },
  rusty_taco: {
    label: "Rusty Taco",
    apiRoot: "/api/rusty/item-sales",
    filenamePrefix: "Rusty_Taco",
    minDate: "2024-01-19",
  },
} satisfies Record<
  ItemSalesBrand,
  {
    label: string;
    apiRoot: string;
    filenamePrefix: string;
    minDate: string;
  }
>;
