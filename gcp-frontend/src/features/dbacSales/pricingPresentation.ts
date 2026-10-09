import type { PricingMode, PricingOrder } from "./pricingApi";
import type { BusinessChannel } from "./types";

export const PRICING_CHANNEL_LABELS: Record<BusinessChannel, string> = {
  ecomm: "E-commerce",
  wholesale: "Wholesale",
  fh_roasted: "FH Roasted",
  cpg: "CPG",
  unclassified: "Unclassified",
};
const known = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);
export function priceDifference(
  after: number | null,
  before: number | null,
): number | null {
  return known(after) && known(before)
    ? (Math.round(after * 100) - Math.round(before * 100)) / 100
    : null;
}
export function parseMerchandiseAmount(value: string): number | null {
  return /^\d{1,8}(?:\.\d{1,2})?$/.test(value.trim())
    ? Math.round(Number(value.trim()) * 100) / 100
    : null;
}
export function orderPricePreview(
  order: PricingOrder,
  mode: PricingMode,
  amount: string,
): number | null {
  if (mode !== "manual_amount") return order.options[mode];
  const merchandise = parseMerchandiseAmount(amount);
  if (
    merchandise === null ||
    !known(order.netMerchandise) ||
    !known(order.shipping)
  )
    return null;
  return (
    (Math.round(order.netMerchandise * 100) +
      Math.round(order.shipping * 100) +
      (order.manualAppliesInPeriod ? Math.round(merchandise * 100) : 0)) /
    100
  );
}
export function totalPricePreview(
  total: number | null,
  current: number | null,
  preview: number | null,
): number | null {
  if (!known(total) || !known(current) || !known(preview)) return null;
  return (
    (Math.round(total * 100) -
      Math.round(current * 100) +
      Math.round(preview * 100)) /
    100
  );
}
export function defaultPriceExplanation(order: PricingOrder): string {
  if (order.defaultMode === "manual_amount")
    return "Shopify has no original merchandise price to recover. Enter a confirmed amount, or leave this order flagged.";
  if (order.defaultMode === "restore_discount")
    return "FH Roasted merchandise was fully discounted to $0. We restore its recorded original value; returns still reduce sales.";
  return "Keep the discount deducted. Partial discounts reduce sales unless you have evidence that the full amount was billed elsewhere.";
}
export function changedOutsidePeriod(
  order: PricingOrder,
  mode: PricingMode,
  amount: string,
  start: string,
  end: string,
) {
  if (mode === "manual_amount") {
    return (
      parseMerchandiseAmount(amount) !== null &&
      parseMerchandiseAmount(amount) !==
        (parseMerchandiseAmount(order.manualAmount ?? "") ?? 0) &&
      !!order.manualDate &&
      (order.manualDate < start || order.manualDate > end)
    );
  }
  return order.impactDates.some(
    (date) =>
      (date.date < start || date.date > end) &&
      priceDifference(date[mode], date.current) !== 0,
  );
}

export function datedPricePreview(
  order: PricingOrder,
  date: PricingOrder["impactDates"][number],
  mode: PricingMode,
  amount: string,
): number | null {
  if (mode !== "manual_amount") return date[mode];
  if (date.date !== order.manualDate) return date.current;
  const entered = parseMerchandiseAmount(amount);
  if (entered === null || !known(date.current)) return null;
  const saved = parseMerchandiseAmount(order.manualAmount ?? "") ?? 0;
  return (
    (Math.round(date.current * 100) -
      Math.round(saved * 100) +
      Math.round(entered * 100)) /
    100
  );
}
