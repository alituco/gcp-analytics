import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import type { DbUser } from "../../repositories/users.repo";
import {
  findUserById,
  getUserAccessibleBrands,
} from "../../repositories/users.repo";
import { getUserAccessibleStores } from "../../repositories/stores.repo";
import { isPlatformAdmin } from "../../repositories/platformAdmin.repo";
import { getDbacAccessLevel } from "../../repositories/dbacAccess.repo";
import { pool } from "../../config/db";
import { AccessRepository } from "../accessV2/repository";
import {
  AccessHttpError,
  buildV2RequestAuthContext,
  type AccessView,
} from "../accessV2/http";
import type { AccessExecution } from "../accessV2/runtime";

export type AuthCapability =
  | "analytics.read"
  | "dbac.sales.read"
  | "dbac.sales.manage"
  | "data_validation.admin"
  | "dunn.lto.export"
  | "dunn.lto.manage"
  | "dunn.plum.admin"
  | "features.preview"
  | "mooyah.plum.admin"
  | "rusty.plum.admin"
  | "store_profiles.tags.edit"
  | "store_profiles.edit";

export type RequestAuthContext = {
  user: DbUser;
  role: string;
  accessProfile: "standard" | "dbac_reporting";
  accessibleBrands: string[];
  accessibleStoreIdsByBrand: Record<string, number[]>;
  accessibleStoreIdNumsByBrand: Record<string, number[]>;
  capabilities: AuthCapability[];
  hasBrandAccess: (brandKey: string) => boolean;
  hasCapability: (capability: AuthCapability) => boolean;
  accessV2?: AccessExecution;
  accessView?: AccessView;
};

type AuthedRequest = Request & {
  auth?: {
    userId?: number;
    email?: string;
    role?: string;
  };
  authz?: RequestAuthContext;
};

type ScopedStoreIdsOk = {
  ok: true;
  storeIds: number[];
};

type ScopedStoreIdsErr = {
  ok: false;
  status: 400 | 403;
  error: "bad_request" | "forbidden";
  detail: string;
};

export type ScopedStoreIdsResult = ScopedStoreIdsOk | ScopedStoreIdsErr;

const RUSTY_BRAND_KEY = "rusty_taco";
const DUNN_BRAND_KEY = "dunn_brothers";

function parseEnvLowerSet(
  value: string | undefined,
  fallback: string[],
): Set<string> {
  const items = String(value ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  return new Set(
    items.length > 0 ? items : fallback.map((v) => v.toLowerCase()),
  );
}

function normalizeRole(value: string | null | undefined): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

function toPositiveInt(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      return null;
    }
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number.parseInt(value.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
  }
  return null;
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function uniqueSortedInts(values: number[]): number[] {
  return [...new Set(values)]
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n))
    .sort((a, b) => a - b);
}

const ADMIN_ROLES = parseEnvLowerSet(process.env.AUTH_ADMIN_ROLES, ["admin"]);
const FEATURE_PREVIEW_EMAILS = parseEnvLowerSet(
  process.env.AUTH_FEATURE_PREVIEW_EMAILS,
  [],
);

