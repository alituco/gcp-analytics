import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { pool } from "../../config/db";
import { executeMooyahPlumIngestion } from "./mooyahPlumIngestion.service";
import { parsePlumIngestionBrandKey } from "../rusty/rustyPlumIngestion.service";

const businessDate = "2026-10-19";
const salesRow = {
  org: "mooyah",
  store_id: "0356",
  ssPK: "402",
  busiDate: businessDate,
  status_code: "200",
  net_sales: "125.00",
  gross_sales: "130.00",
  tax: "10.01",
  trans_count: "8",
};

function mockRun(
  t: TestContext,
  stores: Partial<typeof salesRow>[],
  storeKeys: string[],
  failedStores: Array<{ storeKey: string; reason: string }> = [],
  hourlyErrors: unknown[] = [],
) {
  // Terminal failure and partial results normally alert operations. Keep this test offline.
  const previous = process.env.SES_SMTP_USERNAME;
  process.env.SES_SMTP_USERNAME = "";
  t.after(() => {
    if (previous === undefined) delete process.env.SES_SMTP_USERNAME;
    else process.env.SES_SMTP_USERNAME = previous;
  });
  const updates: { sql: string; values: unknown[] }[] = [];
  const inserts: unknown[][] = [];
  const requests: { path: string; body: unknown }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push({
      path: new URL(url).pathname,
      body: JSON.parse(String(init.body)),
    });
    return Response.json({
      reportType: "mooyah_daily_sales",
      stores,
      hourlyReports: [],
      hourlyErrors,
      failedStores,
      expectedStoreKeys: storeKeys,
      discoveredStores: storeKeys.map((storeKey, i) => ({
        storeKey,
        storeName: "Restaurant " + storeKey,
        siteIds: [402 + i],
        franchiseIds: [2 + i],
      })),
    });
  });
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (
      sql.includes(
        "SELECT s.store_key FROM public.mooyah_sales_reporting_stores",
      )
    )
      return { rows: storeKeys.map((store_key) => ({ store_key })) };
    if (sql.includes("INSERT INTO public.stores")) {
      assert.deepEqual(values[0], storeKeys);
      assert.match(sql, /Mooyah \/ Ownership Unconfirmed/);
      assert.match(sql, /ON CONFLICT \(brand_key, store_key\) DO NOTHING/);
      assert.match(sql, /owner.id, false, false/);
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("FROM public.stores WHERE brand_key = 'mooyah'")) {
      return {
        rows: storeKeys.map((store_key, index) => ({
          store_key,
          store_id: index + 10,
        })),
      };
    }
    if (sql.includes("FROM information_schema.columns"))
      return {
        rows: ["source_used", "failed_rows", "upserted_rows"].map(
          (column_name) => ({ column_name }),
        ),
      };
    if (sql.includes("INSERT INTO plum_daily_store_sales")) {
      const rows = [];
      for (let i = 0; i < values.length - 1; i += 10) {
        const row = values.slice(i, i + 10);
        inserts.push(row);
        const [
          ,
          store_id,
          business_date,
          trans_count,
          net_sales,
          gross_sales,
          tax,
          ,
          no_data,
          source,
        ] = row;
        rows.push({
          store_id,
          business_date,
          trans_count,
          net_sales,
          gross_sales,
          tax,
          no_data,
          source,
        });
      }
      return { rows };
    }
    assert.match(sql, /UPDATE (public\.)?plum_ingestion_runs/);
    updates.push({ sql, values });
    return { rows: [], rowCount: 1 };
  });
  return { inserts, updates, requests };
}

test("MOOYAH manual-length sales window calls one sales endpoint and stores an audited brand-local restaurant day", async (t) => {
  assert.equal(parsePlumIngestionBrandKey("mooyah"), "mooyah");
  const { inserts, updates, requests } = mockRun(t, [salesRow], ["356"]);
  await executeMooyahPlumIngestion(
    1,
    businessDate,
    { lookbackDays: 1 },
    async (id, payload, dates, keys) => {
      assert.equal(id, 1);
      assert.deepEqual(keys, ["356"]);
      assert.deepEqual(dates, [businessDate]);
      assert.equal(payload.stores[0].org, "mooyah");
      return 0;
    },
  );
  assert.deepEqual(requests, [
    {
      path: "/mooyah_plum_daily_sales_report",
      body: {
        busi_date: businessDate,
        all_stores: true,
        lookback_days: 1,
        hourly_store_keys: ["356"],
      },
    },
  ]);
  assert.deepEqual(inserts[0].slice(0, 7), [
    "mooyah",
    10,
    businessDate,
    8,
    "125.00",
    "130.00",
    "10.01",
  ]);
  assert.deepEqual(inserts[0].slice(8), [false, "plum_pos"]);
  assert.match(updates.at(-1)!.sql, /'succeeded'/);
});

