import assert from "node:assert/strict";
import test from "node:test";

import type { HotColdAggregate } from "../api/types";
import {
  classifiedShare,
  classifiedTotal,
  displayClassifiedTotal,
  mergeStoreOptions,
  percentagePointDelta,
  splitKind,
  unclassifiedQuantityShare,
} from "./metrics";

const totals: HotColdAggregate = {
  hot: { quantity: 60, netSales: 420 },
  cold: { quantity: 40, netSales: 580 },
  unclassified: { quantity: 5, netSales: 25 },
  classifiedLineCount: 100,
  unclassifiedLineCount: 5,
  mappingCoveragePercent: (100 / 105) * 100,
};

test("hot and cold shares use only classified drinks", () => {
  assert.equal(classifiedTotal(totals, "quantity"), 100);
  assert.equal(classifiedShare(totals, "hot", "quantity"), 60);
  assert.equal(classifiedShare(totals, "cold", "quantity"), 40);
  assert.equal(unclassifiedQuantityShare(totals), (5 / 105) * 100);
});

test("quantity and net-sales views use independent measures", () => {
  assert.ok(Math.abs(classifiedShare(totals, "cold", "netSales") - 58) < 1e-9);
  assert.ok(
    Math.abs(
      (percentagePointDelta(
        totals,
        {
          hot: { quantity: 50, netSales: 500 },
          cold: { quantity: 50, netSales: 500 },
          unclassified: { quantity: 0, netSales: 0 },
          classifiedLineCount: 100,
          unclassifiedLineCount: 0,
          mappingCoveragePercent: 100,
        },
        "netSales",
      ) ?? 0) - 8,
    ) < 1e-9,
  );
});

test("chart shares never become negative or exceed one hundred for refunds", () => {
  const signed: HotColdAggregate = {
    hot: { quantity: 10, netSales: 25 },
    cold: { quantity: -2, netSales: -5 },
    unclassified: { quantity: -1, netSales: -2 },
    classifiedLineCount: 12,
    unclassifiedLineCount: 1,
    mappingCoveragePercent: (12 / 13) * 100,
  };

  assert.equal(classifiedTotal(signed, "netSales"), 20);
  assert.equal(displayClassifiedTotal(signed, "netSales"), 25);
  assert.equal(classifiedShare(signed, "hot", "netSales"), 100);
  assert.equal(classifiedShare(signed, "cold", "netSales"), 0);
  assert.equal(unclassifiedQuantityShare(signed), 0);
});

test("split kind identifies products served one or both ways", () => {
  assert.equal(splitKind(totals), "both");
  assert.equal(
    splitKind({ ...totals, cold: { quantity: 0, netSales: 0 } }),
    "hot",
  );
  assert.equal(
    splitKind({ ...totals, hot: { quantity: 0, netSales: 0 } }),
    "cold",
  );
});

test("store options remain available after a filtered response", () => {
  const options = mergeStoreOptions(
    [
      { storeId: "109", storeName: "Devils Lake" },
      { storeId: "120", storeName: "Fargo" },
    ],
    [{ storeId: "109", storeName: "Devils Lake" }],
  );

  assert.deepEqual(options, [
    { storeId: "109", storeName: "Devils Lake" },
    { storeId: "120", storeName: "Fargo" },
  ]);
});
