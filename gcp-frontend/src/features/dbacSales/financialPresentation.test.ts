import assert from "node:assert/strict";
import test from "node:test";
import { csvText } from "./exports";
import {
  financialBreakdownRows,
  financialCoverageNotice,
  orderCsvRows,
  orderMoneyColumns,
  sumKnownValues,
} from "./financialPresentation";
import type { DbacOrder, DbacSalesResponse, DbacTotals } from "./types";

function response(
  coverage: Partial<DbacSalesResponse["coverage"]> = {},
): DbacSalesResponse {
  return {
    financialBasis: "sales_events",
    coverage: {
      firstOrderDate: "2024-01-01",
      lastOrderDate: "2026-10-01",
      comparisonAvailable: true,
      itemComparisonAvailable: true,
      financialComplete: true,
      comparisonFinancialComplete: true,
      itemComparisonFinancialComplete: true,
      ...coverage,
    },
  } as DbacSalesResponse;
}

test("incomplete current history is visible and cannot be presented as zero sales", () => {
  const notice = financialCoverageNotice(
    response({ financialComplete: false, missingFinancialOrders: 17 }),
  );
  assert.match(notice!, /17 orders have missing or outdated/);
  assert.match(notice!, /amounts and quantities remain unavailable/);
  assert.match(
    financialCoverageNotice(
      response({ financialComplete: false, missingFinancialOrders: 1 }),
    )!,
    /1 order has/,
  );
  assert.match(
    financialCoverageNotice(
      response({ financialComplete: false, missingFinancialOrders: 0 }),
    )!,
    /history is incomplete/,
  );
  assert.equal(financialCoverageNotice(response()), null);
});

test("comparison coverage follows the active tab, preserving known current values", () => {
  const data = response({
    comparisonFinancialComplete: false,
    missingComparisonFinancialOrders: 4,
  });
  assert.match(financialCoverageNotice(data)!, /4 comparison orders/);
  assert.equal(financialCoverageNotice(data, true), null);
  const year = response({
    itemComparisonFinancialComplete: false,
    missingItemComparisonFinancialOrders: 2,
  });
  assert.match(
    financialCoverageNotice(year, true)!,
    /Last-year amounts remain unavailable/,
  );
  assert.equal(financialCoverageNotice(year), null);
  data.financialBasis = "order_snapshots";
  assert.equal(financialCoverageNotice(data), null);
});

test("nullable item quantity aggregation preserves returns, unknowns and verified zero", () => {
  assert.equal(sumKnownValues([3, -2, 0]), 1);
  assert.equal(sumKnownValues([3, null]), null);
  assert.equal(sumKnownValues([undefined]), null);
  assert.equal(sumKnownValues([Number.NaN]), null);
  assert.equal(sumKnownValues([]), 0);
  assert.equal(sumKnownValues([0, 0]), 0);
});

test("sales breakdown displays deductions while retaining the API's net and total", () => {
  const totals: DbacTotals = {
    orders: 1,
    activityOrders: 2,
    quantity: 3,
    grossSales: 250,
    discounts: 10,
    refunds: 44,
    netSales: 196,
    shipping: 12,
    tax: 2,
    totalSales: 210,
    aov: 240,
  };
  const rows = financialBreakdownRows(totals);
  const value = (label: string) =>
    rows.find((row) => row.label === label)?.value;
  assert.equal(value("Discounts"), -10);
  assert.equal(value("Sales reversals"), -44);
  assert.equal(value("Net sales"), 196);
  assert.equal(value("Total sales"), 210);
  assert.equal(totals.refunds, 44);
  const incomplete = financialBreakdownRows({
    ...totals,
    discounts: null,
    refunds: null,
    netSales: null,
  });
  assert.equal(
    incomplete.find((row) => row.label === "Sales reversals")?.value,
    null,
  );
  const credit = financialBreakdownRows({
    ...totals,
    discounts: 0,
    refunds: -5,
  });
  assert.equal(credit.find((row) => row.label === "Sales reversals")?.value, 5);
  assert.ok(
    !Object.is(credit.find((row) => row.label === "Discounts")?.value, -0),
  );
});

