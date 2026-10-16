import assert from "node:assert/strict";
import test from "node:test";
import {
  dashboardSales,
  pricingAdjustmentBreakdown,
} from "./fhSalesPresentation";

test("FH recovery restores P8 merchandise without inventing external freight", () => {
  const row = {
    netSales: 3092.33,
    shipping: 0,
    invoiceAdjustment: 8175.83,
    invoiceFreight: 173.37,
  };
  assert.equal(dashboardSales(row), 11268.16);
  assert.equal(row.netSales, 3092.33);
});

test("current and last-year values both include signed recovery", () => {
  const row = {
    netSales: 0,
    shipping: 0,
    invoiceAdjustment: -48.6,
    comparisonNetSales: 20,
    comparisonShipping: 5,
    comparisonInvoiceAdjustment: 100,
  };
  assert.equal(dashboardSales(row), -48.6);
  assert.equal(dashboardSales(row, true), 125);
});

test("partial discounts and other channels keep their net merchandise amounts", () => {
  assert.equal(
    dashboardSales({ netSales: 229.72, shipping: 0, invoiceAdjustment: 0 }),
    229.72,
  );
  assert.equal(
    dashboardSales({ netSales: 903.68, shipping: 10, invoiceAdjustment: 0 }),
    913.68,
  );
});

test("zero-priced goods are not estimated and incomplete financial history stays unknown", () => {
  assert.equal(
    dashboardSales({ netSales: 0, shipping: 24.98, invoiceAdjustment: 0 }),
    24.98,
  );
  assert.equal(dashboardSales({ netSales: null, shipping: 0 }), null);
  assert.equal(
    dashboardSales({ netSales: 10, shipping: 0, invoiceAdjustment: null }),
    null,
  );
  assert.equal(dashboardSales({ netSales: 10, shipping: null }), null);
  assert.equal(dashboardSales(undefined), null);
  assert.equal(dashboardSales({ netSales: 10, shipping: 0 }, true), null);
});

test("FH same-period returns stay visible in the adjustment breakdown without changing net sales", () => {
  const row = {
    netSales: 0,
    shipping: 0,
    invoiceAdjustment: 4043.83,
    invoiceAdjustmentAdded: 4223.81,
    invoiceAdjustmentReversed: 179.98,
  };
  assert.deepEqual(pricingAdjustmentBreakdown(row), {
    added: 4223.81,
    reversed: 179.98,
    net: 4043.83,
  });
  assert.equal(dashboardSales(row), 4043.83);
  assert.deepEqual(
    pricingAdjustmentBreakdown({
      ...row,
      invoiceAdjustment: 0,
      invoiceAdjustmentAdded: 179.98,
    }),
    {
      added: 179.98,
      reversed: 179.98,
      net: 0,
    },
  );
});

test("return-only windows and saved receipts preserve signed net adjustments", () => {
  assert.deepEqual(
    pricingAdjustmentBreakdown({
      currentAdjustment: -179.98,
      invoiceAdjustmentAdded: 0,
      invoiceAdjustmentReversed: 179.98,
    }),
    {
      added: 0,
      reversed: 179.98,
      net: -179.98,
    },
  );
  assert.deepEqual(
    pricingAdjustmentBreakdown({
      currentAdjustment: 0,
      invoiceAdjustmentAdded: 0,
      invoiceAdjustmentReversed: 0,
    }),
    {
      added: 0,
      reversed: 0,
      net: 0,
    },
  );
});

test("missing, inconsistent and invalid breakdowns cannot invent recovery or hide reductions", () => {
  for (const row of [
    undefined,
    { invoiceAdjustment: 4043.83 },
    {
      invoiceAdjustment: 4043.83,
      invoiceAdjustmentAdded: null,
      invoiceAdjustmentReversed: 179.98,
    },
    {
      invoiceAdjustment: null,
      invoiceAdjustmentAdded: 4223.81,
      invoiceAdjustmentReversed: 179.98,
    },
    {
      invoiceAdjustment: 4223.81,
      invoiceAdjustmentAdded: 4223.81,
      invoiceAdjustmentReversed: 179.98,
    },
    {
      invoiceAdjustment: 4043.83,
      invoiceAdjustmentAdded: 4223.81,
      invoiceAdjustmentReversed: -179.98,
    },
    {
      invoiceAdjustment: Number.NaN,
      invoiceAdjustmentAdded: 4223.81,
      invoiceAdjustmentReversed: 179.98,
    },
    {
      invoiceAdjustment: 4043.83,
      invoiceAdjustmentAdded: Number.POSITIVE_INFINITY,
      invoiceAdjustmentReversed: 179.98,
    },
  ])
    assert.equal(pricingAdjustmentBreakdown(row), null);
});
