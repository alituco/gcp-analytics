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
  invoiceEmailEnabled: boolean;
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
  counts: {
    stores: number;
    dailyChecklistStores: number;
    emailReadyStores: number;
    storesMissingRecipients: number;
    storesMissingRates: number;
  };
  stores: InvoiceAdminStoreSummary[];
};

export type InvoiceAdminStoreResponse = {
  brandKey: string;
  store: InvoiceAdminStoreDetail;
};

export type SaveInvoiceStoreConfigBody = {
  invoiceEmailEnabled: boolean;
  recipients: Array<{
    email: string;
    recipientName: string | null;
    recipientType: InvoiceRecipientType;
  }>;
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
