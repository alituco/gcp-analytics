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

test("a genuine missing Plum store-day still penalizes accuracy and coverage", () => {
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
        covered: true,
      },
      items: {
        adjustedSalesCents: 8_000,
        differenceCents: -2_000,
        historicalRows: 8,
        rowDifference: -2,
        covered: true,
      },
    },
    {
      storeId: "0002",
      storeName: "Missing Store",
      referenceSalesCents: 4_000,
      referenceTransactions: 4,
      checks: {
        adjustedSalesCents: 0,
        differenceCents: -4_000,
        historicalRows: 0,
        rowDifference: -4,
        covered: false,
      },
      items: {
        adjustedSalesCents: 0,
        differenceCents: -4_000,
        historicalRows: 0,
        rowDifference: -4,
        covered: false,
      },
    },
  ]);
  assert.equal(report.summary.referenceSalesCents, 14_000);
  assert.equal(report.summary.checks.coveragePct, 50);
  assert.equal(report.summary.items.coveragePct, 50);
  assert.ok(
    Math.abs((report.summary.checks.accuracyPct ?? 0) - 57.142857142857146) <
      1e-9,
  );
  assert.ok(
    Math.abs((report.summary.items.accuracyPct ?? 0) - 57.142857142857146) <
      1e-9,
  );
});
