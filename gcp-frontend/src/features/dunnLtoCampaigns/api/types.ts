export type DunnLtoCampaignStatus = "draft" | "published" | "archived";

export type DunnLtoMatchDecision = "pending" | "approved" | "rejected";

export type DunnLtoIssueSeverity = "info" | "warning" | "error";

export type DunnLtoCampaignMetadata = {
  key: string;
  label: string;
  description: string;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  status: DunnLtoCampaignStatus;
  version: number;
  createdAt: string | null;
  updatedAt: string | null;
  updatedByEmail: string | null;
  publishedAt: string | null;
  publishedByEmail: string | null;
  archivedAt: string | null;
};

export type DunnLtoCampaignSummary = DunnLtoCampaignMetadata & {
  workbookItemCount: number;
  approvedItemCount: number;
  approvedPairCount: number;
  pendingItemCount: number;
  rejectedPairCount: number;
};

export type DunnLtoCampaignItem = {
  itemId: string;
  externalId: string | null;
  itemName: string;
  variation: string | null;
  exportItemName: string;
  categoryId: string | null;
  categoryName: string | null;
  newPrice: string | null;
  notes: string | null;
};

export type DunnLtoMatchEvidence = {
  firstBusinessDate: string | null;
  lastBusinessDate: string | null;
  anyRows: number;
  closedRows: number;
  anyStores: number;
  closedStores: number;
  statusValues: string[];
  observedAt: string | null;
};

export type DunnLtoCampaignMatch = {
  /** Workbook/configuration item receiving this exact POS mapping. */
  itemId: string;
  /** Exact POS item ID paired with buttonName; may differ from itemId. */
  sourceItemId: string;
  buttonName: string;
  decision: DunnLtoMatchDecision;
  notes: string | null;
  evidence: DunnLtoMatchEvidence | null;
};

export type DunnLtoCampaignDetail = {
  metadata: DunnLtoCampaignMetadata;
  items: DunnLtoCampaignItem[];
  matches: DunnLtoCampaignMatch[];
};

export type DunnLtoDiscoveryMatch = {
  itemId: string;
  buttonName: string;
  evidence: DunnLtoMatchEvidence;
};

export type DunnLtoPreflightIssue = {
  severity: DunnLtoIssueSeverity;
  code: string;
  message: string;
  itemId: string | null;
  buttonName: string | null;
};

export type DunnLtoPreflightPair = {
  itemId: string;
  buttonName: string;
  exportItemName: string;
  firstBusinessDate: string | null;
  lastBusinessDate: string | null;
  rows: number;
  stores: number;
  quantity: number;
  netSales: string;
};

export type DunnLtoPreflightResult = {
  campaignKey: string;
  version: number;
  configHash: string;
  status: "passed" | "warning" | "failed";
  generatedAt: string;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  latestCompleteDate: string | null;
  workbookItemCount: number;
  approvedItemCount: number;
  approvedPairCount: number;
  pendingItemCount: number;
  outputRows: number;
  stores: number;
  quantity: number;
  netSales: string;
  issues: DunnLtoPreflightIssue[];
  pairs: DunnLtoPreflightPair[];
};

export type DunnLtoReadiness = {
  evaluatedDate: string;
  isComplete: boolean;
  latestCompleteDate: string | null;
  evaluatedAt: string;
};

export type CreateDunnLtoCampaignBody = {
  key: string;
  label: string;
  description: string;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  cloneFromKey?: string;
};

export type SaveDunnLtoDraftBody = {
  expectedVersion: number;
  metadata: Pick<
    DunnLtoCampaignMetadata,
    "key" | "label" | "description" | "effectiveStartDate" | "effectiveEndDate"
  >;
  items: DunnLtoCampaignItem[];
  matches: DunnLtoCampaignMatch[];
};

export type DiscoverDunnLtoMatchesBody = {
  itemIds: string[];
  startDate: string;
  endDate: string;
};

export type PreflightDunnLtoCampaignBody = {
  expectedVersion: number;
};

export type PublishDunnLtoCampaignBody = {
  expectedVersion: number;
  reason: string;
};

export type ArchiveDunnLtoCampaignBody = {
  expectedVersion: number;
  reason: string;
};