export async function buildRequestAuthContext(
  userId: number,
  request?: Pick<Request, "method" | "baseUrl" | "path" | "query" | "headers">,
  db?: Pick<PoolClient, "query">,
): Promise<RequestAuthContext | null> {
  const requireV2 = process.env.ACCESS_REQUIRE_V2 !== "false";
  const repository = new AccessRepository(pool);
  // The enforced path reads the account and permissions in one atomic snapshot.
  // Explicit legacy compatibility retains its separate legacy repositories.
  const authorization = requireV2
    ? await repository.loadForAuthorization(userId, db)
    : null;
  const rawUser = requireV2
    ? authorization?.user
    : await findUserById(userId, db);
  if (!rawUser || !rawUser.is_active) return null;

  if (rawUser.authorization_version === 2) {
    if (!request) throw new AccessHttpError("CONTEXT_REQUIRED");
    const loaded = requireV2
      ? authorization?.access
      : db
        ? await repository.loadWithClient(db, userId)
        : await repository.load(userId);
    if (!loaded) return null;
    return buildV2RequestAuthContext(loaded, request);
  }
  if (rawUser.authorization_version !== 1)
    throw new AccessHttpError("INVALID_AUTHORIZATION_VERSION", 503);

  // This rollout must never reconstruct broad legacy permissions for an
  // unmigrated account. Legacy compatibility requires an explicit opt-out.
  if (requireV2) throw new AccessHttpError("ACCESS_MIGRATION_REQUIRED", 403);

  const normalizedUserId = toPositiveInt(rawUser.id);
  if (!normalizedUserId) return null;
  const franchiseeId = toPositiveInt(rawUser.franchisee_id);
  const user: DbUser = {
    ...rawUser,
    id: normalizedUserId,
    franchisee_id: franchiseeId,
  };

  const role = normalizeRole(user.role);
  const accessProfile =
    user.access_profile === "dbac_reporting" && !ADMIN_ROLES.has(role)
      ? "dbac_reporting"
      : "standard";
  // Administrators retain full DBAC access without a separate grant. For other
  // users, a grant adds Shopify capabilities without changing restaurant access.
  // The optional reporting profile remains an independent restriction.
  const dbacAccess = ADMIN_ROLES.has(role)
    ? "manage"
    : await getDbacAccessLevel(user.id, db);
  const accessibleBrands = franchiseeId
    ? await getUserAccessibleBrands(user.id, db)
    : [];

  const accessibleStoreIdsByBrand: Record<string, number[]> = {};
  const accessibleStoreIdNumsByBrand: Record<string, number[]> = {};

  if (franchiseeId && accessibleBrands.length > 0) {
    const storesByBrand = await Promise.all(
      accessibleBrands.map(async (brandKey) => {
        const stores = await getUserAccessibleStores(
          franchiseeId,
          brandKey,
          true,
          db,
        );
        return { brandKey, stores };
      }),
    );

    for (const { brandKey, stores } of storesByBrand) {
      accessibleStoreIdsByBrand[brandKey] = uniqueSortedInts(
        stores.map((s) => Number(s.id)),
      );
      accessibleStoreIdNumsByBrand[brandKey] = uniqueSortedInts(
        stores
          .map((s) => normalizeStoreIdNum(s.store_key))
          .filter((n): n is number => n !== null),
      );
    }
  }

  const capabilitySet = new Set<AuthCapability>();
  if (accessibleBrands.length > 0) {
    capabilitySet.add("analytics.read");
    capabilitySet.add("store_profiles.tags.edit");
  }
  if (
    ADMIN_ROLES.has(role) &&
    (accessibleBrands.includes(RUSTY_BRAND_KEY) ||
      accessibleBrands.includes(DUNN_BRAND_KEY))
  ) {
    capabilitySet.add("data_validation.admin");
  }
  if (ADMIN_ROLES.has(role) && accessibleBrands.includes(RUSTY_BRAND_KEY)) {
    capabilitySet.add("rusty.plum.admin");
  }
  // Plum onboarding precedes activation of a restaurant. A platform assignment
  // permits administering that ingestion job without granting restaurant access.
  if (
    ADMIN_ROLES.has(role) &&
    accessProfile === "standard" &&
    (accessibleBrands.includes("mooyah") || (await isPlatformAdmin(user.id)))
  ) {
    capabilitySet.add("mooyah.plum.admin");
  }
  if (ADMIN_ROLES.has(role) && accessibleBrands.includes(DUNN_BRAND_KEY)) {
    capabilitySet.add("dunn.plum.admin");
  }
  if (ADMIN_ROLES.has(role) && accessibleBrands.length > 0) {
    capabilitySet.add("store_profiles.edit");
  }
  if (accessibleBrands.includes(DUNN_BRAND_KEY)) {
    capabilitySet.add("dunn.lto.export");
  }
  if (ADMIN_ROLES.has(role) && accessibleBrands.includes(DUNN_BRAND_KEY)) {
    capabilitySet.add("dunn.lto.manage");
  }
  if (FEATURE_PREVIEW_EMAILS.has(user.email.trim().toLowerCase())) {
    capabilitySet.add("features.preview");
  }
  if (accessProfile === "dbac_reporting") {
    capabilitySet.clear();
    if (accessibleBrands.includes(DUNN_BRAND_KEY)) {
      capabilitySet.add("analytics.read");
    }
  }
  if (dbacAccess) capabilitySet.add("dbac.sales.read");
  if (dbacAccess === "manage") capabilitySet.add("dbac.sales.manage");

  const brandSet = new Set(accessibleBrands);
  const capabilities = [...capabilitySet].sort() as AuthCapability[];

  return {
    user,
    role,
    accessProfile,
    accessibleBrands,
    accessibleStoreIdsByBrand,
    accessibleStoreIdNumsByBrand,
    capabilities,
    hasBrandAccess: (brandKey: string) => brandSet.has(brandKey),
    hasCapability: (capability: AuthCapability) =>
      capabilitySet.has(capability),
  };
}

