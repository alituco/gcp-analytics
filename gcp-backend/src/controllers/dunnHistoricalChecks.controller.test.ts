import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";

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

type AuthMode = "allowed" | "no_capability" | "wrong_brand" | "no_stores";
let authMode: AuthMode = "allowed";
let listInput: unknown = null;
let detailInput: unknown = null;
let storeInput: unknown = null;
let summaryInput: unknown = null;
let listError: Error | null = null;
let detailFound = true;

class StubValidationError extends Error {}
class StubForbiddenError extends Error {}

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => ({
    hasBrandAccess: (brandKey: string) =>
      authMode !== "wrong_brand" && brandKey === "dunn_brothers",
    accessibleStoreIdsByBrand: {
      dunn_brothers: authMode === "no_stores" ? [] : [11, 12],
    },
  }),
  requireCapability: (_authz: unknown, capability: string) => {
    assert.equal(capability, "analytics.read");
    return authMode === "no_capability"
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: "missing capability: analytics.read",
        }
      : { ok: true };
  },
});

installModuleStub("../services/dunn/dunnHistoricalChecks.service", {
  DunnHistoricalChecksValidationError: StubValidationError,
  DunnHistoricalChecksForbiddenError: StubForbiddenError,
  listDunnHistoricalChecks: async (input: unknown) => {
    listInput = input;
    if (listError) throw listError;
    return {
      brandKey: "dunn_brothers",
      checks: [],
      page: { hasMore: false, nextCursor: null },
    };
  },
  listDunnHistoricalCheckStores: async (input: unknown) => {
    storeInput = input;
    return {
      brandKey: "dunn_brothers",
      stores: [],
      availability: { startDate: null, endDate: null },
    };
  },
  summarizeDunnHistoricalChecks: async (input: unknown) => {
    summaryInput = input;
    return {
      brandKey: "dunn_brothers",
      totals: { checkCount: 0, netSalesAmount: "0.00" },
    };
  },
  getDunnHistoricalCheck: async (input: unknown) => {
    detailInput = input;
    return detailFound
      ? { brandKey: "dunn_brothers", check: { historicalCheckId: "50" } }
      : null;
  },
});

const controller = testRequire(
  "./dunnHistoricalChecks.controller",
) as typeof import("./dunnHistoricalChecks.controller");

function responseRecorder() {
  let statusCode = 200;
  let jsonBody: unknown;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      jsonBody = body;
      return this;
    },
  } as Response;
  return {
    response,
    status: () => statusCode,
    body: () => jsonBody,
  };
}

test.beforeEach(() => {
  authMode = "allowed";
  listInput = null;
  detailInput = null;
  storeInput = null;
  summaryInput = null;
  listError = null;
  detailFound = true;
});

test("list delegates the raw filters with the complete authorized store scope", async () => {
  const recorded = responseRecorder();
  const query = {
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: "11",
  };
  await controller.listDunnHistoricalChecksController(
    { query } as unknown as Request,
    recorded.response,
  );

  assert.equal(recorded.status(), 200);
  assert.deepEqual(listInput, { query, allowedStoreIds: [11, 12] });
});

test("access requires analytics, Dunn brand, and at least one Dunn store", async () => {
  for (const mode of ["no_capability", "wrong_brand", "no_stores"] as const) {
    authMode = mode;
    const recorded = responseRecorder();
    await controller.listDunnHistoricalChecksController(
      { query: {} } as Request,
      recorded.response,
    );
    assert.equal(recorded.status(), 403);
  }
  assert.equal(listInput, null);
});

test("store metadata delegates the complete authorized store scope", async () => {
  const recorded = responseRecorder();
  await controller.listDunnHistoricalCheckStoresController(
    { query: {} } as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(storeInput, { allowedStoreIds: [11, 12] });
  assert.deepEqual(recorded.body(), {
    brandKey: "dunn_brothers",
    stores: [],
    availability: { startDate: null, endDate: null },
  });
});

test("summary delegates filters with the complete authorized store scope", async () => {
  const recorded = responseRecorder();
  const query = {
    startDate: "2026-01-01",
    endDate: "2026-01-31",
    storeId: "11",
  };
  await controller.summarizeDunnHistoricalChecksController(
    { query } as unknown as Request,
    recorded.response,
  );
  assert.equal(recorded.status(), 200);
  assert.deepEqual(summaryInput, { query, allowedStoreIds: [11, 12] });
  assert.deepEqual(recorded.body(), {
    brandKey: "dunn_brothers",
    totals: { checkCount: 0, netSalesAmount: "0.00" },
  });
});

test("detail uses the immutable ID and keeps inaccessible records indistinguishable", async () => {
  const found = responseRecorder();
  await controller.getDunnHistoricalCheckController(
    { params: { historicalCheckId: "50" } } as unknown as Request,
    found.response,
  );
  assert.equal(found.status(), 200);
  assert.deepEqual(detailInput, {
    historicalCheckId: "50",
    allowedStoreIds: [11, 12],
  });

  detailFound = false;
  const missing = responseRecorder();
  await controller.getDunnHistoricalCheckController(
    { params: { historicalCheckId: "999" } } as unknown as Request,
    missing.response,
  );
  assert.equal(missing.status(), 404);
  assert.deepEqual(missing.body(), {
    error: "not_found",
    detail: "Historical check not found.",
  });
});

test("database failures return a generic response", async (t: TestContext) => {
  listError = new Error("relation public.dunn_historical_checks missing");
  t.mock.method(console, "error", () => undefined);
  const recorded = responseRecorder();
  await controller.listDunnHistoricalChecksController(
    { query: {} } as Request,
    recorded.response,
  );

  assert.equal(recorded.status(), 500);
  assert.deepEqual(recorded.body(), {
    error: "internal_error",
    detail: "Unable to load Dunn Brothers historical checks.",
  });
  assert.doesNotMatch(JSON.stringify(recorded.body()), /relation/i);
});
