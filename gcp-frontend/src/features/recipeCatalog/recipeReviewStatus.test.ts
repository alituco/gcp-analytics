import assert from "node:assert/strict";
import test from "node:test";
import { recipeReviewStatus } from "./recipeReviewStatus";
import type { CatalogHistoricalCost } from "./types";

const source: CatalogHistoricalCost = {
  month: "2026-10",
  asOf: "2026-10-22",
  total: 2,
  knownSubtotal: 2,
  complete: true,
  pricedInputs: 1,
  requiredInputs: 1,
  storeCount: 2,
  missing: [],
  lines: [],
  componentCosts: [],
};

test("specific Ops answers do not declare the whole recipe approved", () => {
  const status = recipeReviewStatus({
    ...source,
    opsConfirmations: ["One serving uses 2 oz"],
    assumptions: ["Estimated pack conversion"],
    componentCosts: [
      {
        componentId: "one",
        cost: 2,
        knownSubtotal: 2,
        complete: true,
        opsConfirmations: ["One serving uses 2 oz"],
      },
    ],
  });
  assert.equal(status?.label, "Uses estimates");
  assert.deepEqual(status?.confirmations, ["One serving uses 2 oz"]);
});

test("unpriced information takes priority over an estimated or confirmed portion", () => {
  assert.equal(
    recipeReviewStatus({
      ...source,
      complete: false,
      total: null,
      opsConfirmations: ["Portion confirmed"],
      assumptions: ["Estimated yield"],
    })?.label,
    "Missing information",
  );
  assert.equal(recipeReviewStatus(source)?.label, "From source data");
  assert.equal(recipeReviewStatus(null), null);
});
