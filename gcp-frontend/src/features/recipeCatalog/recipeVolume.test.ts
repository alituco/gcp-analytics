import assert from "node:assert/strict";
import test from "node:test";
import { recipeWeight, weightPerFluidOunce } from "./recipeVolume";

test("costing uses the weight of one measured US fluid ounce", () => {
  const ounce = recipeWeight({ quantity: 1, unit: "oz" })!;
  const pounds = recipeWeight({ quantity: 0.125, unit: "lb" })!;
  assert.deepEqual(ounce, { ounces: 1, label: "1 oz" });
  assert.deepEqual(pounds, { ounces: 2, label: "0.125 lb" });
  assert.equal(weightPerFluidOunce(ounce.ounces, ".8"), 1.25);
  assert.equal(weightPerFluidOunce(pounds.ounces, "1.6"), 1.25);
});

test("a missing or non-weight recipe portion cannot supply a density", () => {
  for (const unit of ["fl oz", "ea", null]) {
    assert.equal(recipeWeight({ quantity: 1, unit }), null);
  }
  for (const quantity of [0, null, -1, Infinity]) {
    assert.equal(recipeWeight({ quantity, unit: "oz" }), null);
  }
  for (const volume of ["", " ", "0", "-1", "abc", "0x11", "Infinity"]) {
    assert.equal(weightPerFluidOunce(1, volume), null);
  }
});
