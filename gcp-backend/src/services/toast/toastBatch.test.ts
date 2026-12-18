import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { DbToastStoreRoute } from "../../repositories/toastIngestion.repo";
import type { ToastMetricsRequest } from "./toastMetricsProxy.service";

const load = createRequire(__filename);
function stub(path: string, exports: object) {
  const id = load.resolve(path);
  load.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}
const calls: string[] = [];
const saved: number[] = [];
const hours: number[] = [];
const captures: number[] = [];
const date = "2026-11-10";
function store(key: string): DbToastStoreRoute {
  return {
    store_id: Number(key) + 10,
    store_key: key,
    store_name: "fixture " + key,
    source_system: "toast_pos",
    restaurant_guid: "restaurant-" + key,
    management_set_guid: "management",
    restaurant_set_guid: "set",
    report_group_id: "group-" + key,
    report_location_token: "location-" + key,
    timezone: "America/New_York",
    toast_enabled: true,
  };
}
const d = store("3959"),
  e = store("3973");
stub("../../repositories/toastIngestion.repo", {
  insertToastIngestionResponse: async ({ storeId }: { storeId: number }) =>
    captures.push(storeId),
  upsertToastDailyStoreMetrics: async ({ storeId }: { storeId: number }) =>
    saved.push(storeId),
  replaceToastHourlyStoreMetrics: async ({ storeId }: { storeId: number }) =>
    hours.push(storeId),
  replaceToastDailyStoreBreakdownMetrics: async () => {},
});
stub("../../repositories/plumIngestion.repo", {
  upsertPlumDailyStoreSales: async ([{ storeId }]: { storeId: number }[]) => [
    {
      store_id: storeId,
      business_date: date,
      trans_count: 1,
      net_sales: "4.00",
      gross_sales: "4.00",
      tax: "0.40",
      no_data: false,
      source: "toast_pos",
    },
  ],
});
function response(req: ToastMetricsRequest) {
  return {
    storeKey: req.storeKey,
    generatedAt: "2026-11-11T02:00:00Z",
    reportType: "toast_daily_metrics",
    results: req.businessDates.map((day) => ({
      businessDate: day,
      operationName: "SalesSummaryReport",
      httpStatus: 200,
      requestVariables: {
        verifiedLocationGuid:
          req.storeKey === "3959" ? undefined : req.restaurantGuid,
        businessDate: day,
        reportGroupId: req.reportGroupId,
        reportLocationToken: req.reportLocationToken,
      },
      responseBody: {
        netSales: [{ grossSales: 4, netSales: 4 }],
        revenueSummary: [{ taxAmount: 0.4 }],
        trendsByDate: [
          { yyyymmdd: Number(day.replaceAll("-", "")), orderCount: 1 },
        ],
        trendsByHour: [{ hourOfDay: 10, netSales: 4, orderCount: 1 }],
      },
    })),
  };
}
let intercept: (payload: ReturnType<typeof response>) => void;
class ToastHostError extends Error {
  code = "toast_security_verification_required";
}
stub("./toastMetricsProxy.service", {
  ToastHostError,
  runToastDailyMetrics: async (req: ToastMetricsRequest) => {
    calls.push(req.storeKey);
    const payload = response(req);
    intercept(payload);
    return payload;
  },
});
const { ingestToastStoreDates } = load(
  "./toastIngestion.service",
) as typeof import("./toastIngestion.service");
function ingest(...routes: DbToastStoreRoute[]) {
  return ingestToastStoreDates({
    runId: 3,
    queuePriority: "production",
    routes: routes.map((route) => ({ businessDate: date, route })),
  });
}
test.beforeEach(() => {
  saved.length = hours.length = calls.length = captures.length = 0;
  intercept = () => {};
});
test("the legacy account and the verified second location finalize independently", async () => {
  const result = await ingest(d, e);
  assert.equal(result.rowsFinalized, 2);
  assert.deepEqual(saved, [d.store_id, e.store_id]);
  assert.deepEqual(hours, saved);
  assert.deepEqual(
    result.upsertedRows.map((row) => row.storeKey),
    ["3959", "3973"],
  );
});
for (const failed of [d, e]) {
  test(
    "an expired session for " +
      failed.store_key +
      " does not block the other account",
    async () => {
      intercept = (payload) => {
        if (payload.storeKey === failed.store_key)
          throw new ToastHostError("sensitive diagnostic");
      };
      const result = await ingest(d, e);
      assert.equal(result.rowsFailed, 1);
      assert.equal(result.rowsFinalized, 1);
      assert.deepEqual(calls, ["3959", "3973"]);
      assert.deepEqual(hours, [failed === d ? e.store_id : d.store_id]);
      assert.equal(
        result.failedRows[0].reason,
        date + ":toast_security_verification_required",
      );
      assert.doesNotMatch(result.issues.join(" "), /sensitive/);
    },
  );
}
test("no default location for a new account", async () => {
  const result = await ingest({ ...e, report_location_token: null });
  assert.equal(result.rowsFailed, 1);
  assert.deepEqual(calls, []);
});
test("fail closed before storage on inconsistent store, report, location or date", async () => {
  const mutate: (typeof intercept)[] = [
    (p) => {
      p.storeKey = d.store_key;
    },
    (p) => {
      p.results[0].requestVariables.verifiedLocationGuid = d.restaurant_guid!;
    },
    (p) => {
      p.results[0].requestVariables.verifiedLocationGuid = undefined;
    },
    (p) => {
      p.results[0].requestVariables.reportLocationToken =
        d.report_location_token!;
    },
    (p) => {
      p.results[0].requestVariables.reportGroupId = "wrong";
    },
    (p) => {
      p.results[0].responseBody.trendsByDate[0].yyyymmdd = 20261109;
    },
    (p) => {
      p.results[0].requestVariables.businessDate = "2026-11-09";
    },
    (p) => {
      p.results.push(p.results[0]);
    },
  ];
  for (const change of mutate) {
    intercept = change;
    const result = await ingest(e);
    assert.equal(result.failedRows[0].reason, date + ":toast_scope_mismatch");
  }
  assert.deepEqual(captures, []);
  assert.deepEqual(saved, []);
});
test("missing hourly detail cannot clear previously imported hours", async () => {
  intercept = (p) => {
    p.results[0].responseBody.trendsByHour = [];
  };
  const result = await ingest(e);
  assert.equal(result.rowsFailed, 1);
  assert.deepEqual(captures, [e.store_id]);
  assert.deepEqual(hours, []);
  assert.deepEqual(saved, []);
});

