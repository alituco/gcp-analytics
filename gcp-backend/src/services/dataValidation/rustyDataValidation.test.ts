import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";

import {
  buildResponse,
  dataValidationEndDate,
} from "./rustyDataValidation.service";

type AthenaRows = Array<Record<string, string | null>>;
type AthenaOptions = { timeoutMs?: number; cacheTtlSeconds?: number };

function isolatedValidationService(
  t: TestContext,
  query: (sql: string, options: AthenaOptions) => Promise<AthenaRows>,
) {
  const ids = [
    require.resolve("../../config/db"),
    require.resolve("../athena/athena.service"),
    require.resolve("./rustyDataValidation.service"),
  ];
  const previous = ids.map((id) => [id, require.cache[id]] as const);
  t.after(() => {
    for (const [id, module] of previous) {
      if (module) require.cache[id] = module;
      else delete require.cache[id];
    }
  });
  const endDate = dataValidationEndDate();
  const db = new Module(ids[0]);
  db.exports = {
    pool: {
      query: async (sql: string) => ({
        rows: sql.includes("d.source NOT IN")
          ? []
          : [
              {
                store_id: "0001",
                store_name: "Test Store",
                business_date: endDate,
                transactions: 1,
                sales_cents: "10000",
                source: "plum_pos",
              },
            ],
      }),
    },
  };
  db.loaded = true;
  require.cache[ids[0]] = db;
  const athena = new Module(ids[1]);
  athena.exports = { runAthenaQuery: query };
  athena.loaded = true;
  require.cache[ids[1]] = athena;
  delete require.cache[ids[2]];
  return createRequire(__filename)(
    ids[2],
  ) as typeof import("./rustyDataValidation.service");
}

function cachedAthenaRow(salesCents: number): AthenaRows {
  return [
    {
      store_id: "0001",
      business_date: dataValidationEndDate(),
      check_count: "1",
      check_sales_cents: String(salesCents),
      item_rows: "1",
      item_check_count: "1",
      item_sales_cents: String(salesCents),
      reconciled_item_sales_cents: String(salesCents),
      excluded_gift_card_cents: "0",
      excluded_dispatch_tip_cents: "0",
      materialized_at: "2026-10-16 20:00:00.000",
    },
  ];
}

test("explicit refresh bypasses both validation and Athena caches", async (t) => {
  const calls: AthenaOptions[] = [];
  const { getRustyDataValidation } = isolatedValidationService(
    t,
    async (_sql, options) => {
      calls.push(options);
      // Simulate a long-lived Athena query result populated before a backfill.
      return cachedAthenaRow(options.cacheTtlSeconds === 0 ? 10000 : 4000);
    },
  );
  const initial = await getRustyDataValidation();
  assert.equal(initial.summary.checks.adjustedSalesCents, 4000);
  assert.strictEqual(await getRustyDataValidation(), initial);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cacheTtlSeconds, undefined);
  const refreshed = await getRustyDataValidation({ refresh: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cacheTtlSeconds, 0);
  assert.equal(refreshed.summary.checks.adjustedSalesCents, 10000);
  assert.equal(refreshed.summary.checks.accuracyPct, 100);
  assert.strictEqual(await getRustyDataValidation(), refreshed);
  assert.equal(calls.length, 2);
});

test("refresh during a normal in-flight load waits then coalesces a fresh query", async (t) => {
  const calls: AthenaOptions[] = [];
  let finishNormal!: (rows: AthenaRows) => void;
  const normalRows = new Promise<AthenaRows>((resolve) => {
    finishNormal = resolve;
  });
  const { getRustyDataValidation } = isolatedValidationService(
    t,
    async (_sql, options) => {
      calls.push(options);
      return options.cacheTtlSeconds === 0
        ? cachedAthenaRow(10000)
        : normalRows;
    },
  );
  const normal = getRustyDataValidation();
  const refreshOne = getRustyDataValidation({ refresh: true });
  const refreshTwo = getRustyDataValidation({ refresh: true });
  assert.equal(calls.length, 1);
  finishNormal(cachedAthenaRow(4000));
  assert.equal((await normal).summary.checks.adjustedSalesCents, 4000);
  const [freshOne, freshTwo] = await Promise.all([refreshOne, refreshTwo]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cacheTtlSeconds, 0);
  assert.equal(freshOne.summary.checks.adjustedSalesCents, 10000);
  assert.strictEqual(freshOne, freshTwo);
});

