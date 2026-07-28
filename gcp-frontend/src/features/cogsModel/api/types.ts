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
  catalogVersion: string;
  isActive: boolean;
};

export type CogsItemsResponse = {
  brand: string;
  catalogVersion: string;
  rows: CogsItemOption[];
};

export type CogsReviewCandidate = {
  itemId: string;
  buttonNameNorm: string;
  firstSeenDate: string;
  lastSeenDate: string;
  totalQtySold: number;
  totalNetSalesCents: number;
  totalRawNetSalesCents: number;
  totalAttributedNetSalesCents: number;
  rowCount: number;
  distinctButtonCountForItemId: number;
  isZeroSales: boolean;
  isStandalone: boolean;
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
  totalRawNetSalesCents: number;
  totalAttributedNetSalesCents: number;
  isStandalone: boolean;
};

export type CogsMappingsListResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeIds: number[];
  rows: CogsMappedReviewRow[];
};

export type CogsMappingNote = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  itemId: string | null;
  buttonNameNorm: string;
  note: string;
  updatedBy: number | null;
  updatedAt: string;
  createdAt: string;
};

export type CogsMappingNotesResponse = {
  brand: string;
  sourceSystem: string;
  rows: CogsMappingNote[];
};

export type CogsMappingNoteResponse = {
  ok: true;
  note: CogsMappingNote | null;
};

export type CogsAttributionExclusion = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  itemId: string | null;
  buttonNameNorm: string;
  reason: string | null;
  updatedBy: number | null;
  updatedAt: string;
  createdAt: string;
};

export type CogsAttributionExclusionsResponse = {
  brand: string;
  sourceSystem: string;
  rows: CogsAttributionExclusion[];
};

export type CogsAttributionExclusionPayload = {
  sourceSystem?: string;
  itemId?: string;
  buttonName: string;
  reason?: string;
};

export type CogsAttributionExclusionResponse = {
  ok: true;
  exclusion: CogsAttributionExclusion;
};

export type CogsAttributionExclusionDeleteResponse = {
  ok: true;
  deleted: number;
};

export type CogsComboParent = {
  id: number;
  brandKey: string;
  sourceSystem: string;
  itemId: string | null;
  buttonNameNorm: string;
  reason: string | null;
  updatedBy: number | null;
  updatedAt: string;
  createdAt: string;
};

export type CogsComboParentsResponse = {
  brand: string;
  sourceSystem: string;
  rows: CogsComboParent[];
};

export type CogsComboParentPayload = {
  sourceSystem?: string;
  itemId?: string;
  buttonName: string;
  reason?: string;
};

export type CogsComboParentResponse = {
  ok: true;
  comboParent: CogsComboParent;
};

export type CogsComboParentDeleteResponse = {
  ok: true;
  deleted: number;
};

export type CogsMappingReceiptExample = {
  receiptKey: string;
  businessDate: string;
  storeIdNum: number;
  storeName: string | null;
  matchedQty: number;
  matchedNetSalesCents: number;
  matchedAttributedNetSalesCents: number;
  matchedComboParentNetSalesCents?: number | null;
  matchedComboSharePct?: number | null;
  orderType: string | null;
  checkTs: string | null;
};

export type CogsMappingReceiptExamplesResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  itemId: string | null;
  buttonNameNorm: string;
  storeIds: number[];
  rows: CogsMappingReceiptExample[];
};

export type CogsComboItemReceiptExamplesResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  cogsItemId: number;
  storeIds: number[];
  rows: CogsMappingReceiptExample[];
};

export type CogsReceiptLine = {
  itemId: string;
  buttonName: string;
  buttonNameNorm: string;
  qty: number;
  netSalesCents: number;
};

export type CogsReceiptRawRow = Record<string, string | null>;

export type CogsReceiptDetail = {
  receiptKey: string;
  businessDate: string;
  storeIdNum: number;
  storeName: string | null;
  orderType: string | null;
  checkTs: string | null;
  totalQty: number;
  totalNetSalesCents: number;
  lines: CogsReceiptLine[];
  rawRows: CogsReceiptRawRow[];
};

export type CogsReceiptDetailsResponse = {
  brand: string;
  sourceSystem: string;
  businessDate: string;
  storeId: number;
  receiptKey: string;
  receipt: CogsReceiptDetail | null;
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

export type CogsLinkMappingsResponse = {
  ok: true;
  brand: string;
  sourceSystemFrom: string;
  sourceSystemTo: string;
  sourceCogsItemId: number;
  targetCogsItemId: number;
  sourceRows: number;
  copiedRows: number;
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
  rawNetSalesCents: number;
  attributedNetSalesCents: number;
  comboQtySold: number;
  comboAttributedNetSalesCents: number;
  comboAvgSalesCents: number | null;
  cogsCents: number;
  foodCostPct: number | null;
  avgSalesCents: number | null;
  avgCostCents: number | null;
  grossMarginCents: number;
  grossMarginPct: number | null;
  dbSellingPriceCents: number | null;
  dbCostCents: number | null;
};

export type CogsStoreItemsResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  storeId: number;
  rows: CogsStoreItemRow[];
};

export type CogsItemSummary = {
  cogsItemId: number;
  qtySold: number;
  salesCents: number;
  cogsCents: number;
  foodCostPct: number | null;
  avgSalesCents: number | null;
  avgCostCents: number | null;
  dbSellingPriceCents: number | null;
  dbCostCents: number | null;
  grossMarginCents: number;
  grossMarginPct: number | null;
};

export type CogsItemSummaryResponse = {
  brand: string;
  sourceSystem: string;
  startDate: string;
  endDate: string;
  cogsItemId: number;
  storeIds: number[];
  summary: CogsItemSummary;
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

export type CogsMappingNotePayload = {
  sourceSystem?: string;
  itemId?: string;
  buttonName: string;
  note: string;
};

export type CogsCostPayload = {
  cogsItemId: number;
  storeIdNum?: number;
  costCents: number;
  effectiveStart: string;
  source?: string;
  notes?: string;
};

export type CogsSalesSyncSettings = {
  brandKey: string;
  scheduleEnabled: boolean;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  lookbackDays: number;
  alertRecipients: string[];
  updatedAt: string;
};

export type CogsSalesSyncRun = {
  id: number;
  brandKey: string;
  triggerType: "manual" | "scheduled" | "backfill";
  status: "pending" | "running" | "succeeded" | "failed";
  targetStartDate: string;
  targetEndDate: string;
  rawRows: number;
  parsedRows: number;
  upsertRows: number;
  affectedRows: number;
  requestedByEmail: string | null;
  errorText: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type CogsSalesSyncAdminResponse = {
  settings: CogsSalesSyncSettings;
  nextRunAt: string | null;
  coverage: {
    minBusinessDate: string | null;
    maxBusinessDate: string | null;
    lastLoadedAt: string | null;
    factRows: number;
    stores: number;
  };
  activeRun: CogsSalesSyncRun | null;
  recentRuns: CogsSalesSyncRun[];
};
