import assert from "node:assert/strict";
import test from "node:test";

import type { PoolClient, QueryConfig } from "pg";

import { pool } from "../config/db";
import { adapterExecution } from "../services/accessV2/adapterTestSupport";
import { runWithAccessExecution } from "../services/accessV2/runtime";
import {
  getDunnHotColdAnalysisData,
  listDunnHotColdAvailableWeeks,
  listDunnHotColdFiscalPeriods,
  listDunnHotColdFiscalWeekOptions,
  listDunnHotColdRefreshRuns,
  listDunnHotColdWeeksNeedingScheduledRefresh,
  publishDunnHotColdWeek,
  withDunnHotColdScheduleLock,
} from "./dunnHotCold.repo";

test("refresh options use valid Dunn fiscal period and week numbers", async (t) => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push({ sql, values: values ?? [] });
      return {
        rows: [
          {
            week_start: "2026-09-14",
            week_end: "2026-09-20",
            fiscal_year: 2026,
            period_number: 9,
            week_number: 3,
          },
        ],
        rowCount: 1,
      } as never;
    },
  );

  const result = await listDunnHotColdFiscalWeekOptions([
    "2026-09-14",
    "2026-09-07",
  ]);

  assert.deepEqual(calls[0]?.values, [["2026-09-14", "2026-09-07"]]);
  assert.match(calls[0]?.sql ?? "", /JOIN public\.fiscal_periods/);
  assert.match(calls[0]?.sql ?? "", /fp\.brand_key = 'dunn_brothers'/);
  assert.deepEqual(result, [
    {
      weekStart: "2026-09-14",
      weekEnd: "2026-09-20",
      fiscalYear: 2026,
      periodNumber: 9,
      weekNumber: 3,
    },
  ]);
});

test("refresh status returns safe run and publication metadata", async (t) => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push({ sql, values: values ?? [] });
      return {
        rows: [
          {
            id: "41",
            week_start: "2026-09-14",
            week_end: "2026-09-20",
            trigger_type: "scheduled",
            status: "succeeded",
            source_day_count: "7",
            source_row_count: "9000",
            classified_row_count: "8750",
            unclassified_row_count: "250",
            source_max_ingested_at: "2026-09-22T08:00:00.000Z",
            requested_by_user_id: null,
            error_code: null,
            error_detail: null,
            started_at: "2026-09-22T11:00:00.000Z",
            finished_at: "2026-09-22T11:02:00.000Z",
            published_at: "2026-09-22T11:02:00.000Z",
          },
        ],
        rowCount: 1,
      } as never;
    },
  );

  const result = await listDunnHotColdRefreshRuns(500);

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.values, [50]);
  assert.match(
    calls[0]?.sql ?? "",
    /LEFT JOIN public\.dunn_hot_cold_week_publications/,
  );
  assert.deepEqual(result[0], {
    id: 41,
    weekStart: "2026-09-14",
    weekEnd: "2026-09-20",
    triggerType: "scheduled",
    status: "succeeded",
    sourceDayCount: 7,
    sourceRowCount: 9000,
    classifiedRowCount: 8750,
    unclassifiedRowCount: 250,
    sourceMaxIngestedAt: "2026-09-22T08:00:00.000Z",
    requestedByUserId: null,
    errorCode: null,
    errorDetail: null,
    startedAt: "2026-09-22T11:00:00.000Z",
    finishedAt: "2026-09-22T11:02:00.000Z",
    publishedAt: "2026-09-22T11:02:00.000Z",
  });
});