export async function requireRequestAuthContext(
  req: Request,
  res: Response,
): Promise<RequestAuthContext | null> {
  const userId = Number((req as AuthedRequest).auth?.userId);
  if (!Number.isFinite(userId) || userId <= 0) {
    res.status(401).json({ error: "unauthorized" });
    return null;
  }

  const cached = (req as AuthedRequest).authz;
  const authz =
    cached?.user.id === userId
      ? cached
      : await buildRequestAuthContext(userId, req);
  if (!authz) {
    res.status(403).json({ error: "forbidden", detail: "user not active" });
    return null;
  }

  (req as AuthedRequest).authz = authz;
  return authz;
}

export function requireCapability(
  authz: RequestAuthContext,
  capability: AuthCapability,
):
  | { ok: true }
  | { ok: false; status: 403; error: "forbidden"; detail: string } {
  if (authz.hasCapability(capability)) {
    return { ok: true };
  }
  return {
    ok: false,
    status: 403,
    error: "forbidden",
    detail: `missing capability: ${capability}`,
  };
}

export function resolveScopedStoreIdNums(
  authz: RequestAuthContext,
  brandKey: string,
  requestedStoreIds?: number[],
): ScopedStoreIdsResult {
  if (!authz.hasBrandAccess(brandKey)) {
    return {
      ok: false,
      status: 403,
      error: "forbidden",
      detail: `no access to brand: ${brandKey}`,
    };
  }

  const allowedStoreIds = authz.accessibleStoreIdNumsByBrand[brandKey] ?? [];
  if (allowedStoreIds.length === 0) {
    return {
      ok: false,
      status: 403,
      error: "forbidden",
      detail: `no accessible stores for brand: ${brandKey}`,
    };
  }

  if (!requestedStoreIds || requestedStoreIds.length === 0) {
    return { ok: true, storeIds: allowedStoreIds };
  }

  const requested = uniqueSortedInts(requestedStoreIds);
  if (requested.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "bad_request",
      detail: "storeIds resolved to empty selection",
    };
  }

  const allowedSet = new Set(allowedStoreIds);
  const unauthorizedStoreIds = requested.filter((id) => !allowedSet.has(id));
  if (unauthorizedStoreIds.length > 0) {
    return {
      ok: false,
      status: 403,
      error: "forbidden",
      detail: `unauthorized storeIds for brand ${brandKey}: ${unauthorizedStoreIds.join(", ")}`,
    };
  }

  return { ok: true, storeIds: requested };
}
