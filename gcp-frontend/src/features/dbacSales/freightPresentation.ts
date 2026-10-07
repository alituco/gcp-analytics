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

export function salesLabel(includeFreight: boolean) {
  return includeFreight ? "Sales incl. freight" : "Net sales";
}