test("scheduled refresh lookup binds its weeks and Central boundary date", async (t) => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push({ sql, values: values ?? [] });
      return {
        rows: [{ week_start: "2026-09-14" }],
        rowCount: 1,
      } as never;
    },
  );

  const result = await listDunnHotColdWeeksNeedingScheduledRefresh({
    weekStarts: ["2026-09-14", "2026-09-07"],
    scheduleDate: "2026-09-22",
    dataThrough: "2026-09-21",
  });

  assert.deepEqual(result, ["2026-09-14"]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.values, [
    ["2026-09-14", "2026-09-07"],
    "2026-09-22",
    "2026-09-21",
  ]);
  assert.match(calls[0]?.sql ?? "", /AT TIME ZONE 'America\/Chicago'/);
  assert.match(calls[0]?.sql ?? "", /rules\.status = 'published'/);
  assert.match(calls[0]?.sql ?? "", /run\.status = 'succeeded'/);
  assert.match(calls[0]?.sql ?? "", /run\.metadata->>'dataThrough'/);
  assert.match(
    calls[0]?.sql ?? "",
    /LEAST\(requested.week_start \+ 6, \$3::date\)/,
  );
});

test("scheduled refresh work runs only while its cross-process lock is held", async (t) => {
  const calls: string[] = [];
  let releases = 0;
  const client = {
    query: async (query: string | QueryConfig) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push(sql);
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ locked: true }], rowCount: 1 };
      }
      return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    },
    release: () => {
      releases += 1;
    },
  } as unknown as PoolClient;
  t.mock.method(pool, "connect", async () => client);
  let workCalls = 0;

  const result = await withDunnHotColdScheduleLock(
    "2026-09-22",
    "2026-09-14",
    async () => {
      workCalls += 1;
      return 42;
    },
  );

  assert.deepEqual(result, { acquired: true, value: 42 });
  assert.equal(workCalls, 1);
  assert.equal(releases, 1);
  assert.equal(
    calls.some((sql) => sql.includes("pg_advisory_unlock")),
    true,
  );
});

test("a second scheduler skips work when another process owns the lock", async (t) => {
  let releases = 0;
  const client = {
    query: async () => ({ rows: [{ locked: false }], rowCount: 1 }),
    release: () => {
      releases += 1;
    },
  } as unknown as PoolClient;
  t.mock.method(pool, "connect", async () => client);
  let workCalls = 0;

  const result = await withDunnHotColdScheduleLock(
    "2026-09-22",
    "2026-09-14",
    async () => {
      workCalls += 1;
    },
  );

  assert.deepEqual(result, { acquired: false });
  assert.equal(workCalls, 0);
  assert.equal(releases, 1);
});

test("analysis queries bind exactly the parameters referenced by their SQL", async (t) => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  t.mock.method(
    pool,
    "query",
    async (query: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof query === "string" ? query : query.text;
      const boundValues =
        values ?? (typeof query === "string" ? [] : (query.values ?? []));
      calls.push({ sql, values: boundValues });
      return { rows: [], rowCount: 0 } as never;
    },
  );

  await getDunnHotColdAnalysisData({
    publications: [
      {
        weekStart: "2026-09-14",
        refreshRunId: "41",
        generatedAt: "2026-09-22T11:00:00Z",
      },
    ],
    storeIds: [109, 120],
    selectionStartWeek: "2026-09-14",
    selectionEndWeek: "2026-09-14",
    selectedWeekCutoff: "2026-09-14",
    windowStart: "2026-06-29",
    windowEnd: "2026-09-14",
  });

  assert.equal(calls.length, 5);
  for (const call of calls) {
    const indexes = [...call.sql.matchAll(/\$(\d+)/g)].map((match) =>
      Number(match[1]),
    );
    const highestPlaceholder = Math.max(0, ...indexes);
    const uniqueIndexes = [...new Set(indexes)].sort(
      (left, right) => left - right,
    );
    assert.deepEqual(
      uniqueIndexes,
      Array.from({ length: highestPlaceholder }, (_, index) => index + 1),
      `expected contiguous placeholders for query: ${call.sql.slice(0, 80)}`,
    );
    assert.match(call.sql, /jsonb_to_recordset/);
    assert.equal(
      (
        JSON.parse(String(call.values.at(-1))) as Array<{
          refresh_run_id: string;
        }>
      )[0].refresh_run_id,
      "41",
    );
    assert.equal(
      call.values.length,
      highestPlaceholder,
      `expected ${highestPlaceholder} values for query: ${call.sql.slice(0, 80)}`,
    );
  }
  assert.ok(
    calls.some(
      (call) =>
        call.sql.includes("JOIN public.fiscal_periods fp") &&
        call.sql.includes("fp.period_number"),
    ),
  );
  assert.equal(
    calls.filter((call) =>
      call.sql.includes("p.week_start BETWEEN $2::date AND $3::date"),
    ).length,
    4,
  );
});

