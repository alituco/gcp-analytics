export type PortalAccount = {
  key: string;
  label: string;
  brandKey: string;
};
export type Settings = {
  enabled: boolean;
  weekday: number;
  timeLocal: string;
  timezone: string;
  dryRunSchedule?: {
    enabled: boolean;
    weekday: number;
    timeLocal: string;
    timezone: string;
  };
};
export type Run = {
  id: string;
  status:
    | "queued"
    | "running"
    | "needs_verification"
    | "needs_review"
    | "failed"
    | "succeeded"
    | "cancelled";
  startDate: string;
  endDate: string;
  trigger: string;
  paymentCount: number | null;
  completedPayments: number;
  orderCount: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  dryRun: boolean;
  notBefore: string | null;
  scheduleTimezone: string | null;
  result: {
    paymentsValidated: number;
    ordersValidated: number;
    totalPayments: string;
    imported: boolean;
  } | null;
};
export type Dashboard = {
  readOnly?: boolean;
  account: PortalAccount;
  connection: { status: string; checkedAt: string | null; message?: string };
  settings: Settings;
  notifications: {
    enabled: boolean;
    recipients: string[];
    transportReady: boolean;
    issue: string | null;
  };
  emailHistory: {
    id: string;
    kind: string;
    status: string;
    error: string | null;
    attempts: number;
    recipients: string[];
    createdAt: string;
  }[];
  worker: {
    online: boolean;
    heartbeatAt: string | null;
    // Absent when the backend's idle scheduler is disabled.
    state?: "starting" | "working" | "idle" | "offline";
    nextWakeAt?: string | null;
    activeRunId?: string | null;
  };
  sourceSnapshots: {
    enabled: boolean;
    uploaded: number;
    pending: number;
    uploading: number;
    failed: number;
    lastUploadedAt: string | null;
  };
  runs: Run[];
  alerts: {
    id: string;
    kind: string;
    message: string;
    runId: string | null;
    createdAt: string;
    resolvedAt: string | null;
  }[];
  payments: {
    paymentId: string;
    sentOn: string;
    name: string;
    amount: string;
    orderCount: number;
    updatedAt: string;
  }[];
};
export type ActionResult = {
  status?: string;
  error?: string;
  message?: string;
  runId?: string;
};

export type PaymentDetail = {
  payment: {
    paymentId: string;
    name: string;
    sentOn: string;
    startDate: string;
    endDate: string;
    amount: string;
    orderCount: number;
    adSpendCount: number;
    orderPayoutTotal: string;
    advertisingTotal: string;
    updatedAt: string;
  };
  orders: {
    orderId: string;
    orderNumber: string;
    storeNumber: string | null;
    foodTotal: string;
    commission: string;
    salesTax: string;
    paymentTransactionFee: string;
    amountPaid: string;
    catererTotalDue: string;
    breakdown: { label: string; amount: string }[];
  }[];
  adSpend: {
    rowIndex: number;
    storeNumber: string | null;
    transactionDate: string | null;
    chargeType: string;
    cost: string;
    tax: string;
    credit: string;
    total: string;
  }[];
};
