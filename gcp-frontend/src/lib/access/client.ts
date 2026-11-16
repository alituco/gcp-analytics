export type AccessContextOption = {
  key: string;
  label: string;
  kind: "account" | "platform" | "staff" | "organization" | "dbac";
  role: string;
};
export type AccessView = {
  version: 2;
  contexts: AccessContextOption[];
  selectedContext: string | null;
  effectiveModulesByBrand: Record<string, string[]>;
  canManagePlatform: boolean;
  canManageTeam: boolean;
  managementOrganizations?: Array<{
    id: string;
    label: string;
    role: "owner" | "admin";
  }>;
};

export const BRAND_CHANGE_EVENT = "dashboard-brand-changed";
const CONTEXT_KEY = "dashboard-access-context-v2";
let accessGeneration = 0;
export function accessRoleLabel(access: AccessView | undefined): string | null {
  if (access?.selectedContext === "account") {
    if (access.canManagePlatform) return "Platform Admin";
    if (access.canManageTeam) return "Team manager";
    if (access.contexts.some((value) => value.kind === "staff"))
      return "Corporate Viewer";
    if (access.contexts.length === 1 && access.contexts[0].kind === "dbac")
      return "DBAC access";
    return "Viewer";
  }
  const context = access?.contexts.find(
    (value) => value.key === access.selectedContext,
  );
  if (!context) return null;
  if (context.kind === "dbac") return "DBAC access";
  return (
    (
      {
        platform_admin: "Platform Admin",
        corporate_viewer: "Corporate Viewer",
        owner: "Franchisee Owner",
        admin: "Franchisee Admin",
        viewer: "Franchisee Viewer",
      } as Record<string, string>
    )[context.role] ?? "Member"
  );
}
const CONTEXT_PATTERN =
  /^(?:account|platform|staff|dbac|organization:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

export function readAccessContext(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.sessionStorage.getItem(CONTEXT_KEY);
    return value && CONTEXT_PATTERN.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** Clear authentication-bound UI state without selecting a business scope. */
export function storeAccessContext(context: string | null): void {
  if (typeof window === "undefined") return;
  if (context !== null && context !== "account")
    throw new Error("Invalid access context");
  accessGeneration++;
  if (context === null) window.sessionStorage.removeItem(CONTEXT_KEY);
  else window.sessionStorage.setItem(CONTEXT_KEY, context);
}

/** Migrate tab preferences; permissions always come from the account response. */
export function enterAccountAccess(): void {
  if (typeof window === "undefined") return;
  const previous = readAccessContext();
  const brand = readSelectedBrand();
  const keep = accessBrandStorageKey("account");
  const keys = Array.from(
    { length: window.sessionStorage.length },
    (_, index) => window.sessionStorage.key(index),
  );
  for (const key of keys) {
    if (key?.startsWith("dashboard-access-brand:") && key !== keep)
      window.sessionStorage.removeItem(key);
  }
  window.sessionStorage.setItem(CONTEXT_KEY, "account");
  if (previous !== "account" && brand)
    window.sessionStorage.setItem(keep, brand);
}

export function accessBrandStorageKey(
  context: string | null = readAccessContext(),
): string {
  return context ? `dashboard-access-brand:${context}` : "selectedBrand";
}

export function readSelectedBrand(): string | null {
  if (typeof window === "undefined") return null;
  const context = readAccessContext();
  return context
    ? window.sessionStorage.getItem(accessBrandStorageKey(context))
    : window.localStorage.getItem("selectedBrand");
}

export function storeSelectedBrand(brand: string | null): void {
  if (typeof window === "undefined") return;
  const context = readAccessContext();
  const storage = context ? window.sessionStorage : window.localStorage;
  const key = accessBrandStorageKey(context);
  const previous = storage.getItem(key);
  if (brand) storage.setItem(key, brand);
  else storage.removeItem(key);
  if (previous !== brand) window.dispatchEvent?.(new Event(BRAND_CHANGE_EVENT));
}

export function parseAccessView(raw: unknown): AccessView | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object")
    throw new Error("Invalid access response");
  const v = raw as AccessView;
  if (
    v.version !== 2 ||
    !Array.isArray(v.contexts) ||
    !v.effectiveModulesByBrand ||
    typeof v.effectiveModulesByBrand !== "object" ||
    typeof v.canManagePlatform !== "boolean" ||
    typeof v.canManageTeam !== "boolean"
  )
    throw new Error("Invalid access response");
  if (
    v.selectedContext !== null &&
    (typeof v.selectedContext !== "string" ||
      !CONTEXT_PATTERN.test(v.selectedContext))
  )
    throw new Error("Invalid access response");
  if (
    v.contexts.some(
      (c) =>
        !c ||
        typeof c.key !== "string" ||
        !CONTEXT_PATTERN.test(c.key) ||
        typeof c.label !== "string" ||
        !["account", "platform", "staff", "organization", "dbac"].includes(
          c.kind,
        ) ||
        typeof c.role !== "string",
    )
  )
    throw new Error("Invalid access response");
  if (
    Object.values(v.effectiveModulesByBrand).some(
      (modules) =>
        !Array.isArray(modules) || modules.some((id) => typeof id !== "string"),
    )
  )
    throw new Error("Invalid access response");
  if (
    v.managementOrganizations !== undefined &&
    (!Array.isArray(v.managementOrganizations) ||
      v.managementOrganizations.some(
        (org) =>
          !org ||
          typeof org.id !== "string" ||
          !CONTEXT_PATTERN.test(`organization:${org.id}`) ||
          typeof org.label !== "string" ||
          !["owner", "admin"].includes(org.role),
      ))
  )
    throw new Error("Invalid access response");
  return v;
}

/** Reporting uses the account scope; stale workspace headers never narrow or widen it. */
export async function accessFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  if (typeof window === "undefined") return fetch(input, init);
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    window.location.origin,
  );
  if (
    url.origin !== window.location.origin ||
    !url.pathname.startsWith("/api/")
  )
    return fetch(input, init);
  const generation = accessGeneration;
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.delete("X-Access-Context");
  const response = await fetch(input, { ...init, headers });
  if (accessGeneration !== generation)
    throw new DOMException("Account access changed", "AbortError");
  return response;
}
