import assert from "node:assert/strict";
import test from "node:test";

import type { HotColdAggregate, HotColdStore, HotColdWeek } from "../api/types";
import {
  classifiedShare,
  classifiedTotal,
  displayClassifiedTotal,
  mergeStoreOptions,
  percentagePointDelta,
  splitKind,
  sortStores,
  weeklyTrendWindow,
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

test("store hot sorting ranks by percentage rather than volume and follows the selected measure", () => {
  const stores: HotColdStore[] = [
    {
      ...totals,
      storeId: "1",
      storeName: "Large",
      hot: { quantity: 900, netSales: 500 },
      cold: { quantity: 100, netSales: 500 },
    },
    {
      ...totals,
      storeId: "2",
      storeName: "Small",
      hot: { quantity: 95, netSales: 90 },
      cold: { quantity: 5, netSales: 10 },
    },
    {
      ...totals,
      storeId: "3",
      storeName: "Empty",
      hot: { quantity: 0, netSales: 0 },
      cold: { quantity: 0, netSales: 0 },
    },
  ];
  assert.deepEqual(
    sortStores(stores, "hot", "quantity").map((store) => store.storeId),
    ["2", "1", "3"],
  );
  assert.deepEqual(
    sortStores(stores, "cold", "netSales").map((store) => store.storeId),
    ["1", "2", "3"],
  );
  assert.deepEqual(
    sortStores(stores, "total", "quantity").map((store) => store.storeId),
    ["1", "2", "3"],
  );
  assert.equal(stores[0].storeId, "1");
});

test("weekly trend includes WTD, crosses years, and keeps gaps inside a 12-calendar-week window", () => {
  const weeks: HotColdWeek[] = Array.from({ length: 15 }, (_, index) => {
    const start = new Date("2025-11-03T00:00:00Z");
    start.setUTCDate(start.getUTCDate() + index * 7);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    return {
      ...totals,
      weekStart: start.toISOString().slice(0, 10),
      weekEnd: end.toISOString().slice(0, 10),
      dataThrough: end.toISOString().slice(0, 10),
      isPartial: false,
    };
  });
  const selected = weeks[13];
  selected.isPartial = true;
  const result = weeklyTrendWindow([...weeks].reverse(), selected.weekStart);
  assert.equal(result.length, 12);
  assert.equal(result[0].weekStart, weeks[2].weekStart);
  assert.equal(result[11].weekStart, selected.weekStart);
  assert.equal(result[11].isPartial, true);
  const withGap = weeklyTrendWindow(
    weeks.filter((_, index) => index !== 4),
    selected.weekStart,
  );
  assert.equal(withGap.length, 11);
  assert.equal(withGap[0].weekStart, weeks[2].weekStart);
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