test("publication rolls back when its refresh run is no longer running", async (t) => {
  const calls: string[] = [];
  const client = {
    query: async (query: string | QueryConfig) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ locked: true }], rowCount: 1 };
      }
      if (sql.includes("UPDATE public.dunn_hot_cold_refresh_runs")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  } as unknown as PoolClient;
  t.mock.method(pool, "connect", async () => client);

  await assert.rejects(
    () =>
      publishDunnHotColdWeek({
        runId: 41,
        ruleSetId: 7,
        ruleSnapshotHash: "a".repeat(64),
        weekStart: "2026-09-14",
        readiness: {
          sourceDayCount: 7,
          sourceRowCount: 100,
          sourceConflictingPhysicalKeyCount: 0,
          sourceMaxIngestedAt: "2026-09-21T03:00:00Z",
        },
        rows: [
          {
            storeIdNum: 109,
            itemId: "3280",
            itemName: "LBrewedCoffee",
            drinkName: "Large Brewed Coffee",
            resolvedTemperature: "hot",
            classificationMethod: "fixed_rule",
            quantity: 1,
            orderCount: 1,
            parentLineCount: 1,
            parentNetSalesCents: 369,
            modifierNetSalesCents: 0,
          },
        ],
        metadata: { outputRowCount: 1 },
      }),
    /run 41 is no longer running; publication refused/,
  );

  assert.ok(calls.some((sql) => sql === "ROLLBACK"));
  assert.equal(
    calls.some((sql) =>
      sql.includes("INSERT INTO public.dunn_hot_cold_week_publications"),
    ),
    false,
  );
});

test("week navigation returns legacy full coverage and explicit WTD cutoffs", async (t) => {
  t.mock.method(
    pool,
    "query",
    async () =>
      ({
        rows: [
          {
            week_start: "2026-09-21",
            published_at: "2026-09-24T11:00:00Z",
            data_through: "2026-09-23",
          },
          {
            week_start: "2026-09-14",
            published_at: "2026-09-24T11:00:00Z",
            data_through: "2026-09-20",
          },
        ],
        rowCount: 2,
      }) as never,
  );
  const weeks = await listDunnHotColdAvailableWeeks();
  assert.equal(weeks[0].dataThrough, "2026-09-23");
  assert.equal(weeks[0].isPartial, true);
  assert.equal(weeks[1].isPartial, false);
});

test("week navigation binds only this operation's scoped numeric stores before the date predicate", async (t) => {
  const execution = adapterExecution("dunn_brothers", [
    { storeId: 21, startDate: null, endDateExclusive: "2026-11-02" },
    { storeId: 21, startDate: "2026-11-16", endDateExclusive: null },
  ]);
  let sql = "";
  let parameters: unknown[] = [];
  t.mock.method(pool, "query", async (query: string, values: unknown[]) => {
    sql = query;
    parameters = values;
    return { rows: [], rowCount: 0 } as never;
  });
  await runWithAccessExecution(execution, listDunnHotColdAvailableWeeks);
  // Store 2 is in the loaded directory but is not granted by this operation.
  assert.deepEqual(parameters[0], [1]);
  assert.match(sql, /f\.store_id_num = ANY\(\$1::int\[\]\)/);
  assert.equal(JSON.parse(String(parameters[1])).length, 2);
  assert.match(sql, /p\.week_start >= access_window\.start_date/);
  assert.match(sql, /\(p\.week_start \+ 7\) <= access_window\.end_date/);
});

