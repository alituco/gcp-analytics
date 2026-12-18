import type { ModuleAction, ModuleId } from "./manifest";

/** Classification is only the first check. Each data adapter must enforce the
 * resolved context, stores/date windows and current entitlement before serving.
 * In particular, a binding does not declare its adapter implemented or ready. */
export type OperationScopeAdapter =
  | "stores"
  | "daily-sales"
  | "weekly-sales"
  | "hourly-sales"
  | "dunn-hot-cold"
  | "store-profiles"
  | "franchisee-scorecard"
  | "labor"
  | "royalty"
  | "ezcater-overview"
  | "recipe-catalog"
  | "historical-checks"
  | "item-sales-groups"
  | "item-sales-export"
  | "cogs-item-pricing"
  | "daily-reports"
  | "site-zeus";

type OperationIdentity = { operationId: string };
export type AccessOperation = OperationIdentity &
  (
    | {
        kind: "module";
        moduleId: ModuleId;
        action: ModuleAction;
        brandKey?: string;
        /** Only this named query parameter may supply an unfixed brand. */
        brandQuery?: "brand";
        scopeAdapter: OperationScopeAdapter;
      }
    | {
        kind: "store-options";
        action: "read";
        brandKey?: string;
        brandQuery?: "brand";
        /** At least one ready/granted module is required; options must still
         * use that module's resolved context scope. Catalog/DBAC grants alone
         * never authorize a restaurant roster. */
        eligibleModuleIds: readonly ModuleId[];
        scopeAdapter: "stores";
      }
    | { kind: "dbac"; action: "read" | "manage"; scopeAdapter: "product" }
    | {
        kind: "identity";
        action:
          | "me"
          | "brands"
          | "link-google"
          | "logout"
          | "accept-invitation";
      }
    | { kind: "access-management" }
    | { kind: "platform-admin" }
  );

export type AccessOperationRequest = {
  method: string;
  /** Express req.path (not originalUrl, and never a full URL). */
  path: string;
  /** Express req.baseUrl, including any router.use mount. */
  baseUrl?: string;
};

type OperationDefinition = AccessOperation extends infer T
  ? T extends AccessOperation
    ? Omit<T, "operationId">
    : never
  : never;
type Binding = {
  method: string;
  path: string;
  expression: RegExp;
  parameterNames: string[];
  operation: OperationDefinition;
};
const bindings: Binding[] = [];

function bind(method: string, path: string, operation: OperationDefinition) {
  const parameterNames: string[] = [];
  const expression = path
    .split("/")
    .map((part) => {
      if (!part.startsWith(":"))
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      parameterNames.push(part.slice(1));
      return "([a-z0-9_-]+)";
    })
    .join("/");
  if (bindings.some((entry) => entry.method === method && entry.path === path))
    throw new Error(`Duplicate access operation: ${method} ${path}`);
  bindings.push({
    method,
    path,
    expression: new RegExp(`^${expression}$`),
    parameterNames,
    operation,
  });
}

const STORE_OPTION_MODULES: readonly ModuleId[] = [
  "daily-sales",
  "weekly-sales",
  "hourly-sales",
  "dunn-hot-cold-analysis",
  "store-profiles",
  "franchisee-score-card",
  "rusty-plum-labor-report",
  "royalty",
  "ezcater-overview",
  "dunn-historical-checks",
  "item-sales",
  "cogs-items",
  "daily-reports",
];

function moduleRead(
  path: string,
  moduleId: ModuleId,
  scopeAdapter: OperationScopeAdapter,
  brandKey?: string,
) {
  bind("GET", path, {
    kind: "module",
    moduleId,
    action: "read",
    scopeAdapter,
    brandKey,
  });
}

for (const view of ["daily", "weekly", "hourly"] as const) {
  const moduleId = `${view}-sales` as const;
  moduleRead(`/mooyah/sales/${view}`, moduleId, moduleId, "mooyah");
}

