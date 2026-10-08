import type { OrderRow } from "./summary";
import { reportingDate } from "./reportingDates";
import { validDate } from "./filters";

export type WorkbookExclusion = {
  version: 1;
  orderId: string;
  customerId: string;
  channel: "wholesale" | "fh_roasted" | "cpg";
  scope: "invoice_values";
  reason: "absent_from_reviewed_workbook";
  coverageStart: string;
  cutoff: string;
  reportingDate: string;
  source: string;
};

// An explicit decision about one historical order, never an automatic rule
// excluding future orders because a static workbook does not contain them.
export function workbookExclusion(
  order: OrderRow,
  classification:
    | { channel: string; customerId?: string | null; requireReview?: boolean }
    | undefined,
): WorkbookExclusion | null {
  const record = (
    order.invoice_reporting as {
      workbookExclusion?: Partial<WorkbookExclusion>;
    } | null
  )?.workbookExclusion;
  if (
    !record ||
    record.version !== 1 ||
    record.orderId !== order.id ||
    record.scope !== "invoice_values" ||
    record.reason !== "absent_from_reviewed_workbook" ||
    !/^gid:\/\/shopify\/Customer\/\d+$/.test(record.customerId ?? "") ||
    !["wholesale", "fh_roasted", "cpg"].includes(record.channel ?? "") ||
    classification?.customerId !== record.customerId ||
    classification?.channel !== record.channel ||
    classification?.requireReview ||
    !/^workbook:[a-f0-9]{64}$/.test(record.source ?? "")
  )
    return null;
  try {
    const start = validDate(record.coverageStart),
      end = validDate(record.cutoff),
      date = validDate(record.reportingDate);
    if (start > date || date > end || date !== reportingDate(order, "invoice"))
      return null;
  } catch {
    return null;
  }
  return record as WorkbookExclusion;
}

// Reviewed workbook: first revenue date through Dashboard's as-of date. Future
// dated rows in the workbook do not extend the period in which absence is known.
export const REVIEWED_WORKBOOK_COVERAGE = {
  start: "2024-12-29",
  end: "2026-10-02",
} as const;

// FY2026 P10 starts October 5 in Dunn's fiscal calendar. This is a fixed
// migration cutoff, not P10 of every year. Future orders never depend on Excel.
export const CUSTOMER_MAPPING_START = "2026-10-05";
export function historicalSalesExclusion(
  order: OrderRow,
  classification: Parameters<typeof workbookExclusion>[1],
): WorkbookExclusion | null {
  if (
    order.date < REVIEWED_WORKBOOK_COVERAGE.start ||
    order.date > REVIEWED_WORKBOOK_COVERAGE.end ||
    order.date >= CUSTOMER_MAPPING_START
  )
    return null;
  const decision = workbookExclusion(order, classification);
  return decision &&
    decision.coverageStart <= order.date &&
    order.date <= decision.cutoff &&
    decision.reportingDate >= REVIEWED_WORKBOOK_COVERAGE.start &&
    decision.reportingDate <= REVIEWED_WORKBOOK_COVERAGE.end &&
    decision.reportingDate < CUSTOMER_MAPPING_START
    ? decision
    : null;
}