test("uses the prior Los Angeles business date", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-08-03T21:00:00Z")),
    "2026-08-02",
  );
});

test("does not advance early in the UTC day", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-08-03T06:30:00Z")),
    "2026-08-01",
  );
});

test("handles month and year boundaries", () => {
  assert.equal(
    dataValidationEndDate(new Date("2026-01-01T20:00:00Z")),
    "2025-12-31",
  );
});

test("excludes Toast-only store-days from validation and discloses their totals", () => {
  const report = buildResponse(
    [
      {
        storeId: "0001",
        businessDate: "2026-08-20",
        checkCount: 10,
        checkSalesCents: 10_000,
        itemRows: 20,
        itemCheckCount: 10,
        itemSalesCents: 10_000,
        reconciledItemSalesCents: 10_000,
        excludedGiftCardCents: 0,
        excludedDispatchTipCents: 0,
        materializedAt: "2026-08-21 13:00:00.000",
      },
      {
        storeId: "0002",
        businessDate: "2026-08-20",
        checkCount: 5,
        checkSalesCents: 5_000,
        itemRows: 10,
        itemCheckCount: 5,
        itemSalesCents: 5_000,
        reconciledItemSalesCents: 5_000,
        excludedGiftCardCents: 0,
        excludedDispatchTipCents: 0,
        materializedAt: "2026-08-21 13:00:00.000",
      },
    ],
    [
      {
        storeId: "0001",
        storeName: "Plum Store",
        businessDate: "2026-08-20",
        transactions: 10,
        salesCents: 10_000,
        source: "plum_pos",
      },
      {
        storeId: "0002",
        storeName: "Altametrics Store",
        businessDate: "2026-08-20",
        transactions: 5,
        salesCents: 5_000,
        source: "altametrics",
      },
      {
        storeId: "3959",
        storeName: "Dulles IAD",
        businessDate: "2026-08-20",
        transactions: 24,
        salesCents: 24_000,
        source: "toast_pos",
      },
      {
        storeId: "3959",
        storeName: "Dulles IAD",
        businessDate: "2026-08-21",
        transactions: 0,
        salesCents: 0,
        source: "toast_pos",
      },
    ],
    "2026-08-21",
  );

  assert.equal(report.summary.referenceSalesCents, 15_000);
  assert.equal(report.summary.checks.coveragePct, 100);
  assert.equal(report.summary.checks.accuracyPct, 100);
  assert.equal(report.summary.items.coveragePct, 100);
  assert.equal(report.summary.items.accuracyPct, 100);
  assert.deepEqual(
    report.days.map((day) => day.businessDate),
    ["2026-08-20"],
  );
  assert.equal(report.days[0].reference.netSalesCents, 15_000);
  assert.equal(report.days[0].reference.transactions, 15);
  assert.deepEqual(report.days[0].reference.sources, [
    "altametrics",
    "plum_pos",
  ]);
  assert.deepEqual(
    report.days[0].stores.map((store) => store.storeId),
    ["0001", "0002"],
  );
  assert.deepEqual(report.comparisonScope, {
    includedSources: ["plum_pos", "altametrics"],
    excluded: {
      sources: ["toast_pos"],
      storeDays: 2,
      positiveStoreDays: 1,
      netSalesCents: 24_000,
      transactions: 24,
      firstDate: "2026-08-20",
      lastDate: "2026-08-21",
    },
  });
});

test("returns the five newest business days with adjusted daily metrics", () => {
  const dates = [
    "2026-07-29",
    "2026-07-30",
    "2026-07-31",
    "2026-08-01",
    "2026-08-02",
    "2026-08-03",
  ];
  const neonRows = dates.map((businessDate, index) => ({
    storeId: "0001",
    storeName: "Test Store",
    businessDate,
    transactions: 10 + index,
    salesCents: 10_000 + index,
    source: "plum_pos",
  }));
  const athenaRows = dates.map((businessDate, index) => ({
    storeId: "0001",
    businessDate,
    checkCount: 10 + index,
    checkSalesCents: 10_500 + index,
    itemRows: 20 + index,
    itemCheckCount: 10 + index,
    itemSalesCents: 10_600 + index,
    reconciledItemSalesCents: 10_500 + index,
    excludedGiftCardCents: 495,
    excludedDispatchTipCents: 5,
    materializedAt: "2026-08-04 13:00:00.000",
  }));

  const report = buildResponse(athenaRows, neonRows, "2026-08-03");

  assert.deepEqual(
    report.days.map((day) => day.businessDate),
    ["2026-08-03", "2026-08-02", "2026-08-01", "2026-07-31", "2026-07-30"],
  );
  assert.equal(report.days[0].checks.adjustedSalesCents, 10_005);
  assert.equal(report.days[0].checks.differenceCents, 0);
  assert.equal(report.days[0].items.originalSalesCents, 10_605);
  assert.equal(report.days[0].items.adjustedSalesCents, 10_005);
  assert.equal(report.days[0].items.differenceCents, 0);
  assert.equal(report.days[0].reference.transactions, 15);
  assert.equal(report.days[0].stores[0].storeName, "Test Store");
  assert.equal(report.days[0].stores[0].checks.rowDifference, 0);
});

