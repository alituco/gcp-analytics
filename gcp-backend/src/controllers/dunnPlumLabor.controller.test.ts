import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import type { Request, Response } from "express";

const testRequire = createRequire(__filename);
function installModuleStub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    path: filename,
    exports,
    loaded: true,
    children: [],
    paths: [],
  } as unknown as NodeModule;
}

let reportInputs: unknown[] = [];
let batchInputs: unknown[] = [];
let forbidden = false;

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => ({ user: { id: 1 } }),
  resolveScopedStoreIdNums: (
    _authz: unknown,
    brandKey: string,
    requestedStoreIds?: number[],
  ) => {
    assert.equal(brandKey, "dunn_brothers");
    return forbidden
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: "requested stores are outside the Dunn scope",
        }
      : { ok: true, storeIds: requestedStoreIds ?? [29, 31] };
  },
});
installModuleStub("../services/plum/plumLaborReport.service", {
  buildPlumDailyLaborReport: async (input: unknown) => {
    reportInputs.push(input);
    return { reportType: "plum_daily_store_labor" };
  },
  buildPlumLaborTrend: async () => ({ daily: [] }),
  buildPlumLaborTrendBatch: async (input: unknown) => {
    batchInputs.push(input);
    return { stores: [] };
  },
});

const controller = testRequire(
  "./dunnPlumLabor.controller",
) as typeof import("./dunnPlumLabor.controller");

function responseRecorder() {
  let statusCode = 200;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  } as Response;
  return { response, status: () => statusCode };
}

test.beforeEach(() => {
  reportInputs = [];
  batchInputs = [];
  forbidden = false;
});

test("Dunn daily labor report scopes stores and delegates to shared service", async () => {
  const recorded = responseRecorder();
  await controller.runDunnPlumDailyLaborReport(
    { body: { busi_date: "08/31/2026", storeIds: [29] } } as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(reportInputs, [
    {
      brandKey: "dunn_brothers",
      businessDate: "2026-08-31",
      storeIds: [29],
    },
  ]);
});

test("Dunn labor endpoints fail closed for out-of-scope stores", async () => {
  forbidden = true;
  const recorded = responseRecorder();
  await controller.runDunnPlumDailyLaborReport(
    { body: { busi_date: "2026-08-31", storeIds: [999] } } as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 403);
  assert.deepEqual(reportInputs, []);
});

test("Dunn batch trend delegates all scoped stores in one request", async () => {
  const recorded = responseRecorder();
  await controller.getDunnPlumLaborTrends(
    {
      body: { asOf: "2026-08-31", windowDays: 28, storeIds: [31, 29] },
    } as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(batchInputs, [
    {
      brandKey: "dunn_brothers",
      asOf: "2026-08-31",
      windowDays: 28,
      storeIds: [29, 31],
    },
  ]);
});
