import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderFinancialBreakdown } from "./OrderFinancialBreakdown";

test("expanded order preserves tips, rewards, adjustments, zero fees and net earnings", () => {
  const html = renderToStaticMarkup(
    <OrderFinancialBreakdown
      lines={[
        { label: "Tip", amount: "6.60" },
        { label: "Rewards", amount: "-2.20" },
        { label: "Adjustments", amount: "1.76" },
        { label: "Delivery Fee", amount: "0.00" },
        { label: "Caterer Total Due", amount: "42.14" },
      ]}
    />,
  );
  for (const value of [
    "Tip",
    "$6.60",
    "Rewards",
    "-$2.20",
    "Adjustments",
    "$1.76",
    "$0.00",
    "Net earnings",
    "$42.14",
  ])
    assert.ok(html.includes(value), value);
  assert.ok(!html.includes("Paid separately"));
  assert.ok(!html.includes("Caterer Total Due"));
});
test("breakdown escapes source labels and supports missing fields", () => {
  const html = renderToStaticMarkup(
    <OrderFinancialBreakdown
      lines={[{ label: "<script>secret</script>", amount: "0" }]}
    />,
  );
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(
    renderToStaticMarkup(<OrderFinancialBreakdown lines={[]} />).includes(
      "<dl",
    ),
  );
});
