import assert from "node:assert/strict";
import test from "node:test";
import { prepFormulationKey, resolvedBatchYield } from "./prepYieldTimeline";

function version(
  date: string,
  sequence: number,
  quantity: number,
  batchYieldOz: number | null,
) {
  const components = [{ ingredientId: "onion", quantity, unit: "oz" }];
  return { date, sequence, components, batchYieldOz };
}

type Version = ReturnType<typeof version>;

function yieldFor(rows: Version[], selected: Version) {
  return resolvedBatchYield(
    rows,
    selected,
    (row) => row.date,
    (row) => row,
    (row) => prepFormulationKey("prep", row.components),
    (row) => row.sequence,
  );
}

test("formula identity follows ingredients and amounts, independent of line order and equivalent units", () => {
  const sauce = { ingredientId: "sauce", quantity: "2.00", unit: "fl oz" };
  const onion = { ingredientId: "onion", quantity: "16", unit: "oz" };
  const key = (lines: Parameters<typeof prepFormulationKey>[1]) =>
    prepFormulationKey("prep", lines);
  const original = key([sauce, onion]);
  assert.equal(original, key([{ ...onion, quantity: "1", unit: "lb" }, sauce]));
  assert.notEqual(original, key([{ ...onion, quantity: "15" }, sauce]));
  assert.notEqual(
    original,
    key([{ ...onion, ingredientId: "scallion" }, sauce]),
  );
  assert.notEqual(original, key([onion, { ...sauce, unit: "oz" }]));
});

test("a backdated correction supersedes the previous measurement, including overwritten revisions on the same day", () => {
  const original = version("2025-01-01", 1, 32, null);
  const march = version("2025-03-01", 2, 32, 10);
  const febReplaced = version("2025-02-01", 3, 40, 38);
  const febCorrection = version("2025-02-01", 4, 32, 13);
  const rows = [march, febCorrection, febReplaced, original];
  for (const selected of [original, febCorrection, march]) {
    assert.deepEqual(yieldFor(rows, selected), {
      batchYieldOz: 13,
      batchYieldFlOz: null,
    });
  }
  const clear = version("2025-02-01", 5, 32, null);
  assert.deepEqual(
    yieldFor([march, clear, febCorrection, febReplaced, original], original),
    {
      batchYieldOz: null,
      batchYieldFlOz: null,
    },
  );
});

test("a yield cannot cross an ingredient change even if the recipe later reverts", () => {
  const base = version("2025-01-01", 1, 32, null);
  const measured = version("2025-02-01", 2, 32, 16);
  const different = version("2025-04-01", 3, 20, null);
  const reverted = version("2025-05-01", 4, 32, null);
  const rows = [reverted, different, measured, base];
  assert.equal(yieldFor(rows, base).batchYieldOz, 16);
  assert.equal(yieldFor(rows, different).batchYieldOz, null);
  assert.equal(yieldFor(rows, reverted).batchYieldOz, null);
});
