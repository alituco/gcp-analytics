import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { AthenaQueryTimeoutError } from "../services/athena/athena.service";
import { createRequire } from "node:module";
import test from "node:test";
import type { Request, Response } from "express";
import { ItemCatalogUnavailableError } from "../services/itemCatalog/errors";

const testRequire = createRequire(__filename);
function stub(modulePath: string, exports: object): void {
  const filename = testRequire.resolve(modulePath);
  testRequire.cache[filename] = {
    id: filename,
    filename,
    loaded: true,
    exports,
  } as NodeModule;
}

type Mode =
  | "allowed"
  | "unauthenticated"
  | "wrong_brand"
  | "no_capability"
  | "dbac";
let mode: Mode = "allowed";
let permittedStoreIds = [109];
let calls: { name: string; args: unknown[] }[] = [];
let catalogUnavailable = false;
let exportTimesOut = false;
let updateConflict = false;
let nameConflict = false;

stub("../services/auth/authorization.service", {
  requireRequestAuthContext: async (_req: Request, res: Response) => {
    if (mode === "unauthenticated") {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
    return {
      user: { id: 7, email: "actual-editor@example.test", role: "viewer" },
      accessProfile: mode === "dbac" ? "dbac_reporting" : "standard",
      hasBrandAccess: (brand: string) =>
        mode !== "wrong_brand" && brand === "dunn_brothers",
      hasCapability: (capability: string) =>
        mode !== "no_capability" && capability === "analytics.read",
    };
  },
  resolveScopedStoreIdNums: (_auth: unknown, brand: string, ids?: number[]) => {
    assert.equal(brand, "dunn_brothers");
    return ids?.some((id) => !permittedStoreIds.includes(id))
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: "Store outside current access.",
        }
      : { ok: true, storeIds: ids ?? permittedStoreIds };
  },
});

class RepositoryError extends Error {
  constructor(
    readonly code: "bad_request" | "not_found" | "conflict" | "name_conflict",
    message: string,
  ) {
    super(message);
  }
}
const group = {
  id: 5,
  name: "Shared bakery",
  version: 2,
  items: [
    { itemId: "xf:2778", itemName: "Croissant", buttonNames: ["Croissant"] },
  ],
  defaultStoreIds: [109, 120],
};
const record =
  (name: string, result: unknown) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    if (name === "export" && exportTimesOut)
      throw new AthenaQueryTimeoutError("query-test", 210_000);
    if (name === "catalog" && catalogUnavailable)
      throw new ItemCatalogUnavailableError();
    return result;
  };
stub("../repositories/dunnItemSales.repo", {
  DunnItemSalesRepositoryError: RepositoryError,
  listDunnItemSalesGroups: record("list", [group]),
  getDunnItemSalesGroup: record("get", group),
  listDunnItemSalesStores: record("stores", [{ id: 109, name: "Test store" }]),
  createDunnItemSalesGroup: record("create", group),
  updateDunnItemSalesGroup: async (...args: unknown[]) => {
    calls.push({ name: "update", args });
    if (nameConflict)
      throw new RepositoryError(
        "name_conflict",
        "A shared group already uses that name.",
      );
    if (updateConflict)
      throw new RepositoryError("conflict", "Reload the group before saving.");
    return group;
  },
  archiveDunnItemSalesGroup: record("archive", group),
  listDunnItemSalesAudit: record("audit", { entries: [], nextCursor: null }),
  normalizeDunnItemSelections: (items: unknown) => {
    if (!Array.isArray(items))
      throw new RepositoryError("bad_request", "Invalid items.");
    return items;
  },
});

class InputError extends Error {
  readonly status = 400;
}
stub("../services/dunn/itemSales/itemSales.service", {
  ItemSalesInputError: InputError,
  getDunnItemSalesAvailability: record("availability", {
    availableThrough: "2026-10-28",
  }),
  searchDunnItemSalesCatalog: record("catalog", {
    items: [],
    availableThrough: "2026-10-28",
    truncated: false,
  }),
  buildDunnItemSalesCsv: record("export", {
    csv: "business_date,store_number\r\n2026-10-01,109\r\n",
    rowCount: 1,
    filename: "Dunn_Items.csv",
    availableThrough: "2026-10-28",
    generatedAt: "2026-10-30T00:00:00Z",
    warnings: ["Missing data — check the selected dates."],
  }),
});