for (const [prefix, brandKey] of [
  ["rusty", "rusty_taco"],
  ["dunn", "dunn_brothers"],
] as const) {
  for (const suffix of [
    "kpis",
    "daily-trend",
    "time-horizons",
    "leaderboard",
    "sales-channels",
    "daypart-sales",
    "segments",
  ])
    moduleRead(`/${prefix}/${suffix}`, "daily-sales", "daily-sales", brandKey);
  for (const suffix of [
    "weekly-summary",
    "weekly-stores",
    "weekly-channel-mix",
    "store-weekly-history",
  ])
    moduleRead(
      `/${prefix}/${suffix}`,
      "weekly-sales",
      "weekly-sales",
      brandKey,
    );
  moduleRead(
    `/${prefix}/hourly-sales`,
    "hourly-sales",
    "hourly-sales",
    brandKey,
  );
  bind("GET", `/${prefix}/stores`, {
    kind: "store-options",
    action: "read",
    brandKey,
    eligibleModuleIds: STORE_OPTION_MODULES,
    scopeAdapter: "stores",
  });
  moduleRead(
    `/${prefix}/export/daily-sales-traffic/stores`,
    "daily-sales",
    "stores",
    brandKey,
  );
  bind("POST", `/${prefix}/export/daily-sales-traffic`, {
    kind: "module",
    moduleId: "daily-sales",
    action: "export",
    brandKey,
    scopeAdapter: "daily-sales",
  });
  for (const [method, suffix] of [
    ["GET", "labor-trend"],
    ["POST", "labor-trends"],
    ["POST", "daily-labor-report"],
  ])
    bind(method, `/${prefix}/plum/${suffix}`, {
      kind: "module",
      moduleId: "rusty-plum-labor-report",
      action: "read",
      brandKey,
      scopeAdapter: "labor",
    });
}

for (const path of [
  "/dunn/export/lto-campaigns",
  "/dunn/export/lto-daily-frequency/readiness",
])
  moduleRead(path, "export-data", "daily-sales", "dunn_brothers");
bind("POST", "/dunn/export/lto-daily-frequency", {
  kind: "module",
  moduleId: "export-data",
  action: "export",
  scopeAdapter: "daily-sales",
  brandKey: "dunn_brothers",
});

bind("GET", "/stores", {
  kind: "store-options",
  action: "read",
  brandQuery: "brand",
  eligibleModuleIds: STORE_OPTION_MODULES,
  scopeAdapter: "stores",
});
bind("GET", "/store-site-profiles", {
  kind: "module",
  moduleId: "store-profiles",
  action: "read",
  brandQuery: "brand",
  scopeAdapter: "store-profiles",
});
moduleRead(
  "/dunn/hot-cold-analysis",
  "dunn-hot-cold-analysis",
  "dunn-hot-cold",
  "dunn_brothers",
);
for (const suffix of ["franchisee-scorecard", "franchisee-scorecard/stores"])
  moduleRead(
    `/rusty/${suffix}`,
    "franchisee-score-card",
    "franchisee-scorecard",
    "rusty_taco",
  );
moduleRead("/rusty/royalty", "royalty", "royalty", "rusty_taco");
moduleRead("/catering/:brand/overview", "ezcater-overview", "ezcater-overview");
for (const suffix of [
  "recipes",
  "recipes/:recipeId",
  "recipes/:recipeId/audit",
  "ingredients/:ingredientId",
  "products/:productId",
])
  moduleRead(
    `/dunn/reciprofity/${suffix}`,
    "reciprofity-recipes",
    "recipe-catalog",
    "dunn_brothers",
  );
// Recipe sales and supplier matching remain separate platform operations.
for (const suffix of [
  "flags",
  "pricing-revision",
  "editor/options",
  "recipes/:recipeId/editor",
  "recipes/:recipeId/workbook",
  "recipes/:recipeId/cost-history",
  "recipes",
  "recipes/:recipeId",
  "ingredients/:ingredientId",
  "products/:productId",
])
  moduleRead(
    `/recipe-catalog/mooyah/${suffix}`,
    "reciprofity-recipes",
    "recipe-catalog",
    "mooyah",
  );
