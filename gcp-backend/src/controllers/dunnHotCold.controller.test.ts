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

type AuthMode =
  | "allowed"
  | "unauthenticated"
  | "missing_capability"
  | "viewer"
  | "wrong_brand"
  | "store_forbidden";
let authMode: AuthMode = "allowed";
let analysisInputs: unknown[] = [];
let refreshInputs: unknown[] = [];
let statusCalls = 0;

const authContext = {
  user: { id: 7, role: "admin" },
  accessibleStoreIdNumsByBrand: { dunn_brothers: [109, 120, 235] },
  hasBrandAccess: (brandKey: string) =>
    authMode !== "wrong_brand" && brandKey === "dunn_brothers",
};

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async (_req: Request, res: Response) => {
    if (authMode === "unauthenticated") {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
    return authMode === "viewer"
      ? { ...authContext, user: { id: 7, role: "viewer" } }
      : authContext;
  },
  requireCapability: (_authz: unknown, capability: string) =>
    authMode === "missing_capability"
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: `missing capability: ${capability}`,
        }
      : { ok: true },
  resolveScopedStoreIdNums: (
    _authz: unknown,
    brandKey: string,
    requested?: number[],
  ) => {
    assert.equal(brandKey, "dunn_brothers");
    if (authMode === "store_forbidden") {
      return {
        ok: false,
        status: 403,
        error: "forbidden",
        detail: "store is outside scope",
      };
    }
    return { ok: true, storeIds: requested ?? [109, 120] };
  },
});

class StubHotColdError extends Error {
  constructor(
    readonly code: "invalid_week" | "not_published",
    message: string,
  ) {
    super(message);
  }
}

installModuleStub("../services/dunn/hotCold/analysis.service", {
  DunnHotColdError: StubHotColdError,
  getDunnHotColdAnalysis: async (input: unknown) => {
    analysisInputs.push(input);
    const weekStart = String((input as { weekStart?: string }).weekStart ?? "");
    if (weekStart && !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
      throw new StubHotColdError(
        "invalid_week",
        "weekStart must use YYYY-MM-DD",
      );
    }
    return { selectedWeek: { weekStart: "2026-09-07" } };
  },
  getDunnHotColdDataStatus: async () => {
    statusCalls += 1;
    return { latestPublication: null, recentRuns: [] };
  },
  refreshDunnHotColdWeek: async (input: unknown) => {
    refreshInputs.push(input);
    return { runId: 1, weekStart: "2026-09-14", rowCount: 10 };
  },
});

const controller = testRequire(
  "./dunnHotCold.controller",
) as typeof import("./dunnHotCold.controller");

function responseRecorder() {
  let statusCode = 200;
  let body: unknown;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  } as Response;
  return { response, status: () => statusCode, body: () => body };
}

test.beforeEach(() => {
  authMode = "allowed";
  analysisInputs = [];
  refreshInputs = [];
  statusCalls = 0;
});

test("switched refresh checks the effective role but records the real admin", async () => {
  const request = {
    body: { weekStart: "2026-09-14" },
    auth: { userId: 7, role: "viewer" },
    authActor: { userId: 99, email: "platform@example.invalid", role: "admin" },
  } as unknown as Request;

  authMode = "viewer";
  const denied = responseRecorder();
  await controller.refreshDunnHotColdAnalysisController(
    request,
    denied.response,
  );
  assert.equal(denied.status(), 403);
  assert.equal(refreshInputs.length, 0);

  authMode = "allowed";
  const allowed = responseRecorder();
  await controller.refreshDunnHotColdAnalysisController(
    request,
    allowed.response,
  );
  assert.equal(allowed.status(), 202);
  assert.deepEqual(refreshInputs, [
    {
      weekStart: "2026-09-14",
      triggerType: "manual",
      requestedByUserId: 99,
    },
  ]);
});

test("requires authentication, analytics read capability, and Dunn brand", async () => {
  for (const [mode, expected] of [
    ["unauthenticated", 401],
    ["missing_capability", 403],
    ["wrong_brand", 403],
  ] as const) {
    authMode = mode;
    const recorded = responseRecorder();
    await controller.getDunnHotColdAnalysisController(
      { query: {} } as Request,
      recorded.response,
    );
    assert.equal(recorded.status(), expected);
    assert.equal(analysisInputs.length, 0);
  }
});