test("a missing Plum store-day lowers coverage without inventing a sales loss", () => {
  const report = buildResponse(
    [
      {
        storeId: "0001",
        businessDate: "2026-08-03",
        checkCount: 8,
        checkSalesCents: 8_500,
        itemRows: 16,
        itemCheckCount: 8,
        itemSalesCents: 8_500,
        reconciledItemSalesCents: 8_500,
        excludedGiftCardCents: 500,
        excludedDispatchTipCents: 0,
        materializedAt: "2026-08-04 13:00:00.000",
      },
    ],
    [
      {
        storeId: "0001",
        storeName: "Covered Store",
        businessDate: "2026-08-03",
        transactions: 10,
        salesCents: 10_000,
        source: "plum_pos",
      },
      {
        storeId: "0002",
        storeName: "Missing Store",
        businessDate: "2026-08-03",
        transactions: 4,
        salesCents: 4_000,
        source: "plum_pos",
      },
    ],
    "2026-08-03",
  );

  assert.deepEqual(report.days[0].stores, [
    {
      storeId: "0001",
      storeName: "Covered Store",
      referenceSalesCents: 10_000,
      referenceTransactions: 10,
      checks: {
        adjustedSalesCents: 8_000,
        differenceCents: -2_000,
        historicalRows: 8,
        rowDifference: -2,
        sourcePresent: true,
        covered: true,
      },
      items: {
        adjustedSalesCents: 8_000,
        differenceCents: -2_000,
        historicalRows: 8,
        rowDifference: -2,
        sourcePresent: true,
        covered: true,
      },
    },
    {
      storeId: "0002",
      storeName: "Missing Store",
      referenceSalesCents: 4_000,
      referenceTransactions: 4,
      checks: {
        adjustedSalesCents: null,
        differenceCents: null,
        historicalRows: null,
        rowDifference: null,
        sourcePresent: false,
        covered: false,
      },
      items: {
        adjustedSalesCents: null,
        differenceCents: null,
        historicalRows: null,
        rowDifference: null,
        sourcePresent: false,
        covered: false,
      },
    },
  ]);
  assert.equal(report.summary.referenceSalesCents, 14_000);
  assert.equal(report.summary.checks.coveragePct, 50);
  assert.equal(report.summary.items.coveragePct, 50);
  for (const period of [
    report.days[0],
    report.months.at(-1)!,
    report.summary,
  ]) {
    for (const dataset of ["checks", "items"] as const) {
      const metric = period[dataset];
      assert.equal(metric.availability, "partial");
      assert.equal(metric.adjustedSalesCents, 8_000);
      assert.equal(metric.expectedStoreDays, 2);
      assert.equal(metric.comparableStoreDays, 1);
      assert.equal(metric.missingStoreDays, 1);
      assert.equal(metric.differenceCents, null);
      assert.equal(metric.differencePct, null);
      assert.equal(metric.accuracyPct, null);
      assert.equal(metric.exactSalesStoreDayPct, null);
      assert.equal(metric.withinOnePctSalesStoreDayPct, null);
    }
  }
});

type SourceStoreDay = Parameters<typeof buildResponse>[0][number];
type ReferenceStoreDay = Parameters<typeof buildResponse>[1][number];

