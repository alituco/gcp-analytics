import assert from "node:assert/strict";
import test from "node:test";
import {
  breakdownCostPerItem,
  ingredientMarginPerItem,
  salesDateError,
  salesMoney,
  salesPercent,
} from "./recipeSalesDisplay";
import type { RecipeSalesResult } from "./recipeSalesTypes";

test("ingredient margin and breakdown use the priced cohort, including negative default offsets", () => {
  const data = {
    sales: { signedUnits: 10 },
    priced: { signedUnits: 3, estimatedIngredientMargin: 15 },
  } as RecipeSalesResult;
  assert.equal(ingredientMarginPerItem(data), 5);
  assert.equal(breakdownCostPerItem(-6, data.priced.signedUnits), -2);
  assert.equal(breakdownCostPerItem(12, data.priced.signedUnits), 4);
});

test("missing costs and empty denominators never become zero-dollar estimates", () => {
  assert.equal(salesMoney(null), "—");
  assert.equal(salesPercent(undefined), "—");
  assert.equal(salesMoney(NaN), "—");
  assert.equal(salesMoney(0), "$0.00");
  assert.equal(breakdownCostPerItem(null, 3), null);
  assert.equal(breakdownCostPerItem(3, 0), null);
  assert.equal(
    ingredientMarginPerItem({
      priced: { signedUnits: 0, estimatedIngredientMargin: 0 },
    } as RecipeSalesResult),
    null,
  );
  assert.equal(
    ingredientMarginPerItem({
      priced: { signedUnits: 3, estimatedIngredientMargin: null },
    } as RecipeSalesResult),
    null,
  );
});

test("sales dates require real calendar dates and an ordered range", () => {
  assert.equal(salesDateError("2026-03-01", "2026-10-19"), null);
  assert.equal(salesDateError("2024-02-29", "2024-03-01"), null);
  assert.match(salesDateError("2026-02-30", "2026-03-01")!, /valid/);
  assert.match(salesDateError("2026-10-19", "2026-03-01")!, /on or before/);
  assert.match(salesDateError("", "2026-03-01")!, /valid/);
});
