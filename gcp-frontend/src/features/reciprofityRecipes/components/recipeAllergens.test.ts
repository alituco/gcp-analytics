import assert from "node:assert/strict";
import test from "node:test";

import { parseRecipeAllergens } from "./allergenParsing";

test("recipe allergens preserve source labels and split source delimiters", () => {
  assert.deepEqual(parseRecipeAllergens("Milk; Soybeans; Tree Nuts"), [
    "Milk",
    "Soybeans",
    "Tree Nuts",
  ]);
  assert.deepEqual(parseRecipeAllergens("Eggs, Wheat"), ["Eggs", "Wheat"]);
});

test("recipe allergens omit empty and duplicate source labels", () => {
  assert.deepEqual(parseRecipeAllergens(" Milk ; ; Milk "), ["Milk"]);
  assert.deepEqual(parseRecipeAllergens(null), []);
});
