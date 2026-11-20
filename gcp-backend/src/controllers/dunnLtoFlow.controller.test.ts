import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";

import type { Request, Response } from "express";

import type {
  DunnLtoCampaignDetail,
  DunnLtoCampaignItemInput,
  DunnLtoCampaignSummary,
  DunnLtoExportRun,
  RecordDunnLtoExportRunInput,
} from "../repositories/dunnLtoCampaign.repo";
import type { DunnLtoDailyFrequencyInput } from "../services/dunn/dunnLtoExport.service";

type CreateDraftInput = Parameters<
  typeof import("../repositories/dunnLtoCampaign.repo").createDunnLtoCampaignDraft
>[0];
type SaveDraftInput = Parameters<
  typeof import("../repositories/dunnLtoCampaign.repo").saveDunnLtoCampaignDraft
>[0];
type DiscoveryInput = Parameters<
  typeof import("../services/dunn/dunnLtoCampaign.service").discoverDunnLtoMatches
>[0];
type PreflightInput = Parameters<
  typeof import("../services/dunn/dunnLtoCampaign.service").preflightDunnLtoConfiguration
>[0];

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

class StubRepositoryError extends Error {
  constructor(
    readonly code: "conflict" | "invalid_state" | "not_found" | "validation",
    message: string,
  ) {
    super(message);
    this.name = "DunnLtoCampaignRepositoryError";
  }
}

class StubValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunnLtoCampaignValidationError";
  }
}

type AuthMode =
  | "allowed"
  | "unauthenticated"
  | "forbidden"
  | "wrong_brand"
  | "legacy_viewer"
  | "corporate";

let authMode: AuthMode = "allowed";
let publishedCampaign: DunnLtoCampaignDetail | null;
let publishedSummaries: DunnLtoCampaignSummary[];
let adminSummaries: DunnLtoCampaignSummary[];
let campaignDetail: DunnLtoCampaignDetail | null;
let readinessDate: string | null;
let exportResult: { csv: string; rowCount: number };
let exportError: Error | null;
let auditStartError: Error | null;
let auditFinishError: Error | null;
let publishedLookups: Array<{ brandKey: string; campaignKey: string }>;
let exportInputs: DunnLtoDailyFrequencyInput[];
let auditInputs: RecordDunnLtoExportRunInput[];
let createDraftInputs: CreateDraftInput[];
let saveDraftInputs: SaveDraftInput[];
let discoveryInputs: DiscoveryInput[];
let preflightInputs: PreflightInput[];

const authContext = {
  hasCapability: (capability: string) =>
    capability === "dunn.lto.manage" && authMode === "allowed",
  user: {
    id: 42,
    email: "dunn.admin@example.com",
    get authorization_version() {
      return authMode === "corporate" ? 2 : 1;
    },
  },
  hasBrandAccess: (brandKey: string) =>
    authMode !== "wrong_brand" && brandKey === "dunn_brothers",
};

function exportRun(
  status: DunnLtoExportRun["status"] = "running",
): DunnLtoExportRun {
  return {
    id: 9001,
    campaignId: 70,
    revisionId: 314,
    revisionContentHash: "abc123",
    requestedByUserId: 42,
    requestedByEmail: "dunn.admin@example.com",
    startDate: "2026-08-01",
    endDate: "2026-08-02",
    status,
    rowCount: null,
    errorText: null,
    metadata: {},
    createdAt: "2026-08-03T00:00:00.000Z",
    startedAt: "2026-08-03T00:00:00.000Z",
    finishedAt: status === "running" ? null : "2026-08-03T00:01:00.000Z",
  };
}

