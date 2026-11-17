import { ACCESS_MANIFEST } from "./manifest";
import type { MembershipRole } from "./types";

export class AccessManagementError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 503,
    public readonly code: string,
  ) {
    super(code);
  }
}
export const badInput = (): never => {
  throw new AccessManagementError(400, "invalid_access_request");
};
export const forbidden = (): never => {
  throw new AccessManagementError(403, "access_denied");
};
export function object(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return badInput();
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    return badInput();
  return input;
}
export function text(value: unknown, maximum = 200): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > maximum
  )
    return badInput();
  return value.trim();
}
export function uuid(value: unknown): string {
  const id = text(value, 36).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      id,
    )
  )
    return badInput();
  return id;
}
export function integer(value: unknown, minimum = 1): number {
  if (typeof value === "string" && !/^\d+$/.test(value)) return badInput();
  if (typeof value !== "number" && typeof value !== "string") return badInput();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) return badInput();
  return parsed;
}
export function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") return badInput();
  return value;
}
export function choice<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T {
  if (typeof value !== "string" || !allowed.includes(value as T))
    return badInput();
  return value as T;
}
export function list<T>(
  value: unknown,
  parse: (item: unknown) => T,
  maximum = 5000,
): T[] {
  if (!Array.isArray(value) || value.length > maximum) return badInput();
  const result = value.map(parse);
  if (new Set(result).size !== result.length) return badInput();
  return result;
}
export function date(value: unknown): string {
  const parsed = text(value, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed) ||
    Number.isNaN(Date.parse(parsed)) ||
    new Date(parsed).toISOString().slice(0, 10) !== parsed
  )
    return badInput();
  return parsed;
}
export function email(value: unknown): string {
  const parsed = text(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(parsed)) return badInput();
  return parsed;
}
export function moduleId(value: unknown): keyof typeof ACCESS_MANIFEST {
  const parsed = text(value, 80);
  if (!Object.hasOwn(ACCESS_MANIFEST, parsed)) return badInput();
  return parsed as keyof typeof ACCESS_MANIFEST;
}
export function expectedRevision(actual: unknown, expected: unknown): void {
  if (Number(actual ?? 0) !== integer(expected, 0)) {
    throw new AccessManagementError(409, "access_revision_conflict");
  }
}
export type MembershipProposal = {
  role: MembershipRole;
  storeMode: "selected" | "all_eligible";
  moduleMode: "selected" | "all_approved";
  selectedStoreIds: number[];
  selectedModuleIds: string[];
};
export const proposalFields = [
  "role",
  "storeMode",
  "moduleMode",
  "selectedStoreIds",
  "selectedModuleIds",
] as const;
export function membershipProposal(
  input: Record<string, unknown>,
): MembershipProposal {
  const role = choice(input.role, ["owner", "admin", "viewer"] as const);
  const storeMode = choice(input.storeMode, [
    "selected",
    "all_eligible",
  ] as const);
  const moduleMode = choice(input.moduleMode, [
    "selected",
    "all_approved",
  ] as const);
  const selectedStoreIds = list(input.selectedStoreIds, (item) =>
    integer(item),
  );
  const selectedModuleIds = list(input.selectedModuleIds, moduleId, 100);
  if (
    (role !== "viewer" &&
      (storeMode !== "all_eligible" || moduleMode !== "all_approved")) ||
    (storeMode === "all_eligible" && selectedStoreIds.length) ||
    (moduleMode === "all_approved" && selectedModuleIds.length)
  )
    return badInput();
  return { role, storeMode, moduleMode, selectedStoreIds, selectedModuleIds };
}

export type StaffProposal = {
  profileKind: "corporate_viewer" | "custom_staff";
  brandMode: "all" | "selected";
  brandKeys: string[];
  moduleGrants: {
    moduleId: keyof typeof ACCESS_MANIFEST;
    action: "read" | "export";
  }[];
  dbacAccess: "read" | "manage" | null;
};
export const staffProposalFields = [
  "profileKind",
  "brandMode",
  "brandKeys",
  "moduleGrants",
  "dbacAccess",
] as const;
export function staffProposal(input: Record<string, unknown>): StaffProposal {
  const profileKind = choice(input.profileKind, [
    "corporate_viewer",
    "custom_staff",
  ] as const);
  const brandMode = choice(input.brandMode, ["all", "selected"] as const);
  const brandKeys = list(input.brandKeys, (item) => text(item, 80), 100);
  if (brandMode === "all" && brandKeys.length) return badInput();
  const moduleGrants = list(
    input.moduleGrants,
    (item) => {
      const grant = object(item, ["moduleId", "action"]);
      const id = moduleId(grant.moduleId);
      const action = choice(grant.action, ["read", "export"] as const);
      if (
        !ACCESS_MANIFEST[id].corporateEligible ||
        !ACCESS_MANIFEST[id].actions.includes(action)
      )
        return forbidden();
      return { moduleId: id, action };
    },
    100,
  );
  if (
    new Set(moduleGrants.map((grant) => `${grant.moduleId}:${grant.action}`))
      .size !== moduleGrants.length
  )
    return badInput();
  const dbacAccess =
    input.dbacAccess === null
      ? null
      : choice(input.dbacAccess, ["read", "manage"] as const);
  return { profileKind, brandMode, brandKeys, moduleGrants, dbacAccess };
}
