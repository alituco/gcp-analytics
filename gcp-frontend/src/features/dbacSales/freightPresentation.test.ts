import test from "node:test";
import assert from "node:assert/strict";
import { displaySales, salesValue, salesLabel } from "./freightPresentation";

test("invoice mode preserves Shopify values and only includes evidenced freight", () => {
  const row = {
    netSales: 3092.33,
    shipping: 0,
    invoiceSales: 11268.16,
    invoiceFreight: 173.37,
    comparisonNetSales: 500,
    comparisonShipping: 20,
    comparisonInvoiceSales: 1500,
    comparisonInvoiceFreight: null,
  };
  assert.equal(displaySales(row, false), 3092.33);
  assert.equal(displaySales(row, true), 3092.33);
  assert.equal(displaySales(row, false, true), 11268.16);
  assert.equal(displaySales(row, true, true), 11441.53);
  assert.equal(displaySales(row, true, true, true), null);
  assert.equal(displaySales(row, false, true, true), 1500);
  assert.equal(displaySales(null, true, true), null);
  assert.equal(
    displaySales({ ...row, invoiceFreight: null }, true, true),
    null,
  );
  assert.equal(displaySales({ ...row, invoiceSales: null }, false, true), null);
  assert.equal(salesLabel(false, true), "Invoice value");
  assert.equal(salesLabel(true, true), "Invoice value incl. freight");
});

test("P8 Wholesale includes exactly the recorded freight, with a distinct label", () => {
  assert.equal(salesValue(15134.94, 340, false), 15134.94);
  assert.equal(salesValue(15134.94, 340, true), 15474.94);
  assert.equal(salesLabel(false), "Net sales");
  assert.equal(salesLabel(true), "Sales incl. freight");
});

test("shipping-only reversals stay signed and unknown freight never becomes zero", () => {
  assert.equal(salesValue(0, -5.25, true), -5.25);
  assert.equal(salesValue(0, 0, true), 0);
  assert.equal(salesValue(0.1, 0.2, true), 0.3);
  assert.equal(salesValue(null, 10, true), null);
  assert.equal(salesValue(100, null, true), null);
  assert.equal(salesValue(100, undefined, true), null);
  assert.equal(salesValue(100, undefined, false), 100);
});