for (const suffix of [
  "editor/flag-cost-preview",
  "editor/preview",
  "editor/portion-groups",
  "editor/serving-groups",
  "editor/measurements",
  "recipes",
  "recipes/:recipeId/versions",
])
  bind("POST", `/recipe-catalog/mooyah/${suffix}`, {
    kind: "module",
    moduleId: "reciprofity-recipes",
    action: "recipes.manage",
    scopeAdapter: "recipe-catalog",
    brandKey: "mooyah",
  });
// Literal paths must precede a parameterized receipt path.
for (const suffix of ["", "/stores", "/summary", "/:historicalCheckId"])
  moduleRead(
    `/dunn/historical-checks${suffix}`,
    "dunn-historical-checks",
    "historical-checks",
    "dunn_brothers",
  );
for (const suffix of ["bootstrap", "groups"])
  moduleRead(
    `/dunn/item-sales/${suffix}`,
    "item-sales",
    "item-sales-groups",
    "dunn_brothers",
  );
for (const [method, suffix, action] of [
  ["POST", "catalog", "catalog.search"],
  ["POST", "groups", "groups.create"],
  ["PUT", "groups/:id", "groups.update"],
] as const)
  bind(method, `/dunn/item-sales/${suffix}`, {
    kind: "module",
    moduleId: "item-sales",
    action,
    brandKey: "dunn_brothers",
    scopeAdapter: "item-sales-groups",
  });
bind("POST", "/dunn/item-sales/export", {
  kind: "module",
  moduleId: "item-sales",
  action: "export",
  brandKey: "dunn_brothers",
  scopeAdapter: "item-sales-export",
});
for (const suffix of ["store-items", "combo-item-receipts", "receipt-details"])
  moduleRead(`/:brand/cogs/${suffix}`, "cogs-items", "cogs-item-pricing");
for (const [path, brandKey] of [
  ["/rusty/plum/daily-flash-pdf", "rusty_taco"],
  ["/rusty/plum/daily-traffic-pdf", "rusty_taco"],
  ["/dunn/plum/daily-sales-pdf", "dunn_brothers"],
  ["/dunn/plum/daily-traffic-pdf", "dunn_brothers"],
  ["/dunn/plum/wtd-summary-pdf", "dunn_brothers"],
  ["/dunn/plum/daily-comparison-pdf", "dunn_brothers"],
])
  bind("POST", path, {
    kind: "module",
    moduleId: "daily-reports",
    action: "export",
    brandKey,
    scopeAdapter: "daily-reports",
  });
bind("GET", "/reports/daily-flash", {
  kind: "module",
  moduleId: "daily-reports",
  action: "export",
  brandKey: "rusty_taco",
  scopeAdapter: "daily-reports",
});
moduleRead(
  "/dunn/plum/report-readiness",
  "daily-reports",
  "daily-reports",
  "dunn_brothers",
);
moduleRead(
  "/rusty/plum/report-options",
  "daily-reports",
  "daily-reports",
  "rusty_taco",
);
moduleRead(
  "/dunn/plum/report-options",
  "daily-reports",
  "daily-reports",
  "dunn_brothers",
);
// Reserved for the scoped API replacing the bundled dataset. The adapter must
// be implemented and separately enabled before this binding can serve data.
moduleRead("/rusty/site-zeus", "site-zeus", "site-zeus", "rusty_taco");

for (const suffix of [
  "fiscal-periods",
  "workbook-exclusions",
  "sales",
  "orders",
])
  bind("GET", `/dbac/${suffix}`, {
    kind: "dbac",
    action: "read",
    scopeAdapter: "product",
  });