function sourceDay(overrides: Partial<SourceStoreDay> = {}): SourceStoreDay {
  return {
    storeId: "0001",
    businessDate: "2026-11-10",
    checkCount: 10,
    checkSalesCents: 10_000,
    itemRows: 20,
    itemCheckCount: 10,
    itemSalesCents: 10_000,
    reconciledItemSalesCents: 10_000,
    excludedGiftCardCents: 0,
    excludedDispatchTipCents: 0,
    materializedAt: "2026-11-11 14:00:00.000",
    ...overrides,
  };
}

function referenceDay(
  overrides: Partial<ReferenceStoreDay> = {},
): ReferenceStoreDay {
  return {
    storeId: "0001",
    storeName: "Test Store",
    businessDate: "2026-11-10",
    transactions: 10,
    salesCents: 10_000,
    source: "plum_pos",
    ...overrides,
  };
}

test("no Silver facts means unavailable sales at every comparison level", () => {
  const report = buildResponse([], [referenceDay()], "2026-11-10");
  for (const period of [
    report.days[0],
    report.months.at(-1)!,
    report.summary,
  ]) {
    for (const dataset of ["checks", "items"] as const) {
      const metric = period[dataset];
      assert.equal(metric.availability, "unavailable");
      assert.equal(metric.expectedStoreDays, 1);
      assert.equal(metric.missingStoreDays, 1);
      assert.equal(metric.coveragePct, 0);
      assert.equal(metric.originalSalesCents, null);
      assert.equal(metric.adjustedSalesCents, null);
      assert.equal(metric.differenceCents, null);
      assert.equal(metric.differencePct, null);
      assert.equal(metric.accuracyPct, null);
    }
  }
  assert.deepEqual(report.freshness, {
    targetThroughDate: "2026-11-10",
    materializedThroughDate: null,
    stale: true,
    missingStoreDays: 1,
  });
});

test("observed zero sales stay zero and are distinct from missing facts", () => {
  const report = buildResponse(
    [
      sourceDay({
        checkSalesCents: 0,
        itemSalesCents: 0,
        reconciledItemSalesCents: 0,
      }),
    ],
    [referenceDay({ salesCents: 0 })],
    "2026-11-10",
  );
  for (const dataset of ["checks", "items"] as const) {
    const metric = report.days[0][dataset];
    assert.equal(metric.availability, "complete");
    assert.equal(metric.adjustedSalesCents, 0);
    assert.equal(metric.differenceCents, 0);
    assert.equal(metric.coveragePct, 100);
    assert.equal(report.days[0].stores[0][dataset].sourcePresent, true);
    assert.equal(report.days[0].stores[0][dataset].adjustedSalesCents, 0);
  }
  assert.equal(report.freshness.stale, false);
});

test("one dataset's aggregate row does not fabricate the other's missing facts", () => {
  const report = buildResponse(
    [
      sourceDay({
        itemRows: 0,
        itemCheckCount: 0,
        itemSalesCents: 0,
        reconciledItemSalesCents: 0,
      }),
    ],
    [referenceDay()],
    "2026-11-10",
  );
  assert.equal(report.days[0].checks.availability, "complete");
  assert.equal(report.days[0].checks.accuracyPct, 100);
  assert.equal(report.days[0].items.availability, "unavailable");
  assert.equal(report.days[0].items.adjustedSalesCents, null);
  assert.equal(report.days[0].stores[0].items.sourcePresent, false);
  assert.equal(report.days[0].stores[0].items.historicalRows, null);
  assert.equal(report.freshness.stale, true);
  assert.equal(report.freshness.missingStoreDays, 1);
});

test("historical source totals remain available without an independent reference", () => {
  const report = buildResponse([sourceDay()], [], "2026-11-10");
  const month = report.months.at(-1)!;
  for (const dataset of ["checks", "items"] as const) {
    assert.equal(month[dataset].availability, "no_reference");
    assert.equal(month[dataset].historicalAdjustedSalesCents, 10_000);
    assert.equal(month[dataset].adjustedSalesCents, null);
    assert.equal(month[dataset].differenceCents, null);
    assert.equal(month[dataset].accuracyPct, null);
  }
  assert.equal(report.freshness.stale, false);
});