function publishedFixture(): DunnLtoCampaignDetail {
  return {
    campaignId: 70,
    brandKey: "dunn_brothers",
    campaignKey: "fall_2026",
    campaignRowVersion: 2,
    archivedAt: null,
    archivedByUserId: null,
    revisionId: 314,
    revisionNo: 3,
    revisionStatus: "published",
    revisionRowVersion: 8,
    label: "Fall 2026",
    description: "Published Fall pair configuration",
    minDate: "2026-08-01",
    effectiveEndDate: "2026-10-31",
    filenamePrefix: "Dunn_Brothers_fall_2026_LTO_Daily_Frequency",
    contentHash: "abc123",
    createdByUserId: 41,
    updatedByUserId: 42,
    publishedByUserId: 42,
    expectedItemCount: 1,
    includedItemCount: 1,
    pendingItemCount: 0,
    approvedAliasCount: 1,
    pendingAliasCount: 0,
    rejectedAliasCount: 0,
    draftRevisionId: null,
    draftRevisionNo: null,
    publishedRevisionId: 314,
    publishedRevisionNo: 3,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-02T00:00:00.000Z",
    publishedAt: "2026-07-02T00:00:00.000Z",
    items: [
      {
        itemId: "1001",
        externalId: "WORKBOOK-1001",
        workbookItemName: "Workbook drink",
        variation: "M",
        outputItemName: "M Fall Drink",
        inclusionStatus: "included",
        displayOrder: 1,
        createdAt: "2026-07-01T00:00:00.000Z",
        aliases: [
          {
            id: 501,
            targetItemId: "1001",
            sourceItemId: "9009",
            buttonName: " Exact POS Button ",
            status: "approved",
            reviewNote: null,
            reviewedByUserId: 42,
            reviewedAt: "2026-07-02T00:00:00.000Z",
            createdAt: "2026-07-01T00:00:00.000Z",
          },
        ],
      },
    ],
    approvedMappings: [
      {
        itemId: "1001",
        sourceItemId: "9009",
        buttonName: " Exact POS Button ",
        outputItemName: "M Fall Drink",
      },
    ],
  };
}

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async (
    _req: Request,
    res: Response,
  ): Promise<typeof authContext | null> => {
    if (authMode === "unauthenticated") {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
    return authContext;
  },
  resolveScopedStoreIdNums: () => ({ ok: true, storeIds: [31] }),
  requireCapability: () =>
    authMode === "forbidden"
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: "missing capability",
        }
      : { ok: true },
});

installModuleStub("../repositories/dunnLtoCampaign.repo", {
  DunnLtoCampaignRepositoryError: StubRepositoryError,
  getPublishedDunnLtoCampaign: async (
    brandKey: string,
    campaignKey: string,
  ) => {
    publishedLookups.push({ brandKey, campaignKey });
    return publishedCampaign;
  },
  listPublishedDunnLtoCampaigns: async () => publishedSummaries,
  listDunnLtoCampaignAdminSummaries: async () => adminSummaries,
  getDunnLtoCampaignDetail: async () => campaignDetail,
  createDunnLtoCampaignDraft: async (input: CreateDraftInput) => {
    createDraftInputs.push(input);
    return campaignDetail;
  },
  saveDunnLtoCampaignDraft: async (input: SaveDraftInput) => {
    saveDraftInputs.push(input);
    return campaignDetail;
  },
  publishDunnLtoCampaignRevision: async () => campaignDetail,
  archiveDunnLtoCampaign: async () => undefined,
  recordDunnLtoExportRun: async (input: RecordDunnLtoExportRunInput) => {
    auditInputs.push(input);
    if (input.runId === undefined) {
      if (auditStartError) throw auditStartError;
      return exportRun("running");
    }
    if (auditFinishError) throw auditFinishError;
    return exportRun(input.status);
  },
});

installModuleStub("../services/dunn/dunnLtoReadiness.service", {
  getDunnLtoReadiness: async () => ({ latestCompleteDate: readinessDate }),
});

installModuleStub("../services/dunn/dunnLtoExport.service", {
  buildDunnLtoDailyFrequencyCsv: async (input: DunnLtoDailyFrequencyInput) => {
    exportInputs.push(input);
    if (exportError) throw exportError;
    return exportResult;
  },
});

installModuleStub("../services/dunn/dunnLtoCampaign.service", {
  DunnLtoCampaignValidationError: StubValidationError,
  isValidYmd: (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  },
  discoverDunnLtoMatches: async (input: DiscoveryInput) => {
    discoveryInputs.push(input);
    return [];
  },
  preflightDunnLtoConfiguration: (input: PreflightInput) => {
    preflightInputs.push(input);
    return {
      configHash: "preflight-hash",
      status: "passed",
      workbookItemCount: input.items.length,
      approvedItemCount: input.items.filter(
        (item) => item.inclusionStatus === "included",
      ).length,
      approvedPairCount: input.items
        .flatMap((item) => item.aliases)
        .filter((alias) => alias.status === "approved").length,
      pendingItemCount: input.items.filter(
        (item) => item.inclusionStatus === "pending",
      ).length,
      issues: [],
      pairs: [],
    };
  },
});