const olderOrder: DbacOrder = {
  id: "123",
  name: "#123",
  date: "2025-12-06",
  source: "subscriptions",
  sourceName: "294517",
  paymentStatus: "refunded",
  fulfillmentStatus: "FULFILLED",
  subtotal: -44,
  grossSales: 0,
  discounts: 0,
  shipping: 0,
  tax: 0,
  refunds: 44,
  netSales: -44,
  totalSales: -44,
  quantity: 0,
  currency: "USD",
  placedInPeriod: false,
  financialComplete: true,
};

test("invoice date exports retain placed date and distinguish fallback date evidence", () => {
  const rows = orderCsvRows(
    [{ ...olderOrder, reportingDate: "2026-08-21", dateBasis: "planned" }],
    true,
    false,
    "invoice",
  );
  assert.equal(rows[1][rows[0].indexOf("Placed date (CT)")], olderOrder.date);
  assert.equal(rows[1][rows[0].indexOf("Reporting date")], "2026-08-21");
  assert.equal(rows[1][rows[0].indexOf("Date evidence")], "planned");
});

test("invoice order exports keep Shopify amounts and mark missing external freight", () => {
  const order = {
    ...olderOrder,
    invoiceSales: 120,
    invoiceFreight: null,
    missingFreightOrders: 1,
  };
  const rows = orderCsvRows([order], true, true);
  const headers = rows[0];
  assert.equal(rows[1][headers.indexOf("Period net")], -44);
  assert.equal(rows[1][headers.indexOf("Invoice merchandise")], 120);
  assert.equal(rows[1][headers.indexOf("Invoice freight")], null);
  assert.equal(
    rows[1][headers.indexOf("Invoice review")],
    "Invoice freight needs review",
  );
  assert.equal(
    orderMoneyColumns(true).some((c) => c.key === "invoiceSales"),
    false,
  );
});

test("period CSV preserves an older order reversal without subtracting it twice", () => {
  const rows = orderCsvRows(
    [
      olderOrder,
      {
        ...olderOrder,
        source: "draft_orders",
        sourceName: "shopify_draft_order",
      },
    ],
    true,
  );
  const headers = rows[0];
  assert.equal(rows[1][headers.indexOf("Order type")], "Subscriptions");
  assert.equal(rows[2][headers.indexOf("Order type")], "Draft-created orders");
  assert.equal(rows[1][headers.indexOf("Placed date (CT)")], "2025-12-06");
  assert.equal(rows[1][headers.indexOf("Period reversals")], 44);
  assert.equal(rows[1][headers.indexOf("Period net")], -44);
  assert.equal(rows[1][headers.indexOf("Period total")], -44);
  assert.equal(rows[1][headers.indexOf("Placed in selected period")], "No");
  assert.equal(rows[1][headers.indexOf("Financial history")], "Complete");
  assert.ok(!headers.includes("Subtotal"));
  assert.equal(orderMoneyColumns(false)[0].label, "Subtotal");
});

test("incomplete CSV amounts remain empty and carry their history status", () => {
  const missing = {
    ...olderOrder,
    financialComplete: false,
    grossSales: null,
    discounts: null,
    refunds: null,
    netSales: null,
    totalSales: null,
    shipping: null,
    tax: null,
    quantity: null,
  };
  const rows = orderCsvRows([missing], true);
  assert.equal(rows[1][rows[0].indexOf("Period net")], null);
  assert.equal(rows[1][rows[0].indexOf("Quantity")], null);
  assert.equal(rows[1][rows[0].indexOf("Financial history")], "Incomplete");
  const csv = csvText(rows);
  assert.ok(csv.includes('"Incomplete"'));
  assert.ok(!csv.includes('"NaN"'));
});
