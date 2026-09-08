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

type AuthMode =
  | "allowed"
  | "missing_capability"
  | "wrong_brand"
  | "no_franchisee"
  | "inaccessible_store";

let authMode: AuthMode = "allowed";
let savedTags: string[] = [];
let tagUpsertInput: unknown = null;
let tagUpsertError: Error | null = null;
let fullProfileUpsertCalls = 0;
let rateUpsertCalls = 0;

const targetStore = {
  id: 11,
  store_key: "001",
  brand_key: "dunn_brothers",
  display_name: "Test Dunn Store",
  owner_franchisee_id: 7,
  is_active: true,
  comp: false,
  tags: [],
};

function profile(tags: string[]) {
  return {
    ...targetStore,
    address: "123 Existing Ave",
    area_sqft: 1800,
    real_estate_type: "End Cap",
    service_bar_model: "Counter Service",
    has_drive_through: true,
    parking_spots_count: 20,
    parking_spots_raw: "20",
    has_patio: true,
    seats_interior: 30,
    seats_patio: 12,
    notes: "Existing profile data",
    tags,
    profile_updated_at: "2026-09-04T12:00:00.000Z",
    royalty_rate: 0.05,
    ad_fund_rate: 0.02,
  };
}

installModuleStub("../config/db", {
  pool: {
    connect: async () => {
      throw new Error("the tags-only endpoint must not open a transaction");
    },
  },
});

installModuleStub("../services/auth/authorization.service", {
  requireRequestAuthContext: async () => ({
    user: {
      id: 42,
      franchisee_id: authMode === "no_franchisee" ? null : 7,
    },
    hasCapability: (capability: string) =>
      capability === "store_profiles.tags.edit" &&
      authMode !== "missing_capability",
  }),
  requireCapability: (_authz: unknown, capability: string) => {
    if (capability === "store_profiles.edit") {
      return {
        ok: false,
        status: 403,
        error: "forbidden",
        detail: "missing capability: store_profiles.edit",
      };
    }
    assert.equal(capability, "store_profiles.tags.edit");
    return authMode === "missing_capability"
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: "missing capability: store_profiles.tags.edit",
        }
      : { ok: true };
  },
  resolveScopedStoreIdNums: (_authz: unknown, brandKey: string) =>
    authMode === "wrong_brand" || brandKey !== "dunn_brothers"
      ? {
          ok: false,
          status: 403,
          error: "forbidden",
          detail: `no access to brand: ${brandKey}`,
        }
      : { ok: true, storeIds: [1] },
});

installModuleStub("../repositories/stores.repo", {
  getUserAccessibleStores: async () =>
    authMode === "inaccessible_store" ? [] : [targetStore],
  getUserAccessibleStoresWithSiteProfile: async () => [profile(savedTags)],
  getCurrentAndFutureStoreRatePeriods: async () => [],
  upsertStoreSiteProfileTags: async (input: {
    storeId: number;
    updatedByUserId: number;
    tags: string[];
  }) => {
    tagUpsertInput = input;
    if (tagUpsertError) throw tagUpsertError;
    savedTags = input.tags;
    return {
      store_id: input.storeId,
      address: "123 Existing Ave",
      area_sqft: 1800,
      real_estate_type: "End Cap",
      service_bar_model: "Counter Service",
      has_drive_through: true,
      parking_spots_count: 20,
      parking_spots_raw: "20",
      has_patio: true,
      seats_interior: 30,
      seats_patio: 12,
      notes: "Existing profile data",
      tags: input.tags,
      updated_at: "2026-09-04T12:00:00.000Z",
    };
  },
  upsertStoreSiteProfile: async () => {
    fullProfileUpsertCalls += 1;
    throw new Error("unexpected full-profile write");
  },
  upsertStoreRateWithEffectiveDate: async () => {
    rateUpsertCalls += 1;
    throw new Error("unexpected rate write");
  },
});

const controller = testRequire(
  "./storeSiteProfiles.controller",
) as typeof import("./storeSiteProfiles.controller");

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

function tagRequest(tags: unknown, body: Record<string, unknown> = {}) {
  return {
    params: { storeId: "11" },
    body: { brandKey: "dunn_brothers", tags, ...body },
  } as unknown as Request;
}

