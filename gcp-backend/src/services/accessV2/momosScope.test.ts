import assert from "node:assert/strict";
import test from "node:test";
import { adapterExecution } from "./adapterTestSupport";
import { runWithAccessExecution } from "./runtime";
import {
  momosCoversRequestedStores,
  momosReadableStoreNumbers,
} from "./momosScope";

test("rolling ratings remain available for current full-history stores and exclude former stores", () => {
  const execution = adapterExecution("rusty_taco", [
    { storeId: 11, startDate: null, endDateExclusive: null },
    { storeId: 12, startDate: "2025-01-01", endDateExclusive: "2026-11-01" },
  ]);
  runWithAccessExecution(execution, () => {
    assert.deepEqual(momosReadableStoreNumbers(), [1]);
    assert.equal(momosCoversRequestedStores([1]), true);
    assert.equal(momosCoversRequestedStores([2]), false);
    assert.equal(momosCoversRequestedStores(), false);
    assert.deepEqual(momosReadableStoreNumbers([999]), []);
    assert.equal(momosCoversRequestedStores([999]), false);
    assert.equal(momosCoversRequestedStores([]), false);
  });
});

test("corporate full-history ratings stay scoped to their brand and cannot use numeric-key collisions", () => {
  const execution = adapterExecution("rusty_taco", [
    { storeId: 11, startDate: null, endDateExclusive: null },
  ]);
  runWithAccessExecution(execution, () => {
    assert.equal(momosCoversRequestedStores(), true);
    assert.deepEqual(momosReadableStoreNumbers(), [1]);
  });
  runWithAccessExecution(
    {
      ...execution,
      loaded: {
        ...execution.loaded,
        stores: [
          ...execution.loaded.stores,
          { ...execution.loaded.stores[0], storeId: 99, storeKey: "001" },
        ],
      },
    },
    () => {
      assert.deepEqual(momosReadableStoreNumbers(), []);
      assert.equal(momosCoversRequestedStores([1]), false);
    },
  );
  assert.deepEqual(momosReadableStoreNumbers([3]), [3]);
  assert.equal(momosReadableStoreNumbers(), undefined);
});