for (const suffix of [
  "ongoing-review",
  "ongoing-order-review",
  "workbook-review",
  "order-pricing-list",
  "order-pricing-order",
  "order-pricing",
  "missing-prices",
  "customers",
  "customer-orders",
  "accounts",
  "audit",
  "lookup",
  "review",
  "customer-order-review",
  "customer-order-routing",
  "order-shipping",
])
  bind("GET", `/dbac/channels/${suffix}`, {
    kind: "dbac",
    action: "read",
    scopeAdapter: "product",
  });
for (const suffix of [
  "ongoing-order-review",
  "workbook-review",
  "order-pricing",
  "missing-prices",
  "preview",
  "assignments",
  "customer-order-review",
  "customer-order-routing",
  "order-shipping/preview",
  "order-shipping",
])
  bind("POST", `/dbac/channels/${suffix}`, {
    kind: "dbac",
    action: "manage",
    scopeAdapter: "product",
  });

for (const [method, path, action] of [
  ["GET", "/auth/me", "me"],
  ["GET", "/auth/brands", "brands"],
  ["POST", "/auth/google/link", "link-google"],
  ["POST", "/auth/logout", "logout"],
  ["POST", "/access/invitations/accept", "accept-invitation"],
] as const)
  bind(method, path, { kind: "identity", action });

for (const [method, path] of [
  ["GET", "/access/franchisees/:franchiseeId/team"],
  ["PUT", "/access/franchisees/:franchiseeId/members/:membershipId"],
  ["DELETE", "/access/franchisees/:franchiseeId/members/:membershipId"],
  ["POST", "/access/franchisees/:franchiseeId/invitations"],
  ["GET", "/access/organizations/:organizationId/team"],
  ["PUT", "/access/organizations/:organizationId/members/:membershipId"],
  ["DELETE", "/access/organizations/:organizationId/members/:membershipId"],
  ["POST", "/access/organizations/:organizationId/invitations"],
  ["POST", "/access/invitations/:invitationId/revoke"],
] as const)
  bind(method, path, { kind: "access-management" });
for (const [method, path] of [
  ["PUT", "/access/admin/franchisees/:franchiseeId/modules"],
  ["POST", "/access/franchisees/:franchiseeId/members"],
  ["GET", "/access/admin/accounts"],
  ["POST", "/access/impersonation/start"],
  ["POST", "/access/impersonation/stop"],
  ["GET", "/access/admin/overview"],
  ["PUT", "/access/admin/brand-modules"],
  ["POST", "/access/organizations/:organizationId/members"],
  ["POST", "/access/admin/invitations"],
  ["POST", "/access/admin/organizations"],
  ["PATCH", "/access/admin/organizations/:organizationId"],
  ["PATCH", "/access/admin/users/:userId"],
  ["PUT", "/access/admin/users/:userId/platform"],
  ["PUT", "/access/admin/users/:userId/staff"],
  ["PUT", "/access/admin/users/:userId/dbac"],
  ["PUT", "/access/admin/organizations/:organizationId/modules"],
  ["PUT", "/access/admin/stores/:storeId/ownership"],
  ["POST", "/access/admin/stores/:storeId/transfer"],
  ["POST", "/access/admin/stores/:storeId/ownership-periods"],
] as const)
  bind(method, path, { kind: "platform-admin" });

/** Existing internal routes are enumerated explicitly. This authority requires
 * an explicit platform context and must not inherit from any business role. */