test("freshness retains the last complete date when all five recent dates are missing", () => {
  const dates = [
    "2026-11-02",
    "2026-11-06",
    "2026-11-07",
    "2026-11-08",
    "2026-11-09",
    "2026-11-10",
  ];
  const report = buildResponse(
    [
      sourceDay({
        businessDate: dates[0],
        materializedAt: "2026-11-03 14:00:00.000",
      }),
    ],
    dates.map((businessDate) => referenceDay({ businessDate })),
    "2026-11-10",
  );
  assert.deepEqual(report.freshness, {
    targetThroughDate: "2026-11-10",
    materializedThroughDate: "2026-11-02",
    stale: true,
    missingStoreDays: 5,
  });
  assert.equal(report.materializedAtUtc, "2026-11-03T14:00:00.000Z");
});

test("a current store cannot hide another missing store on the same date", () => {
  const report = buildResponse(
    [sourceDay({ businessDate: "2026-11-09" }), sourceDay()],
    [
      referenceDay({ businessDate: "2026-11-09" }),
      referenceDay(),
      referenceDay({ storeId: "0002" }),
    ],
    "2026-11-10",
  );
  assert.equal(report.range.historicalLastDate, "2026-11-10");
  assert.equal(report.freshness.materializedThroughDate, "2026-11-09");
  assert.equal(report.freshness.missingStoreDays, 1);
  assert.equal(report.freshness.stale, true);
});

test("a complete newest date cannot hide an earlier gap in the recent window", () => {
  const report = buildResponse(
    [sourceDay()],
    [referenceDay({ businessDate: "2026-11-09" }), referenceDay()],
    "2026-11-10",
  );
  assert.equal(report.freshness.materializedThroughDate, "2026-11-10");
  assert.equal(report.freshness.missingStoreDays, 1);
  assert.equal(report.freshness.stale, true);
});

test("older historical gaps affect period completeness but not current freshness", () => {
  const currentDates = [
    "2026-11-06",
    "2026-11-07",
    "2026-11-08",
    "2026-11-09",
    "2026-11-10",
  ];
  const report = buildResponse(
    currentDates.map((businessDate) => sourceDay({ businessDate })),
    ["2026-11-01", ...currentDates].map((businessDate) =>
      referenceDay({ businessDate }),
    ),
    "2026-11-10",
  );
  assert.equal(report.freshness.stale, false);
  assert.equal(report.freshness.missingStoreDays, 0);
  assert.equal(report.summary.checks.availability, "partial");
  assert.equal(report.summary.checks.adjustedSalesCents, 50_000);
  assert.equal(report.summary.checks.accuracyPct, null);
});

test("freshness discloses reference lag even when every available comparison matches", () => {
  const report = buildResponse([sourceDay()], [referenceDay()], "2026-11-11");
  assert.equal(report.days[0].checks.availability, "complete");
  assert.equal(report.freshness.materializedThroughDate, "2026-11-10");
  assert.equal(report.freshness.targetThroughDate, "2026-11-11");
  assert.equal(report.freshness.stale, true);
});

test("refresh replaces missing cached values after materialization recovers", async (t) => {
  const { getRustyDataValidation } = isolatedValidationService(
    t,
    async (_sql, options) =>
      options.cacheTtlSeconds === 0 ? cachedAthenaRow(10000) : [],
  );
  const initial = await getRustyDataValidation();
  assert.equal(initial.summary.checks.availability, "unavailable");
  assert.equal(initial.summary.checks.adjustedSalesCents, null);
  assert.equal(initial.freshness.stale, true);
  const refreshed = await getRustyDataValidation({ refresh: true });
  assert.equal(refreshed.summary.checks.availability, "complete");
  assert.equal(refreshed.summary.checks.adjustedSalesCents, 10000);
  assert.equal(refreshed.summary.checks.accuracyPct, 100);
  assert.equal(refreshed.freshness.stale, false);
});

test("inactive reference rows do not mark an otherwise covered historical period incomplete", () => {
  const report = buildResponse(
    [sourceDay()],
    [
      referenceDay(),
      referenceDay({ storeId: "0002", salesCents: 0, transactions: 0 }),
    ],
    "2026-11-10",
  );
  for (const period of [
    report.days[0],
    report.months.at(-1)!,
    report.summary,
  ]) {
    for (const dataset of ["checks", "items"] as const) {
      const metric = period[dataset];
      assert.equal(metric.availability, "complete");
      assert.equal(metric.expectedStoreDays, 1);
      assert.equal(metric.coveredPositiveStoreDays, 1);
      assert.equal(metric.missingStoreDays, 0);
      assert.equal(metric.coveragePct, 100);
      assert.equal(metric.adjustedSalesCents, 10_000);
      assert.equal(metric.differenceCents, 0);
      assert.equal(metric.accuracyPct, 100);
    }
  }
  assert.equal(report.days[0].reference.storeDays, 2);
  assert.equal(report.days[0].stores[1].checks.adjustedSalesCents, null);
  assert.equal(report.freshness.materializedThroughDate, "2026-11-10");
  assert.equal(report.freshness.missingStoreDays, 0);
  assert.equal(report.freshness.stale, false);
});

