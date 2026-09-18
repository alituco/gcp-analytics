export const BREAKDOWN_FIELDS = [
  "Food Total",
  "Delivery Fee",
  "Tip",
  "Sales Tax",
  "Sales Tax Remitted by ezCater",
  "Commission",
  "Payment Transaction Fee",
  "External Integration Fee",
  "Misc Fees",
  "Preferred Partner Program",
  "Rewards",
  "Promotion",
  "Discounts",
  "Marketplace Fees Tax",
  "Adjustments",
] as const;
const FEES = new Set<string>([
  "Commission",
  "Payment Transaction Fee",
  "External Integration Fee",
  "Misc Fees",
  "Preferred Partner Program",
  "Rewards",
  "Marketplace Fees Tax",
]);
export type OrderRow = {
  event_date?: string;
  store_id: number;
  net_earnings: string;
  raw_financial_row: Record<string, unknown>;
};
export type PaymentRow = {
  payment_date?: string;
  store_id: number;
  amount: string;
  advertising_total: string;
};
export type StoreRow = { id: number; store_key: string; display_name: string };

export function cents(value: unknown): number {
  if (value == null || value === "") return 0;
  const match = /^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value));
  if (!match) throw new Error("Invalid financial amount");
  const result =
    (Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"))) *
    (match[1] ? -1 : 1);
  if (!Number.isSafeInteger(result))
    throw new Error("Financial amount out of range");
  return result;
}

export function summarize(
  stores: StoreRow[],
  orders: OrderRow[],
  payments: PaymentRow[],
) {
  const build = (
    selectedOrders: OrderRow[],
    selectedPayments: PaymentRow[],
  ) => {
    const breakdown = BREAKDOWN_FIELDS.map((label) => ({
      label,
      amount:
        selectedOrders.reduce(
          // The workbook reports marketplace fee tax as a positive charge,
          // unlike its signed commission/processing columns.
          (sum, o) =>
            sum +
            cents(o.raw_financial_row[label]) *
              (label === "Marketplace Fees Tax" ? -1 : 1),
          0,
        ) / 100,
    }));
    const net = selectedOrders.reduce(
      (sum, o) => sum + cents(o.net_earnings),
      0,
    );
    const field = (label: string) =>
      breakdown.find((f) => f.label === label)?.amount ?? 0;
    return {
      orders: selectedOrders.length,
      payments: selectedPayments.length,
      sales:
        (Math.round(field("Food Total") * 100) +
          Math.round(field("Delivery Fee") * 100)) /
        100,
      netEarnings: net / 100,
      cashPaid:
        selectedPayments.reduce((sum, p) => sum + cents(p.amount), 0) / 100,
      fees:
        -breakdown
          .filter((f) => FEES.has(f.label))
          .reduce((sum, f) => sum + Math.round(f.amount * 100), 0) / 100,
      advertising:
        selectedPayments.reduce(
          (sum, p) => sum + cents(p.advertising_total),
          0,
        ) / 100,
      unexplained:
        (net -
          breakdown.reduce((sum, f) => sum + Math.round(f.amount * 100), 0)) /
        100,
      breakdown,
    };
  };
  return {
    totals: build(orders, payments),
    stores: stores.map((s) => ({
      ...s,
      ...build(
        orders.filter((o) => o.store_id === s.id),
        payments.filter((p) => p.store_id === s.id),
      ),
    })),
  };
}

export function summarizeWeeks(
  start: string,
  end: string,
  orders: OrderRow[],
  payments: PaymentRow[],
) {
  const monday = (date: string) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  };
  const weeks = [];
  for (let day = monday(start); day <= end; ) {
    const next = new Date(`${day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 6);
    const through = next.toISOString().slice(0, 10);
    weeks.push({
      week: day,
      through,
      partial: day < start || through > end,
      ...summarize(
        [],
        orders.filter((o) => o.event_date && monday(o.event_date) === day),
        payments.filter(
          (p) => p.payment_date && monday(p.payment_date) === day,
        ),
      ).totals,
    });
    next.setUTCDate(next.getUTCDate() + 1);
    day = next.toISOString().slice(0, 10);
  }
  return weeks;
}

export function parseFilters(
  query: Record<string, unknown>,
  allowed: number[],
) {
  const date = (value: unknown) => {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      throw new Error("Choose valid dates.");
    return value;
  };
  const start = date(query.start),
    end = date(query.end);
  if (start > end || Date.parse(end) - Date.parse(start) > 366 * 86400000)
    throw new Error("Choose a date range of at most 367 days.");
  let storeIds = allowed;
  if (query.storeId !== undefined && query.storeId !== "") {
    if (
      typeof query.storeId !== "string" ||
      !/^\d+$/.test(query.storeId) ||
      !allowed.includes(Number(query.storeId))
    )
      throw new Error("Store is not available to this account.");
    storeIds = [Number(query.storeId)];
  }
  return { start, end, storeIds };
}
