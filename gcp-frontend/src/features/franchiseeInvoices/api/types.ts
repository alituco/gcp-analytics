export type InvoiceRecipientType = "to" | "cc";

export type InvoiceAdminRecipient = {
  id: number;
  email: string;
  recipientName: string | null;
  recipientType: InvoiceRecipientType;
  isActive: boolean;
};

export type InvoiceAdminStoreSummary = {
  storeId: number;
  storeKey: string;
  storeIdNum: number | null;
  displayName: string;
  franchiseeId: number;
  franchiseeName: string | null;
  storeIsActive: boolean;
  comp: boolean;
  inDailySalesChecklist: boolean;
  invoiceGenerationEnabled: boolean;
  invoiceEmailEnabled: boolean;
  missingSalesThreshold: number;
  willGenerateInvoice: boolean;
  willReceiveInvoiceEmails: boolean;
  recipients: InvoiceAdminRecipient[];
  royaltyRate: number | null;
  adFundRate: number | null;
  lastInvoice: {
    invoiceId: number;
    invoiceNumber: string;
    status: string;
    periodStart: string;
    periodEnd: string;
    sentAt: string | null;
    totalAmount: number;
  } | null;
};

export type FranchiseeInvoiceRunSettings = {
  brandKey: string;
  scheduleEnabled: boolean;
  scheduleFrequency: "weekly";
  scheduleDayOfWeek: number;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  recipientOverrideEmail: string | null;
  summaryRecipientEmails: string[];
  subjectLabel: string;
  missingSalesThreshold: number;
  updatedAt: string | null;
};

export type FranchiseeInvoiceSummary = {
  invoiceId: number;
  invoiceNumber: string;
  status: string;
  storeId: number | null;
  storeKey: string | null;
  storeName: string | null;
  franchiseeId: number;
  franchiseeName: string | null;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  sentAt: string | null;
  netSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  adjustmentAmount: number;
  totalAmount: number;
  balanceDue: number;
  recipients: string[];
  latestDeliveryStatus: string | null;
  warningCount: number;
  reviewReason: string | null;
  createdAt: string;
};

export type FranchiseeInvoiceDetail = FranchiseeInvoiceSummary & {
  dueDate: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  html: string | null;
  lines: Array<{
    lineId: number;
    storeId: number | null;
    storeKey: string | null;
    storeName: string | null;
    businessDate: string | null;
    lineType: string;
    feeType: string;
    description: string | null;
    transCount: number | null;
    netSalesSnapshot: number;
    grossSalesSnapshot: number;
    taxSnapshot: number;
    netSalesDelta: number;
    rateBps: number | null;
    rateEffectiveStartDate: string | null;
    rateEffectiveEndDate: string | null;
    lineAmount: number;
    sourceSalesId: number | null;
    sourceSalesSource: string | null;
    sourceSalesScrapedAt: string | null;
    metadata: Record<string, unknown>;
  }>;
  deliveries: Array<{
    deliveryId: number;
    documentId: number | null;
    status: string;
    recipientEmail: string;
    recipientName: string | null;
    emailSubject: string | null;
    provider: string | null;
    providerMessageId: string | null;
    attemptedAt: string | null;
    sentAt: string | null;
    failedAt: string | null;
    errorText: string | null;
    metadata: Record<string, unknown>;
  }>;
  documents: Array<{
    documentId: number;
    documentType: string;
    versionNo: number;
    storageUri: string;
    byteSize: number | null;
    generatedAt: string;
    metadata: Record<string, unknown>;
  }>;
};

export type InvoiceAdminStoreInvoice = {
  invoiceId: number;
  invoiceNumber: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  issueDate: string;
  dueDate: string | null;
  sentAt: string | null;
  netSalesBasis: number;
  royaltyAmount: number;
  adFundAmount: number;
  adjustmentAmount: number;
  totalAmount: number;
};

export type InvoiceAdminRatePeriod = {
  rateId: number;
  kind: "royalty" | "adFund";
  effectiveStartDate: string;
  effectiveEndDate: string;
  rateBps: number;
  rateDecimal: number;
  isCurrent: boolean;
  lastModifiedAt: string | null;
  lastModifiedByEmail: string | null;
};

export type InvoiceAdminRateAuditEntry = {
  id: number;
  kind: "royalty" | "adFund";
  action: "insert" | "update" | "truncate";
  changedAt: string;
  changedByEmail: string | null;
  oldEffectiveStartDate: string | null;
  oldEffectiveEndDate: string | null;
  oldRateBps: number | null;
  newEffectiveStartDate: string | null;
  newEffectiveEndDate: string | null;
  newRateBps: number | null;
};

export type InvoiceAdminStoreDetail = InvoiceAdminStoreSummary & {
  invoices: InvoiceAdminStoreInvoice[];
  rates: InvoiceAdminRatePeriod[];
  rateAudit: InvoiceAdminRateAuditEntry[];
};