const dunnController = testRequire(
  "./dunn.controller",
) as typeof import("./dunn.controller");
const campaignController = testRequire(
  "./dunnLtoCampaign.controller",
) as typeof import("./dunnLtoCampaign.controller");
const { dunnRoutes } = testRequire(
  "../routes/dunn.routes",
) as typeof import("../routes/dunn.routes");

type RecordedResponse = {
  response: Response;
  statusCode: () => number | null;
  jsonBody: () => unknown;
  sentBody: () => unknown;
  header: (name: string) => string | undefined;
};

function recordedResponse(): RecordedResponse {
  let code: number | null = null;
  let json: unknown;
  let sent: unknown;
  const headers = new Map<string, string>();
  const response = {
    status(nextCode: number) {
      code = nextCode;
      return this;
    },
    json(value: unknown) {
      json = value;
      return this;
    },
    send(value: unknown) {
      sent = value;
      return this;
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), String(value));
      return this;
    },
  } as unknown as Response;
  return {
    response,
    statusCode: () => code,
    jsonBody: () => json,
    sentBody: () => sent,
    header: (name) => headers.get(name.toLowerCase()),
  };
}

function request(value: Partial<Request>): Request {
  return value as Request;
}

test.beforeEach(() => {
  authMode = "allowed";
  publishedCampaign = publishedFixture();
  publishedSummaries = [];
  adminSummaries = [];
  campaignDetail = publishedFixture();
  readinessDate = "2026-08-22";
  exportResult = {
    csv: "business_date,store_id,item_id,item_name,quantity,net_sales\n",
    rowCount: 2,
  };
  exportError = null;
  auditStartError = null;
  auditFinishError = null;
  publishedLookups = [];
  exportInputs = [];
  auditInputs = [];
  createDraftInputs = [];
  saveDraftInputs = [];
  discoveryInputs = [];
  preflightInputs = [];
});

test("every Dunn export route installs requireAuth before its controller", () => {
  type RouteLayer = {
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: { name?: string } }>;
    };
  };
  const layers = (dunnRoutes as unknown as { stack: RouteLayer[] }).stack;
  const expectedRoutes: Array<[method: string, path: string]> = [
    ["get", "/dunn/export/daily-sales-traffic/stores"],
    ["post", "/dunn/export/daily-sales-traffic"],
    ["get", "/dunn/export/lto-daily-frequency/readiness"],
    ["get", "/dunn/export/lto-campaigns"],
    ["post", "/dunn/export/lto-daily-frequency"],
    ["get", "/dunn/admin/lto-campaigns"],
    ["post", "/dunn/admin/lto-campaigns"],
    ["get", "/dunn/admin/lto-campaigns/:campaignKey"],
    ["put", "/dunn/admin/lto-campaigns/:campaignKey/draft"],
    ["post", "/dunn/admin/lto-campaigns/:campaignKey/discover"],
    ["post", "/dunn/admin/lto-campaigns/:campaignKey/preflight"],
    ["post", "/dunn/admin/lto-campaigns/:campaignKey/publish"],
    ["post", "/dunn/admin/lto-campaigns/:campaignKey/archive"],
  ];

  for (const [method, path] of expectedRoutes) {
    const layer = layers.find(
      (candidate) =>
        candidate.route?.path === path && candidate.route.methods[method],
    )?.route;
    assert.ok(layer, `missing ${method.toUpperCase()} ${path}`);
    assert.equal(layer.methods[method], true);
    assert.equal(
      layer.stack[0]?.handle.name,
      "requireAuth",
      `${method.toUpperCase()} ${path} must authenticate first`,
    );
  }
});

test("unauthenticated LTO handlers do not read body, params, or query", async () => {
  authMode = "unauthenticated";
  const handlers = [
    dunnController.exportDunnLtoDailyFrequencyCsv,
    campaignController.listDunnLtoExportCampaigns,
    campaignController.listDunnLtoCampaigns,
    campaignController.getDunnLtoCampaign,
    campaignController.createDunnLtoCampaign,
    campaignController.saveDunnLtoCampaign,
    campaignController.discoverDunnLtoCampaignMatches,
    campaignController.preflightDunnLtoCampaign,
    campaignController.publishDunnLtoCampaign,
    campaignController.archiveDunnLtoCampaignController,
  ];

  for (const handler of handlers) {
    const poisonedRequest = {} as Request;
    for (const key of ["body", "params", "query"] as const) {
      Object.defineProperty(poisonedRequest, key, {
        get() {
          throw new Error(`${key} was read before authentication`);
        },
      });
    }
    const result = recordedResponse();
    await assert.doesNotReject(handler(poisonedRequest, result.response));
    assert.equal(result.statusCode(), 401, handler.name);
  }
});

