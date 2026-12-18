import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import test from "node:test";
import express from "express";
import { requireDailyReportAdmin } from "../../middleware/requireDailyReportAdmin";
import ts from "typescript";
import {
  classifyAccessOperation,
  normalizeAccessOperationPath,
} from "./operations";

const classify = (method: string, path: string) =>
  classifyAccessOperation({ method, path });

// Review any new recipe routes separately before opening them to staff.
const recipeOperations = new Set([
  "GET flags",
  "GET pricing-revision",
  "GET editor/options",
  "GET recipes/:recipeId/editor",
  "GET recipes/:recipeId/workbook",
  "GET recipes/:recipeId/cost-history",
  "GET recipes",
  "GET recipes/:recipeId",
  "GET ingredients/:ingredientId",
  "GET products/:productId",
  "POST editor/flag-cost-preview",
  "POST editor/preview",
  "POST editor/portion-groups",
  "POST editor/serving-groups",
  "POST editor/measurements",
  "POST recipes",
  "POST recipes/:recipeId/versions",
]);

test("recipe grants do not include product matching, recipe sales, or imports", () => {
  for (const [method, path] of [
    ["GET", "/recipe-catalog/mooyah/recipes/123/sales"],
    ["GET", "/recipe-catalog/mooyah/product-matches"],
    ["PUT", "/recipe-catalog/mooyah/product-matches/123/456"],
    ["POST", "/admin/itrade/import"],
  ] as const)
    assert.equal(classify(method, path)?.kind, "platform-admin");
});

test("MOOYAH DSR comp settings require platform administration", () => {
  const path = "/mooyah/plum/store-comp";
  assert.equal(classify("GET", path)?.kind, "platform-admin");
  assert.equal(classify("PUT", path)?.kind, "platform-admin");
  assert.equal(classify("POST", path), null);
});

test("MOOYAH sales routes require their matching MOOYAH report operation", () => {
  for (const view of ["daily", "weekly", "hourly"]) {
    const path = `/mooyah/sales/${view}`;
    const operation = classify("GET", path);
    assert.equal(operation?.kind, "module");
    if (operation?.kind === "module") {
      assert.equal(operation.moduleId, `${view}-sales`);
      assert.equal(operation.brandKey, "mooyah");
      assert.equal(operation.action, "read");
      assert.equal(operation.scopeAdapter, `${view}-sales`);
    }
    assert.equal(classify("POST", path), null);
  }
});

test("direct membership assignment requires platform while team editing and invitations retain delegation", () => {
  const org = "/access/organizations/approved-business";
  assert.equal(classify("POST", `${org}/members`)?.kind, "platform-admin");
  for (const [method, path] of [
    ["PUT", `${org}/members/existing-member`],
    ["DELETE", `${org}/members/existing-member`],
    ["POST", `${org}/invitations`],
  ])
    assert.equal(classify(method, path)?.kind, "access-management");
  assert.equal(classify("GET", "/access/contexts"), null);
  assert.equal(classify("GET", "/auth/me")?.kind, "identity");
});

test("approved corporate modules have explicit read/export operations and adapters", () => {
  const cases = [
    ["GET", "/rusty/kpis", "daily-sales", "read", "rusty_taco", "daily-sales"],
    [
      "GET",
      "/dunn/weekly-summary",
      "weekly-sales",
      "read",
      "dunn_brothers",
      "weekly-sales",
    ],
    [
      "GET",
      "/rusty/hourly-sales",
      "hourly-sales",
      "read",
      "rusty_taco",
      "hourly-sales",
    ],
    [
      "GET",
      "/dunn/hot-cold-analysis",
      "dunn-hot-cold-analysis",
      "read",
      "dunn_brothers",
      "dunn-hot-cold",
    ],
    [
      "GET",
      "/store-site-profiles",
      "store-profiles",
      "read",
      undefined,
      "store-profiles",
    ],
    [
      "GET",
      "/rusty/franchisee-scorecard",
      "franchisee-score-card",
      "read",
      "rusty_taco",
      "franchisee-scorecard",
    ],
    [
      "POST",
      "/rusty/plum/labor-trends",
      "rusty-plum-labor-report",
      "read",
      "rusty_taco",
      "labor",
    ],
    ["GET", "/rusty/royalty", "royalty", "read", "rusty_taco", "royalty"],
    [
      "GET",
      "/catering/dunn_brothers/overview",
      "ezcater-overview",
      "read",
      "dunn_brothers",
      "ezcater-overview",
    ],
    [
      "GET",
      "/dunn/reciprofity/recipes/17",
      "reciprofity-recipes",
      "read",
      "dunn_brothers",
      "recipe-catalog",
    ],
    [
      "GET",
      "/dunn/historical-checks/987",
      "dunn-historical-checks",
      "read",
      "dunn_brothers",
      "historical-checks",
    ],
    [
      "POST",
      "/dunn/item-sales/catalog",
      "item-sales",
      "catalog.search",
      "dunn_brothers",
      "item-sales-groups",
    ],
    [
      "POST",
      "/dunn/item-sales/groups",
      "item-sales",
      "groups.create",
      "dunn_brothers",
      "item-sales-groups",
    ],
    [
      "PUT",
      "/dunn/item-sales/groups/12",
      "item-sales",
      "groups.update",
      "dunn_brothers",
      "item-sales-groups",
    ],
    [
      "POST",
      "/dunn/item-sales/export",
      "item-sales",
      "export",
      "dunn_brothers",
      "item-sales-export",
    ],
    [
      "GET",
      "/rusty_taco/cogs/store-items",
      "cogs-items",
      "read",
      "rusty_taco",
      "cogs-item-pricing",
    ],
    [
      "POST",
      "/dunn/plum/daily-sales-pdf",
      "daily-reports",
      "export",
      "dunn_brothers",
      "daily-reports",
    ],
    ["GET", "/rusty/site-zeus", "site-zeus", "read", "rusty_taco", "site-zeus"],
  ] as const;
  for (const [method, path, moduleId, action, brandKey, adapter] of cases) {
    const result = classify(method, path);
    assert.equal(result?.kind, "module", path);
    if (result?.kind !== "module") throw new Error(path);
    assert.deepEqual(
      [result.moduleId, result.action, result.brandKey, result.scopeAdapter],
      [moduleId, action, brandKey, adapter],
      path,
    );
  }
});

