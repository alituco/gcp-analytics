// Admin operations: queue/settings actions and safe dashboard/payment responses.
// SQL and transaction boundaries belong to ezcaterJobs.repo.
import * as repo from "../../../repositories/ezcaterJobs.repo";
import { localSnapshots } from "./legacySnapshots.service";
import { orderBreakdown } from "../financials/orderBreakdown";
import { pool } from "../../../config/db";
import { idleWorkerEnabled, readWorkerStatus } from "./workerControl.service";
import {
  connectionAction,
  enabled,
  type Result,
} from "../auth/portalConnection.service";
import { getPortalAccount, listPortalAccounts } from "../config/accounts";

import {
  financialPaymentDetail,
  listFinancialPayments,
} from "../financials/paymentStorage.service";
import {
  createNotification,
  notificationSettings,
  ensureAccountSettings,
} from "./notifications.service";

export const CONNECTION_LOCK = 72261001;
// pg otherwise emits an unhandled idle-client error that can terminate the
// local process and dump connection internals. The pool discards that client;
// active-operation failures still propagate and preserve durable checkpoints.
if (
  enabled() &&
  typeof pool.on === "function" &&
  pool.listenerCount("error") === 0
) {
  pool.on("error", () =>
    console.warn(
      "ezCater database dropped an idle connection; the next operation will reconnect.",
    ),
  );
}
export const WORKER_LOCK = 72261002;
export function requireEnabled() {
  if (!enabled()) throw new Error("ezCater feature is disabled.");
}
export { uuid } from "../../../repositories/ezcaterJobs.repo";
export async function portalAction(
  accountKey: string,
  actor: number,
  action: string,
  input: Record<string, unknown> = {},
): Promise<Result> {
  requireEnabled();
  getPortalAccount(accountKey);
  if (action === "status") return connectionAction(accountKey, actor, action);
  return repo.withAccountLock(accountKey, () =>
    connectionAction(accountKey, actor, action, input),
  );
}
export async function getSettings(accountKey: string) {
  requireEnabled();
  await ensureAccountSettings(accountKey);
  return repo.getSettings(accountKey);
}
export async function saveSettings(
  accountKey: string,
  actor: number,
  input: unknown,
) {
  requireEnabled();
  await ensureAccountSettings(accountKey);
  return repo.saveSettings(accountKey, actor, input);
}
export async function enqueueRun(...args: Parameters<typeof repo.enqueueRun>) {
  requireEnabled();
  getPortalAccount(args[0]);
  await ensureAccountSettings(args[0]);
  return repo.enqueueRun(...args);
}
export async function enqueueDueSchedules(now = new Date()) {
  requireEnabled();
  for (const account of listPortalAccounts()) {
    await ensureAccountSettings(account.key);
    await repo.enqueueAccountSchedule(account.key, now);
  }
}

export async function resumeRun(accountKey: string, runId: unknown) {
  requireEnabled();
  getPortalAccount(accountKey);
  return repo.resumeRun(accountKey, runId);
}
export async function alert(
  accountKey: string,
  kind: string,
  message: string,
  runId: string | null,
  dedupeKey: string,
) {
  await createNotification(accountKey, kind, message, runId, dedupeKey);
}
export async function cancelDryRun(accountKey: string, runId: unknown) {
  requireEnabled();
  getPortalAccount(accountKey);
  return repo.cancelDryRun(accountKey, runId);
}
export async function acknowledgeAlert(
  accountKey: string,
  actor: number,
  alertId: unknown,
) {
  requireEnabled();
  getPortalAccount(accountKey);
  return repo.acknowledgeAlert(accountKey, actor, alertId);
}
export async function dashboard(accountKey: string, actor: number) {
  requireEnabled();
  const { key, label, brandKey } = getPortalAccount(accountKey);
  const [
    connection,
    settings,
    runs,
    alerts,
    payments,
    worker,
    notifications,
    emailHistory,
    sourceSnapshots,
  ] = await Promise.all([
    connectionAction(accountKey, actor, "status"),
    getSettings(accountKey),
    repo.listRuns(accountKey),
    repo.listAlerts(accountKey),
    listFinancialPayments(accountKey, 100),
    idleWorkerEnabled()
      ? readWorkerStatus().then((status) => ({ rows: [status] }))
      : repo.workerHeartbeat(),
    notificationSettings(accountKey),
    repo.emailHistory(accountKey),
    repo.sourceUploadSummary(accountKey),
  ]);
  return {
    account: { key, label, brandKey },
    readOnly: process.env.EZCATER_PORTAL_READ_ONLY === "true",
    connection,
    settings,
    notifications,
    emailHistory: emailHistory.rows,
    sourceSnapshots: {
      enabled: process.env.EZCATER_FINANCIALS_UPLOAD_ENABLED === "true",
      ...sourceSnapshots.rows[0],
    },
    runs: runs.rows,
    alerts: alerts.rows,
    payments: payments.map((p) => ({
      paymentId: p.paymentId,
      sentOn: p.sentOn,
      name: p.name,
      amount: p.amount,
      orderCount: p.orderCount,
      updatedAt: p.updatedAt,
    })),
    worker: worker.rows[0] || { online: false, heartbeatAt: null },
  };
}

/** Admin-facing financial detail. Internal paths, hashes and raw rows stay server-side. */
export async function paymentDetail(accountKey: string, paymentId: string) {
  requireEnabled();
  const detail = await financialPaymentDetail(accountKey, paymentId);
  if (!detail) return null;
  const { payment, orders, adSpend } = detail;
  return {
    payment: {
      paymentId: payment.paymentId,
      name: payment.name,
      sentOn: payment.sentOn,
      startDate: payment.startDate,
      endDate: payment.endDate,
      amount: payment.amount,
      orderCount: payment.orderCount,
      adSpendCount: payment.adSpendCount,
      orderPayoutTotal: payment.orderPayoutTotal,
      advertisingTotal: payment.advertisingTotal,
      updatedAt: payment.updatedAt,
    },
    orders: orders.map((order) => ({
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      storeNumber: order.storeNumber,
      foodTotal: order.foodTotal,
      commission: order.commission,
      salesTax: order.salesTax,
      paymentTransactionFee: order.paymentTransactionFee,
      amountPaid: order.amountPaid,
      catererTotalDue: order.catererTotalDue,
      breakdown: orderBreakdown(order.rawFinancialRow),
    })),
    adSpend: adSpend.map((row) => ({
      rowIndex: row.rowIndex,
      storeNumber: row.storeNumber,
      transactionDate: row.transactionDate,
      chargeType: row.chargeType,
      cost: row.cost,
      tax: row.tax,
      credit: row.credit,
      total: row.total,
    })),
  };
}
export { localSnapshots } from "./legacySnapshots.service";
export async function queueLocalImport(accountKey: string, actor: number) {
  requireEnabled();
  const snapshots = await localSnapshots(accountKey);
  if (!snapshots.length)
    throw new Error(
      "Choose a scrape first; no verified local snapshots were found.",
    );
  const dates = snapshots.map((s) => s.sentOn).sort();
  return enqueueRun(accountKey, actor, dates[0], dates.at(-1)!, "local_import");
}