test("hourly persistence failure stays visible in run history while daily sales are saved", async (t) => {
  const { inserts, updates } = mockRun(t, [salesRow], ["356"]);
  await executeMooyahPlumIngestion(
    11,
    businessDate,
    { lookbackDays: 1 },
    async () => {
      const error = new Error("unfiltered receipt detail");
      error.name = "AccessDenied";
      throw error;
    },
  );
  assert.equal(inserts.length, 1);
  const terminal = updates.at(-1)!;
  assert.match(terminal.sql, /'partial'/);
  assert.match(String(terminal.values[6]), /Could not save the hourly reports/);
  const hourlyError = updates.find((r) =>
    r.sql.includes("mooyah_hourly_error"),
  );
  assert.deepEqual(hourlyError?.values, [11, "hourly_storage_failed"]);
});

test("a scoped hourly report error shows its store and date in run history without losing daily sales or leaking source details", async (t) => {
  const { inserts, updates } = mockRun(
    t,
    [salesRow],
    ["356"],
    [],
    [
      { storeKey: "356", businessDate, reason: "sensitive upstream detail" },
      { storeKey: "356", businessDate, reason: "duplicate" },
      { storeKey: "356", businessDate: "2025-01-01", reason: "unrequested" },
      { storeKey: "999", businessDate, reason: "unrequested" },
    ],
  );
  let captured = false;
  await executeMooyahPlumIngestion(
    12,
    businessDate,
    { lookbackDays: 1 },
    async () => {
      captured = true;
      return 0;
    },
  );
  assert.equal(captured, true);
  assert.equal(inserts.length, 1);
  const terminal = updates.at(-1)!;
  assert.match(terminal.sql, /'partial'/);
  assert.deepEqual(terminal.values.slice(2, 5), [1, 1, 0]);
  assert.deepEqual(JSON.parse(String(terminal.values[6])), [
    {
      storeKey: "356",
      reason: "Plum hourly report could not be read for 2026-10-19.",
    },
  ]);
  assert.deepEqual(
    updates.find((u) => u.sql.includes("mooyah_hourly_error"))?.values,
    [12, "hourly_source_failed"],
  );
});

test("source errors stay visible without zeroing missing and negative totals or losing valid stores", async (t) => {
  const { inserts, updates } = mockRun(
    t,
    [
      salesRow,
      { ...salesRow, store_id: "0353", ssPK: "403", tax: undefined },
      { ...salesRow, store_id: "0355", ssPK: "404", net_sales: "-4.00" },
    ],
    ["356", "353", "355", "357"],
  );
  await executeMooyahPlumIngestion(
    2,
    businessDate,
    { lookbackDays: 1 },
    async () => 0,
  );
  assert.equal(inserts.length, 1);
  const update = updates.at(-1)!;
  assert.match(update.sql, /'partial'/);
  assert.deepEqual(update.values.slice(2, 5), [4, 1, 3]);
  const failures = JSON.parse(String(update.values[6])) as {
    storeKey: string;
    reason: string;
  }[];
  assert.ok(
    failures.some(
      (row) => row.storeKey === "353" && row.reason.endsWith("invalid_tax"),
    ),
  );
  assert.ok(
    failures.some(
      (row) =>
        row.storeKey === "355" &&
        row.reason.includes("negative_net_sales_outside_storage_range"),
    ),
  );
  assert.ok(
    failures.some(
      (row) => row.storeKey === "357" && row.reason.endsWith("missing_row"),
    ),
  );
});

test("all-sites run retains franchise discovery failures and withholds duplicate or mismatched site-days", async (t) => {
  const storeKeys = ["356", "220", "901"];
  const { inserts, updates } = mockRun(
    t,
    [
      salesRow,
      { ...salesRow, store_id: "220", ssPK: "403" },
      { ...salesRow, store_id: "220", ssPK: "403" },
      { ...salesRow, store_id: "901", ssPK: "500" },
    ],
    storeKeys,
    [{ storeKey: "franchise:92", reason: "franchise_roster_unavailable" }],
  );
  await executeMooyahPlumIngestion(
    5,
    businessDate,
    { lookbackDays: 1 },
    async () => 0,
  );
  assert.equal(inserts.length, 1);
  const terminal = updates.at(-1)!;
  assert.match(terminal.sql, /'partial'/);
  assert.deepEqual(terminal.values.slice(2, 5), [3, 1, 2]);
  const errors = JSON.parse(String(terminal.values[6])) as Array<{
    storeKey: string;
    reason: string;
  }>;
  assert.ok(errors.some((e) => e.storeKey === "franchise:92"));
  assert.ok(
    errors.some(
      (e) => e.storeKey === "220" && e.reason.includes("duplicate_sales_row"),
    ),
  );
  assert.ok(
    errors.some(
      (e) =>
        e.storeKey === "901" &&
        e.reason.includes("unexpected_store_site_or_date"),
    ),
  );
});

