import React, { Fragment } from "react";
import { amount } from "../utils/formatters";

export function OrderFinancialBreakdown({
  lines,
}: {
  lines: { label: string; amount: string }[];
}) {
  return (
    <dl className="grid max-w-lg grid-cols-2 gap-x-8 gap-y-2 py-3">
      {lines.map((line) => (
        <Fragment key={line.label}>
          <dt>
            {line.label === "Caterer Total Due" ? "Net earnings" : line.label}
          </dt>
          <dd className="text-right">{amount(line.amount)}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
