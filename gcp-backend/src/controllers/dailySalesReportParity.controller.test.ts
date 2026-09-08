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

const allowedByBrand = {
  dunn_brothers: [6, 7, 232],
  rusty_taco: [536, 3848, 3999],
};

const authz = {
  accessibleStoreIdNumsByBrand: allowedByBrand,
  hasBrandAccess: (brandKey: string) => brandKey in allowedByBrand,
};

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => authz,
  resolveScopedStoreIdNums: (
    _authz: unknown,
    brandKey: keyof typeof allowedByBrand,
    requestedStoreIds?: number[],
  ) => ({
    ok: true,
    storeIds: requestedStoreIds ?? allowedByBrand[brandKey],
  }),
  requireCapability: () => ({ ok: true }),
});

const dunnCalls = {
  kpis: [] as unknown[][],
  trend: [] as unknown[][],
  horizons: [] as unknown[][],
  leaderboard: [] as unknown[][],
};

installModuleStub("../services/dunn/dunnDailySales.service", {
  getDunnKpis: async (...args: unknown[]) => {
    dunnCalls.kpis.push(args);
    return [];
  },
  getDunnDailyTrend: async (...args: unknown[]) => {
    dunnCalls.trend.push(args);
    return [];
  },
  getDunnTimeHorizons: async (...args: unknown[]) => {
    dunnCalls.horizons.push(args);
    return [];
  },
  getDunnLeaderboard: async (...args: unknown[]) => {
    dunnCalls.leaderboard.push(args);
    return { topPerformers: [], bottomPerformers: [] };
  },
});
installModuleStub("../services/dunn/dunnDailyReportSettings.service", {
  getActiveDunnDailyReportStoreIds: async () => [6, 7, 999],
});
installModuleStub("../repositories/dunnDailyReport.repo", {
  listDunnDailyReportStores: async () => [
    { storeIdNum: 6 },
    { storeIdNum: 7 },
    { storeIdNum: 232 },
    { storeIdNum: 999 },
  ],
});

const rustyCalls = {
  kpis: [] as unknown[][],
  trend: [] as unknown[][],
  horizons: [] as unknown[][],
  leaderboard: [] as unknown[][],
};

installModuleStub("../services/rusty/rusty.service", {
  getRustyKpis: async (...args: unknown[]) => {
    rustyCalls.kpis.push(args);
    return [];
  },
  getRustyDailyTrend: async (...args: unknown[]) => {
    rustyCalls.trend.push(args);
    return [];
  },
  getRustyTimeHorizons: async (...args: unknown[]) => {
    rustyCalls.horizons.push(args);
    return [];
  },
  getRustyLeaderboard: async (...args: unknown[]) => {
    rustyCalls.leaderboard.push(args);
    return { topPerformers: [], bottomPerformers: [] };
  },
});
installModuleStub("../services/rusty/rustyPlumSettings.service", {
  getActiveRustyPlumStoreIds: async () => [536, 3848],
});

const dunnController = testRequire(
  "./dunn.controller",
) as typeof import("./dunn.controller");
const rustyController = testRequire(
  "./rusty.controller",
) as typeof import("./rusty.controller");

function request(query: Record<string, string>): Request {
  return { query } as unknown as Request;
}

function response(): Response {
  return {
    status() {
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
}

function clearCalls(record: typeof dunnCalls | typeof rustyCalls): void {
  record.kpis.length = 0;
  record.trend.length = 0;
  record.horizons.length = 0;
  record.leaderboard.length = 0;
}

test("Dunn page endpoints preserve report detail and historical System populations", async () => {
  clearCalls(dunnCalls);
  const res = response();
  await dunnController.getKpis(request({ asOf: "2026-09-06" }), res);
  await dunnController.getDailyTrend(request({ asOf: "2026-09-06" }), res);
  await dunnController.getTimeHorizons(request({ asOf: "2026-09-06" }), res);
  await dunnController.getLeaderboard(request({ asOf: "2026-09-06" }), res);

  assert.deepEqual(dunnCalls.kpis, [["2026-09-06", "1D", [6, 7], [6, 7, 232]]]);
  assert.deepEqual(dunnCalls.trend, [["2026-09-06", "1M", [6, 7, 232]]]);
  assert.deepEqual(dunnCalls.horizons, [["2026-09-06", [6, 7, 232]]]);
  assert.deepEqual(dunnCalls.leaderboard, [["2026-09-06", "1M", [6, 7]]]);

  clearCalls(dunnCalls);
  await dunnController.getKpis(
    request({ asOf: "2026-09-06", storeIds: "7" }),
    res,
  );
  assert.deepEqual(dunnCalls.kpis, [["2026-09-06", "1D", [7], [7]]]);
});

test("Rusty page endpoints preserve checklist current and historical System LY populations", async () => {
  clearCalls(rustyCalls);
  const res = response();
  const checklistRequest = request({
    asOf: "2026-09-06",
    storeIds: "536,3848",
  });
  await rustyController.getKpis(checklistRequest, res);
  await rustyController.getDailyTrend(checklistRequest, res);
  await rustyController.getTimeHorizons(checklistRequest, res);
  await rustyController.getLeaderboard(checklistRequest, res);

  assert.deepEqual(rustyCalls.kpis, [
    ["2026-09-06", "1D", [536, 3848], [536, 3848, 3999], false],
  ]);
  assert.deepEqual(rustyCalls.trend, [["2026-09-06", "1M", [536, 3848]]]);
  assert.deepEqual(rustyCalls.horizons, [
    ["2026-09-06", [536, 3848], [536, 3848, 3999]],
  ]);
  assert.deepEqual(rustyCalls.leaderboard, [["2026-09-06", "1M", [536, 3848]]]);

  clearCalls(rustyCalls);
  await rustyController.getKpis(
    request({ asOf: "2026-09-06", storeIds: "3848" }),
    res,
  );
  assert.deepEqual(rustyCalls.kpis, [
    ["2026-09-06", "1D", [3848], [3848], false],
  ]);
});