test("rejects a stale brand session and records a failed sales run without writes", async (t) => {
  const { inserts, updates } = mockRun(
    t,
    [{ ...salesRow, org: "dunn" }],
    ["356"],
  );
  await executeMooyahPlumIngestion(3, businessDate, {
    lookbackDays: 2,
    dryRun: true,
  });
  assert.deepEqual(inserts, []);
  const update = updates.at(-1)!;
  assert.match(update.sql, /'failed'/);
  assert.match(String(update.values[1]), /did not match the requested brand/);
  assert.deepEqual(update.values.slice(2, 5), [0, 0, 0]);
});

test("scheduler awaits Dunn before MOOYAH and honors the independent dry-run switch", async (t) => {
  let mooyahDryRunEnabled = true;
  const events: string[] = [];
  const { chainedPlumBrands, runChainedIngestions } =
    await import("./chainedPlumIngestion");
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("FROM information_schema.columns")) {
      const cols = [
        "dry_run_enabled",
        "dry_run_times_local",
        "primary_ingestion_time_local",
        "refresh_ingestion_time_local",
        "alert_recipients",
        "failed_rows",
        "source_used",
        "upserted_rows",
      ];
      return { rows: cols.map((column_name) => ({ column_name })) };
    }
    if (sql.includes("ALTER TABLE public.plum_ingestion_runs"))
      return { rows: [] };
    if (sql.includes("FROM plum_ingestion_configs"))
      return {
        rows: [
          {
            enabled: true,
            dry_run_enabled: values[0] !== "mooyah" || mooyahDryRunEnabled,
            alert_recipients: [],
          },
        ],
      };
    assert.match(sql, /INSERT INTO plum_ingestion_runs/);
    events.push(`create ${values[0]}`);
    return { rows: [{ id: 1 }] };
  });
  t.mock.method(chainedPlumBrands.dunn_brothers, "execute", async () => {
    events.push("start Dunn");
    await new Promise<void>((resolve) => setImmediate(resolve));
    events.push("finish Dunn");
  });
  t.mock.method(
    chainedPlumBrands.mooyah,
    "execute",
    async (
      _id: number,
      date: string,
      options: { dryRun: boolean; lookbackDays: number },
    ) => {
      assert.equal(date, businessDate);
      assert.equal(options.lookbackDays, 2);
      assert.equal(options.dryRun, true);
      events.push("run MOOYAH");
    },
  );
  const input = {
    triggerType: "dry_run",
    targetDate: businessDate,
    lookbackDays: 2,
    eventKind: "dry_run",
  } as const;
  await runChainedIngestions(input);
  assert.deepEqual(events, [
    "create dunn_brothers",
    "start Dunn",
    "finish Dunn",
    "create mooyah",
    "run MOOYAH",
  ]);
  events.length = 0;
  mooyahDryRunEnabled = false;
  await runChainedIngestions(input);
  assert.deepEqual(events, [
    "create dunn_brothers",
    "start Dunn",
    "finish Dunn",
  ]);
});

test("manual MOOYAH sales starts live discovery without a seeded config or enabled-store checklist", async (t) => {
  const { queuePlumManualIngestion } =
    await import("../rusty/rustyPlumIngestion.service");
  const { chainedPlumBrands } = await import("./chainedPlumIngestion");
  let configSeeded = false;
  const runCalls: number[] = [];
  t.mock.method(
    chainedPlumBrands.mooyah,
    "execute",
    async (id: number, target: string, options: { lookbackDays: number }) => {
      assert.equal(target, businessDate);
      assert.equal(options.lookbackDays, 1);
      runCalls.push(id);
    },
  );
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (sql.includes("information_schema.columns"))
      return {
        rows: [
          "dry_run_enabled",
          "dry_run_times_local",
          "primary_ingestion_time_local",
          "refresh_ingestion_time_local",
          "alert_recipients",
        ].map((column_name) => ({ column_name })),
      };
    if (sql.includes("FROM plum_ingestion_configs"))
      return {
        rows: configSeeded
          ? [{ enabled: false, dry_run_enabled: false, alert_recipients: [] }]
          : [],
      };
    assert.match(sql, /INSERT INTO plum_ingestion_runs/);
    assert.deepEqual(values, ["mooyah", "manual", businessDate, 42]);
    return { rows: [{ id: 9, created_at: new Date() }] };
  });
  const request = {
    brandKey: "mooyah",
    targetDate: businessDate,
    requestedByUserId: 42,
  } as const;
  assert.equal((await queuePlumManualIngestion(request)).id, 9);
  configSeeded = true;
  assert.equal((await queuePlumManualIngestion(request)).id, 9);
  assert.deepEqual(runCalls, [9, 9]);
});

test("a replay of a finished or already running MOOYAH run stops before the host and fact tables", async (t) => {
  const claim = t.mock.method(
    pool,
    "query",
    async (sql: string, values: unknown[]) => {
      assert.match(sql, /status = 'pending' AND finished_at IS NULL/);
      assert.deepEqual(values, [9, "mooyah", businessDate]);
      return { rowCount: 0 };
    },
  );
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected host request");
  });
  await executeMooyahPlumIngestion(9, businessDate);
  assert.equal(claim.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
});
