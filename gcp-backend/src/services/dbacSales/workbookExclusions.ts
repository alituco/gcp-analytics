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
