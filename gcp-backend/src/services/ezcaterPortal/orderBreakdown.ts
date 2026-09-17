import {
  ORDER_MONEY_FIELDS,
  type FinancialRow,
} from "./financialSnapshot.service";
export function orderBreakdown(row: FinancialRow) {
  return ORDER_MONEY_FIELDS.flatMap((label) => {
    const value = row[label];
    return value === null || value === undefined || value === ""
      ? []
      : [{ label, amount: String(value) }];
  });
}
