export type CogsStatus = "approved" | "unmapped" | "rejected";

export type CogsUnmappedItem = {
  brandKey: string;
  sourceSystem: string;
  storeId: number;
  storeIdNum: number | null;
  storeName: string;
  itemId: string;
  buttonNameNorm: string;
  firstSeenDate: string;
  lastSeenDate: string;
  totalQtySold: number;
  totalNetSalesCents: number;
  rowCount: number;
};

export type CogsUnmappedItemsResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
  rows: CogsUnmappedItem[];
};

export type CogsItemOption = {
  id: number;
  canonicalName: string;
  category: string | null;
  isActive: boolean;
};

export type CogsItemsResponse = {
  brand: string;
  rows: CogsItemOption[];
};

export type CogsReviewCandidate = {
  itemId: string;
  buttonNameNorm: string;
  firstSeenDate: string;
  lastSeenDate: string;
  totalQtySold: number;
  totalNetSalesCents: number;
  rowCount: number;
  distinctButtonCountForItemId: number;
  isZeroSales: boolean;
};

export type CogsReviewCandidatesResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
  rows: CogsReviewCandidate[];
};

export type CogsMappedReviewRow = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  storeId: number | null;
  itemId: string | null;
  buttonName: string;
  buttonNameNorm: string;
  cogsItemId: number | null;
  status: CogsStatus;
  confidence: number | null;
  firstSeenDate: string | null;
  lastSeenDate: string | null;
  reviewedBy: number | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  totalQtySold: number;
  totalNetSalesCents: number;
};

export type CogsMappingsListResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
  rows: CogsMappedReviewRow[];
};

export type CogsMappingResponse = {
  ok: true;
  mapping: {
    id: number;
    brandKey: string;
    sourceSystem: string;
    storeId: number | null;
    itemId: string | null;
    buttonName: string;
    buttonNameNorm: string;
    cogsItemId: number | null;
    status: CogsStatus;
    confidence: number | null;
    firstSeenDate: string | null;
    lastSeenDate: string | null;
    reviewedBy: number | null;
    reviewedAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
};

export type CogsMappingsResetResponse = {
  ok: true;
  brand: string;
  sourceSystem: string;
  deletedMappings: number;
  deletedCogsFactRows: number;
};

export type CogsCostResponse = {
  ok: true;
  cost: {
    id: number;
    cogsItemId: number;
    storeId: number | null;
    costCents: number;
    effectiveStart: string;
    effectiveEnd: string | null;
    source: string;
    notes: string | null;
    createdBy: number | null;
    createdAt: string;
  };
};

export type CogsStoreDaySummary = {
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
};

export type CogsStoreDayByDay = {
  businessDate: string;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
};

export type CogsStoreDayByStore = {
  storeId: number;
  storeIdNum: number;
  storeName: string;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
};

export type CogsStoreDayResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
  summary: CogsStoreDaySummary;
  byDay: CogsStoreDayByDay[];
  byStore: CogsStoreDayByStore[];
};

export type CogsStoreItemRow = {
  storeId: number;
  storeIdNum: number;
  storeName: string;
  cogsItemId: number;
  cogsItemName: string;
  cogsItemCategory: string | null;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
  avgSalesCents: number | null;
  avgCostCents: number | null;
  grossMarginCents: number;
  grossMarginPct: number | null;
};

export type CogsStoreItemsResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeId: number;
  rows: CogsStoreItemRow[];
};

export type CogsMappingPayload = {
  sourceSystem?: string;
  storeIdNum?: number;
  itemId?: string;
  buttonName: string;
  cogsItemId?: number;
  status: CogsStatus;
  confidence?: number;
  firstSeenDate?: string;
  lastSeenDate?: string;
};

export type CogsCostPayload = {
  cogsItemId: number;
  storeIdNum?: number;
  costCents: number;
  effectiveStart: string;
  source?: string;
  notes?: string;
};
