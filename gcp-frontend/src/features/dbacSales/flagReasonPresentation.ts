import type { WorkbookExclusions } from "./api";
import type {
  OngoingReviewOrder,
  OngoingOrderReviewData,
} from "./ongoingReviewApi";

const REASON_LABELS: Record<string, string> = {
  identity_pending: "Customer details need updating",
  business_tags: "Order or customer has a business tag",
  customer_business_tags: "Customer has a business tag",
  order_business_tags: "Order has a business tag",
  wholesale_product: "Contains a wholesale product",
  invoiced_product: "Contains a product marked as invoiced",
  address_match: "Address matches a company",
  account_requires_review: "Company mapping needs review",
  customer_requires_review: "Customer mapping needs review",
  conflicting_evidence: "Tags disagree with the saved channel",
  conflicting_channel: "Tags disagree with the saved channel",
  unmapped_customer: "Customer has no saved channel",
  high_value_unmapped: "No customer mapping · products over $200",
  high_value: "No customer mapping · products over $200",
  missing_invoice_amount: "Invoice amount may be missing",
  zero_priced_invoiced: "Invoice amount may be missing",
};

type FlagReasonData = Pick<
  OngoingReviewOrder,
  "reasons" | "reasonDetails" | "rule" | "why" | "stale" | "financialComplete"
> & {
  reason?: OngoingOrderReviewData["reason"];
  eligible?: boolean;
};

/** Labels come from the evidence already captured by the server, not guesses. */
export function ongoingFlagReasons(data: FlagReasonData): string[] {
  const details = (data.reasonDetails ?? []).filter(
    (detail) => detail.label.trim().length > 0,
  );
  const detailedCodes = new Set(details.map((detail) => detail.code));
  const labels = [
    ...details.map((detail) => detail.label.trim()),
    ...(data.reasons ?? [])
      .filter((code) => !detailedCodes.has(code))
      .map((code) => REASON_LABELS[code])
      .filter(Boolean),
  ];
  if (
    data.rule === "high_value_unmapped" &&
    data.eligible !== false &&
    !detailedCodes.has("high_value_unmapped") &&
    !(data.reasons ?? []).includes("high_value_unmapped")
  )
    labels.push(REASON_LABELS.high_value_unmapped);
  if (data.stale) labels.push("Order changed since its last review");
  if (
    data.financialComplete === false ||
    data.reason === "financial_history_incomplete"
  )
    labels.push("Order amounts are incomplete");
  if (!labels.length) {
    labels.push(
      data.eligible === false
        ? "Order no longer meets this flag rule"
        : data.why && data.why !== "Channel needs review"
          ? data.why
          : "Order needs review",
    );
  }
  return [...new Set(labels)];
}

type HistoricalFlag = WorkbookExclusions["periods"][number]["orders"][number];

export function historicalFlagReasons(
  order: Pick<HistoricalFlag, "state" | "stale" | "review">,
): string[] {
  if (order.state === "pending")
    return [
      "Missing from workbook",
      ...(order.stale ? ["Order changed since its last review"] : []),
    ];
  return [
    order.review?.reason ||
      (order.state === "included" ? "Approved for sales" : "Kept out of sales"),
  ];
}