test("long backfills yield between weeks and only attempt a blocked account once", async () => {
  const dates = Array.from({ length: 37 }, (_, i) =>
    new Date(Date.UTC(2026, 10, 10 + i)).toISOString().slice(0, 10),
  );
  const sizes: number[] = [];
  intercept = (p) => {
    if (p.storeKey === d.store_key) throw new ToastHostError();
    sizes.push(p.results.length);
  };
  const result = await ingestToastStoreDates({
    runId: 4,
    queuePriority: "production",
    routes: dates.flatMap((businessDate) =>
      [d, e].map((route) => ({ businessDate, route })),
    ),
  });
  assert.deepEqual(sizes, [7, 7, 7, 7, 7, 2]);
  assert.equal(calls.filter((k) => k === d.store_key).length, 1);
  assert.equal(result.rowsFailed, 37);
  assert.equal(result.rowsFinalized, 37);
  assert.equal(saved.length, 37);
});

test("an unconfigured period cannot import sales from another POS", async () => {
  const result = await ingest({ ...e, source_system: "plum_pos" });
  assert.equal(result.rowsFailed, 1);
  assert.deepEqual(calls, []);
});
test("an invalid or duplicate hour fails that store without touching the other", async () => {
  for (const bad of [
    {},
    { hourOfDay: 0 },
    { hourOfDay: 10, netSales: 4, orderCount: 1 },
  ]) {
    intercept = (payload) => {
      if (payload.storeKey === d.store_key)
        Object.assign(payload.results[0].responseBody, {
          trendsByHour: [{ hourOfDay: 10, netSales: 4, orderCount: 1 }, bad],
        });
    };
    const result = await ingest(d, e);
    assert.equal(result.rowsFailed, 1);
    assert.equal(result.rowsFinalized, 1);
  }
  assert.deepEqual(hours, [e.store_id, e.store_id, e.store_id]);
});
test("a dry run shares its remaining budget across stores", async (t) => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  intercept = () => {
    now += 1001;
  };
  const result = await ingestToastStoreDates({
    runId: 1,
    queuePriority: "dry_run",
    routes: [d, e].map((route) => ({ businessDate: date, route })),
    timeoutMs: 1000,
  });
  assert.deepEqual(calls, ["3959"]);
  assert.equal(result.rowsFinalized, 1);
  assert.equal(result.failedRows[0].reason, date + ":toast_timeout");
});

test("incomplete Dulles 2 hours cannot replace previously saved sales", async () => {
  for (const field of ["netSales", "orderCount"] as const) {
    intercept = (p) => {
      if (p.storeKey === "3973")
        p.results[0].responseBody.trendsByHour[0][field] += 1;
    };
    const result = await ingest(d, e);
    assert.equal(result.rowsFailed, 1);
    assert.equal(result.failedRows[0].storeKey, "3973");
    assert.equal(result.rowsFinalized, 1);
    assert.ok(saved.every((id) => id === d.store_id));
    assert.ok(hours.every((id) => id === d.store_id));
  }
});
