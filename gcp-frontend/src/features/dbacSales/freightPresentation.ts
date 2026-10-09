/** Shipping is net of shipping reversals; taxes and other charges are excluded. */
export function salesValue(
  netSales: number | null | undefined,
  shipping: number | null | undefined,
  includeFreight: boolean,
): number | null {
  if (netSales == null || !Number.isFinite(netSales)) return null;
  if (!includeFreight) return netSales;
  if (shipping == null || !Number.isFinite(shipping)) return null;
  return (Math.round(netSales * 100) + Math.round(shipping * 100)) / 100;
}

export function salesLabel(includeFreight: boolean, invoiceMode = false) {
  if (invoiceMode)
    return includeFreight ? "Invoice value incl. freight" : "Invoice value";
  return includeFreight ? "Sales incl. freight" : "Net sales";
}

type SalesEvidence = {
  netSales?: number | null;
  shipping?: number | null;
  invoiceSales?: number | null;
  invoiceFreight?: number | null;
  comparisonNetSales?: number | null;
  comparisonShipping?: number | null;
  comparisonInvoiceSales?: number | null;
  comparisonInvoiceFreight?: number | null;
};
export function displaySales(
  row: SalesEvidence | null | undefined,
  includeFreight: boolean,
  invoiceMode = false,
  comparison = false,
) {
  if (comparison)
    return salesValue(
      invoiceMode ? row?.comparisonInvoiceSales : row?.comparisonNetSales,
      invoiceMode ? row?.comparisonInvoiceFreight : row?.comparisonShipping,
      includeFreight,
    );
  return salesValue(
    invoiceMode ? row?.invoiceSales : row?.netSales,
    invoiceMode ? row?.invoiceFreight : row?.shipping,
    includeFreight,
  );
}
