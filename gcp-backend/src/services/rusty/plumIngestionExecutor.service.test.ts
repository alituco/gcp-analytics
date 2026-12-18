import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { PosIngestionRunStepInput } from "../../repositories/toastIngestion.repo";
import type { ingestToastStoreDates } from "../toast/toastIngestion.service";

const load = createRequire(__filename);
function stub(path: string, exports: object) {
  const id = load.resolve(path);
  load.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}

const opening = "2026-11-10";
const steps: PosIngestionRunStepInput[] = [];
const alerts: string[] = [];
const requested: string[] = [];
const validated: number[][] = [];
const plumCalls: number[][] = [];
const failures = new Map<string, string>();
let partial: unknown[] | undefined;
let succeeded = false;
const previousLookback = process.env.PLUM_INGESTION_SALES_LOOKBACK_DAYS;
test.beforeEach(() => {
  process.env.PLUM_INGESTION_SALES_LOOKBACK_DAYS = "2";
  steps.length =
    alerts.length =
    requested.length =
    validated.length =
    plumCalls.length =
      0;
  failures.clear();
  partial = undefined;
  succeeded = false;
});
test.after(() => {
  if (previousLookback === undefined)
    delete process.env.PLUM_INGESTION_SALES_LOOKBACK_DAYS;
  else process.env.PLUM_INGESTION_SALES_LOOKBACK_DAYS = previousLookback;
});

stub("./rustyPlumSettings.service", {
  getActiveRustyPlumStoreIds: async () => [3959, 3973],
});
stub("../../repositories/stores.repo", {
  getBrandStoreMetadata: async () => [],
});
stub("./rustyOpsAlert.service", {
  sendRustyFailureAlert: async ({ source }: { source: string }) =>
    alerts.push(source),
});
stub("../../repositories/toastIngestion.repo", {
  resolvePosStoreRoutesForDate: async ({
    businessDate,
    storeKeyNumbers,
  }: {
    businessDate: string;
    storeKeyNumbers: number[];
  }) =>
    [
      {
        store_key: "3959",
        source_system: businessDate < "2026-08-11" ? "plum_pos" : "toast_pos",
      },
      {
        store_key: "3973",
        source_system: businessDate < opening ? "plum_pos" : "toast_pos",
      },
    ].filter((row) => storeKeyNumbers.includes(Number(row.store_key))),
  upsertPosIngestionRunStep: async (step: PosIngestionRunStepInput) => {
    if (step.sourceSystem === "toast_pos") steps.push(step);
  },
});
stub("../../repositories/plumIngestion.repo", {
  markPlumIngestionRunRunning: async () => undefined,
  updatePlumIngestionRunProgress: async () => undefined,
  markPlumIngestionRunPartial: async (...args: unknown[]) => {
    partial = args;
  },
  markPlumIngestionRunSucceeded: async () => {
    succeeded = true;
  },
  getPlumDailySalesForDates: async (
    _brand: string,
    _start: string,
    _end: string,
    ids: number[],
  ) => {
    validated.push(ids);
    return [{ store_key: "3959", net_sales: "100" }];
  },
  lookupStoreIdsByKey: async () => new Map([["3959", 1]]),
  recordClosedStoreSalesAnomalies: async () => [],
  upsertPlumDailyStoreSales: async () => [],
  upsertPlumDailyStoreLabor: async () => [],
});
stub("../../repositories/metricQuality.repo", {});
const plumReport = async (_date: string, ids: number[]) => {
  plumCalls.push(ids);
  return {
    stores: [
      {
        store_id: "3959",
        status_code: "200",
        net_sales: "100",
        labor_hours: "1",
      },
    ],
  };
};
stub("../plum/rustyPlumProxy.service", {
  runRustyPlumDailyFlashReport: plumReport,
  runRustyPlumDailyLaborReport: plumReport,
  formatPlumError: String,
});
stub("../plum/rustyPlumAltametricsIngestionTest.service", {});
stub("../toast/toastIngestion.service", {
  ingestToastStoreDates: async ({
    routes,
  }: Parameters<typeof ingestToastStoreDates>[0]) => {
    const failedRows = [];
    const upsertedRows = [];
    const issues = [];
    let rowsStaged = 0;
    for (const {
      businessDate,
      route: { store_key: storeKey },
    } of routes) {
      const key = `${businessDate} #${storeKey}`;
      requested.push(key);
      const reason = failures.get(key);
      if (reason) {
        failedRows.push({ storeKey, reason: `${businessDate}:${reason}` });
        issues.push(`${key}: ${reason}`);
        if (reason.startsWith("toast_incomplete_")) rowsStaged++;
      } else {
        rowsStaged++;
        upsertedRows.push({ businessDate, storeKey });
      }
    }
    return {
      rowsAttempted: routes.length,
      rowsStaged,
      failedRows,
      upsertedRows,
      issues,
    };
  },
});

