import type { Totals } from "./types";

// Store proceeds are the reported total; each deduction remains separate.
export const splitCategories = [
  { label: "To store (Caterer Total Due)", color: "#10b981" },
  { label: "Promotion", color: "#fb7185" },
  { label: "Commission", color: "#f59e0b" },
  { label: "Sales Tax Remitted by ezCater", color: "#4f46e5" },
  { label: "Payment Transaction Fee", color: "#ef4444" },
  { label: "Adjustments", color: "#a78bfa" },
  { label: "Discounts", color: "#f97316" },
  { label: "Misc Fees", color: "#8b5cf6" },
  { label: "Preferred Partner Program", color: "#ec4899" },
  { label: "Rewards", color: "#38bdf8" },
] as const;

export function splitAmounts(totals: Totals) {
  return splitCategories.map(({ label }) =>
    label === "To store (Caterer Total Due)"
      ? totals.netEarnings
      : (totals.breakdown.find((f) => f.label === label)?.amount ?? 0),
  );
}
/** One signed display convention for both the bars and hover. */
export function chartAmounts(totals: Totals) {
  return splitAmounts(totals).map((amount, index) =>
    index === 0 ? amount : -amount,
  );
}
export function displayedTotal(totals: Totals) {
  return (
    chartAmounts(totals).reduce(
      (sum, amount) => sum + Math.round(amount * 100),
      0,
    ) / 100
  );
}
export function financialPercent(amount: number, totals: Totals) {
  const total = displayedTotal(totals);
  return total > 0 ? `${((amount / total) * 100).toFixed(1)}%` : "—";
}

export function orderedCategories(weeks: Totals[]) {
  const magnitude = (index: number) =>
    weeks.reduce((sum, week) => sum + Math.abs(splitAmounts(week)[index]), 0);
  return [
    splitCategories[0],
    ...splitCategories
      .slice(1)
      .sort(
        (a, b) =>
          magnitude(splitCategories.indexOf(b)) -
          magnitude(splitCategories.indexOf(a)),
      ),
  ];
}
const money = (amount: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount === 0 ? 0 : amount);

/** Static labels only; never interpolate source text into tooltip HTML. */
export function weeklyTooltip(totals: Totals) {
  const amounts = chartAmounts(totals);
  return (
    `<div style="display:flex;justify-content:space-between;margin-bottom:8px"><strong>Displayed total</strong><strong>${money(displayedTotal(totals))}</strong></div><div style="text-align:right;color:#a5b4c5;font-size:11px;margin-bottom:6px">% of displayed total · deductions positive, credits negative</div>` +
    splitCategories
      .map(
        (category, index) =>
          `<div style="display:flex;align-items:center;gap:8px;padding:3px 0"><i style="width:8px;height:8px;border-radius:50%;background:${category.color};flex-shrink:0"></i><span style="flex:1">${category.label}</span><strong>${money(amounts[index])}</strong><span style="min-width:54px;text-align:right;color:#a5b4c5">${financialPercent(amounts[index], totals)}</span></div>`,
      )
      .join("")
  );
}
