export type DbacSource = "all" | "shop" | "subscriptions" | "draft_orders";
export type DbacBusinessChannel =
  | "ecomm"
  | "wholesale"
  | "fh_roasted"
  | "cpg"
  | "unclassified";
export type DbacComparison = "prior" | "yoy";
export type DbacFiscalHorizon = "period" | "quarter" | "year";
export type DbacPayment =
  | "paid"
  | "pending"
  | "authorized"
  | "partially_paid"
  | "partially_refunded"
  | "refunded"
  | "voided"
  | "unknown";
export type DbacFilters = {
  workbookHistory?: boolean;
  invoiceValues?: boolean;
  fiscalPeriod?: string;
  fiscalHorizon?: DbacFiscalHorizon;
  dateBasis?: "invoice" | "sales";
  start: string;
  end: string;
  comparison: DbacComparison;
  source: DbacSource;
  payments: DbacPayment[];
  businessChannel?: "all" | DbacBusinessChannel;
};
export type DbacTotals = {
  orders: number;
  activityOrders?: number;
  quantity: number | null;
  netSales: number | null;
  invoiceSales?: number | null;
  invoiceFreight?: number | null;
  invoiceAdjustment?: number | null;
  invoiceAdjustmentAdded?: number | null;
  invoiceAdjustmentReversed?: number | null;
  missingInvoiceOrders?: number;
  missingFreightOrders?: number;
  grossSales: number | null;
  discounts: number | null;
  refunds: number | null;
  shipping: number | null;
  tax: number | null;
  totalSales: number | null;
  /** Average initial product value after discounts and reporting adjustments for placed orders; excludes shipping, tax and later activity. */
  aov: number | null;
  duties?: number | null;
  fees?: number | null;
};
export type DbacPoint = {
  date: string;
  comparisonDate: string | null;
  netSales: number | null;
  invoiceSales?: number | null;
  invoiceFreight?: number | null;
  invoiceAdjustment?: number | null;
  missingInvoiceOrders?: number;
  missingFreightOrders?: number;
  shipping?: number | null;
  quantity: number | null;
  orders: number;
  comparisonNetSales: number | null;
  comparisonInvoiceSales?: number | null;
  comparisonInvoiceAdjustment?: number | null;
  comparisonMissingInvoiceOrders?: number;
  comparisonInvoiceFreight?: number | null;
  comparisonShipping?: number | null;
  comparisonQuantity: number | null;
  comparisonOrders: number | null;
};
export type DbacItemPoint = {
  date: string;
  comparisonDate: string | null;
  netSales: number | null;
  quantity: number | null;
  comparisonNetSales: number | null;
  comparisonQuantity: number | null;
};
export type DbacItemChannel = {
  channel: DbacBusinessChannel;
  quantity: number | null;
  netSales: number | null;
  comparisonQuantity: number | null;
  comparisonNetSales: number | null;
};
export type DbacItem = {
  id: string;
  productId: string | null;
  variantId: string | null;
  sku: string | null;
  title: string;
  variantTitle: string | null;
  quantity: number | null;
  netSales: number | null;
  comparisonQuantity: number | null;
  comparisonNetSales: number | null;
  series: DbacItemPoint[];
  channels?: DbacItemChannel[];
};
export type DbacSourcePoint = {
  date: string;
  comparisonDate: string | null;
  netSales: number | null;
  invoiceSales?: number | null;
  invoiceFreight?: number | null;
  invoiceAdjustment?: number | null;
  missingInvoiceOrders?: number;
  missingFreightOrders?: number;
  shipping?: number | null;
  comparisonNetSales: number | null;
  comparisonInvoiceSales?: number | null;
  comparisonInvoiceAdjustment?: number | null;
  comparisonMissingInvoiceOrders?: number;
  comparisonInvoiceFreight?: number | null;
  comparisonShipping?: number | null;
};
export type DbacSourceSummary = {
  source: "shop" | "subscriptions" | "draft_orders" | "other" | "unavailable";
  label: string;
  orders: number;
  grossSales: number | null;
  discounts: number | null;
  refunds: number | null;
  netSales: number | null;
  invoiceSales?: number | null;
  invoiceFreight?: number | null;
  invoiceAdjustment?: number | null;
  invoiceAdjustmentAdded?: number | null;
  invoiceAdjustmentReversed?: number | null;
  missingInvoiceOrders?: number;
  missingFreightOrders?: number;
  shipping?: number | null;
  aov: number | null;
  share: number | null;
  comparisonNetSales: number | null;
  comparisonInvoiceSales?: number | null;
  comparisonInvoiceAdjustment?: number | null;
  comparisonInvoiceAdjustmentAdded?: number | null;
  comparisonInvoiceAdjustmentReversed?: number | null;
  comparisonMissingInvoiceOrders?: number;
  comparisonInvoiceFreight?: number | null;
  comparisonShipping?: number | null;
  comparisonShare: number | null;
  series: DbacSourcePoint[];
};
export type DbacSalesResponse = {
  financialBasis?: "sales_events" | "order_snapshots";
  brand: "dunn_brothers";
  shopDomain: string;
  timezone: string;
  currency: string | null;
  filters: DbacFilters;
  current: DbacTotals;
  comparison: DbacTotals | null;
  comparisonPeriod: { start: string; end: string } | null;
  itemComparisonPeriod: { start: string; end: string } | null;
  series: DbacPoint[];
  sources: DbacSourceSummary[];
  channels?: (Omit<DbacSourceSummary, "source"> & {
    channel: DbacBusinessChannel;
  })[];
  items: DbacItem[];
  updatedAt: string | null;
  coverage: {
    invoiceDateFallbackOrders?: number;
    firstOrderDate: string | null;
    lastOrderDate: string | null;
    comparisonAvailable: boolean;
    itemComparisonAvailable: boolean;
    financialComplete?: boolean;
    comparisonFinancialComplete?: boolean;
    itemComparisonFinancialComplete?: boolean;
    missingFinancialOrders?: number;
    missingComparisonFinancialOrders?: number;
    missingItemComparisonFinancialOrders?: number;
  };
  capabilities: {
    sourceFiltering: boolean;
    paymentFiltering: boolean;
    refunds: boolean;
    itemNetSales: boolean;
    channelMapping?: boolean;
    invoiceValues?: boolean;
  };
  warnings: string[];
};
export type DbacOrder = {
  reportingDate?: string;
  dateBasis?: "invoice" | "planned" | "entered" | "order";
  id: string;
  name: string;
  date: string;
  source: "shop" | "subscriptions" | "draft_orders" | "other" | "unavailable";
  sourceName: string | null;
  paymentStatus: DbacPayment;
  fulfillmentStatus: string | null;
  subtotal: number | null;
  discounts: number | null;
  shipping: number | null;
  tax: number | null;
  refunds: number | null;
  netSales: number | null;
  invoiceSales?: number | null;
  invoiceFreight?: number | null;
  invoiceAdjustment?: number | null;
  invoiceAdjustmentAdded?: number | null;
  invoiceAdjustmentReversed?: number | null;
  missingInvoiceOrders?: number;
  missingFreightOrders?: number;
  totalSales: number | null;
  currency: string | null;
  quantity: number | null;
  grossSales?: number | null;
  financialComplete?: boolean;
  placedInPeriod?: boolean;
  businessChannel?: DbacBusinessChannel;
  accountName?: string | null;
};
export type DbacOrdersResponse = {
  financialBasis?: "sales_events" | "order_snapshots";
  placedOrders?: number;
  orders: DbacOrder[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  filters: DbacFilters;
};
