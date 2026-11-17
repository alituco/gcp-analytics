import { createHash } from "node:crypto";
import { ACCESS_MANIFEST, type ModuleId } from "./manifest";

export class BackfillError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const fail = (code = "INVALID_BACKFILL_MANIFEST"): never => {
  throw new BackfillError(code);
};
export type BackfillTarget = {
  label: string;
  host: string;
  port: number;
  database: string;
  user: string;
  cognitoPoolId: string;
  cognitoIssuer: string;
};
export type BackfillAccountExpected = {
  email: string;
  isActive: boolean;
  accessRevision: number;
  authorizationVersion: 1 | 2;
  sourceFactsHash: string;
  dbac: "read" | "manage" | null;
};
export type BackfillAccountTarget =
  | { kind: "platform" | "disable" | "block" }
  | {
      kind: "staff";
      profileId: string;
      profileKind: "corporate_viewer" | "custom_staff";
      brandMode: "all" | "selected";
      brandKeys: string[];
      moduleIds: ModuleId[];
    }
  | {
      kind: "membership";
      membershipId: string;
      organizationId: string;
      role: "owner" | "admin" | "viewer";
      storeMode: "selected" | "all_eligible";
      storeIds: number[];
      moduleMode: "selected" | "all_approved";
      moduleIds: ModuleId[];
      authorityEvidence: string | null;
    };