const platformRoutes: Record<string, readonly string[]> = {
  GET: [
    "/admin/itrade/access",
    "/admin/itrade/coverage",
    "/admin/itrade/reviews",
    "/recipe-catalog/mooyah/recipes/:recipeId/sales",
    "/recipe-catalog/mooyah/product-matches",
    "/rusty/hello",
    "/dunn/hello",
    "/rusty/dashboard",
    "/dunn/dashboard",
    "/rusty/annual",
    "/rusty/quartiles",
    "/dunn/quartiles",
    "/rusty/catering/customers",
    "/rusty/catering/kpis",
    "/rusty/catering/fees",
    "/rusty/catering/flow",
    "/rusty/catering/validation",
    "/rusty/catering/geocoded",
    "/rusty/catering/cohorts",
    "/rusty/franchisee-dashboard",
    "/rusty/franchisee-traffic",
    "/rusty/plum/settings",
    "/rusty/plum/runs",
    "/rusty/plum/ingestion-settings",
    "/rusty/plum/ingestion-runs",
    "/dunn/plum/item-mappings/:id/review",
    "/rusty/plum/source-routing",
    "/rusty/franchisee-invoices/admin",
    "/rusty/franchisee-invoices/admin/settings",
    "/rusty/franchisee-invoices/admin/accounting-export/settings",
    "/rusty/franchisee-invoices/admin/accounting-export",
    "/rusty/franchisee-invoices/admin/runs/test-email/:testRunId",
    "/rusty/franchisee-invoices/admin/invoices/:invoiceId",
    "/rusty/franchisee-invoices/admin/stores/:storeId",
    "/rusty/copilot/scoped-stores",
    "/rusty/copilot/sessions",
    "/rusty/copilot/sessions/:sessionId",
    "/dunn/hot-cold-analysis/status",
    "/dunn/admin/lto-campaigns",
    "/dunn/admin/lto-campaigns/:campaignKey",
    "/dunn/plum/report-settings",
    "/dunn/plum/report-runs",
    "/mooyah/plum/store-comp",
    "/dunn/item-sales/audit",
    "/dunn/item-sales/groups/:id/audit",
    "/reports/daily-flash/data",
    "/:brand/cogs/unmapped-items",
    "/:brand/cogs/items",
    "/:brand/cogs/review-candidates",
    "/:brand/cogs/mappings",
    "/:brand/cogs/mapping-notes",
    "/:brand/cogs/attribution-exclusions",
    "/:brand/cogs/combo-parents",
    "/:brand/cogs/mapping-receipts",
    "/:brand/cogs/store-day",
    "/:brand/cogs/item-summary",
    "/:brand/cogs/sync-admin",
    "/admin/data-validation/rusty",
    "/admin/data-validation/dunn",
    "/admin/data-validation/metric-coverage",
    "/admin/data-validation/dunn/items",
    "/admin/data-validation/olo",
    "/admin/data-validation/olo/pos-reconciliation",
  ],
  POST: [
    "/admin/itrade/preview",
    "/admin/itrade/import",
    "/admin/itrade/reviews",
    "/admin/itrade/reviews/visibility",
    "/rusty/plum/ingestion-sales-anomalies/:id/resolve",
    "/dunn/plum/item-mappings/:id/review",
    "/rusty/plum/manual-ingestion",
    "/rusty/plum/manual-dry-ingestion",
    "/rusty/plum/daily-sales-report",
    "/rusty/plum/daily-flash-report",
    "/rusty/plum/manual-send",
    "/rusty/franchisee-invoices/admin/runs/generate",
    "/rusty/franchisee-invoices/admin/runs/test-email",
    "/rusty/franchisee-invoices/admin/stores/:storeId/invoices/send",
    "/rusty/franchisee-invoices/admin/stores/:storeId/rates",
    "/rusty/copilot/query",
    "/dunn/hot-cold-analysis/refresh",
    "/dunn/admin/lto-campaigns",
    "/dunn/admin/lto-campaigns/:campaignKey/discover",
    "/dunn/admin/lto-campaigns/:campaignKey/preflight",
    "/dunn/admin/lto-campaigns/:campaignKey/publish",
    "/dunn/admin/lto-campaigns/:campaignKey/archive",
    "/dunn/plum/manual-send",
    "/:brand/cogs/mappings",
    "/:brand/cogs/mappings/link-items",
    "/:brand/cogs/mapping-notes",
    "/:brand/cogs/attribution-exclusions",
    "/:brand/cogs/combo-parents",
    "/:brand/cogs/mappings/reset",
    "/:brand/cogs/costs",
    "/:brand/cogs/sync-admin/runs",
  ],
  PUT: [
    "/recipe-catalog/mooyah/product-matches/:ingredientId/:productId",
    "/store-site-profiles/:storeId",
    "/store-site-profiles/:storeId/tags",
    "/rusty/plum/settings",
    "/rusty/plum/store-comp",
    "/mooyah/plum/store-comp",
    "/rusty/plum/ingestion-settings",
    "/rusty/franchisee-invoices/admin/settings",
    "/rusty/franchisee-invoices/admin/accounting-export/settings",
    "/rusty/franchisee-invoices/admin/stores/:storeId/config",
    "/rusty/franchisee-invoices/admin/stores/:storeId/rates/:kind/:rateId",
    "/dunn/reciprofity/recipes/:recipeId/tags",
    "/dunn/admin/lto-campaigns/:campaignKey/draft",
    "/dunn/plum/report-settings",
    "/dunn/plum/report-store-options",
    "/:brand/cogs/sync-admin",
  ],
  DELETE: [
    "/dunn/item-sales/groups/:id",
    "/:brand/cogs/attribution-exclusions",
    "/:brand/cogs/combo-parents",
  ],
  PATCH: ["/rusty/copilot/sessions/:sessionId"],
};
for (const [method, paths] of Object.entries(platformRoutes))
  for (const path of paths) bind(method, path, { kind: "platform-admin" });

