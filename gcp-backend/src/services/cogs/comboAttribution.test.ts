import test from "node:test";
import assert from "node:assert/strict";

import {
  allocateLargestRemainder,
  allocateMappedWeightedCombo,
  allocatePartiallyMappedWeightedCombo,
} from "./comboAttribution";

test("allocateMappedWeightedCombo allocates by standalone price weight", () => {
  const allocations = allocateMappedWeightedCombo({
    parentAmountCents: 1800,
    children: [
      {
        lineId: "taco",
        qtySold: 4,
        isMapped: true,
        standalonePriceCents: 400,
      },
      {
        lineId: "drink",
        qtySold: 1,
        isMapped: true,
        standalonePriceCents: 200,
      },
    ],
  });

  assert.ok(allocations);
  assert.equal(allocations?.get("taco"), 1600);
  assert.equal(allocations?.get("drink"), 200);
});

test("allocateLargestRemainder keeps total exact with fractional splits", () => {
  const allocations = allocateLargestRemainder({
    totalCents: 100,
    weightedValues: [
      { lineId: "a", weightedValue: 2 },
      { lineId: "b", weightedValue: 1 },
    ],
  });

  assert.ok(allocations);
  assert.equal(allocations?.get("a"), 67);
  assert.equal(allocations?.get("b"), 33);

  const total = Array.from(allocations?.values() ?? []).reduce(
    (sum, value) => sum + value,
    0,
  );
  assert.equal(total, 100);
});

test("allocateMappedWeightedCombo returns null when any child is not mapped", () => {
  const allocations = allocateMappedWeightedCombo({
    parentAmountCents: 1800,
    children: [
      {
        lineId: "taco",
        qtySold: 4,
        isMapped: true,
        standalonePriceCents: 400,
      },
      {
        lineId: "drink",
        qtySold: 1,
        isMapped: false,
        standalonePriceCents: 200,
      },
    ],
  });

  assert.equal(allocations, null);
});

test("allocateMappedWeightedCombo returns null when any child is unpriced", () => {
  const allocations = allocateMappedWeightedCombo({
    parentAmountCents: 1800,
    children: [
      {
        lineId: "taco",
        qtySold: 4,
        isMapped: true,
        standalonePriceCents: 400,
      },
      {
        lineId: "drink",
        qtySold: 1,
        isMapped: true,
        standalonePriceCents: null,
      },
    ],
  });

  assert.equal(allocations, null);
});

test("allocatePartiallyMappedWeightedCombo allocates covered share and keeps remainder on parent", () => {
  const allocation = allocatePartiallyMappedWeightedCombo({
    parentAmountCents: 1800,
    children: [
      {
        lineId: "taco",
        qtySold: 4,
        isMapped: true,
        standalonePriceCents: 400,
      },
      {
        lineId: "drink",
        qtySold: 1,
        isMapped: true,
        standalonePriceCents: 200,
      },
      {
        lineId: "unmapped-side",
        qtySold: 1,
        isMapped: false,
        standalonePriceCents: null,
      },
    ],
  });

  assert.ok(allocation);
  assert.equal(allocation?.coveredParentCents, 1500);
  assert.equal(allocation?.parentRemainderCents, 300);
  assert.equal(allocation?.childAllocations.get("taco"), 1333);
  assert.equal(allocation?.childAllocations.get("drink"), 167);
});

test("allocatePartiallyMappedWeightedCombo equals strict result when all children are eligible", () => {
  const allocation = allocatePartiallyMappedWeightedCombo({
    parentAmountCents: 1800,
    children: [
      {
        lineId: "taco",
        qtySold: 4,
        isMapped: true,
        standalonePriceCents: 400,
      },
      {
        lineId: "drink",
        qtySold: 1,
        isMapped: true,
        standalonePriceCents: 200,
      },
    ],
  });

  assert.ok(allocation);
  assert.equal(allocation?.coveredParentCents, 1800);
  assert.equal(allocation?.parentRemainderCents, 0);
  assert.equal(allocation?.childAllocations.get("taco"), 1600);
  assert.equal(allocation?.childAllocations.get("drink"), 200);
});

test("allocatePartiallyMappedWeightedCombo returns null when there are no eligible children", () => {
  const allocation = allocatePartiallyMappedWeightedCombo({
    parentAmountCents: 1800,
    children: [
      {
        lineId: "a",
        qtySold: 1,
        isMapped: false,
        standalonePriceCents: null,
      },
      {
        lineId: "b",
        qtySold: 1,
        isMapped: false,
        standalonePriceCents: null,
      },
    ],
  });

  assert.equal(allocation, null);
});