export type BackfillManifest = {
  version: 1;
  mode: "initial" | "incremental" | "block";
  target: BackfillTarget;
  actorUserId: number;
  reason: string;
  evidenceReference: string;
  accounts: Array<{
    userId: number;
    expected: BackfillAccountExpected;
    target: BackfillAccountTarget;
  }>;
  groups: Array<{
    legacyFranchiseeId: number;
    expectedName: string;
    sourceFactsHash: string;
    classification: "corporate_scope" | "business" | "deferred";
    organizationId: string | null;
    organizationName: string | null;
    approvals: Array<{ brandKey: string; moduleId: ModuleId }>;
  }>;
  ownership: Array<{
    periodId: string;
    storeId: number;
    expected: {
      brandKey: string;
      storeKey: string;
      ownerFranchiseeId: number | null;
      ownershipRevision: number;
    };
    organizationId: string;
    isCurrent: boolean;
    startDate: string | null;
    endDateExclusive: string | null;
    evidence: string;
  }>;
};
function object(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    return fail();
  return v as Record<string, unknown>;
}
function text(v: unknown, max = 500): string {
  if (
    typeof v !== "string" ||
    !v.trim() ||
    v !== v.trim() ||
    v.length > max ||
    Array.from(v).some((character) => character.charCodeAt(0) < 32)
  )
    return fail();
  return v;
}
function integer(v: unknown, min = 1): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min)
    return fail();
  return v;
}
function boolean(v: unknown): boolean {
  if (typeof v !== "boolean") return fail();
  return v;
}
function choice<const T extends string>(v: unknown, list: readonly T[]): T {
  if (typeof v !== "string" || !list.includes(v as T)) return fail();
  return v as T;
}
function list<T>(v: unknown, parse: (v: unknown) => T, max = 5000): T[] {
  if (!Array.isArray(v) || v.length > max) return fail();
  return v.map(parse);
}
function unique<T>(items: T[], key: (v: T) => unknown = (v) => v): T[] {
  if (new Set(items.map(key)).size !== items.length)
    return fail("DUPLICATE_BACKFILL_ENTRY");
  return items;
}
function uuid(v: unknown): string {
  const s = text(v, 36);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      s,
    )
  )
    return fail();
  return s;
}
function digest(v: unknown): string {
  const s = text(v, 64);
  if (!/^[0-9a-f]{64}$/.test(s)) return fail("UNREVIEWED_SOURCE_FACTS");
  return s;
}
function email(v: unknown): string {
  const s = text(v, 320);
  if (s !== s.toLowerCase() || !/^\S+@\S+\.\S+$/.test(s)) return fail();
  return s;
}
function brand(v: unknown): string {
  const s = text(v, 80);
  if (!/^[a-z][a-z0-9_]*$/.test(s)) return fail();
  return s;
}
function moduleId(v: unknown, franchisee = false): ModuleId {
  const id = text(v, 80) as ModuleId;
  const d = ACCESS_MANIFEST[id];
  if (!d || !(franchisee ? d.franchiseeEligible : d.corporateEligible))
    return fail("UNAPPROVED_MODULE");
  return id;
}
function date(v: unknown): string | null {
  if (v === null) return null;
  const s = text(v, 10);
  if (
    s.startsWith("0000") ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    return fail();
  return s;
}
export function parseBackfillTarget(value: unknown): BackfillTarget {
  const v = object(value, [
    "label",
    "host",
    "port",
    "database",
    "user",
    "cognitoPoolId",
    "cognitoIssuer",
  ]);
  const target = {
    label: text(v.label, 100),
    host: text(v.host, 255),
    port: integer(v.port),
    database: text(v.database, 100),
    user: text(v.user, 100),
    cognitoPoolId: text(v.cognitoPoolId, 100),
    cognitoIssuer: text(v.cognitoIssuer, 250),
  };
  if (
    !/^[a-z0-9.-]+$/.test(target.host) ||
    target.port > 65535 ||
    !/^[A-Za-z0-9_-]+$/.test(target.database) ||
    !/^[A-Za-z0-9_-]+$/.test(target.user)
  )
    return fail();
  const match = /^([a-z]{2}(?:-[a-z]+)+-\d)_([A-Za-z0-9]+)$/.exec(
    target.cognitoPoolId,
  );
  if (
    !match ||
    target.cognitoIssuer !==
      `https://cognito-idp.${match[1]}.amazonaws.com/${target.cognitoPoolId}`
  )
    return fail("INVALID_COGNITO_TARGET");
  return target;
}
function accountTarget(value: unknown): BackfillAccountTarget {
  if (!value || typeof value !== "object") return fail();
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "platform" || kind === "disable" || kind === "block") {
    object(value, ["kind"]);
    return { kind };
  }
  if (kind === "staff") {
    const v = object(value, [
      "kind",
      "profileId",
      "profileKind",
      "brandMode",
      "brandKeys",
      "moduleIds",
    ]);
    const brandMode = choice(v.brandMode, ["all", "selected"]);
    const brands = unique(list(v.brandKeys, brand)).sort();
    const modules = unique(list(v.moduleIds, (x) => moduleId(x))).sort();
    if (
      (brandMode === "all" && brands.length) ||
      (brandMode === "selected" && !brands.length) ||
      !modules.length
    )
      return fail();
    return {
      kind,
      profileId: uuid(v.profileId),
      profileKind: choice(v.profileKind, ["corporate_viewer", "custom_staff"]),
      brandMode,
      brandKeys: brands,
      moduleIds: modules,
    };
  }
  if (kind === "membership") {
    const v = object(value, [
      "kind",
      "membershipId",
      "organizationId",
      "role",
      "storeMode",
      "storeIds",
      "moduleMode",
      "moduleIds",
      "authorityEvidence",
    ]);
    const role = choice(v.role, ["owner", "admin", "viewer"]);
    const storeMode = choice(v.storeMode, ["selected", "all_eligible"]);
    const moduleMode = choice(v.moduleMode, ["selected", "all_approved"]);
    const storeIds = unique(list(v.storeIds, (x) => integer(x))).sort(
      (a, b) => a - b,
    );
    const modules = unique(list(v.moduleIds, (x) => moduleId(x, true))).sort();
    if (
      (role !== "viewer" &&
        (storeMode !== "all_eligible" || moduleMode !== "all_approved")) ||
      (storeMode === "selected" && !storeIds.length) ||
      (storeMode === "all_eligible" && storeIds.length) ||
      (moduleMode === "selected" && !modules.length) ||
      (moduleMode === "all_approved" && modules.length)
    )
      return fail();
    const authorityEvidence =
      v.authorityEvidence === null || v.authorityEvidence === undefined
        ? null
        : text(v.authorityEvidence, 2000);
    if (role !== "viewer" && !authorityEvidence)
      return fail("MEMBERSHIP_AUTHORITY_EVIDENCE_REQUIRED");
    return {
      kind,
      membershipId: uuid(v.membershipId),
      organizationId: uuid(v.organizationId),
      role,
      storeMode,
      storeIds,
      moduleMode,
      moduleIds: modules,
      authorityEvidence,
    };
  }
  return fail();
}
export function parseBackfillManifest(value: unknown): BackfillManifest {
  const v = object(value, [
    "version",
    "mode",
    "target",
    "actorUserId",
    "reason",
    "evidenceReference",
    "accounts",
    "groups",
    "ownership",
  ]);
  if (v.version !== 1) return fail();
  const mode = choice(v.mode, ["initial", "incremental", "block"]);
  const accounts = unique(
    list(v.accounts, (x): BackfillManifest["accounts"][number] => {
      const a = object(x, ["userId", "expected", "target"]);
      const e = object(a.expected, [
        "email",
        "isActive",
        "accessRevision",
        "authorizationVersion",
        "sourceFactsHash",
        "dbac",
      ]);
      const authorizationVersion = integer(e.authorizationVersion);
      if (authorizationVersion !== 1 && authorizationVersion !== 2)
        return fail();
      const target = accountTarget(a.target);
      if (mode === "block" ? target.kind !== "block" : target.kind === "block")
        return fail();
      return {
        userId: integer(a.userId),
        expected: {
          email: email(e.email),
          isActive: boolean(e.isActive),
          accessRevision: integer(e.accessRevision),
          authorizationVersion,
          sourceFactsHash: digest(e.sourceFactsHash),
          dbac: e.dbac === null ? null : choice(e.dbac, ["read", "manage"]),
        },
        target,
      };
    }),
    (a) => a.userId,
  ).sort((a, b) => a.userId - b.userId);
  if (!accounts.length) return fail();
  unique(accounts, (a) => a.expected.email);
  unique(
    accounts.filter((a) => a.target.kind === "staff"),
    (a) => (a.target.kind === "staff" ? a.target.profileId : ""),
  );
  unique(
    accounts.filter((a) => a.target.kind === "membership"),
    (a) => (a.target.kind === "membership" ? a.target.membershipId : ""),
  );
  const groups = unique(
    list(v.groups, (x) => {
      const g = object(x, [
        "legacyFranchiseeId",
        "expectedName",
        "sourceFactsHash",
        "classification",
        "organizationId",
        "organizationName",
        "approvals",
      ]);
      const classification = choice(g.classification, [
        "business",
        "corporate_scope",
        "deferred",
      ]);
      const approvals = unique(
        list(g.approvals, (x) => {
          const a = object(x, ["brandKey", "moduleId"]);
          const brandKey = brand(a.brandKey);
          const id = moduleId(a.moduleId, true);
          if (ACCESS_MANIFEST[id].readiness[brandKey] !== "ready")
            return fail("MODULE_NOT_READY_FOR_BRAND");
          return { brandKey, moduleId: id };
        }),
        (a) => `${a.brandKey}:${a.moduleId}`,
      ).sort((a, b) =>
        `${a.brandKey}:${a.moduleId}`.localeCompare(
          `${b.brandKey}:${b.moduleId}`,
        ),
      );
      if (
        classification !== "business" &&
        (g.organizationId !== null ||
          g.organizationName !== null ||
          approvals.length)
      )
        return fail(
          classification === "deferred"
            ? "DEFERRED_GROUP_CANNOT_GRANT_ACCESS"
            : "VISIBILITY_IS_NOT_OWNERSHIP",
        );
      return {
        legacyFranchiseeId: integer(g.legacyFranchiseeId),
        expectedName: text(g.expectedName),
        sourceFactsHash: digest(g.sourceFactsHash),
        classification,
        organizationId:
          classification === "business" ? uuid(g.organizationId) : null,
        organizationName:
          classification === "business" ? text(g.organizationName) : null,
        approvals,
      };
    }),
    (g) => g.legacyFranchiseeId,
  ).sort((a, b) => a.legacyFranchiseeId - b.legacyFranchiseeId);
  unique(
    groups.filter((g) => g.organizationId),
    (g) => g.organizationId,
  );
  const ownership = unique(
    list(v.ownership, (x) => {
      const o = object(x, [
        "periodId",
        "storeId",
        "expected",
        "organizationId",
        "isCurrent",
        "startDate",
        "endDateExclusive",
        "evidence",
      ]);
      const e = object(o.expected, [
        "brandKey",
        "storeKey",
        "ownerFranchiseeId",
        "ownershipRevision",
      ]);
      const isCurrent = boolean(o.isCurrent);
      const startDate = date(o.startDate),
        endDateExclusive = date(o.endDateExclusive);
      if (
        isCurrent ? endDateExclusive !== null : !startDate || !endDateExclusive
      )
        return fail("DATED_FORMER_OWNERSHIP_REQUIRED");
      if (startDate && endDateExclusive && startDate >= endDateExclusive)
        return fail();
      return {
        periodId: uuid(o.periodId),
        storeId: integer(o.storeId),
        expected: {
          brandKey: brand(e.brandKey),
          storeKey: text(e.storeKey, 100),
          ownerFranchiseeId:
            e.ownerFranchiseeId === null ? null : integer(e.ownerFranchiseeId),
          ownershipRevision: integer(e.ownershipRevision, 0),
        },
        organizationId: uuid(o.organizationId),
        isCurrent,
        startDate,
        endDateExclusive,
        evidence: text(o.evidence, 2000),
      };
    }),
    (o) => o.periodId,
  ).sort(
    (a, b) =>
      a.storeId - b.storeId ||
      (a.startDate ?? "").localeCompare(b.startDate ?? "") ||
      a.periodId.localeCompare(b.periodId),
  );
  if (mode === "block" && (groups.length || ownership.length)) return fail();
  // Incremental account translation reuses current ownership and existing
  // verified history. Ownership changes require their own reviewed operation.
  if (mode === "incremental" && ownership.length)
    return fail("INCREMENTAL_OWNERSHIP_CHANGES_FORBIDDEN");
  return {
    version: 1,
    mode,
    target: parseBackfillTarget(v.target),
    actorUserId: integer(v.actorUserId),
    reason: text(v.reason, 2000),
    evidenceReference: text(v.evidenceReference, 2000),
    accounts,
    groups,
    ownership,
  };
}
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}
export function backfillHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
