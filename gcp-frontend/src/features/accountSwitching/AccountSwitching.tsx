import { useEffect, useRef, useState, useId, type ReactNode } from "react";
import { useRouter } from "next/router";
import { Button, Modal, Spinner } from "react-bootstrap";
import {
  accountInitials,
  nextAccountIndex,
  parseDirectory,
  type DirectoryAccount,
} from "./model";
import styles from "./AccountSwitching.module.css";
import {
  accessFetch,
  ACT_AS_EVENT,
  currentAccountAuthority,
  parseImpersonation,
  readActAsUser,
  storeActAsUser,
  accountNavigationPending,
  type AccountAuthority,
} from "@/src/lib/access/client";

const unavailableLabels: Record<string, string> = {
  self: "Your account",
  inactive: "Disabled",
  access_unavailable: "Access unavailable",
};

function EyeIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

// Results and pending switches belong to the real administrator AND the current
// effective account. Revalidation failures must invalidate both immediately.
function authorityKey(
  authority: AccountAuthority | null,
  target: string | null,
) {
  if (!authority?.canSwitchAccounts) return null;
  const actor = authority.impersonation?.actor.email || authority.email;
  return actor ? `${actor}:${target || "self"}` : null;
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
  const { authority, target } = useAccountAuthority();
  const context = authorityKey(authority, target);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [accounts, setAccounts] = useState<DirectoryAccount[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(-1);
  const [shortcut, setShortcut] = useState("Ctrl J");
  const searchInput = useRef<HTMLInputElement>(null);
  const resultRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const currentContext = useRef(context);
  const switchingRef = useRef<number | null>(null);
  currentContext.current = context;
  const stillAuthorized = (expected: string | null) =>
    expected !== null &&
    currentContext.current === expected &&
    authorityKey(currentAccountAuthority(), readActAsUser()) === expected;

  useEffect(() => {
    setShortcut(/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ J" : "Ctrl J");
  }, []);

  useEffect(() => {
    // Never retain another administrator's search or a now-unavailable target.
    setOpen(false);
    setQuery("");
    setAccounts([]);
    setCursor(null);
    setNextCursor(null);
    setSelected(-1);
    setError(null);
    setSwitching(null);
    switchingRef.current = null;
  }, [context]);

  useEffect(() => {
    if (!context) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "j" ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.repeat ||
        event.isComposing ||
        !stillAuthorized(context)
      )
        return;
      event.preventDefault();
      if (switchingRef.current === null) setOpen((value) => !value);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [context]);

  useEffect(() => {
    if (!open || !context) return;
    const controller = new AbortController();
    setBusy(true);
    setError(null);
    setAccounts([]);
    setNextCursor(null);
    setSelected(-1);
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
          if (!controller.signal.aborted && stillAuthorized(context)) {
            setAccounts(data.accounts);
            setNextCursor(data.nextCursor);
            setSelected(nextAccountIndex(data.accounts, -1, 1));
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && stillAuthorized(context))
            setError("Account search is unavailable. Try again.");
        })
        .finally(() => {
          if (!controller.signal.aborted && stillAuthorized(context))
            setBusy(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, cursor, context]);

  useEffect(() => {
    resultRefs.current[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  if (!context) return null;
  const start = async (account: DirectoryAccount) => {
    if (
      !account.canSwitch ||
      switchingRef.current !== null ||
      !stillAuthorized(context)
    )
      return;
    switchingRef.current = account.id;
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
      const impersonation = parseImpersonation(data.impersonation, account.id);
      const actorEmail =
        authority?.impersonation?.actor.email || authority?.email;
      if (!stillAuthorized(context) || impersonation.actor.email !== actorEmail)
        throw new Error("Account access changed.");
      storeActAsUser(account.id);
      window.location.assign("/app/analytics");
    } catch {
      if (stillAuthorized(context)) {
        setError(
          "Unable to switch to this account. Your current account is unchanged.",
        );
        setSwitching(null);
        switchingRef.current = null;
      }
    }
  };
  const close = () => {
    if (switchingRef.current === null) setOpen(false);
  };
  const listId = `account-results-${controlId}`;
  const selectedId =
    selected < 0 ? undefined : `account-option-${controlId}-${selected}`;
  return (
    <>
      <button
        type="button"
        className={styles.headerButton}
        aria-label="View as"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+J Meta+J"
        onClick={() => setOpen(true)}
      >
        <EyeIcon />
        <span>View as…</span>
        <kbd className={styles.keycap} aria-hidden="true">
          {shortcut}
        </kbd>
      </button>
      <Modal
        show={open}
        onHide={close}
        onEntered={() => searchInput.current?.focus()}
        keyboard={switching === null}
        backdrop={switching === null ? true : "static"}
        dialogClassName={styles.dialog}
        contentClassName={styles.content}
        aria-labelledby={`account-title-${controlId}`}
        aria-describedby={`account-description-${controlId}`}
      >
        <h2 id={`account-title-${controlId}`} className="visually-hidden">
          View as another account
        </h2>
        <div className={styles.search}>
          <EyeIcon />
          <label
            className="visually-hidden"
            htmlFor={`account-search-${controlId}`}
          >
            Find an account
          </label>
          <input
            ref={searchInput}
            className={styles.searchInput}
            id={`account-search-${controlId}`}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={selectedId}
            aria-busy={busy}
            value={query}
            maxLength={200}
            autoComplete="off"
            placeholder="View as… name or email"
            disabled={switching !== null}
            onChange={(event) => {
              setQuery(event.target.value);
              setAccounts([]);
              setSelected(-1);
              setNextCursor(null);
              setCursor(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setSelected(
                  nextAccountIndex(
                    accounts,
                    selected,
                    event.key === "ArrowDown" ? 1 : -1,
                  ),
                );
              } else if (event.key === "Enter" && accounts[selected]) {
                event.preventDefault();
                void start(accounts[selected]);
              }
            }}
          />
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close account search"
            onClick={close}
            disabled={switching !== null}
          >
            <span className={styles.keycap}>esc</span>
          </button>
        </div>
        {error && (
          <div className={styles.error} role="alert">
            {error}
          </div>
        )}
        <div
          id={listId}
          className={styles.results}
          role="listbox"
          aria-label="Accounts"
          aria-busy={busy}
        >
          {!busy && accounts.length > 0 && (
            <div className={styles.resultLabel} aria-hidden="true">
              {query.trim() ? "Matching accounts" : "Accounts"}
            </div>
          )}
          {!busy &&
            accounts.map((account, index) => (
              <button
                key={account.id}
                ref={(node) => {
                  resultRefs.current[index] = node;
                }}
                id={`account-option-${controlId}-${index}`}
                type="button"
                role="option"
                aria-selected={selected === index}
                className={`${styles.result} ${selected === index ? styles.selected : ""}`}
                disabled={!account.canSwitch || switching !== null}
                onFocus={() => setSelected(index)}
                onMouseMove={() => {
                  if (account.canSwitch) setSelected(index);
                }}
                onClick={() => void start(account)}
              >
                <span className={styles.avatar} aria-hidden="true">
                  {accountInitials(account)}
                </span>
                <span className={styles.person}>
                  <strong>{account.displayName.trim() || account.email}</strong>
                  {account.displayName.trim() &&
                    account.displayName.trim().toLowerCase() !==
                      account.email.trim().toLowerCase() && (
                      <small>{account.email}</small>
                    )}
                  {!account.canSwitch && (
                    <small>
                      {unavailableLabels[account.unavailableReason ?? ""] ??
                        "Unavailable"}
                    </small>
                  )}
                </span>
                {switching === account.id && (
                  <Spinner size="sm" aria-label="Switching account" />
                )}
              </button>
            ))}
        </div>
        {busy ? (
          <div className={styles.state} role="status">
            <Spinner size="sm" /> Searching accounts…
          </div>
        ) : !accounts.length && !error ? (
          <div className={styles.state} role="status">
            No matching accounts.
          </div>
        ) : null}
        {nextCursor && !busy && (
          <button
            type="button"
            className={styles.moreButton}
            disabled={switching !== null}
            onClick={() => {
              setAccounts([]);
              setSelected(-1);
              setCursor(nextCursor);
              searchInput.current?.focus();
            }}
          >
            More accounts
          </button>
        )}
        <div id={`account-description-${controlId}`} className={styles.footer}>
          <span>Actions use this account’s permissions.</span>
          <span>Changes are recorded under your administrator account.</span>
        </div>
      </Modal>
    </>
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
          <EyeIcon />
          <div className="acting-account-identity">
            <strong>Acting as {authority?.email || `account ${target}`}</strong>{" "}
            <span className="acting-account-permissions">
              — actions use this account’s permissions.
            </span>
            {authority?.impersonation ? (
              <span className="acting-account-administrator">
                Administrator: {authority.impersonation.actor.email}
              </span>
            ) : (
              <span className="d-block small">
                Account access is being checked. If unavailable, return to your
                account.
              </span>
            )}
          </div>
          <Button
            size="sm"
            variant="link"
            className="acting-account-exit"
            disabled={exiting}
            onClick={exit}
          >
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
          gap: 12px;
          padding: 8px 20px;
          min-height: 46px;
          background: #2a1f08;
          color: #eed9b5;
          border-bottom: 1px solid rgba(255, 179, 64, 0.35);
          font-size: 12px;
          line-height: 1.5;
        }
        .acting-account-banner > svg {
          flex: none;
          color: #ffb340;
        }
        .acting-account-identity {
          display: flex;
          flex-wrap: wrap;
          align-items: baseline;
          gap: 2px 6px;
          min-width: 0;
          overflow-wrap: anywhere;
          flex: 1;
        }
        .acting-account-identity strong {
          font-weight: 600;
          color: #ffe4b2;
        }
        .acting-account-administrator {
          color: #c7b38d;
          font-size: 11px;
        }
        .acting-account-banner .acting-account-exit {
          flex-shrink: 0;
          border: 1px solid rgba(255, 179, 64, 0.35);
          border-radius: 8px;
          padding: 5px 10px;
          background: transparent;
          color: #ffe4b2;
          font-size: 12px;
          text-decoration: none;
        }
        .acting-account-banner .acting-account-exit:hover,
        .acting-account-banner .acting-account-exit:focus-visible {
          background: rgba(255, 179, 64, 0.12);
          color: #fff1d7;
        }
        .acting-account-banner .acting-account-exit:focus-visible {
          outline: 2px solid #ffb340;
          outline-offset: 2px;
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
          .acting-account-administrator {
            flex-basis: 100%;
          }
        }
        @media (max-width: 575.98px) {
          .acting-account-banner > svg {
            display: none;
          }
          .acting-account-identity {
            flex-basis: 100%;
          }
        }
      `}</style>
    </>
  );
}
