import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";

import { pool } from "../config/db";
import { buildV2RequestAuthContext } from "../services/accessV2/http";
import { adapterExecution } from "../services/accessV2/adapterTestSupport";
import {
  getPlumIngestionSettings,
  runPlumManualIngestion,
  reviewDunnItemMapping,
  getDunnItemMappingReview,
} from "./rusty.controller";

function request(brand: string, capability: string): Request {
  return {
    auth: { userId: 1 },
    authz: {
      user: { id: 1 },
      hasBrandAccess: (key: string) => key === brand,
      hasCapability: (key: string) => key === capability,
      accessibleStoreIdNumsByBrand: { [brand]: [356] },
    },
    query: {},
    body: {},
  } as unknown as Request;
}

function response() {
  let statusCode = 0;
  let payload: unknown;
  const res = {
    status(value: number) {
      statusCode = value;
      return this;
    },
    json(value: unknown) {
      payload = value;
      return this;
    },
  } as Response;
  return { res, status: () => statusCode, data: () => payload };
}

test("MOOYAH-only operator can read MOOYAH settings on the shared route", async (t) => {
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  const req = request("mooyah", "mooyah.plum.admin");
  req.query.brandKey = "mooyah";
  const out = response();
  await getPlumIngestionSettings(req, out.res);
  assert.equal(out.status(), 200);
  assert.equal((out.data() as { brandKey: string }).brandKey, "mooyah");
});

test("assigned platform admin can read MOOYAH ingestion settings without access to its stores", async (t) => {
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  const req = request("dunn_brothers", "mooyah.plum.admin");
  req.query.brandKey = "mooyah";
  const out = response();
  await getPlumIngestionSettings(req, out.res);
  assert.equal(out.status(), 200);
  assert.equal((out.data() as { brandKey: string }).brandKey, "mooyah");
});

test("MOOYAH settings accept a real V2 platform scope with no restaurant records", async (t) => {
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  const loaded = adapterExecution().loaded;
  loaded.snapshot = {
    ...loaded.snapshot,
    platformAdmin: { isActive: true, revision: 1 },
  };
  const authz = buildV2RequestAuthContext(loaded, {
    method: "GET",
    baseUrl: "/api",
    path: "/rusty/plum/ingestion-settings",
    query: { brandKey: "mooyah" },
    headers: {},
  });
  const req = Object.assign(request("mooyah", ""), { authz });
  req.query.brandKey = "mooyah";
  const out = response();
  await getPlumIngestionSettings(req, out.res);
  assert.equal(out.status(), 200);
  assert.equal((out.data() as { brandKey: string }).brandKey, "mooyah");
});

test("manual runs check the requested brand and its capability before creating a run", async (t) => {
  const db = t.mock.method(pool, "query", () => {
    throw new Error("unexpected write");
  });
  for (const [brand, capability, target] of [
    ["rusty_taco", "rusty.plum.admin", "mooyah"],
    ["mooyah", "rusty.plum.admin", "mooyah"],
    ["mooyah", "mooyah.plum.admin", "rusty_taco"],
  ]) {
    const req = request(brand, capability);
    req.body = { brandKey: target, targetDate: "2026-03-06" };
    const out = response();
    await runPlumManualIngestion(req, out.res);
    assert.equal(out.status(), 403);
  }
  assert.equal(db.mock.callCount(), 0);
});

test("only a Dunn ingestion admin may review a mapping, and a choice is required", async (t) => {
  const db = t.mock.method(pool, "query", () => {
    throw new Error("unexpected mapping write");
  });
  for (const [brand, capability, expected] of [
    ["rusty_taco", "rusty.plum.admin", 403],
    ["dunn_brothers", "rusty.plum.admin", 403],
    ["dunn_brothers", "dunn.plum.admin", 400],
  ] as const) {
    const req = request(brand, capability);
    req.params = { id: "23" };
    const out = response();
    await reviewDunnItemMapping(req, out.res);
    assert.equal(out.status(), expected);
    await getDunnItemMappingReview(req, out.res);
    assert.equal(out.status(), expected);
  }
  assert.equal(db.mock.callCount(), 0);
});
