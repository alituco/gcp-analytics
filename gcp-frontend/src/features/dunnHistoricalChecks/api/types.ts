export type HistoricalCheckMoney = string | null;

export type HistoricalCheckSummary = {
  historicalCheckId: string;
  checkId: string;
  referenceNumber: string | null;
  checkNumber: string | null;
  storeId: string;
  storeKey: string;
  storeName: string;
  businessDate: string;
  checkTimestamp: string | null;
  status: string | null;
  terminalName: string | null;
  orderTypeName: string | null;
  orderChannelName: string | null;
  itemCount: number | null;
  grossSalesAmount: HistoricalCheckMoney;
  discountAmount: HistoricalCheckMoney;
  netSalesAmount: HistoricalCheckMoney;
  taxAmount: HistoricalCheckMoney;
  serviceChargeAmount: HistoricalCheckMoney;
  tipAmount: HistoricalCheckMoney;
  amountDue: HistoricalCheckMoney;
  amountPaid: HistoricalCheckMoney;
};

export type HistoricalChecksListResponse = {
  brandKey: "dunn_brothers";
  checks: HistoricalCheckSummary[];
  page: {
    nextCursor: string | null;
    hasMore: boolean;
  };
};

export type HistoricalCheckStore = {
  storeId: string;
  storeKey: string;
  name: string;
  isActive: boolean;
};

export type HistoricalCheckStoresResponse = {
  brandKey: "dunn_brothers";
  stores: HistoricalCheckStore[];
  availability: {
    startDate: string | null;
    endDate: string | null;
  };
};

export type HistoricalCheckTotals = {
  checkCount: number;
  itemCount: number;
  grossSalesAmount: string;
  discountAmount: string;
  netSalesAmount: string;
  taxAmount: string;
  serviceChargeAmount: string;
  tipAmount: string;
  amountDue: string;
  amountPaid: string;
};

export type HistoricalCheckSummaryResponse = {
  brandKey: "dunn_brothers";
  totals: HistoricalCheckTotals;
};

export type HistoricalCheckModifier = {
  name: string;
  amount: HistoricalCheckMoney;
};

export type HistoricalCheckItem = {
  lineId: string | null;
  name: string;
  quantity: string | null;
  unitPriceAmount: HistoricalCheckMoney;
  grossAmount: HistoricalCheckMoney;
  discountAmount: HistoricalCheckMoney;
  netAmount: HistoricalCheckMoney;
  category: string | null;
  modifiers: HistoricalCheckModifier[];
};

export type HistoricalCheckDetail = HistoricalCheckSummary & {
  sourceSystem: string;
  sourceStoreId: string;
  receipt: {
    items: HistoricalCheckItem[];
    receiptText: string | null;
    sanitizerVersion: string | null;
  } | null;
};

export type HistoricalCheckDetailResponse = {
  brandKey: "dunn_brothers";
  check: HistoricalCheckDetail;
};

export type HistoricalChecksFilters = {
  startDate: string;
  endDate: string;
  storeId: string;
  checkId: string;
};
