import assert from "node:assert/strict";
import test from "node:test";

import type { DunnHotColdRule } from "../services/dunn/dunnHotColdAthena.service";
import { buildReviewedDunnHotColdRules } from "./publish_dunn_hot_cold_rule_revision";

test("reviewed rules replace exact pairs without changing reused item IDs", () => {
  const base: DunnHotColdRule[] = [
    {
      itemId: "4753",
      buttonName: "MCoffee+Espresso",
      drinkName: "Medium Coffee + Espresso",
      classification: "variable",
    },
    {
      itemId: "4955",
      buttonName: "BurritoPhillyCheeseSteak",
      drinkName: null,
      classification: "excluded",
    },
  ];
  const revised = buildReviewedDunnHotColdRules(base, [
    {
      itemId: "4753",
      buttonName: "MCoffee+Espresso",
      drinkName: "Medium Coffee + Espresso",
      classification: "variable",
    },
    {
      itemId: "4955",
      buttonName: "PhillyCheeseSteakBurrito",
      drinkName: null,
      classification: "excluded",
    },
  ]);

  assert.deepEqual(
    revised.map((rule) => [rule.itemId, rule.buttonName, rule.classification]),
    [
      ["4753", "MCoffee+Espresso", "variable"],
      ["4955", "BurritoPhillyCheeseSteak", "excluded"],
      ["4955", "PhillyCheeseSteakBurrito", "excluded"],
    ],
  );
});