test("forbidden export requests are rejected before the request body is read", async () => {
  authMode = "forbidden";
  const poisonedRequest = {} as Request;
  Object.defineProperty(poisonedRequest, "body", {
    get() {
      throw new Error("body was read before capability authorization");
    },
  });
  const result = recordedResponse();

  await assert.doesNotReject(
    dunnController.exportDunnLtoDailyFrequencyCsv(
      poisonedRequest,
      result.response,
    ),
  );

  assert.equal(result.statusCode(), 403);
  assert.deepEqual(result.jsonBody(), {
    error: "forbidden",
    detail: "missing capability",
  });
});

test("Dunn brand access is required before the export request body is read", async () => {
  authMode = "wrong_brand";
  const poisonedRequest = {} as Request;
  Object.defineProperty(poisonedRequest, "body", {
    get() {
      throw new Error("body was read before brand authorization");
    },
  });
  const result = recordedResponse();

  await assert.doesNotReject(
    dunnController.exportDunnLtoDailyFrequencyCsv(
      poisonedRequest,
      result.response,
    ),
  );

  assert.equal(result.statusCode(), 403);
  assert.deepEqual(result.jsonBody(), {
    error: "forbidden",
    detail: "Dunn Brothers brand access is required",
  });
});

test("Dunn brand access is required to list public export campaigns", async () => {
  authMode = "wrong_brand";
  const result = recordedResponse();

  await campaignController.listDunnLtoExportCampaigns(
    request({}),
    result.response,
  );

  assert.equal(result.statusCode(), 403);
  assert.deepEqual(result.jsonBody(), {
    error: "forbidden",
    detail: "Dunn Brothers brand access is required",
  });
});

test("export uses the published DB revision and preserves the exact source pair", async () => {
  const result = recordedResponse();
  await dunnController.exportDunnLtoDailyFrequencyCsv(
    request({
      body: {
        campaign: "fall_2026",
        startDate: "2026-08-01",
        endDate: "2026-08-02",
        filenamePrefix: "Caller_Controlled",
        mappings: [
          {
            itemId: "attacker",
            buttonName: "attacker",
            itemName: "attacker",
          },
        ],
      },
    }),
    result.response,
  );

  assert.equal(result.statusCode(), 200);
  assert.equal(result.sentBody(), exportResult.csv);
  assert.deepEqual(publishedLookups, [
    { brandKey: "dunn_brothers", campaignKey: "fall_2026" },
  ]);
  assert.deepEqual(exportInputs, [
    {
      storeScope: "all",
      definition: {
        campaignKey: "fall_2026",
        revisionId: 314,
        filenamePrefix: "Dunn_Brothers_fall_2026_LTO_Daily_Frequency",
        effectiveStartDate: "2026-08-01",
        effectiveEndDate: "2026-10-31",
        mappings: [
          {
            itemId: "9009",
            buttonName: " Exact POS Button ",
            itemName: "M Fall Drink",
          },
        ],
      },
      startDate: "2026-08-01",
      endDate: "2026-08-02",
    },
  ]);
  assert.deepEqual(auditInputs, [
    {
      revisionId: 314,
      requestedByUserId: 42,
      requestedByEmail: "dunn.admin@example.com",
      startDate: "2026-08-01",
      endDate: "2026-08-02",
      metadata: { campaignKey: "fall_2026" },
    },
    { runId: 9001, status: "succeeded", rowCount: 2 },
  ]);
  assert.equal(
    result.header("content-disposition"),
    'attachment; filename="Dunn_Brothers_fall_2026_LTO_Daily_Frequency_2026-08-01_to_2026-08-02.csv"',
  );
  assert.equal(result.header("x-export-row-count"), "2");
  assert.equal(result.header("x-dunn-lto-revision"), "3");
});

test("viewer exports use the server-selected store scope", async () => {
  for (const [mode, expectedScope] of [
    ["legacy_viewer", [31]],
    ["corporate", "v2"],
  ] as const) {
    authMode = mode;
    const result = recordedResponse();
    await dunnController.exportDunnLtoDailyFrequencyCsv(
      request({
        body: {
          campaign: "fall_2026",
          startDate: "2026-08-01",
          endDate: "2026-08-02",
          storeScope: "all",
        },
      }),
      result.response,
    );
    assert.equal(result.statusCode(), 200);
    assert.deepEqual(exportInputs.at(-1)?.storeScope, expectedScope);
  }
});

