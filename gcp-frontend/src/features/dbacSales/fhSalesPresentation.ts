import { salesValue } from "./freightPresentation";

type SalesEvidence = {
  netSales?: number | null;
  shipping?: number | null;
  invoiceAdjustment?: number | null;
  comparisonNetSales?: number | null;
  comparisonShipping?: number | null;
  comparisonInvoiceAdjustment?: number | null;
};

/** The API returns automatic FH recovery and saved order pricing adjustments,
 * including signed returns. External invoice freight is
 * deliberately excluded; the underlying Shopify net amounts stay unchanged. */
export function dashboardSales(
  row: SalesEvidence | null | undefined,
  comparison = false,
): number | null {
  const sales = salesValue(
    comparison ? row?.comparisonNetSales : row?.netSales,
    comparison ? row?.comparisonShipping : row?.shipping,
    true,
  );
  const recovery = comparison
    ? row?.comparisonInvoiceAdjustment
    : row?.invoiceAdjustment;
  if (
    sales === null ||
    recovery === null ||
    (recovery !== undefined && !Number.isFinite(recovery))
  )
    return null;
  return (Math.round(sales * 100) + Math.round((recovery ?? 0) * 100)) / 100;
}

type PricingAdjustmentEvidence = {
  invoiceAdjustment?: number | null;
  currentAdjustment?: number | null;
  invoiceAdjustmentAdded?: number | null;
  invoiceAdjustmentReversed?: number | null;
};

/** Net amounts cannot reveal returns that cancelled a recovery on the same day. */
export function pricingAdjustmentBreakdown(
  row: PricingAdjustmentEvidence | null | undefined,
): { added: number; reversed: number; net: number } | null {
  const net =
    row?.invoiceAdjustment !== undefined
      ? row.invoiceAdjustment
      : row?.currentAdjustment;
  const added = row?.invoiceAdjustmentAdded;
  const reversed = row?.invoiceAdjustmentReversed;
  if (
    typeof net !== "number" ||
    !Number.isFinite(net) ||
    typeof added !== "number" ||
    !Number.isFinite(added) ||
    added < 0 ||
    typeof reversed !== "number" ||
    !Number.isFinite(reversed) ||
    reversed < 0
  )
    return null;
  const netCents = Math.round(net * 100);
  const addedCents = Math.round(added * 100);
  const reversedCents = Math.round(reversed * 100);
  if (addedCents - reversedCents !== netCents) return null;
  return {
    added: addedCents / 100,
    reversed: reversedCents / 100,
    net: netCents / 100,
  };
}