test.beforeEach(() => {
  authMode = "allowed";
  savedTags = [];
  tagUpsertInput = null;
  tagUpsertError = null;
  fullProfileUpsertCalls = 0;
  rateUpsertCalls = 0;
});

test("GET exposes tag editing separately from full-profile editing", async () => {
  const recorded = responseRecorder();
  await controller.getStoreSiteProfiles(
    { query: { brand: "dunn_brothers" } } as unknown as Request,
    recorded.response,
  );

  assert.equal(recorded.status(), 200);
  const body = recorded.body() as { canEdit: boolean; canEditTags: boolean };
  assert.equal(body.canEdit, false);
  assert.equal(body.canEditTags, true);
});

test("viewer tag writes are normalized and cannot mutate other profile fields or rates", async () => {
  const recorded = responseRecorder();
  await controller.putStoreSiteProfileTags(
    tagRequest([" Corporate ", "corporate", "Drive Thru"], {
      address: "Attempted replacement",
      royaltyRate: 0.5,
      adFundRate: 0.5,
    }),
    recorded.response,
  );

  assert.equal(recorded.status(), 200);
  assert.deepEqual(tagUpsertInput, {
    storeId: 11,
    updatedByUserId: 42,
    tags: ["Corporate", "Drive Thru"],
  });
  assert.equal(fullProfileUpsertCalls, 0);
  assert.equal(rateUpsertCalls, 0);

  const body = recorded.body() as {
    ok: boolean;
    brand: string;
    profile: Record<string, unknown>;
  };
  assert.equal(body.ok, true);
  assert.equal(body.brand, "dunn_brothers");
  assert.equal(body.profile.storeId, 11);
  assert.equal(body.profile.address, "123 Existing Ave");
  assert.equal(body.profile.hasDriveThrough, true);
  assert.equal(body.profile.royaltyRate, 0.05);
  assert.equal(body.profile.adFundRate, 0.02);
  assert.deepEqual(body.profile.tags, ["Corporate", "Drive Thru"]);
});

test("viewer tag access does not grant the full profile update", async () => {
  const recorded = responseRecorder();
  await controller.putStoreSiteProfile(
    tagRequest(["Corporate"], {
      address: "Attempted replacement",
      royaltyRate: 0.5,
    }),
    recorded.response,
  );

  assert.equal(recorded.status(), 403);
  assert.deepEqual(recorded.body(), {
    error: "forbidden",
    detail: "missing capability: store_profiles.edit",
  });
  assert.equal(tagUpsertInput, null);
  assert.equal(fullProfileUpsertCalls, 0);
  assert.equal(rateUpsertCalls, 0);
});

test("tag writes require the dedicated capability and an accessible brand/store", async () => {
  for (const mode of [
    "missing_capability",
    "wrong_brand",
    "no_franchisee",
    "inaccessible_store",
  ] as const) {
    authMode = mode;
    const recorded = responseRecorder();
    await controller.putStoreSiteProfileTags(
      tagRequest(["Corporate"]),
      recorded.response,
    );
    assert.equal(recorded.status(), 403, mode);
  }
  assert.equal(tagUpsertInput, null);
});

test("tag writes strictly validate bounded string arrays", async () => {
  const invalidInputs: unknown[] = [
    undefined,
    "Corporate",
    [""],
    [123],
    ["x".repeat(51)],
    Array.from({ length: 26 }, (_, index) => `tag-${index}`),
  ];

  for (const tags of invalidInputs) {
    const recorded = responseRecorder();
    await controller.putStoreSiteProfileTags(
      tagRequest(tags),
      recorded.response,
    );
    assert.equal(recorded.status(), 400, JSON.stringify(tags));
    assert.equal((recorded.body() as { error: string }).error, "bad_request");
  }
  assert.equal(tagUpsertInput, null);
});

test("tag persistence errors return a safe generic response", async (t: TestContext) => {
  tagUpsertError = new Error("relation public.store_site_profile missing");
  t.mock.method(console, "error", () => undefined);
  const recorded = responseRecorder();
  await controller.putStoreSiteProfileTags(
    tagRequest(["Corporate"]),
    recorded.response,
  );

  assert.equal(recorded.status(), 500);
  assert.deepEqual(recorded.body(), {
    error: "internal_error",
    detail: "Unable to update store tags.",
  });
  assert.doesNotMatch(JSON.stringify(recorded.body()), /relation/i);
});
