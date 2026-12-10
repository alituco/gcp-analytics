import assert from "node:assert/strict";
import test from "node:test";
import {
  invoiceWarningClassifier,
  type InvoiceFormat,
} from "./itradeInvoiceWarnings";
const original: InvoiceFormat = {
  supplier: "Supplier",
  sku: "01",
  pack: "4 x 1 GAL",
  billing: "CS",
  masterCount: "4",
  masterSize: "1",
  masterUnit: "GAL",
};
test("only a new supplier SKU or an unconvertible measurement change warns", () => {
  const classify = invoiceWarningClassifier([original]);
  assert.equal(
    classify({ ...original, supplier: "Other" }, false, null, true),
    "New SKU",
  );
  assert.equal(classify(original, false, null, true), null);
  assert.equal(
    classify(
      { ...original, pack: "4x1.00 gal", masterCount: "4.0" },
      true,
      null,
      true,
    ),
    null,
  );
  assert.equal(
    classify({ ...original, billing: "EA" }, true, null, true),
    "Measurement changed",
  );
  assert.equal(
    classify({ ...original, masterUnit: "LB" }, true, null, true),
    "Measurement changed",
  );
  assert.equal(
    classify({ ...original, billing: "EA" }, true, null, false),
    null,
  );
  assert.equal(
    classify({ ...original, masterSize: null }, true, null, true),
    null,
  );
  assert.equal(
    invoiceWarningClassifier([])(original, true, "4x1 GAL", true),
    null,
  );
  assert.equal(
    invoiceWarningClassifier([])(
      { ...original, billing: "EA" },
      true,
      "4x1 GAL",
      true,
    ),
    "Measurement changed",
  );
});