test("store options require a ready granted store module, not catalog or DBAC alone", () => {
  for (const path of ["/stores", "/rusty/stores", "/dunn/stores"]) {
    const result = classify("GET", path);
    assert.equal(result?.kind, "store-options");
    if (result?.kind !== "store-options") throw new Error(path);
    assert(result.eligibleModuleIds.includes("daily-sales"));
    assert(result.eligibleModuleIds.includes("cogs-items"));
    assert(!result.eligibleModuleIds.includes("reciprofity-recipes"));
    assert(!result.eligibleModuleIds.includes("dbac-sales"));
    assert.equal(result.scopeAdapter, "stores");
    assert.equal(result.brandQuery, path === "/stores" ? "brand" : undefined);
  }
  const profiles = classify("GET", "/store-site-profiles");
  assert(profiles?.kind === "module");
  assert.equal(profiles.brandQuery, "brand");
});

test("legacy report requests without a platform context fail closed", async () => {
  const app = express();
  app.get("/reports/daily-flash", requireDailyReportAdmin, (_req, res) =>
    res.sendStatus(200),
  );
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/reports/daily-flash`,
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  } finally {
    server.close();
  }
});

test("CSV, receipt, PDF aliases and read-like POSTs retain their exact module/action", () => {
  assert.equal(
    classify("POST", "/rusty/export/daily-sales-traffic")?.kind,
    "module",
  );
  const csv = classify("POST", "/rusty/export/daily-sales-traffic");
  assert(csv?.kind === "module");
  assert.equal(csv.moduleId, "daily-sales");
  assert.equal(csv.action, "export");
  const pdf = classify("GET", "/reports/daily-flash");
  assert(pdf?.kind === "module");
  assert.equal(pdf.moduleId, "daily-reports");
  assert.equal(pdf.brandKey, "rusty_taco");
  assert.equal(pdf.action, "export");
  for (const brand of ["rusty", "rusty_taco", "dunn", "dunn_brothers"]) {
    const receipt = classify("GET", `/${brand}/cogs/receipt-details`);
    assert(receipt?.kind === "module");
    assert.equal(
      receipt.brandKey,
      brand.startsWith("dunn") ? "dunn_brothers" : "rusty_taco",
    );
  }
  for (const path of [
    "/dunn/plum/daily-labor-report",
    "/dunn/plum/labor-trends",
  ]) {
    const result = classify("POST", path);
    assert(result?.kind === "module");
    assert.equal(result.action, "read");
    // The manifest separately denies this currently unpublished brand/module.
    assert.equal(result.brandKey, "dunn_brothers");
  }
});

test("mutations, unpublished dashboards, debug reads and administrative side routes require platform context", () => {
  for (const [method, path] of [
    ["PUT", "/store-site-profiles/10/tags"],
    ["PUT", "/dunn/reciprofity/recipes/12/tags"],
    ["DELETE", "/dunn/item-sales/groups/12"],
    ["GET", "/dunn/item-sales/groups/12/audit"],
    ["GET", "/rusty_taco/cogs/sync-admin"],
    ["GET", "/rusty_taco/cogs/mapping-notes"],
    ["POST", "/rusty_taco/cogs/sync-admin/runs"],
    ["GET", "/rusty/plum/settings"],
    ["GET", "/dunn/plum/report-settings"],
    ["GET", "/dunn/plum/report-runs"],
    ["GET", "/reports/daily-flash/data"],
    ["POST", "/rusty/plum/daily-sales-report"],
    ["POST", "/rusty/plum/manual-send"],
    ["POST", "/dunn/hot-cold-analysis/refresh"],
    ["GET", "/dunn/admin/lto-campaigns"],
    ["POST", "/dunn/admin/lto-campaigns/fall_2026/discover"],
    ["PUT", "/dunn/admin/lto-campaigns/fall_2026/draft"],
    ["POST", "/dunn/admin/lto-campaigns/fall_2026/publish"],
    ["GET", "/rusty/franchisee-dashboard"],
    ["GET", "/rusty/copilot/sessions/12"],
    ["POST", "/rusty/copilot/query"],
    ["GET", "/admin/data-validation/rusty"],
    ["GET", "/rusty/franchisee-invoices/admin/invoices/12"],
    ["POST", "/rusty/franchisee-invoices/admin/stores/12/invoices/send"],
  ])
    assert.equal(
      classify(method, path)?.kind,
      "platform-admin",
      `${method} ${path}`,
    );
});

test("DBAC authority is independent; only enumerated writes receive manage classification", () => {
  for (const path of [
    "/dbac/sales",
    "/dbac/channels/customer-order-review",
    "/dbac/channels/order-shipping",
  ]) {
    assert.deepEqual(classify("GET", path), {
      kind: "dbac",
      action: "read",
      scopeAdapter: "product",
      operationId: `GET ${path}`,
    });
  }
  for (const path of [
    "/dbac/channels/assignments",
    "/dbac/channels/order-shipping/preview",
    "/dbac/channels/missing-prices",
  ]) {
    assert.deepEqual(classify("POST", path), {
      kind: "dbac",
      action: "manage",
      scopeAdapter: "product",
      operationId: `POST ${path}`,
    });
  }
  assert.equal(classify("GET", "/dbac/channels/unknown"), null);
  assert.equal(classify("POST", "/dbac/sales"), null);
  assert.equal(classify("PUT", "/dbac/channels/order-shipping"), null);
});

test("own-account bootstrap/lifecycle is exact and cannot authorize a user-management route", () => {
  for (const [method, path] of [
    ["GET", "/auth/me"],
    ["GET", "/auth/brands"],
    ["POST", "/auth/google/link"],
    ["POST", "/auth/logout"],
  ])
    assert.equal(classify(method, path)?.kind, "identity");
  for (const [method, path] of [
    ["GET", "/auth/users"],
    ["POST", "/auth/me"],
    ["DELETE", "/auth/me"],
    ["GET", "/auth/google/link"],
    ["GET", "/auth/me/permissions"],
  ])
    assert.equal(classify(method, path), null);
});

test("portal Router.all grants only known action/method pairs, including its Rusty alias", () => {
  for (const path of [
    "/admin/ezcater-portal/status",
    "/admin/ezcater-portal/dunn_brothers/status",
    "/admin/ezcater-portal/accounts",
  ])
    assert.equal(classify("GET", path)?.kind, "platform-admin");
  assert.equal(
    classify("POST", "/admin/ezcater-portal/rusty_taco/verify")?.kind,
    "platform-admin",
  );
  for (const [method, path] of [
    ["GET", "/admin/ezcater-portal/rusty_taco/verify"],
    ["POST", "/admin/ezcater-portal/accounts"],
    ["GET", "/admin/ezcater-portal/dunn_brothers/accounts"],
    ["DELETE", "/admin/ezcater-portal/disconnect"],
    ["POST", "/admin/ezcater-portal/new-action"],
  ])
    assert.equal(classify(method, path), null);
});

test("unknown paths/methods and ambiguous encodings fail closed; Express aliases remain exact", () => {
  const expected = classify("GET", "/rusty/kpis");
  assert.deepEqual(classify("GET", "/API/RUSTY/KPIS/"), expected);
  assert.deepEqual(classify("HEAD", "/rusty/kpis"), expected);
  for (const method of [
    "POST",
    "PUT",
    "DELETE",
    "OPTIONS",
    "TRACE",
    "get",
    " GET",
  ])
    assert.equal(classify(method, "/rusty/kpis"), null);
  for (const path of [
    "/api/api/rusty/kpis",
    "//rusty/kpis",
    "/rusty//kpis",
    "/rusty/kpis//",
    "/rusty/kpis/new",
    "/rusty/new-report",
    "/rusty/kpis?admin=true",
    "/rusty/kpis#anything",
    "/rusty%2fkpis",
    "/%72usty/kpis",
    "/rusty/../dunn/kpis",
    "/rusty/./kpis",
    "/rusty\\kpis",
    "/rusty/kpis\n",
    "https://example.test/rusty/kpis",
    "/rusty/kpis%00",
    "/rusty/kpis.json",
  ])
    assert.equal(classify("GET", path), null, path);
  assert.equal(
    normalizeAccessOperationPath({
      method: "GET",
      baseUrl: "api",
      path: "/rusty/kpis",
    }),
    null,
  );
});

test("real Express middleware mount reconstruction preserves DBAC operation identity", async (t) => {
  const app = express();
  const router = express.Router();
  router.use("/dbac/channels", (req, res) => {
    res.json(classifyAccessOperation(req));
  });
  app.use("/api", router);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address() as AddressInfo;
  const result = await fetch(
    `http://127.0.0.1:${address.port}/api/dbac/channels/order-shipping`,
  );
  assert.deepEqual(
    await result.json(),
    classify("GET", "/dbac/channels/order-shipping"),
  );
  const unknown = await fetch(
    `http://127.0.0.1:${address.port}/api/dbac/channels/new-report`,
  );
  assert.equal(await unknown.json(), null);
});

