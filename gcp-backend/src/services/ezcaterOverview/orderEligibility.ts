import { cents, type OrderRow } from "./summary";

/** Filter individual latest order observations, never entire payment batches. */
export function orderExclusion(order: OrderRow): string | null {
  const row = order.raw_financial_row;
  if (
    String(row.Status ?? "")
      .trim()
      .toLowerCase() !== "completed"
  )
    return "not_completed";
  if (cents(row.Adjustments) !== 0) return "adjustment";
  if (
    cents(order.net_earnings) < 0 ||
    ["Food Total", "Delivery Fee", "Tip", "Sales Tax"].some(
      (field) => cents(row[field]) < 0,
    )
  )
    return "refund";
  if (
    [
      "Commission",
      "Payment Transaction Fee",
      "Misc Fees",
      "Rewards",
      "Preferred Partner Program",
      "External Integration Fee",
      "Promotion",
      "Discounts",
      "Sales Tax Remitted by ezCater",
    ].some((field) => cents(row[field]) > 0) ||
    cents(row["Marketplace Fees Tax"]) < 0
  )
    return "credit";
  return null;
}
