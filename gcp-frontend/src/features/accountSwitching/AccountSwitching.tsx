import { useEffect, useRef, useState, useId, type ReactNode } from "react";
import { useRouter } from "next/router";
import { Alert, Button, Dropdown, Form, Spinner } from "react-bootstrap";
import {
  accessFetch,
  ACT_AS_EVENT,
  canonicalAccountId,
  currentAccountAuthority,
  parseImpersonation,
  readActAsUser,
  storeActAsUser,
  accountNavigationPending,
  type AccountAuthority,
} from "@/src/lib/access/client";

type DirectoryAccount = {
  id: number;
  email: string;
  displayName: string;
  isActive: boolean;
  authorizationVersion: number;
  canSwitch: boolean;
  unavailableReason?: string;
};
function parseDirectory(value: unknown): {
  accounts: DirectoryAccount[];
  nextCursor: string | null;
} {
  const data = value as { accounts?: DirectoryAccount[]; nextCursor?: unknown };
  if (
    !data ||
    !Array.isArray(data.accounts) ||
    !(data.nextCursor === null || typeof data.nextCursor === "string") ||
    data.accounts.some(
      (account) =>
        !account ||
        canonicalAccountId(account.id) !== account.id ||
        typeof account.email !== "string" ||
        !account.email ||
        typeof account.displayName !== "string" ||
        typeof account.isActive !== "boolean" ||
        ![1, 2].includes(account.authorizationVersion) ||
        typeof account.canSwitch !== "boolean" ||
        (account.unavailableReason !== undefined &&
          typeof account.unavailableReason !== "string"),
    )
  )
    throw new Error("Account search is unavailable.");
  return {
    accounts: data.accounts,
    nextCursor: data.nextCursor as string | null,
  };
}
export async function returnToOwnAccount(): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    await accessFetch("/api/access/impersonation/stop", {
      method: "POST",
      credentials: "include",
      signal: controller.signal,
    });
  } catch {
    /* Explicit exit must remain possible when the target or connection fails. */
  } finally {
    clearTimeout(timeout);
    storeActAsUser(null);
    window.location.assign("/app/analytics");
  }
}
export function useAccountAuthority() {
  const [authority, setAuthority] = useState<AccountAuthority | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [navigating, setNavigating] = useState(false);
  useEffect(() => {
    const update = () => {
      setTarget(readActAsUser());
      setAuthority(currentAccountAuthority());
      setNavigating(accountNavigationPending());
      setReady(true);
    };
    update();
    window.addEventListener(ACT_AS_EVENT, update);
    return () => window.removeEventListener(ACT_AS_EVENT, update);
  }, []);
  return { authority, target, ready, navigating };
}
export function SwitchAccountControl() {
  const controlId = useId();
  const { authority } = useAccountAuthority();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [accounts, setAccounts] = useState<DirectoryAccount[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !authority?.canSwitchAccounts) return;
    const controller = new AbortController();
    setBusy(true);
    setError(null);
    setAccounts([]);
    const timer = setTimeout(() => {
      const search = new URLSearchParams({ q: query.trim(), limit: "20" });
      if (cursor) search.set("cursor", cursor);
      void accessFetch(`/api/access/admin/accounts?${search}`, {
        credentials: "include",
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error("Account search is unavailable.");
          return parseDirectory(await response.json());
        })
        .then((data) => {
          if (!controller.signal.aborted) {
            setAccounts(data.accounts);
            setNextCursor(data.nextCursor);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setError("Account search is unavailable. Try again.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, cursor, authority?.canSwitchAccounts]);
  if (!authority?.canSwitchAccounts) return null;
  const start = async (account: DirectoryAccount) => {
    if (!account.canSwitch || switching !== null) return;
    setSwitching(account.id);
    setError(null);
    try {
      const response = await accessFetch("/api/access/impersonation/start", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUserId: account.id }),
      });
      if (!response.ok) throw new Error("Unable to switch to this account.");
      const data = await response.json();
      parseImpersonation(data.impersonation, account.id);
      storeActAsUser(account.id);
      window.location.assign("/app/analytics");
    } catch {
      setError(
        "Unable to switch to this account. Your current account is unchanged.",
      );
      setSwitching(null);
    }
  };
  return (
    <Dropdown show={open} onToggle={setOpen} autoClose="outside">
      <Dropdown.Toggle
        variant="outline-secondary"
        size="sm"
        id={`switch-account-${controlId}`}
        aria-label="Switch account"
      >
        Switch account
      </Dropdown.Toggle>
      <Dropdown.Menu
        align="end"
        className="p-3"
        style={{ width: 340, maxWidth: "calc(100vw - 24px)" }}
      >
        <Form.Label htmlFor={`account-search-${controlId}`}>
          Find an account
        </Form.Label>
        <Form.Control
          id={`account-search-${controlId}`}
          type="search"
          value={query}
          maxLength={200}
          placeholder="Name or email"
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(null);
          }}
        />
        <p className="small text-muted mt-2">
          Actions use the selected account’s permissions. Your administrator
          identity is recorded.
        </p>
        {error && <Alert variant="danger">{error}</Alert>}
        {busy ? (
          <div role="status">
            <Spinner size="sm" /> Searching accounts…
          </div>
        ) : (
          <div style={{ maxHeight: 320, overflowY: "auto" }}>
            {accounts.map((account) => (
              <Button
                key={account.id}
                variant="link"
                className="text-start w-100 mb-1"
                disabled={!account.canSwitch || switching !== null}
                onClick={() => void start(account)}
              >
                <strong className="d-block">
                  {account.displayName || account.email}
                </strong>
                <span className="d-block small">{account.email}</span>
                {!account.canSwitch && (
                  <span className="d-block small text-muted">
                    {account.unavailableReason || "Unavailable"}
                  </span>
                )}
              </Button>
            ))}
            {!accounts.length && !error && (
              <p className="small mb-0">No matching accounts.</p>
            )}
          </div>
        )}
        {nextCursor && !busy && (
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={() => setCursor(nextCursor)}
          >
            More accounts
          </Button>
        )}
      </Dropdown.Menu>
    </Dropdown>
  );
}
export function ActingAccountBoundary({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { authority, target, ready, navigating } = useAccountAuthority();
  const [exiting, setExiting] = useState(false);
  const banner = useRef<HTMLDivElement>(null);
  const active = target !== null;
  useEffect(() => {
    if (active && !authority && !navigating)
      void accessFetch("/api/auth/me", { credentials: "include" }).catch(
        () => {},
      );
  }, [active, authority, navigating]);
  useEffect(() => {
    const root = document.documentElement;
    if (!active) {
      delete root.dataset.actAsActive;
      root.style.removeProperty("--act-as-height");
      return;
    }
    root.dataset.actAsActive = "true";
    const update = () =>
      root.style.setProperty(
        "--act-as-height",
        `${banner.current?.getBoundingClientRect().height ?? 80}px`,
      );
    update();
    const observer = new ResizeObserver(update);
    if (banner.current) observer.observe(banner.current);
    return () => {
      observer.disconnect();
      delete root.dataset.actAsActive;
      root.style.removeProperty("--act-as-height");
    };
  }, [active]);
  const credentialPage =
    router.pathname === "/" ||
    router.pathname === "/invite" ||
    /password|signup|sign-up/.test(router.pathname);
  const exit = () => {
    setExiting(true);
    void returnToOwnAccount();
  };
  return (
    <>
      {active && (
        <div ref={banner} className="acting-account-banner" role="status">
          <div>
            <strong>Acting as {authority?.email || `account ${target}`}</strong>{" "}
            — actions use this account’s permissions.
            {authority?.impersonation ? (
              <span className="d-block small">
                Administrator: {authority.impersonation.actor.email}
              </span>
            ) : (
              <span className="d-block small">
                Account access is being checked. If unavailable, return to your
                account.
              </span>
            )}
          </div>
          <Button size="sm" variant="dark" disabled={exiting} onClick={exit}>
            {exiting ? "Returning…" : "Return to my account"}
          </Button>
        </div>
      )}
      {navigating ? (
        <div className="p-4" role="status">
          Switching account…
        </div>
      ) : credentialPage && (!ready || active) ? (
        <div
          className="container py-5"
          style={{
            paddingTop: active
              ? "calc(var(--act-as-height, 80px) + 32px)"
              : undefined,
          }}
        >
          {active
            ? "Return to your account to manage sign-in or invitation setup."
            : "Checking account…"}
        </div>
      ) : (
        children
      )}
      <style jsx global>{`
        .acting-account-banner {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          z-index: 2000;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          padding: 10px 20px;
          background: #ffdc8a;
          color: #29210f;
          border-bottom: 1px solid #bc9237;
          font-size: 14px;
        }
        .acting-account-banner > div {
          min-width: 0;
          overflow-wrap: anywhere;
          flex: 1;
        }
        .acting-account-banner .btn {
          flex-shrink: 0;
        }
        html[data-act-as-active] .app-header,
        html[data-act-as-active] .main-sidebar-header {
          top: var(--act-as-height, 80px) !important;
        }
        html[data-act-as-active] .app-sidebar {
          top: var(--act-as-height, 80px) !important;
          height: calc(100vh - var(--act-as-height, 80px)) !important;
        }
        @media (min-width: 992px) {
          html[data-act-as-active] .main-content.app-content {
            margin-block-start: calc(
              4.25rem + var(--act-as-height, 80px)
            ) !important;
          }
        }
        @media (max-width: 991.98px) {
          html[data-act-as-active] .main-content.app-content {
            margin-block-start: var(--act-as-height, 80px) !important;
          }
          .acting-account-banner {
            padding: 8px 12px;
            flex-wrap: wrap;
          }
        }
      `}</style>
    </>
  );
}