test("registered API inventory cannot silently inherit authority from broad path parameters", () => {
  const publicOperations = new Set([
    "GET /health",
    "GET /auth/config",
    "POST /auth/login",
    "GET /auth/cognito/login",
    "POST /auth/cognito/password",
    "POST /auth/cognito/challenge",
    "POST /auth/cognito/cancel",
    "GET /auth/cognito/callback",
  ]);
  const directory = resolve(__dirname, "../../routes");
  const index = readFileSync(resolve(directory, "index.ts"), "utf8");
  const mountByRouter = new Map(
    Array.from(
      index.matchAll(/routes\.use\(\s*"([^"]+)"\s*,\s*(\w+Routes)\s*\)/g),
      ([, path, router]) => [router, path] as const,
    ),
  );
  let checked = 0;
  for (const filename of readdirSync(directory).filter((name) =>
    name.endsWith(".routes.ts"),
  )) {
    const source = ts.createSourceFile(
      filename,
      readFileSync(resolve(directory, filename), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const strings = new Map<string, string>();
    const stringValue = (node: ts.Node | undefined): string | undefined => {
      if (!node) return undefined;
      if (ts.isStringLiteralLike(node)) return node.text;
      if (ts.isIdentifier(node)) return strings.get(node.text);
      if (ts.isTemplateExpression(node)) {
        let value = node.head.text;
        for (const span of node.templateSpans) {
          const expression = stringValue(span.expression);
          if (expression === undefined) return undefined;
          value += expression + span.literal.text;
        }
        return value;
      }
      return undefined;
    };
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        const value = stringValue(node.initializer);
        if (value !== undefined) strings.set(node.name.text, value);
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        /Routes$/.test(node.expression.expression.getText(source))
      ) {
        const method = node.expression.name.text.toUpperCase();
        if (
          ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)
        ) {
          const localPath = stringValue(node.arguments[0]);
          assert(
            localPath,
            `${filename}: route needs an explicit reviewable path`,
          );
          const router = node.expression.expression.getText(source);
          // The recipe catalog router only handles the MOOYAH pilot in production.
          const path =
            (mountByRouter.get(router) ?? "") +
            (router === "recipeCatalogRoutes"
              ? localPath.replace(":brandKey", "mooyah")
              : localPath);
          if (!publicOperations.has(`${method} ${path}`)) {
            const sample = path
              .replace(/:brand\b/g, "rusty_taco")
              .replace(/:[a-zA-Z]+/g, "123");
            const result = classify(method, sample);
            assert(result, `${filename}: unclassified ${method} ${path}`);
            assert.equal(
              result.operationId,
              `${method} ${path}`,
              `${filename}: ${path} must not inherit a different parameterized route's permission`,
            );
            if (
              router === "recipeCatalogRoutes" &&
              recipeOperations.has(
                `${method} ${path.replace("/recipe-catalog/mooyah/", "")}`,
              )
            ) {
              assert(result.kind === "module", `${method} ${path}`);
              assert.equal(result.brandKey, "mooyah");
              assert.equal(result.moduleId, "reciprofity-recipes");
              assert.equal(result.scopeAdapter, "recipe-catalog");
              assert.equal(
                result.action,
                method === "GET" ? "read" : "recipes.manage",
              );
            } else if (
              router === "itradeRoutes" ||
              router === "recipeCatalogRoutes"
            )
              assert.equal(result.kind, "platform-admin", `${method} ${path}`);
            checked++;
          }
        } else if (method === "ALL") {
          assert.equal(
            filename,
            "ezcaterPortal.routes.ts",
            "New Router.all requires explicit action/method review",
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert(
    checked > 150,
    `Expected full protected route inventory, got ${checked}`,
  );
});