test("export query failure completes the audit run as failed", async (t: TestContext) => {
  t.mock.method(console, "error", () => undefined);
  exportError = new Error("Athena failed");
  const result = recordedResponse();

  await dunnController.exportDunnLtoDailyFrequencyCsv(
    request({
      body: {
        campaign: "fall_2026",
        startDate: "2026-08-01",
        endDate: "2026-08-02",
      },
    }),
    result.response,
  );

  assert.equal(result.statusCode(), 500);
  assert.deepEqual(auditInputs, [
    {
      revisionId: 314,
      requestedByUserId: 42,
      requestedByEmail: "dunn.admin@example.com",
      startDate: "2026-08-01",
      endDate: "2026-08-02",
      metadata: { campaignKey: "fall_2026" },
    },
    {
      runId: 9001,
      status: "failed",
      errorText: "Dunn LTO export query or final audit failed",
    },
  ]);
  assert.deepEqual(result.jsonBody(), {
    error: "export_failed",
    detail: "Unable to build the Dunn LTO export.",
  });
});

test("an audit-start failure prevents the unaudited export query", async (t: TestContext) => {
  t.mock.method(console, "error", () => undefined);
  auditStartError = new Error("audit database unavailable");
  const result = recordedResponse();

  await dunnController.exportDunnLtoDailyFrequencyCsv(
    request({
      body: {
        campaign: "fall_2026",
        startDate: "2026-08-01",
        endDate: "2026-08-02",
      },
    }),
    result.response,
  );

  assert.equal(result.statusCode(), 503);
  assert.equal(exportInputs.length, 0);
  assert.equal(auditInputs.length, 1);
  assert.deepEqual(result.jsonBody(), {
    error: "export_audit_unavailable",
    detail: "Unable to start an audited Dunn LTO export.",
  });
});

test("published campaign listing returns the documented public envelope", async () => {
  publishedSummaries = [publishedFixture()];
  const result = recordedResponse();

  await campaignController.listDunnLtoExportCampaigns(
    request({}),
    result.response,
  );

  assert.equal(result.statusCode(), 200);
  assert.deepEqual(result.jsonBody(), {
    campaigns: [
      {
        key: "fall_2026",
        label: "Fall 2026",
        description: "Published Fall pair configuration",
        effectiveStartDate: "2026-08-01",
        effectiveEndDate: "2026-10-31",
        workbookItemCount: 1,
        approvedItemCount: 1,
        approvedPairCount: 1,
        pendingItemCount: 0,
      },
    ],
  });
});

test("admin detail and save preserve distinct workbook-target and POS-source IDs", async () => {
  campaignDetail = {
    ...publishedFixture(),
    revisionStatus: "draft",
    publishedAt: null,
  };
  const detailResponse = recordedResponse();
  await campaignController.getDunnLtoCampaign(
    request({ params: { campaignKey: "fall_2026" } }),
    detailResponse.response,
  );

  assert.equal(detailResponse.statusCode(), 200);
  const detailPayload = detailResponse.jsonBody() as {
    campaign: { matches: Array<Record<string, unknown>> };
  };
  assert.deepEqual(detailPayload.campaign.matches, [
    {
      itemId: "1001",
      sourceItemId: "9009",
      buttonName: " Exact POS Button ",
      decision: "approved",
      notes: null,
      evidence: null,
    },
  ]);

  const saveResponse = recordedResponse();
  await campaignController.saveDunnLtoCampaign(
    request({
      params: { campaignKey: "fall_2026" },
      body: {
        expectedVersion: 8,
        metadata: {
          key: "fall_2026",
          label: "Fall 2026",
          description: "Published Fall pair configuration",
          effectiveStartDate: "2026-08-01",
          effectiveEndDate: "2026-10-31",
        },
        items: [
          {
            itemId: "1001",
            externalId: "WORKBOOK-1001",
            itemName: "Workbook drink",
            variation: "M",
            exportItemName: "M Fall Drink",
          },
        ],
        matches: [
          {
            itemId: "1001",
            sourceItemId: "9009",
            buttonName: " Exact POS Button ",
            decision: "approved",
            notes: null,
          },
          {
            itemId: "1001",
            buttonName: "Legacy same-ID alias",
            decision: "pending",
            notes: null,
          },
        ],
      },
    }),
    saveResponse.response,
  );

  assert.equal(saveResponse.statusCode(), 200);
  assert.equal(saveDraftInputs.length, 1);
  assert.deepEqual(saveDraftInputs[0].items[0].aliases, [
    {
      sourceItemId: "9009",
      buttonName: " Exact POS Button ",
      status: "approved",
      reviewNote: null,
    },
    {
      sourceItemId: "1001",
      buttonName: "Legacy same-ID alias",
      status: "pending",
      reviewNote: null,
    },
  ]);
});