// The portal uses Router.all and dispatches action+method itself. Enumerate
// supported combinations rather than authorizing the whole route prefix.
bind("GET", "/admin/ezcater-portal/accounts", { kind: "platform-admin" });
for (const prefix of [
  "/admin/ezcater-portal",
  "/admin/ezcater-portal/:accountKey",
])
  for (const [method, actions] of [
    ["GET", ["status", "dashboard", "payment"]],
    [
      "POST",
      [
        "start",
        "verify",
        "disconnect",
        "settings",
        "runs",
        "resume",
        "acknowledge",
        "notifications",
        "test-email",
        "cancel-dry-run",
      ],
    ],
  ] as const)
    for (const action of actions)
      bind(method, `${prefix}/${action}`, { kind: "platform-admin" });

const BRAND_ALIASES: Readonly<Record<string, string>> = {
  rusty: "rusty_taco",
  rusty_taco: "rusty_taco",
  dunn: "dunn_brothers",
  dunn_brothers: "dunn_brothers",
};

/** Strict canonicalization: do not decode a path into a different authority.
 * Express accepts case-insensitive/trailing-slash aliases by default. */
export function normalizeAccessOperationPath(
  input: AccessOperationRequest,
): string | null {
  if (
    !input.path.startsWith("/") ||
    (input.baseUrl && !input.baseUrl.startsWith("/"))
  )
    return null;
  const path = `${input.baseUrl ?? ""}${input.path}`;
  if (!/^\/[a-zA-Z0-9_/-]*$/.test(path) || path.includes("//")) return null;
  const normalized = path
    .toLowerCase()
    .replace(/\/$/, "")
    .replace(/^\/api(?=\/|$)/, "");
  return normalized || null;
}

/** Unknown operations (including new GETs) are denied for every v2 context. */
export function classifyAccessOperation(
  input: AccessOperationRequest,
): AccessOperation | null {
  const path = normalizeAccessOperationPath(input);
  if (!path) return null;
  const method = input.method === "HEAD" ? "GET" : input.method;
  for (const binding of bindings) {
    if (binding.method !== method) continue;
    const match = binding.expression.exec(path);
    if (!match) continue;
    const operation = {
      ...binding.operation,
      operationId: `${binding.method} ${binding.path}`,
    } as AccessOperation;
    const brandIndex = binding.parameterNames.indexOf("brand");
    if (brandIndex >= 0 && operation.kind === "module") {
      const rawBrand = match[brandIndex + 1];
      // The downstream manifest still must validate known brand readiness.
      operation.brandKey = BRAND_ALIASES[rawBrand] ?? rawBrand;
    }
    return operation;
  }
  return null;
}
