import assert from "node:assert/strict";
import test from "node:test";
import { adapterExecution } from "../accessV2/adapterTestSupport";
import { runWithAccessExecution } from "../accessV2/runtime";
import {
  buildSalesHorizons,
  mooyahComparisons,
  storeHorizons,
} from "./comparableHorizons";

const shift = (day: string, offset: number) =>
  new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10);
const dates = (start: string, count: number) =>
  Array.from({ length: count }, (_, i) => shift(start, i));
function bounds(start: string, end: string, quarter = start, period = start) {
  const range = (from: string, offset = 0) => ({
    startDate: shift(from, offset),
    endDate: shift(end, offset),
  });
  return {
    ptd: range(period),
    qtd: range(quarter),
    ytd: range(start),
    lyPtd: range(period, -364),
    lyQtd: range(quarter, -364),
    lyYtd: range(start, -364),
  };
}
const amount = (netCents: number) => ({ netCents, checks: 1 });

test("South Jordan excludes pre-opening tests only from comparison, and includes both missed Thanksgivings at zero", () => {
  const fiscal = bounds("2026-01-05", "2026-12-17", "2026-10-05", "2026-12-07");
  function side(from: string, missing: string, netCents: number) {
    const expected = dates(from, 347).map((date) => ({ storeId: 151, date }));
    return {
      expected,
      days: expected
        .filter((row) => row.date !== missing)
        .map((row) => ({
          ...row,
          ...amount(row.date < "2025-04-07" ? 1 : netCents),
        })),
    };
  }
  const { horizonComparisons, dailyComparisons } = mooyahComparisons(
    {
      start: fiscal.ytd.startDate,
      date: fiscal.ytd.endDate,
      ...side("2026-01-05", "2026-11-26", 200),
      comparison: side("2025-01-06", "2025-11-27", 100),
      stores: [
        { id: 151, storeKey: "0359" },
        { id: 42, storeKey: "42" },
      ],
    },
    fiscal,
  );
  const [ptd, qtd, ytd] = horizonComparisons!;
  assert.deepEqual(
    dailyComparisons.find((d) => d.date === "2026-11-26"),
    {
      storeId: 151,
      date: "2026-11-26",
      netCents: 0,
      checks: 0,
      priorNetCents: 0,
      priorChecks: 0,
    },
  );
  assert.equal(ptd.coverage.matchedDays, 11);
  assert.equal(qtd.coverage.matchedDays, 74);
  assert.equal(qtd.coverage.eligibleDays, 74);
  assert.deepEqual(ytd.coverage, {
    matchedDays: 256,
    eligibleDays: 256,
    excludedDays: 91,
    comparisonStart: "2026-04-06",
    storeCount: 1,
  });
  assert.equal(ytd.netCents, 346 * 200);
  assert.equal(ytd.checks, 346);
  assert.equal(ytd.matchedNetCents, 255 * 200);
  assert.equal(ytd.priorNetCents, 255 * 100);
});

test("short internal gaps count as zero and actual sales win on a scheduled closure", () => {
  const fiscal = bounds("2026-11-25", "2026-11-28");
  const store = {
    storeKey: "1",
    current: new Map([
      ["2026-11-25", amount(200)],
      ["2026-11-26", amount(320)],
    ]),
    prior: new Map([
      ["2025-11-26", amount(100)],
      ["2025-11-28", amount(160)],
    ]),
    authorized: () => true,
  };
  const [missing] = storeHorizons(fiscal, store);
  assert.equal(missing.netCents, 520);
  assert.equal(missing.coverage.matchedDays, 2);
  assert.equal(missing.matchedNetCents, 520);
  assert.equal(missing.priorNetCents, 100);
  const [known] = storeHorizons(fiscal, store, {
    closedDates: [
      "2025-11-27",
      "2026-11-27",
      "2026-11-28",
      "2025-11-29",
      "2026-11-26",
    ],
  });
  assert.equal(known.coverage.matchedDays, 4);
  assert.equal(known.matchedNetCents, 520);
  assert.equal(known.priorNetCents, 260);
  const [limited] = storeHorizons(
    fiscal,
    { ...store, authorized: (d) => d !== "2025-11-27" },
    { closedDates: ["2025-11-27"] },
  );
  assert.equal(limited.coverage.excludedDays, 3);
  assert.equal(limited.coverage.matchedDays, 1);
  assert.equal(limited.matchedNetCents, 200);
});

test("a reported zero can be paired but no rate is invented with a zero LY baseline", () => {
  const fiscal = bounds("2026-11-26", "2026-11-26");
  const now = [{ storeKey: "006", date: "2026-11-26", ...amount(2000) }];
  const ly = [
    { storeKey: "6", date: "2025-11-26", ...amount(100) },
    { storeKey: "6", date: "2025-11-27", ...amount(0) },
  ];
  const [zero] = buildSalesHorizons("dunn_brothers", fiscal, now, ly, [6]);
  assert.equal(zero.coverage.matchedDays, 1);
  assert.equal(zero.varianceToLY, null);
  const [missing] = buildSalesHorizons("dunn_brothers", fiscal, now, [], [6]);
  assert.equal(missing.coverage.matchedDays, 0);
  assert.equal(missing.sales, 20);
  assert.equal(missing.varianceToLY, null);
});

test("access windows restrict both sides independently and do not count another store's dates", () => {
  const fiscal = bounds("2026-11-03", "2026-11-04");
  const current = [
    { storeKey: "1", date: "2026-11-03", ...amount(300) },
    { storeKey: "2", date: "2026-11-03", ...amount(1000) },
  ];
  const prior = [{ storeKey: "1", date: "2025-11-04", ...amount(100) }];
  runWithAccessExecution(adapterExecution(), () => {
    const [ptd] = buildSalesHorizons(
      "rusty_taco",
      fiscal,
      current,
      prior,
      [1, 2],
    );
    assert.equal(ptd.sales, 3);
    assert.equal(ptd.varianceToLY, null);
    assert.deepEqual(ptd.coverage, {
      matchedDays: 0,
      eligibleDays: 0,
      excludedDays: 2,
      comparisonStart: null,
      storeCount: 1,
    });
  });
});

test("a 53-week year keeps the seven overlapping dates separate and date rules stay brand-specific", () => {
  const fiscal = bounds("2026-01-05", "2027-01-10");
  const rows = (date: string, net: number) =>
    dates(date, 371).map((date) => ({ date, storeKey: "359", ...amount(net) }));
  const [period] = buildSalesHorizons(
    "rusty_taco",
    fiscal,
    rows("2026-01-05", 200),
    rows("2025-01-06", 100),
  );
  assert.equal(period.coverage.matchedDays, 371);
  assert.equal(period.sales, 742);
  assert.equal(period.varianceToLY, 100);
});

test("two different internal store IDs cannot silently become one comparison", () => {
  const access = adapterExecution();
  const stores = access.loaded.stores.map((s) =>
    s.storeId === 12 ? { ...s, storeKey: "001" } : s,
  );
  runWithAccessExecution(
    { ...access, loaded: { ...access.loaded, stores } },
    () => {
      assert.throws(
        () =>
          buildSalesHorizons(
            "rusty_taco",
            bounds("2026-11-03", "2026-11-04"),
            [],
            [],
            [1],
          ),
        /Ambiguous numeric store/,
      );
    },
  );
});
