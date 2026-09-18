/** Effective, sales-weighted commission; not an average of weekly percentages. */
export function commissionPercent(commission: number, sales: number): string {
  return sales > 0 && Number.isFinite(sales) && Number.isFinite(commission)
    ? `${((commission / sales) * 100).toFixed(1)}%`
    : "—";
}
