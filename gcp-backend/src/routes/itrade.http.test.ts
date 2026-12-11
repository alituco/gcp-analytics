import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { createRequire, Module } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import test from "node:test";
import jwt from "jsonwebtoken";
import { pool } from "../config/db";
import { env } from "../config/env";
import type { DbUser } from "../repositories/users.repo";
import {
  AccessRepository,
  type AccountAuthorization,
} from "../services/accessV2/repository";
import type { ingestPurchaseUpload } from "../services/recipeCatalog/imports/ingestPurchaseUpload";

test("only an active platform administrator can view iTrade coverage, preview and import a file", async (t) => {
  const user: DbUser = {
    id: 72,
    email: "reviewer@example.test",
    role: "viewer",
    franchisee_id: null,
    password_hash: "unused",
    is_active: true,
    access_profile: "standard",
    authorization_version: 2,
  };
  let admin = false;
  const origin = "https://dashboard.example.test";
  const originalOrigin = process.env.AUTH_PUBLIC_ORIGIN;
  process.env.AUTH_PUBLIC_ORIGIN = origin;
  t.after(() => {
    if (originalOrigin === undefined) delete process.env.AUTH_PUBLIC_ORIGIN;
    else process.env.AUTH_PUBLIC_ORIGIN = originalOrigin;
  });
  t.mock.method(
    AccessRepository.prototype,
    "loadForAuthorization",
    async (userId: number): Promise<AccountAuthorization> => {
      assert.equal(userId, user.id);
      return {
        user,
        access: {
          user,
          stores: [],
          organizationNames: {},
          snapshot: {
            account: {
              userId: user.id,
              isActive: user.is_active,
              authorizationVersion: 2,
              rolloutState: "v2_enforced",
              revision: 1,
            },
            platformAdmin:
              admin && user.access_profile === "standard"
                ? { isActive: true, revision: 1 }
                : null,
            staffProfiles: [],
            memberships: [],
            organizations: [],
            dbacGrant: "read",
            dbacRevision: 1,
            brandModulesRevision: 1,
            brandModuleApprovals: [],
          },
        },
      };
    },
  );
  const purchaseWeek = {
    weekStart: "2026-11-30",
    weekEnd: "2026-12-06",
    rowCount: 4,
    dayCount: 2,
  };
  t.mock.method(pool, "query", async (query: unknown, values?: unknown[]) => {
    const sql = String(query);
    if (
      sql.includes("source_sha256 AS sha") &&
      sql.includes("FROM recipe_catalog.purchase_imports")
    ) {
      assert.ok(admin);
      return { rows: [] };
    }
    if (sql.includes("FROM recipe_catalog.purchase_observations")) {
      assert.ok(admin);
      return { rows: [{ ...purchaseWeek, asOf: "2026-12-04" }] };
    }
    if (/FROM public\.platform_admin_assignments/i.test(sql)) {
      assert.deepEqual(values, [user.id]);
      return { rows: admin ? [{}] : [] };
    }
    if (
      /FROM (public\.dbac_access_grants|recipe_catalog\.access_grants)/i.test(
        sql,
      )
    )
      return { rows: [] };
    if (/FROM\s+users\b/i.test(sql)) return { rows: [user] };
    throw new Error("Unexpected SQL in route test");
  });
  const require = createRequire(__filename);
  const moduleId =
    require.resolve("../services/recipeCatalog/imports/ingestPurchaseUpload");
  const previouslyLoaded = require.cache[moduleId];
  const calls: Parameters<typeof ingestPurchaseUpload>[1][] = [];
  const body = "Date,SKU,Price\n2026-12-01,123,45.00\n";
  let ingestError: Error | undefined;
  require.cache[moduleId] = Object.assign(new Module(moduleId), {
    loaded: true,
    exports: {
      ingestPurchaseUpload: async (
        _: unknown,
        options: Parameters<typeof ingestPurchaseUpload>[1],
      ) => {
        assert.equal(await readFile(options.filePath, "utf8"), body);
        assert.equal((await stat(options.filePath)).mode & 0o777, 0o600);
        calls.push(options);
        if (ingestError) throw ingestError;
        return { status: options.apply ? "imported" : "preview" };
      },
    },
  });
  t.after(() => {
    if (previouslyLoaded) require.cache[moduleId] = previouslyLoaded;
    else delete require.cache[moduleId];
  });
  const { createApp } = require("../app") as typeof import("../app");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const base =
    "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api";
  const cookie =
    env.COOKIE_NAME +
    "=" +
    jwt.sign({ sub: user.id, role: "admin" }, env.JWT_SECRET);
  const upload = (
    path: string,
    bytes = body,
    contentType = "application/octet-stream",
  ) =>
    fetch(base + "/admin/itrade/" + path, {
      method: "POST",
      headers: { cookie, origin, "content-type": contentType },
      body: bytes,
    });
  const assertPilotAccess = async (expected: boolean) => {
    const response = await fetch(base + "/auth/me", { headers: { cookie } });
    assert.equal(response.status, 200);
    const { user: effective } = await response.json();
    assert.equal(effective.capabilities.includes("itrade.import"), expected);
    assert.equal(
      effective.capabilities.includes("mooyah.recipes.manage"),
      expected,
    );
    assert.equal(effective.recipeCatalogBrands.includes("mooyah"), expected);
  };
  const preview = "preview?filename=Product%20Analysis.csv";
  const sha = "0".repeat(64);
  const apply = "import?filename=Product%20Analysis.csv&sha256=" + sha;
  const reviewUrl = base + "/admin/itrade/reviews";
  const postReview = (path = "") =>
    fetch(reviewUrl + path, {
      method: "POST",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
      },
      body: "{}",
    });
  assert.equal((await postReview()).status, 403);
  assert.equal((await postReview("/visibility")).status, 403);
  assert.equal((await fetch(reviewUrl)).status, 401);
  assert.equal((await fetch(reviewUrl, { headers: { cookie } })).status, 403);
  const coverageUrl = base + "/admin/itrade/coverage";
  assert.equal((await fetch(coverageUrl)).status, 401);
  assert.equal((await fetch(coverageUrl, { headers: { cookie } })).status, 403);
  assert.equal((await fetch(base + "/admin/itrade/access")).status, 401);
  await assertPilotAccess(false);
  assert.equal((await upload(preview)).status, 403);
  assert.equal((await upload(apply)).status, 403);
  assert.equal(calls.length, 0);
  admin = true;
  const emptyReviews = await fetch(reviewUrl, { headers: { cookie } });
  assert.equal(emptyReviews.status, 200);
  assert.deepEqual(await emptyReviews.json(), {
    invoices: [],
    invoice: null,
    items: [],
    ignored: [],
  });
  assert.equal(
    (await fetch(reviewUrl + "?invoice=bad", { headers: { cookie } })).status,
    400,
  );
  assert.equal((await postReview()).status, 400);
  assert.equal((await postReview("/visibility")).status, 400);
  const coverage = await fetch(coverageUrl, { headers: { cookie } });
  assert.equal(coverage.status, 200);
  assert.equal(coverage.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await coverage.json(), {
    asOf: "2026-12-04",
    weeks: [purchaseWeek],
  });
  await assertPilotAccess(true);
  assert.equal((await upload("preview?filename=..%2Ffake.csv")).status, 400);
  assert.equal((await upload("import?filename=a.csv")).status, 400);
  assert.equal((await upload(preview, body, "text/plain")).status, 415);
  assert.equal((await upload(preview, "")).status, 400);

  assert.deepEqual(await (await upload(preview)).json(), { status: "preview" });
  assert.deepEqual(await (await upload(apply)).json(), { status: "imported" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.fileName, "Product Analysis.csv");
  assert.equal(calls[0]!.actorId, String(user.id));
  assert.equal(calls[0]!.expectedSha256, undefined);
  assert.equal(calls[1]!.expectedSha256, sha);

  ingestError = Object.assign(new Error("Files differ"), { statusCode: 409 });
  assert.equal((await upload(apply)).status, 409);
  ingestError = new Error("private database message");
  const failure = await upload(preview);
  assert.equal(failure.status, 500);
  assert.deepEqual(await failure.json(), {
    error: "The import could not be completed.",
  });
  // Success is sent before asynchronous cleanup has finished.
  for (const { filePath } of calls) {
    await assert.rejects(stat(dirname(filePath)), { code: "ENOENT" });
  }

  user.is_active = false;
  assert.equal((await upload(apply)).status, 403);
  user.is_active = true;
  user.access_profile = "dbac_reporting";
  assert.equal((await upload(apply)).status, 403);
  await assertPilotAccess(false);
});