test("allows a Dunn viewer to read analysis within their store scope", async () => {
  authMode = "viewer";
  const recorded = responseRecorder();
  await controller.getDunnHotColdAnalysisController(
    { query: { storeId: "120" } } as unknown as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(analysisInputs, [
    {
      storeIds: [120],
      availableStoreIds: [109, 120, 235],
      weeks: 12,
      weekStart: undefined,
    },
  ]);
});

test("passes only the authorized Dunn store scope to the service", async () => {
  const recorded = responseRecorder();
  await controller.getDunnHotColdAnalysisController(
    {
      query: { weeks: "8", weekStart: "2026-09-07", storeId: "109" },
    } as unknown as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(analysisInputs, [
    {
      storeIds: [109],
      availableStoreIds: [109, 120, 235],
      weeks: 8,
      weekStart: "2026-09-07",
    },
  ]);

  authMode = "store_forbidden";
  const forbidden = responseRecorder();
  await controller.getDunnHotColdAnalysisController(
    { query: { storeId: "999" } } as unknown as Request,
    forbidden.response,
  );
  assert.equal(forbidden.status(), 403);
  assert.equal(analysisInputs.length, 1);
});

test("passes a fiscal period selection to the analysis service", async () => {
  const recorded = responseRecorder();
  await controller.getDunnHotColdAnalysisController(
    {
      query: { periodStart: "2026-08-10", storeId: "ALL" },
    } as unknown as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(analysisInputs, [
    {
      storeIds: [109, 120],
      availableStoreIds: [109, 120, 235],
      weeks: 12,
      weekStart: undefined,
      periodStart: "2026-08-10",
    },
  ]);
});

test("rejects invalid week counts and store IDs before querying", async () => {
  for (const query of [
    { weeks: "6" },
    { storeId: "abc" },
    { storeId: "-1" },
    { storeId: "109oops" },
    { storeId: "1.5" },
  ]) {
    const recorded = responseRecorder();
    await controller.getDunnHotColdAnalysisController(
      { query } as unknown as Request,
      recorded.response,
    );
    assert.equal(recorded.status(), 400);
  }
  assert.equal(analysisInputs.length, 0);
});

test("returns a safe validation error for malformed weekStart", async () => {
  const recorded = responseRecorder();
  await controller.getDunnHotColdAnalysisController(
    { query: { weekStart: "09/07/2026" } } as unknown as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 400);
  assert.deepEqual(recorded.body(), {
    error: "invalid_week",
    detail: "weekStart must use YYYY-MM-DD",
  });
});

test("status and manual refresh remain restricted to Dunn admins", async () => {
  const status = responseRecorder();
  await controller.getDunnHotColdStatusController(
    { query: {} } as Request,
    status.response,
  );
  assert.equal(status.status(), 200);
  assert.equal(statusCalls, 1);

  const refresh = responseRecorder();
  await controller.refreshDunnHotColdAnalysisController(
    { body: { weekStart: "2026-09-14" } } as Request,
    refresh.response,
  );
  assert.equal(refresh.status(), 202);
  assert.deepEqual(refreshInputs, [
    {
      weekStart: "2026-09-14",
      triggerType: "manual",
      requestedByUserId: 7,
    },
  ]);

  authMode = "viewer";
  const forbidden = responseRecorder();
  await controller.getDunnHotColdStatusController(
    { query: {} } as Request,
    forbidden.response,
  );
  assert.equal(forbidden.status(), 403);
  assert.equal(statusCalls, 1);

  const forbiddenRefresh = responseRecorder();
  await controller.refreshDunnHotColdAnalysisController(
    { body: { weekStart: "2026-09-14" } } as Request,
    forbiddenRefresh.response,
  );
  assert.equal(forbiddenRefresh.status(), 403);
  assert.equal(refreshInputs.length, 1);

  authMode = "missing_capability";
  const missingCapabilityStatus = responseRecorder();
  await controller.getDunnHotColdStatusController(
    { query: {} } as Request,
    missingCapabilityStatus.response,
  );
  assert.equal(missingCapabilityStatus.status(), 403);

  const missingCapabilityRefresh = responseRecorder();
  await controller.refreshDunnHotColdAnalysisController(
    { body: { weekStart: "2026-09-14" } } as Request,
    missingCapabilityRefresh.response,
  );
  assert.equal(missingCapabilityRefresh.status(), 403);
  assert.equal(statusCalls, 1);
  assert.equal(refreshInputs.length, 1);
});