test("extra source rows on inactive references cannot cover a missing active store", () => {
  const report = buildResponse(
    [sourceDay({ storeId: "0002" })],
    [
      referenceDay(),
      referenceDay({ storeId: "0002", salesCents: 0, transactions: 0 }),
    ],
    "2026-11-10",
  );
  for (const dataset of ["checks", "items"] as const) {
    const metric = report.days[0][dataset];
    assert.equal(metric.availability, "partial");
    assert.equal(metric.comparableStoreDays, 1);
    assert.equal(metric.expectedStoreDays, 1);
    assert.equal(metric.coveredPositiveStoreDays, 0);
    assert.equal(metric.missingStoreDays, 1);
    assert.equal(metric.coveragePct, 0);
    assert.equal(metric.adjustedSalesCents, 10_000);
    assert.equal(metric.differenceCents, null);
    assert.equal(metric.accuracyPct, null);
  }
  assert.equal(report.freshness.materializedThroughDate, null);
  assert.equal(report.freshness.stale, true);
  assert.equal(report.freshness.missingStoreDays, 1);
});

test("unexpected observed activity on a zero reference remains in the comparison", () => {
  const report = buildResponse(
    [
      sourceDay(),
      sourceDay({
        storeId: "0002",
        checkSalesCents: 500,
        itemSalesCents: 500,
        reconciledItemSalesCents: 500,
      }),
    ],
    [
      referenceDay(),
      referenceDay({ storeId: "0002", salesCents: 0, transactions: 0 }),
    ],
    "2026-11-10",
  );
  for (const dataset of ["checks", "items"] as const) {
    const metric = report.days[0][dataset];
    assert.equal(metric.availability, "complete");
    assert.equal(metric.comparableStoreDays, 2);
    assert.equal(metric.expectedStoreDays, 1);
    assert.equal(metric.coveredPositiveStoreDays, 1);
    assert.equal(metric.missingStoreDays, 0);
    assert.equal(metric.coveragePct, 100);
    assert.equal(metric.adjustedSalesCents, 10_500);
    assert.equal(metric.differenceCents, 500);
    assert.equal(metric.accuracyPct, 95);
  }
  assert.equal(report.days[0].stores[1].checks.differenceCents, 500);
});

test("zero expected activity does not invent source zero or a missing-data incident", () => {
  const report = buildResponse(
    [],
    [referenceDay({ salesCents: 0, transactions: 0 })],
    "2026-11-10",
  );
  for (const dataset of ["checks", "items"] as const) {
    const metric = report.days[0][dataset];
    assert.equal(metric.availability, "unavailable");
    assert.equal(metric.expectedStoreDays, 0);
    assert.equal(metric.missingStoreDays, 0);
    assert.equal(metric.coveragePct, null);
    assert.equal(metric.adjustedSalesCents, null);
    assert.equal(metric.differenceCents, null);
  }
  assert.equal(report.freshness.materializedThroughDate, "2026-11-10");
  assert.equal(report.freshness.missingStoreDays, 0);
  assert.equal(report.freshness.stale, false);
  assert.equal(report.materializedAtUtc, null);
});

test("genuine observed zero stays available even when no reference activity is expected", () => {
  const report = buildResponse(
    [
      sourceDay({
        checkSalesCents: 0,
        itemSalesCents: 0,
        reconciledItemSalesCents: 0,
      }),
    ],
    [referenceDay({ salesCents: 0, transactions: 0 })],
    "2026-11-10",
  );
  for (const dataset of ["checks", "items"] as const) {
    const metric = report.days[0][dataset];
    assert.equal(metric.availability, "complete");
    assert.equal(metric.expectedStoreDays, 0);
    assert.equal(metric.missingStoreDays, 0);
    assert.equal(metric.adjustedSalesCents, 0);
    assert.equal(metric.differenceCents, 0);
    assert.equal(report.days[0].stores[0][dataset].sourcePresent, true);
  }
});
