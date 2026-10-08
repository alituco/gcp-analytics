import { salesValue } from "./freightPresentation";

type SalesEvidence = {
  netSales?: number | null;
  shipping?: number | null;
  invoiceAdjustment?: number | null;
  comparisonNetSales?: number | null;
  comparisonShipping?: number | null;
  comparisonInvoiceAdjustment?: number | null;
};

/** The API restores only fully discounted FH merchandise, including signed
 * returns. Other channels have zero recovery. External invoice freight is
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