export type InvoiceAdminResponse = {
  brandKey: string;
  syncedFromReportKey: string;
  settings: FranchiseeInvoiceRunSettings;
  counts: {
    stores: number;
    dailyChecklistStores: number;
    invoiceChecklistStores: number;
    emailReadyStores: number;
    storesMissingRecipients: number;
    storesMissingRates: number;
  };
  stores: InvoiceAdminStoreSummary[];
  recentInvoices: FranchiseeInvoiceSummary[];
};

export type InvoiceAdminStoreResponse = {
  brandKey: string;
  store: InvoiceAdminStoreDetail;
};

export type SaveInvoiceStoreConfigBody = {
  invoiceGenerationEnabled: boolean;
  invoiceEmailEnabled: boolean;
  missingSalesThreshold: number;
  recipients: Array<{
    email: string;
    recipientName: string | null;
    recipientType: InvoiceRecipientType;
  }>;
};

export type SaveInvoiceRunSettingsBody = {
  scheduleEnabled: boolean;
  scheduleDayOfWeek: number;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  recipientOverrideEmail: string | null;
  summaryRecipientEmails: string[];
  subjectLabel: string;
  missingSalesThreshold: number;
};

export type InvoiceRunSettingsResponse = {
  brandKey: string;
  settings: FranchiseeInvoiceRunSettings;
};

export type AccountingExportFund = "royalty" | "adFund" | "both";

export type AccountingExportSettings = {
  brandKey: string;
  tranIdTemplate: string;
  account: string;
  subsidiary: string;
  billCountry: string;
  updatedAt: string | null;
  customers: Array<{
    storeId: number;
    storeKey: string;
    storeName: string;
    customerName: string;
    includeInExport: boolean;
  }>;
};

export type AccountingExportSettingsResponse = {
  brandKey: string;
  settings: AccountingExportSettings;
};

export type SaveAccountingExportSettingsBody = {
  tranIdTemplate: string;
  account: string;
  subsidiary: string;
  customers: Array<{
    storeId: number;
    customerName: string;
    includeInExport: boolean;
  }>;
};

export type AccountingExportResponse = {
  ok: true;
  csv: string;
  filename: string;
  rowCount: number;
  periodStart: string;
  periodEnd: string;
  fiscalLabel: string;
};

export type GenerateInvoiceRunBody = {
  asOf: string;
  sendEmails: boolean;
  forceExisting?: boolean;
  storeId?: number | null;
};

export type GenerateInvoiceRunResponse = {
  ok: true;
  runId: number;
  triggerType: "manual" | "scheduled";
  asOf: string;
  periodStart: string;
  periodEnd: string;
  counts: {
    storesExamined: number;
    invoicesCreated: number;
    invoicesSent: number;
    skippedExisting: number;
    overriddenExisting: number;
    missingData: number;
    missingEmail: number;
    failed: number;
    pendingEmail: number;
    missingRateWarnings: number;
    invoiceLinesCreated: number;
    adjustmentLinesCreated: number;
    salesRowsExamined: number;
    adjustmentAmount: number;
  };
  invoices: FranchiseeInvoiceSummary[];
};

export type SendInvoiceTestRunBody = {
  asOf: string;
  recipientEmail: string;
  idempotencyKey: string;
  confirmation: true;
};

export type SendInvoiceTestRunAccepted = {
  ok: true;
  mode: "test";
  status: "accepted" | "running";
  testRunId: number;
  idempotencyKey: string;
  recipientEmail: string;
  asOf: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  dryRunAuditOnly: true;
};

export type SendInvoiceTestRunResponse = {
  ok: true;
  mode: "test";
  testRunId: number;
  idempotencyKey: string;
  idempotentReplay: boolean;
  recipientEmail: string;
  asOf: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  dryRunAuditOnly: true;
  counts: {
    storesExamined: number;
    invoiceEmailsPrepared: number;
    invoiceEmailsSent: number;
    missingData: number;
    missingEmail: number;
    missingRateWarnings: number;
    failed: number;
  };
  summaryEmailSent: boolean;
  accountingExports: {
    royalty: {
      status: "attached" | "empty" | "failed";
      filename: string | null;
      rowCount: number;
      error?: string;
    };
    adFund: {
      status: "attached" | "empty" | "failed";
      filename: string | null;
      rowCount: number;
      error?: string;
    };
  };
  failures: Array<{
    storeKey: string;
    detail: string;
  }>;
};

export type InvoiceDetailResponse = {
  brandKey: string;
  invoice: FranchiseeInvoiceDetail;
};

export type SaveInvoiceStoreRateBody = {
  kind: "royalty" | "adFund";
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  rate: number;
};

export type UpdateInvoiceStoreRateBody = {
  effectiveStartDate: string;
  effectiveEndDate: string;
  rate: number;
};