stub("../services/dunn/itemSales/xformityCatalog", {
  searchXformityCatalog: record("xformity", {
    items: [],
    availableThrough: null,
    truncated: false,
  }),
});

stub("../services/dunn/itemSales/biItemSales", {
  getBiItemSalesAvailability: record("biAvailability", {
    availableThrough: "2026-12-08",
    updatedAt: "2026-12-08T19:00:00Z",
  }),
  searchBiItemSalesCatalog: record("biCatalog", {
    items: [],
    truncated: false,
  }),
  validateBiItems: (items: unknown) => items,
  buildBiItemSalesCsv: record("biExport", {
    csv: "native BI CSV",
    rowCount: 1,
    filename: "Dunn_BI.csv",
    warnings: [],
    generatedAt: "2026-12-09T01:00:00Z",
  }),
});

const controller = testRequire(
  "./dunnItemSales.controller",
) as typeof import("./dunnItemSales.controller");
function responseRecorder() {
  let code = 200;
  let body: unknown;
  const headers: Record<string, unknown> = {};
  const response = Object.assign(new EventEmitter(), {
    status(value: number) {
      code = value;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
    send(value: unknown) {
      body = value;
      return this;
    },
    setHeader(name: string, value: unknown) {
      headers[name] = value;
      return this;
    },
  }) as Response;
  return { response, status: () => code, body: () => body, headers };
}
const selection = [
  { itemId: "123", itemName: "Muffin", buttonNames: ["Muffin"] },
];
const request = (
  body: unknown = {},
  params: unknown = {},
  query: unknown = {},
) => ({ body, params, query, headers: {} }) as Request;

test.beforeEach(() => {
  mode = "allowed";
  permittedStoreIds = [109];
  catalogUnavailable = false;
  exportTimesOut = false;
  calls = [];
  updateConflict = false;
  nameConflict = false;
});

test("all read and write endpoints require standard Dunn analytics access", async () => {
  const handlers = [
    controller.getDunnItemSalesBootstrap,
    controller.getDunnItemSalesGroups,
    controller.postDunnItemSalesGroup,
    controller.putDunnItemSalesGroup,
    controller.deleteDunnItemSalesGroup,
    controller.getDunnItemSalesGroupAudit,
    controller.postDunnItemSalesCatalog,
    controller.postDunnItemSalesExport,
  ];
  for (const blocked of [
    "unauthenticated",
    "wrong_brand",
    "no_capability",
    "dbac",
  ] as const) {
    mode = blocked;
    for (const handler of handlers) {
      const res = responseRecorder();
      await handler(request(), res.response);
      assert.equal(
        res.status(),
        blocked === "unauthenticated" ? 401 : 403,
        `${blocked}: ${handler.name}`,
      );
    }
  }
  assert.equal(calls.length, 0);
});

test("bootstrap restricts availability and stores to the current user's store numbers", async () => {
  const res = responseRecorder();
  await controller.getDunnItemSalesBootstrap(request(), res.response);
  assert.equal(res.status(), 200);
  assert.deepEqual(calls.find((call) => call.name === "stores")?.args, [[109]]);
  assert.deepEqual(calls.find((call) => call.name === "availability")?.args, [
    [109],
  ]);
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("the code picker bootstraps without fetching stored group lists", async () => {
  const res = responseRecorder();
  await controller.getDunnItemSalesBootstrap(
    request({}, {}, { includeGroups: "false" }),
    res.response,
  );
  assert.deepEqual((res.body() as { groups: unknown[] }).groups, []);
  assert.equal(
    (res.body() as { canSearchCatalog: boolean }).canSearchCatalog,
    true,
  );
  assert.equal(
    calls.some((call) => call.name === "list"),
    false,
  );
});

test("xFormity group requests scope both saved lists and their history", async () => {
  const req = request({}, {}, { groupCodeSystem: "xformity" });
  const bootstrap = responseRecorder();
  await controller.getDunnItemSalesBootstrap(req, bootstrap.response);
  assert.deepEqual(calls.find((call) => call.name === "list")?.args, [true]);
  const history = responseRecorder();
  await controller.getDunnItemSalesGroupAudit(req, history.response);
  assert.equal(
    (
      calls.find((call) => call.name === "audit")?.args[1] as {
        xformityOnly?: boolean;
      }
    ).xformityOnly,
    true,
  );
  const rawSave = responseRecorder();
  await controller.postDunnItemSalesGroup(
    request(
      { name: "Old", items: selection, defaultStoreIds: [] },
      {},
      req.query,
    ),
    rawSave.response,
  );
  assert.equal(rawSave.status(), 400);
  assert.ok(!calls.some((call) => call.name === "create"));
});

test("an xFormity saved export resolves its current version and rejects substitutions", async () => {
  const query = { groupCodeSystem: "xformity" };
  const body = {
    startDate: "2026-10-01",
    endDate: "2026-10-01",
    storeIds: [109],
    groupId: 5,
    groupVersion: 2,
  };
  const exported = responseRecorder();
  await controller.postDunnItemSalesExport(
    request(body, {}, query),
    exported.response,
  );
  assert.equal(exported.status(), 200);
  assert.deepEqual(
    (
      calls.find((call) => call.name === "export")?.args[0] as {
        items: unknown[];
      }
    ).items,
    group.items,
  );
  const stale = responseRecorder();
  await controller.postDunnItemSalesExport(
    request({ ...body, groupVersion: 1 }, {}, query),
    stale.response,
  );
  assert.equal(stale.status(), 409);
  const substituted = responseRecorder();
  await controller.postDunnItemSalesExport(
    request({ ...body, items: selection }, {}, query),
    substituted.response,
  );
  assert.equal(substituted.status(), 400);
});

test("ordinary Dunn viewers can edit shared groups; actor identity comes from auth, not the body", async () => {
  const res = responseRecorder();
  await controller.putDunnItemSalesGroup(
    request(
      {
        version: 1,
        name: "Changed",
        items: selection,
        defaultStoreIds: [109],
        actor: { id: 999, email: "spoof@example.test" },
      },
      { id: "5" },
    ),
    res.response,
  );
  assert.equal(res.status(), 200);
  assert.deepEqual(calls.find((call) => call.name === "update")?.args[3], {
    id: 7,
    email: "actual-editor@example.test",
  });
  assert.deepEqual(res.body(), { group });
});

test("create and archive use the authenticated actor and archive requires the observed version", async () => {
  const created = responseRecorder();
  await controller.postDunnItemSalesGroup(
    request({ name: "Bakery", items: selection, defaultStoreIds: [] }),
    created.response,
  );
  assert.equal(created.status(), 201);
  assert.deepEqual(calls[0].args[1], {
    id: 7,
    email: "actual-editor@example.test",
  });
  const invalid = responseRecorder();
  await controller.deleteDunnItemSalesGroup(
    request({}, { id: "5" }),
    invalid.response,
  );
  assert.equal(invalid.status(), 400);
  assert.equal(calls.filter((call) => call.name === "archive").length, 0);
  const archived = responseRecorder();
  await controller.deleteDunnItemSalesGroup(
    request({ version: 2 }, { id: "5" }),
    archived.response,
  );
  assert.equal(archived.status(), 200);
  assert.deepEqual(calls.at(-1)?.args, [
    5,
    2,
    { id: 7, email: "actual-editor@example.test" },
  ]);
});

test("stale saves return 409 with a useful reload message", async () => {
  updateConflict = true;
  const res = responseRecorder();
  await controller.putDunnItemSalesGroup(
    request({ version: 1, defaultStoreIds: [] }, { id: "5" }),
    res.response,
  );
  assert.equal(res.status(), 409);
  assert.match((res.body() as { detail: string }).detail, /Reload/);
});

test("shared defaults outside editor access are preserved, but new unauthorized defaults are rejected", async () => {
  const allowed = responseRecorder();
  await controller.putDunnItemSalesGroup(
    request(
      {
        version: 2,
        name: "Changed",
        items: selection,
        defaultStoreIds: [109, 120],
      },
      { id: "5" },
    ),
    allowed.response,
  );
  assert.equal(allowed.status(), 200);
  assert.equal(calls.filter((call) => call.name === "update").length, 1);
  calls = [];
  const denied = responseRecorder();
  await controller.putDunnItemSalesGroup(
    request(
      {
        version: 2,
        name: "Changed",
        items: selection,
        defaultStoreIds: [109, 120, 999],
      },
      { id: "5" },
    ),
    denied.response,
  );
  assert.equal(denied.status(), 403);
  assert.equal(calls.filter((call) => call.name === "update").length, 0);
  const createDenied = responseRecorder();
  await controller.postDunnItemSalesGroup(
    request({ name: "New", items: selection, defaultStoreIds: [120] }),
    createDenied.response,
  );
  assert.equal(createDenied.status(), 403);
  assert.equal(calls.filter((call) => call.name === "create").length, 0);
});

test("catalog and CSV reject unauthorized stores before reading any sales", async () => {
  for (const handler of [
    controller.postDunnItemSalesCatalog,
    controller.postDunnItemSalesExport,
  ]) {
    const res = responseRecorder();
    await handler(
      request({
        storeIds: [109, 999],
        items: selection,
        startDate: "2026-10-01",
        endDate: "2026-10-28",
      }),
      res.response,
    );
    assert.equal(res.status(), 403);
  }
  assert.equal(calls.length, 0);
});

test("CSV requires an explicit nonempty store and item selection", async () => {
  for (const body of [
    { items: selection },
    { storeIds: [], items: selection },
    { storeIds: [109], items: [] },
  ]) {
    const res = responseRecorder();
    await controller.postDunnItemSalesExport(request(body), res.response);
    assert.equal(res.status(), 400);
  }
  assert.equal(calls.length, 0);
});

test("CSV passes only authorized stores and provides safely encoded warning metadata", async () => {
  const res = responseRecorder();
  await controller.postDunnItemSalesExport(
    request({
      storeIds: [109],
      items: selection,
      startDate: "2026-10-01",
      endDate: "2026-10-28",
    }),
    res.response,
  );
  assert.equal(res.status(), 200);
  assert.deepEqual(calls.find((call) => call.name === "export")?.args[0], {
    storeIds: [109],
    items: selection,
    startDate: "2026-10-01",
    endDate: "2026-10-28",
    storeNames: { 109: "Test store" },
  });
  assert.equal(
    res.headers["Content-Disposition"],
    'attachment; filename="Dunn_Items.csv"',
  );
  assert.deepEqual(
    JSON.parse(decodeURIComponent(String(res.headers["X-Export-Warnings"]))),
    ["Missing data — check the selected dates."],
  );
});

test("history can include archived groups and uses a bounded cursor", async () => {
  const res = responseRecorder();
  await controller.getDunnItemSalesGroupAudit(
    request({}, {}, { beforeId: "30", limit: "25" }),
    res.response,
  );
  assert.deepEqual(calls[0].args, [null, { beforeId: 30, limit: 25 }]);
  const filtered = responseRecorder();
  await controller.getDunnItemSalesGroupAudit(
    request({}, { id: "5" }, {}),
    filtered.response,
  );
  assert.equal(calls.at(-1)?.args[0], 5);
  const invalid = responseRecorder();
  await controller.getDunnItemSalesGroupAudit(
    request({}, {}, { limit: "1000" }),
    invalid.response,
  );
  assert.equal(invalid.status(), 400);
});

test("duplicate names have a separate 409 code from stale edits", async () => {
  nameConflict = true;
  const res = responseRecorder();
  await controller.putDunnItemSalesGroup(
    request(
      { version: 2, name: "Already used", defaultStoreIds: [] },
      { id: "5" },
    ),
    res.response,
  );
  assert.equal(res.status(), 409);
  assert.equal((res.body() as { error: string }).error, "name_conflict");
});

test("explicit xFormity lookup respects store scope and the original catalog stays available", async () => {
  for (const [codeSystem, expected] of [
    ["xformity", "xformity"],
    ["plum", "catalog"],
  ] as const) {
    const res = responseRecorder();
    await controller.postDunnItemSalesCatalog(
      request({ storeIds: [109], codeSystem, ids: ["2778"] }),
      res.response,
    );
    assert.equal(res.status(), 200);
    assert.deepEqual(calls.at(-1), {
      name: expected,
      args: [{ storeIds: [109], ids: ["2778"], search: undefined }],
    });
  }
  const invalid = responseRecorder();
  await controller.postDunnItemSalesCatalog(
    request({ storeIds: [109], codeSystem: "other" }),
    invalid.response,
  );
  assert.equal(invalid.status(), 400);
});

test("unseeded catalog returns an explicit 503 instead of an empty search", async () => {
  catalogUnavailable = true;
  const res = responseRecorder();
  await controller.postDunnItemSalesCatalog(
    request({ storeIds: [109] }),
    res.response,
  );
  assert.equal(res.status(), 503);
  assert.equal((res.body() as { error: string }).error, "catalog_unavailable");
});

test("bootstrap availability uses only stores left in the active DSR selector", async () => {
  permittedStoreIds = [109, 110, 111];
  const res = responseRecorder();
  await controller.getDunnItemSalesBootstrap(request(), res.response);
  assert.equal(res.status(), 200);
  assert.deepEqual(calls.find((call) => call.name === "stores")?.args, [
    [109, 110, 111],
  ]);
  assert.deepEqual(calls.find((call) => call.name === "availability")?.args, [
    [109],
  ]);
});

test("an Athena export timeout returns actionable JSON with the proxy request ID", async () => {
  exportTimesOut = true;
  const res = responseRecorder();
  const req = request({
    startDate: "2026-10-01",
    endDate: "2026-10-28",
    storeIds: [109],
    items: selection,
  });
  const requestId = "4c88631b-1167-4964-8884-e21f01e6a9a3";
  req.headers["x-request-id"] = requestId;
  await controller.postDunnItemSalesExport(req, res.response);
  assert.equal(res.status(), 504);
  const body = res.body() as { error: string; detail: string };
  assert.equal(body.error, "export_query_timeout");
  assert.match(body.detail, /210 seconds/);
  assert.equal(res.headers["X-Request-Id"], requestId);
  assert.equal(
    (calls.find((c) => c.name === "export")?.args[1] as { requestId: string })
      .requestId,
    requestId,
  );
});

test("BI uses the authorized store list and same saved group for native reports", async () => {
  const bootstrap = responseRecorder();
  await controller.getDunnItemSalesBootstrap(
    request({}, {}, { source: "xformity" }),
    bootstrap.response,
  );
  assert.deepEqual(calls.find((c) => c.name === "biAvailability")?.args, [
    [109],
  ]);
  assert.equal(
    (bootstrap.body() as { updatedAt: string }).updatedAt,
    "2026-12-08T19:00:00Z",
  );
  const catalog = responseRecorder();
  await controller.postDunnItemSalesCatalog(
    request({ source: "xformity", storeIds: [109], search: "7001" }),
    catalog.response,
  );
  assert.deepEqual(calls.find((c) => c.name === "biCatalog")?.args, [
    { storeIds: [109], search: "7001", ids: undefined },
  ]);
  const exportResponse = responseRecorder();
  await controller.postDunnItemSalesExport(
    request(
      {
        source: "xformity",
        groupId: 5,
        groupVersion: 2,
        storeIds: [109],
        startDate: "2026-12-08",
        endDate: "2026-12-08",
      },
      {},
      { groupCodeSystem: "xformity" },
    ),
    exportResponse.response,
  );
  assert.equal(exportResponse.body(), "native BI CSV");
  assert.deepEqual(
    (calls.find((c) => c.name === "biExport")?.args[0] as { items: unknown })
      .items,
    group.items,
  );
  assert.equal(
    calls.some((c) => c.name === "export"),
    false,
  );
});

test("unsupported sales source and out-of-scope BI store are rejected", async () => {
  const invalid = responseRecorder();
  await controller.postDunnItemSalesCatalog(
    request({ source: "typo", storeIds: [109] }),
    invalid.response,
  );
  assert.equal(invalid.status(), 400);
  const denied = responseRecorder();
  await controller.postDunnItemSalesExport(
    request({ source: "xformity", storeIds: [999] }),
    denied.response,
  );
  assert.equal(denied.status(), 403);
  assert.equal(calls.length, 0);
});
