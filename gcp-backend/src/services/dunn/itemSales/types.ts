export type ItemSelection = {
  itemId: string;
  itemName: string;
  buttonNames: string[];
};

export type ItemSalesCatalogItem = ItemSelection & {
  firstSeen: string;
  lastSeen: string;
  storeCount: number;
};

export type ItemSalesExportInput = {
  startDate: string;
  endDate: string;
  storeIds: number[];
  items: ItemSelection[];
  storeNames?: Record<number, string>;
};

export type ItemSalesDayCoverage = {
  storeId: number;
  businessDate: string;
  transactions: number;
  netSales: number;
};

export type ItemSalesDataStatus =
  | "available"
  | "missing_store_data"
  | "incomplete_item_data"
  | "unverified_item"
  | "unresolved_portion"
  | "unresolved_adjustment"
  | "source_conflict"
  | "not_yet_available";

export type ItemSalesExportRow = {
  codeSystem?: "plum" | "xformity";
  businessDate: string;
  storeId: number;
  storeName: string;
  itemId: string;
  itemName: string;
  quantity: number | null;
  netSalesCents: number | null;
  quantityReviewChecks: number | null;
  netReviewChecks: number | null;
  dataStatus: ItemSalesDataStatus;
};