const { executePlumIngestion, executePlumDryRun } = load(
  "./plumIngestionExecutor.service",
) as typeof import("./plumIngestionExecutor.service");

test("a scheduled Toast failure survives a later success on the same day without affecting another day", async () => {
  failures.set("2026-11-11 #3959", "toast_request_failed");
  await executePlumIngestion(1, "2026-11-11");
  assert.deepEqual(
    steps.map((s) => [
      s.businessDate,
      s.status,
      s.rowsAttempted,
      s.rowsUpserted,
      s.rowsFailed,
    ]),
    [
      ["2026-11-11", "running", 2, undefined, undefined],
      [opening, "running", 2, undefined, undefined],
      ["2026-11-11", "failed", 2, 1, 1],
      [opening, "succeeded", 2, 2, 0],
    ],
  );
  assert.deepEqual(steps[2].metadata?.stores, [
    {
      storeKey: "3959",
      status: "failed",
      staged: false,
      reason: "toast_request_failed",
    },
    { storeKey: "3973", status: "succeeded", staged: true },
  ]);
  assert.equal(steps[2].errorText, "2026-11-11 #3959: toast_request_failed");
  assert.equal(steps[3].errorText, null);
  assert.deepEqual(partial?.[1], {
    rowsAttempted: 4,
    rowsUpserted: 3,
    rowsFailed: 1,
  });
  assert.deepEqual(alerts, ["toast_ingestion_partial"]);
  assert.equal(succeeded, false);
});

test("a partial dry run counts staged incomplete rows, keeps both store failures and suppresses alerts", async () => {
  failures.set("2026-11-11 #3973", "toast_incomplete_tax");
  failures.set(opening + " #3959", "toast_request_failed");
  failures.set(opening + " #3973", "toast_parse_failed");
  await executePlumDryRun(2, "2026-11-11", { suppressAlerts: true });
  assert.deepEqual(
    steps
      .slice(2)
      .map((s) => [s.status, s.rowsAttempted, s.rowsUpserted, s.rowsFailed]),
    [
      ["failed", 2, 2, 1],
      ["failed", 2, 0, 2],
    ],
  );
  assert.equal(steps[2].errorText, "2026-11-11 #3973: toast_incomplete_tax");
  assert.match(
    steps[3].errorText!,
    /#3959: toast_request_failed.*#3973: toast_parse_failed/,
  );
  assert.deepEqual(partial?.[1], {
    rowsAttempted: 4,
    rowsUpserted: 2,
    rowsFailed: 3,
  });
  assert.deepEqual(alerts, []);
});

test("an opening-day lookback skips the new store on the prior day for both sources", async () => {
  await executePlumIngestion(3, opening);
  assert.deepEqual(requested, [
    opening + " #3959",
    opening + " #3973",
    "2026-11-09 #3959",
  ]);
  assert.deepEqual(plumCalls, []);
  assert.equal(succeeded, true);
  assert.deepEqual(alerts, []);
});

test("pre-opening validation excludes the new store while preserving a converted store's Plum history", async () => {
  await executePlumDryRun(4, "2026-08-11");
  assert.deepEqual(requested, ["2026-08-11 #3959"]);
  assert.deepEqual(plumCalls, [[3959], [3959]]);
  assert.deepEqual(validated, [[3959]]);
  assert.deepEqual(alerts, []);
  assert.equal(succeeded, true);
});