test("week navigation fails closed when a V2 request has no Dunn scope", async (t) => {
  const query = t.mock.method(pool, "query", async () => {
    throw new Error("Query must not execute");
  });
  await assert.rejects(
    runWithAccessExecution(
      adapterExecution("rusty_taco"),
      listDunnHotColdAvailableWeeks,
    ),
    /No authorized data scope/,
  );
  assert.equal(query.mock.callCount(), 0);
});

test("period completeness requires every interior week to have full coverage", async (t) => {
  let sql = "";
  t.mock.method(pool, "query", async (query: string | QueryConfig) => {
    sql = typeof query === "string" ? query : query.text;
    return { rows: [], rowCount: 0 } as never;
  });
  await listDunnHotColdFiscalPeriods([]);
  assert.match(
    sql,
    /bool_and\(COALESCE\(\(r.metadata->>'dataThrough'\)::date, p.week_start \+ 6\) >= p.week_start \+ 6\)/,
  );
  assert.match(
    sql,
    /count\(\*\) = \(\(fp.end_date - fp.start_date \+ 1\) \/ 7\)/,
  );
});

test("a delayed refresh cannot replace newer WTD with fewer covered days", async (t) => {
  const calls: string[] = [];
  const client = {
    query: async (query: string | QueryConfig) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock"))
        return { rows: [{ locked: true }], rowCount: 1 };
      if (sql.includes("AS data_through"))
        return { rows: [{ data_through: "2026-09-23" }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  } as unknown as PoolClient;
  t.mock.method(pool, "connect", async () => client);
  await assert.rejects(
    publishDunnHotColdWeek({
      runId: 42,
      ruleSetId: 7,
      ruleSnapshotHash: "a".repeat(64),
      weekStart: "2026-09-21",
      readiness: {
        sourceDayCount: 2,
        sourceRowCount: 100,
        sourceConflictingPhysicalKeyCount: 0,
        sourceMaxIngestedAt: "2026-09-23T11:00:00Z",
      },
      rows: [],
      metadata: { dataThrough: "2026-09-22", isPartial: true },
    }),
    /reduce data coverage/,
  );
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.includes("INSERT INTO")));
});

test("an older extraction cannot overwrite the same covered dates from a newer snapshot", async (t) => {
  const calls: string[] = [];
  const client = {
    query: async (query: string | QueryConfig) => {
      const sql = typeof query === "string" ? query : query.text;
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock"))
        return { rows: [{ locked: true }], rowCount: 1 };
      if (sql.includes("AS data_through"))
        return {
          rows: [
            {
              data_through: "2026-09-23",
              extracted_at: "2026-09-24T12:00:00Z",
              rule_snapshot_hash: "a".repeat(64),
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 1 };
    },
    release: () => undefined,
  } as unknown as PoolClient;
  t.mock.method(pool, "connect", async () => client);
  await assert.rejects(
    publishDunnHotColdWeek({
      runId: 42,
      ruleSetId: 7,
      ruleSnapshotHash: "a".repeat(64),
      weekStart: "2026-09-21",
      readiness: {
        sourceDayCount: 3,
        sourceRowCount: 100,
        sourceConflictingPhysicalKeyCount: 0,
        sourceMaxIngestedAt: "2026-09-24T11:00:00Z",
      },
      rows: [],
      metadata: {
        dataThrough: "2026-09-23",
        isPartial: true,
        sourceSnapshot: {
          extractionStartedAt: "2026-09-24T11:00:00Z",
          extractedAt: "2026-09-24T13:00:00Z",
        },
      },
    }),
    /replace a newer source snapshot/,
  );
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.includes("INSERT INTO")));
});
