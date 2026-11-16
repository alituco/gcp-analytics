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

export const AUTH_ME_EVENT = "dashboard-authenticated-user";
const pendingAuthReads = new Map<string, Promise<Response>>();

export const BRAND_CHANGE_EVENT = "dashboard-brand-changed";
const CONTEXT_KEY = "dashboard-access-context-v2";
let accessGeneration = 0;
const ACT_AS_KEY = "dashboard-act-as-user-v1";
export const ACT_AS_EVENT = "dashboard-acting-account-changed";
export type Impersonation = {
  active: true;
  mode: "full";
  actor: { id: number; email: string; displayName: string };
  targetUserId: number;
};
export type AccountAuthority = {
  canSwitchAccounts: boolean;
  impersonation?: Impersonation;
  email?: string;
};
let accountAuthority: AccountAuthority | null = null;
let navigationPending = false;
export function accountNavigationPending() {
  return navigationPending;
}
export function currentAccountAuthority() {
  return accountAuthority;
}
export function readActAsUser(): string | null {
  return typeof window === "undefined"
    ? null
    : window.sessionStorage.getItem(ACT_AS_KEY);
}
export function canonicalAccountId(value: unknown): number | null {
  const text = String(value ?? "");
  if (!/^[1-9][0-9]*$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) ? id : null;
}
export function parseImpersonation(
  value: unknown,
  expectedTarget: number,
): Impersonation {
  const data = value as Impersonation | undefined;
  if (
    !data ||
    data.active !== true ||
    data.mode !== "full" ||
    canonicalAccountId(data.targetUserId) !== expectedTarget ||
    !data.actor ||
    !canonicalAccountId(data.actor.id) ||
    typeof data.actor.email !== "string" ||
    !data.actor.email.trim() ||
    (data.actor.displayName !== null &&
      data.actor.displayName !== undefined &&
      typeof data.actor.displayName !== "string")
  )
    throw new Error(
      "Account switching is unavailable. Return to your account to continue.",
    );
  return {
    ...data,
    targetUserId: expectedTarget,
    actor: {
      id: Number(data.actor.id),
      email: data.actor.email,
      displayName: data.actor.displayName || data.actor.email,
    },
  };
}
export function storeActAsUser(id: number | null): void {
  if (typeof window === "undefined") return;
  if (id !== null && canonicalAccountId(id) !== id)
    throw new Error("Invalid target account");
  accessGeneration++;
  accountAuthority = null;
  navigationPending = true;
  const storage = window.sessionStorage;
  for (const key of Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  ))
    if (key?.startsWith("dashboard-access-brand:")) storage.removeItem(key);
  storage.removeItem(CONTEXT_KEY);
  if (id === null) storage.removeItem(ACT_AS_KEY);
  else storage.setItem(ACT_AS_KEY, String(id));
  window.dispatchEvent?.(new Event(ACT_AS_EVENT));
}
function validateAccountResponse(
  payload: unknown,
  target: string | null,
): void {
  const user = (payload as { user?: Record<string, unknown> })?.user;
  if (!user) throw new Error("Invalid account response");
  const expected = target === null ? null : canonicalAccountId(target);
  let impersonation: Impersonation | undefined;
  if (target !== null) {
    if (!expected || canonicalAccountId(user.id) !== expected)
      throw new Error(
        "Account switching is unavailable. Return to your account to continue.",
      );
    impersonation = parseImpersonation(user.impersonation, expected);
  } else if ((user.impersonation as { active?: unknown })?.active === true) {
    throw new Error("Unexpected acting account response");
  }
  accountAuthority = {
    canSwitchAccounts: user.canSwitchAccounts === true,
    impersonation,
    email: typeof user.email === "string" ? user.email : undefined,
  };
  window.dispatchEvent?.(new Event(ACT_AS_EVENT));
}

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
  const target = readActAsUser();
  if (target !== null && !canonicalAccountId(target))
    throw new Error(
      "Account switching is unavailable. Return to your account to continue.",
    );
  if (
    target !== null &&
    ((url.pathname.startsWith("/api/auth/") &&
      !["/api/auth/me", "/api/auth/brands", "/api/auth/config"].includes(
        url.pathname,
      )) ||
      url.pathname.startsWith("/api/access/enrollment") ||
      url.pathname === "/api/access/invitations/inspect")
  )
    throw new Error("Return to your account to manage sign-in.");
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.delete("X-Access-Context");
  const suppliedTarget = headers.get("X-Act-As-User");
  if (suppliedTarget !== null && suppliedTarget !== target)
    throw new Error("The acting account changed");
  headers.delete("X-Act-As-User");
  if (target !== null) headers.set("X-Act-As-User", target);
  const clearFailedAuth = () => {
    if (
      url.pathname !== "/api/auth/me" ||
      accessGeneration !== generation ||
      readActAsUser() !== target
    )
      return;
    const hadAuthority = accountAuthority !== null;
    accountAuthority = null;
    window.dispatchEvent?.(new CustomEvent(AUTH_ME_EVENT, { detail: {} }));
    if (hadAuthority) window.dispatchEvent?.(new Event(ACT_AS_EVENT));
  };
  const read = async () => {
    try {
      const response = await fetch(input, {
        ...init,
        headers,
        cache: "no-store",
      });
      if (accessGeneration !== generation || readActAsUser() !== target)
        throw new DOMException("Account access changed", "AbortError");
      if (url.pathname === "/api/auth/me" && !response.ok) {
        clearFailedAuth();
      } else if (url.pathname === "/api/auth/me") {
        const payload: unknown = await response.clone().json();
        if (accessGeneration !== generation || readActAsUser() !== target)
          throw new DOMException("Account access changed", "AbortError");
        parseAccessView(
          (payload as { user?: { access?: unknown } })?.user?.access,
        );
        validateAccountResponse(payload, target);
        window.dispatchEvent?.(
          new CustomEvent(AUTH_ME_EVENT, { detail: payload }),
        );
      }
      return response;
    } catch (error) {
      // Cancellation is not an authentication result. In particular, an old
      // account's aborted/failed request must not erase the new account's UI.
      if ((error as { name?: string })?.name !== "AbortError")
        clearFailedAuth();
      throw error;
    }
  };
  // Share only concurrent reads, never a cached permission response. Requests
  // with caller-owned cancellation remain independent.
  if (
    url.pathname !== "/api/auth/me" ||
    (init?.method ?? "GET").toUpperCase() !== "GET" ||
    init?.signal ||
    input instanceof Request
  )
    return read();
  const key = JSON.stringify([
    generation,
    target,
    url.href,
    init?.credentials,
    [...headers.entries()],
  ]);
  let pending = pendingAuthReads.get(key);
  if (!pending) {
    pending = read().finally(() => {
      pendingAuthReads.delete(key);
    });
    pendingAuthReads.set(key, pending);
  }
  const response = await pending;
  if (accessGeneration !== generation || readActAsUser() !== target)
    throw new DOMException("Account access changed", "AbortError");
  return response.clone();
}
