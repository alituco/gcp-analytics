import test from "node:test";
import assert from "node:assert/strict";
import { salesValue, salesLabel } from "./freightPresentation";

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
