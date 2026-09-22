import assert from "node:assert/strict";
import test from "node:test";

import type {
  DunnHotColdRawSourceRow,
  DunnHotColdRule,
} from "./dunnHotColdAthena.service";
import { classifyDunnHotColdRawWeek } from "./dunnHotColdLocalClassifier.service";

const rules: DunnHotColdRule[] = [
  {
    itemId: "3280",
    buttonName: "LBrewedCoffee",
    drinkName: "Brewed Coffee",
    classification: "hot",
  },
  {
    itemId: "3458",
    buttonName: "LHoneySpicedLatte",
    drinkName: "Honey Spiced Latte",
    classification: "variable",
  },
  {
    itemId: "3862",
    buttonName: "MTea",
    drinkName: "Tea",
    classification: "variable",
  },
  {
    itemId: "3954",
    buttonName: "Bacon&CheddarBurrito",
    drinkName: null,
    classification: "excluded",
  },
];

function raw(
  overrides: Partial<DunnHotColdRawSourceRow> = {},
): DunnHotColdRawSourceRow {
  return {
    businessDate: "2026-08-10",
    storeIdNum: 109,
    checkNum: "30714",
    orderNum: "30714",
    timeslipId: "1",
    itemJn: "1",
    parentJn: null,
    itemId: "3280",
    itemName: "LBrewedCoffee",
    quantity: 1,
    netSalesCents: 369,
    sourceIngestedAt: "2026-08-11 01:00:00.000",
    ...overrides,
  };
}

test("local classifier keeps multiple drinks and reused order numbers independent", () => {
  const result = classifyDunnHotColdRawWeek(
    [
      raw(),
      raw({
        itemJn: "2",
        itemId: "3458",
        itemName: "LHoneySpicedLatte",
        netSalesCents: 709,
      }),
      raw({
        itemJn: "3",
        parentJn: "2",
        itemId: "3985",
        itemName: "Hot/Steamed",
        netSalesCents: 0,
      }),
      raw({
        businessDate: "2026-08-14",
        storeIdNum: 120,
        timeslipId: "2",
        itemJn: "1",
      }),
    ],
    rules,
  );
  assert.equal(result.rows.length, 3);
  assert.deepEqual(
    result.rows.map((row) => [row.storeIdNum, row.itemId, row.classification]),
    [
      [109, "3280", "hot"],
      [109, "3458", "hot"],
      [120, "3280", "hot"],
    ],
  );
  assert.equal(result.rows[1].classificationMethod, "explicit_hot");
});

test("order 36482 recognizes the POS HotorSteamed tea modifier as hot", () => {
  const result = classifyDunnHotColdRawWeek(
    [
      raw({
        businessDate: "2026-09-15",
        storeIdNum: 31,
        checkNum: "36482",
        orderNum: "36482",
        timeslipId: "626",
        itemJn: "2",
        itemId: "3862",
        itemName: "MTea",
        netSalesCents: 409,
      }),
      raw({
        businessDate: "2026-09-15",
        storeIdNum: 31,
        checkNum: "36482",
        orderNum: "36482",
        timeslipId: "626",
        itemJn: "3",
        parentJn: "2",
        itemId: "4308",
        itemName: "HotorSteamed",
        netSalesCents: 0,
      }),
    ],
    rules,
  );

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].classification, "hot");
  assert.equal(result.rows[0].classificationMethod, "explicit_hot");
});

test("local classifier excludes food, preserves unmapped drinks, and totals modifiers", () => {
  const result = classifyDunnHotColdRawWeek(
    [
      raw({ itemId: "3954", itemName: "Bacon&CheddarBurrito" }),
      raw({ itemJn: "2", itemId: "9999", itemName: "MysteryDrink" }),
      raw({
        itemJn: "3",
        parentJn: "2",
        itemId: "3986",
        itemName: "Iced",
        netSalesCents: 50,
      }),
    ],
    rules,
  );
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].classification, "cold");
  assert.equal(result.rows[0].classificationMethod, "explicit_cold");
  assert.equal(result.rows[0].modifierNetSalesCents, 50);
});

test("local classifier excludes known gift-card administration items", () => {
  const result = classifyDunnHotColdRawWeek(
    [
      raw({
        itemId: "3272",
        itemName: "GiftCardActivate",
        quantity: 1,
        netSalesCents: 5000,
      }),
      raw({
        itemJn: "2",
        itemId: "3275",
        itemName: "GiftCardAddValue",
        quantity: 1,
        netSalesCents: 2500,
      }),
    ],
    rules,
  );

  assert.deepEqual(result.rows, []);
});

test("latest payloads dedupe exactly while conflicting payloads fail readiness", () => {
  const older = raw({ sourceIngestedAt: "2026-08-11 00:00:00.000" });
  const latest = raw({ sourceIngestedAt: "2026-08-11 01:00:00.000" });
  const result = classifyDunnHotColdRawWeek(
    [older, latest, { ...latest }, { ...latest, netSalesCents: 399 }],
    rules,
  );
  assert.equal(result.readiness.sourceRowCount, 4);
  assert.equal(result.readiness.sourceConflictingPhysicalKeyCount, 1);
});

test("zero-JN shadows are removed only when an exact real item exists", () => {
  const result = classifyDunnHotColdRawWeek(
    [raw({ itemJn: "0" }), raw({ itemJn: "4" })],
    rules,
  );
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].itemJn, "4");
  assert.equal(result.readiness.sourceConflictingPhysicalKeyCount, 0);
});
