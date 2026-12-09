import assert from "node:assert/strict";
import test from "node:test";
import { biRefreshSlot, parseBiRefreshBatch } from "./biRefresh";

const day = "2026-12-09";
const snapshot = {
  storeId: 23,
  businessDate: day,
  fetchedAt: "2026-12-09T20:00:00Z",
  items: [
    { code: "7001", name: "TNS Biscuit", quantity: "1", netSales: "2.4037" },
  ],
};
const failure = { storeId: 23, businessDate: "2026-12-08", error: "HTTPError" };
const batch = {
  brandKey: "dunn_brothers",
  throughDate: day,
  storeIds: [23],
  snapshots: [snapshot],
  failures: [failure],
};

test("refresh keeps exact store-day scopes, upstream precision and explicit failures", () => {
  assert.deepEqual(parseBiRefreshBatch(batch, day), {
    snapshots: [snapshot],
    failures: [failure],
  });
  assert.deepEqual(
    parseBiRefreshBatch(
      { ...batch, snapshots: [{ ...snapshot, items: [] }] },
      day,
    ).snapshots[0].items,
    [],
  );
  for (const invalid of [
    { ...batch, snapshots: [] },
    { ...batch, storeIds: [23, 23] },
    { ...batch, failures: [{ ...failure, businessDate: day }] },
    { ...batch, throughDate: "2026-12-08" },
    { ...batch, snapshots: [{ ...snapshot, storeId: 25 }] },
    {
      ...batch,
      snapshots: [
        { ...snapshot, items: [{ ...snapshot.items[0], netSales: 2.4037 }] },
      ],
    },
  ])
    assert.throws(() => parseBiRefreshBatch(invalid, day));
});

test("BI follows regular slots and selected daytime dry-run hours", () => {
  const now = new Date("2026-12-09T17:17:56Z");
  for (const hour of [9, 13, 17]) {
    assert.equal(biRefreshSlot(now, day, hour, true)?.today, day);
  }
  assert.equal(biRefreshSlot(now, day, 14, true), undefined);
  assert.equal(
    biRefreshSlot(now, day, 3, false)?.at,
    "2026-12-09T17:17:00.000Z",
  );
});
