import assert from "node:assert/strict";
import test from "node:test";
import {
  MOOYAH_RECIPE_COST_BASIS,
  purchaseCutoffLabel,
  hasPurchaseHistorySource,
} from "./costBasis";

test("latest purchase basis is independent of calendar year", () => {
  assert.equal(
    MOOYAH_RECIPE_COST_BASIS.basis,
    "latest_available_purchase_prices",
  );
  assert.equal(
    MOOYAH_RECIPE_COST_BASIS.label,
    "Latest purchase prices · All stores",
  );
  assert.doesNotMatch(MOOYAH_RECIPE_COST_BASIS.label, /2025|2026/);
});

test("the latest date label uses the imported data cutoff", () => {
  assert.equal(purchaseCutoffLabel("2026-10-22"), "Oct 22, 2026");
  assert.equal(purchaseCutoffLabel("2025-12-31"), "Dec 31, 2025");
  assert.equal(purchaseCutoffLabel(undefined), null);
  assert.equal(purchaseCutoffLabel("Not a date"), null);
});

test("multiple loaded purchase imports are available even without one source filename", () => {
  assert.equal(
    hasPurchaseHistorySource({
      sourceFile: null,
      sourceFiles: ["purchases-2025.csv", "purchases-2026.csv"],
    }),
    true,
  );
  assert.equal(hasPurchaseHistorySource({ sourceFile: "purchases.csv" }), true);
  assert.equal(
    hasPurchaseHistorySource({ sourceFile: null, sourceFiles: [] }),
    false,
  );
  assert.equal(hasPurchaseHistorySource(undefined), false);
});
