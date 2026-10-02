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
  user: { id: 42 },
  accessibleStoreIdNumsByBrand: allowedByBrand,
  hasBrandAccess: (brandKey: string) => brandKey in allowedByBrand,
};

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => authz,
  resolveScopedStoreIdNums: (
    _authz: unknown,
    brandKey: keyof typeof allowedByBrand,
    requestedStoreIds?: number[],
  ) => {
    const allowedIds = allowedByBrand[brandKey];
    if (requestedStoreIds?.some((storeId) => !allowedIds.includes(storeId))) {
      return { ok: false, status: 403, error: "forbidden" };
    }
    return { ok: true, storeIds: requestedStoreIds ?? allowedIds };
  },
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
  dashboard: [] as unknown[][],
  kpis: [] as unknown[][],
  trend: [] as unknown[][],
  horizons: [] as unknown[][],
  leaderboard: [] as unknown[][],
};

installModuleStub("../services/rusty/rusty.service", {
  getRustyDashboard: async (...args: unknown[]) => {
    rustyCalls.dashboard.push(args);
    return {};
  },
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

const reportCalls = {
  sales: [] as unknown[][],
  traffic: [] as unknown[][],
  email: [] as unknown[][],
};
installModuleStub("../services/reports/rustyPlumDailyFlashHybrid.service", {
  buildRustyPlumHybridDailyFlashData: async (...args: unknown[]) => {
    reportCalls.sales.push(args);
    return {};
  },
  buildRustyPlumHybridDailyTrafficFlashData: async (...args: unknown[]) => {
    reportCalls.traffic.push(args);
    return {};
  },
});
installModuleStub("../services/reports/dailyFlash.template", {
  generateDailyFlashPdf: async () => Buffer.from("test PDF"),
});
installModuleStub("../services/rusty/rustyPlumManualSend.service", {
  sendRustyPlumManualReportEmail: async (...args: unknown[]) => {
    reportCalls.email.push(args);
    return {};
  },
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
    setHeader() {
      return this;
    },
    send() {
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

test("Rusty page endpoints separate checklist detail from System populations in both years", async () => {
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
  assert.deepEqual(rustyCalls.trend, [["2026-09-06", "1M", [536, 3848, 3999]]]);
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

test("Rusty default dashboard uses historical authorized System stores and checklist detail", async () => {
  rustyCalls.dashboard.length = 0;
  await rustyController.getDashboard(
    request({ asOf: "2026-09-06" }),
    response(),
  );
  assert.deepEqual(rustyCalls.dashboard, [
    [
      {
        asOf: "2026-09-06",
        storeIds: [536, 3848],
        systemStoreIds: [536, 3848, 3999],
        showMomosRating: false,
        kpiRange: "1D",
        chartRange: "1M",
        leaderboardRange: "1M",
      },
    ],
  ]);
});

test("Rusty System scope respects restricted authorization and rejects unauthorized stores", async (t) => {
  const original = allowedByBrand.rusty_taco;
  t.after(() => {
    allowedByBrand.rusty_taco = original;
  });
  allowedByBrand.rusty_taco = [3848, 3999];
  clearCalls(rustyCalls);
  await rustyController.getKpis(request({ asOf: "2026-09-06" }), response());
  assert.deepEqual(rustyCalls.kpis, [
    ["2026-09-06", "1D", [3848], [3848, 3999], true],
  ]);

  clearCalls(rustyCalls);
  const res = response();
  const status = t.mock.method(res, "status");
  await rustyController.getKpis(
    request({ asOf: "2026-09-06", storeIds: "536" }),
    res,
  );
  assert.equal(status.mock.calls[0]?.arguments[0], 403);
  assert.deepEqual(rustyCalls.kpis, []);
});

test("Rusty empty authorized population never expands to all System stores", async (t) => {
  const original = allowedByBrand.rusty_taco;
  t.after(() => {
    allowedByBrand.rusty_taco = original;
  });
  allowedByBrand.rusty_taco = [];
  clearCalls(rustyCalls);
  await rustyController.getKpis(request({ asOf: "2026-09-06" }), response());
  await rustyController.getTimeHorizons(
    request({ asOf: "2026-09-06" }),
    response(),
  );
  assert.deepEqual(rustyCalls.kpis, [["2026-09-06", "1D", [], [], true]]);
  assert.deepEqual(rustyCalls.horizons, [["2026-09-06", [], []]]);
});

test("Rusty PDF exports and manual email preserve authorized System scope independently of checklist detail", async () => {
  for (const { requested, systemScope } of [
    { requested: undefined, systemScope: undefined },
    { requested: [536, 3848], systemScope: "authorized" },
    { requested: [3848], systemScope: "authorized" },
    { requested: [3848], systemScope: "selected" },
  ]) {
    for (const calls of Object.values(reportCalls)) calls.length = 0;
    const req = {
      body: { asOf: "2026-09-06", storeIds: requested, systemScope },
      query: {},
    } as Request;
    await rustyController.runPlumDailyFlashPdf(req, response());
    await rustyController.runPlumDailyTrafficPdf(req, response());
    await rustyController.sendPlumManualReport(req, response());
    const detail = requested?.length === 1 ? [3848] : [536, 3848];
    const system = systemScope === "selected" ? [3848] : [536, 3848, 3999];
    assert.deepEqual(reportCalls.sales, [["2026-09-06", detail, system]]);
    assert.deepEqual(reportCalls.traffic, [["2026-09-06", detail, system]]);
    assert.deepEqual(reportCalls.email, [
      [
        {
          asOf: "2026-09-06",
          requestedByUserId: 42,
          storeIds: detail,
          systemStoreIds: system,
          recipient: undefined,
        },
      ],
    ]);
  }
});

test("Rusty explicit System scope distinguishes filters equal to the checklist from report selections", async () => {
  for (const systemScope of ["selected", "authorized"]) {
    clearCalls(rustyCalls);
    const req = request({
      asOf: "2026-09-06",
      storeIds: "536,3848",
      systemScope,
    });
    await rustyController.getKpis(req, response());
    await rustyController.getDailyTrend(req, response());
    await rustyController.getTimeHorizons(req, response());
    const system = systemScope === "selected" ? [536, 3848] : [536, 3848, 3999];
    assert.deepEqual(rustyCalls.kpis, [
      ["2026-09-06", "1D", [536, 3848], system, false],
    ]);
    assert.deepEqual(rustyCalls.trend, [["2026-09-06", "1M", system]]);
    assert.deepEqual(rustyCalls.horizons, [
      ["2026-09-06", [536, 3848], system],
    ]);
  }
});

test("Rusty rejects invalid or empty selected System scope before running queries or exports", async (t) => {
  for (const systemScope of ["everyone", "selected"]) {
    clearCalls(rustyCalls);
    for (const calls of Object.values(reportCalls)) calls.length = 0;
    const res = response();
    const status = t.mock.method(res, "status");
    await rustyController.getKpis(
      request({ asOf: "2026-09-06", systemScope }),
      res,
    );
    const req = {
      query: {},
      body: { asOf: "2026-09-06", systemScope },
    } as Request;
    await rustyController.runPlumDailyFlashPdf(req, res);
    await rustyController.runPlumDailyTrafficPdf(req, res);
    await rustyController.sendPlumManualReport(req, res);
    assert.deepEqual(
      status.mock.calls.map((call) => call.arguments[0]),
      [400, 400, 400, 400],
    );
    assert.deepEqual(rustyCalls.kpis, []);
    assert.ok(Object.values(reportCalls).every((calls) => calls.length === 0));
  }
});