test("save rejects alias matches whose workbook target is absent", async () => {
  campaignDetail = {
    ...publishedFixture(),
    revisionStatus: "draft",
    publishedAt: null,
  };
  const result = recordedResponse();

  await campaignController.saveDunnLtoCampaign(
    request({
      params: { campaignKey: "fall_2026" },
      body: {
        expectedVersion: 8,
        metadata: {
          key: "fall_2026",
          label: "Fall 2026",
          description: "Draft",
          effectiveStartDate: "2026-08-01",
          effectiveEndDate: "2026-10-31",
        },
        items: [
          {
            itemId: "1001",
            itemName: "Workbook drink",
            exportItemName: "M Fall Drink",
          },
        ],
        matches: [
          {
            itemId: "9999",
            sourceItemId: "9009",
            buttonName: "Exact button",
            decision: "approved",
          },
        ],
      },
    }),
    result.response,
  );

  assert.equal(result.statusCode(), 400);
  assert.deepEqual(result.jsonBody(), {
    error: "bad_request",
    detail: "matches[0].itemId must reference an item in the draft",
  });
  assert.equal(saveDraftInputs.length, 0);
});

test("preflight discovers target and alias source IDs in bounded batches", async () => {
  const base = publishedFixture();
  const pendingItems = Array.from({ length: 249 }, (_, index) => ({
    itemId: String(2000 + index),
    externalId: null,
    workbookItemName: `Pending ${index}`,
    variation: null,
    outputItemName: `Pending ${index}`,
    inclusionStatus: "pending" as const,
    displayOrder: index + 2,
    createdAt: "2026-07-01T00:00:00.000Z",
    aliases: [],
  }));
  campaignDetail = {
    ...base,
    revisionStatus: "draft",
    publishedAt: null,
    items: [...base.items, ...pendingItems],
  };
  const result = recordedResponse();

  await campaignController.preflightDunnLtoCampaign(
    request({
      params: { campaignKey: "fall_2026" },
      body: { expectedVersion: 8 },
    }),
    result.response,
  );

  assert.equal(result.statusCode(), 200);
  assert.deepEqual(
    discoveryInputs.map((input) => input.itemIds.length),
    [250, 1],
  );
  assert.deepEqual(
    new Set(discoveryInputs.flatMap((input) => input.itemIds)),
    new Set(["1001", "9009", ...pendingItems.map((item) => item.itemId)]),
  );
  assert.ok(
    discoveryInputs.every(
      (input) =>
        input.startDate === "2026-08-01" &&
        input.endDate === "2026-08-22" &&
        input.refresh === true,
    ),
  );
  assert.equal(preflightInputs.length, 1);
  assert.equal(preflightInputs[0].items[0].aliases[0].sourceItemId, "9009");
});

test("clone creation sends initial mappings in the single create transaction", async () => {
  const result = recordedResponse();

  await campaignController.createDunnLtoCampaign(
    request({
      body: {
        key: "winter_2026",
        label: "Winter 2026",
        description: "Clone Fall",
        effectiveStartDate: "2026-11-01",
        effectiveEndDate: "2027-01-31",
        cloneFromKey: "fall_2026",
      },
    }),
    result.response,
  );

  assert.equal(result.statusCode(), 201);
  assert.equal(createDraftInputs.length, 1);
  assert.equal(saveDraftInputs.length, 0);
  assert.deepEqual(createDraftInputs[0].items, [
    {
      itemId: "1001",
      externalId: "WORKBOOK-1001",
      workbookItemName: "Workbook drink",
      variation: "M",
      outputItemName: "M Fall Drink",
      inclusionStatus: "included",
      displayOrder: 1,
      aliases: [
        {
          sourceItemId: "9009",
          buttonName: " Exact POS Button ",
          status: "approved",
          reviewNote: null,
        },
      ],
    },
  ] satisfies DunnLtoCampaignItemInput[]);
});
