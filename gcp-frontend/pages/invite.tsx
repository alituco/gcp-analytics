import React, { useEffect, useRef, useState } from "react";
import Head from "next/head";
import { useRouter } from "next/router";
import { accessFetch, storeAccessContext } from "@/src/lib/access/client";
import {
  invitationFromFragment,
  invitationRequest,
  pendingInvitation,
  rememberInvitation,
} from "@/src/lib/access/invitationClient";
import {
  answerPasswordChallenge,
  newPasswordError,
  parsePasswordAuthResult,
  type PasswordChallenge,
} from "@/src/lib/auth/cognitoPassword";
import { logoutRedirect } from "@/src/lib/auth/authClient";

type Enrollment = {
  status:
    | "confirmation_required"
    | "password_and_mfa_required"
    | "redirect_required"
    | "in_progress"
    | "manual_reconciliation_required"
    | "completed";
  enrollmentId: string;
  expiresAt: string;
  resumed?: boolean;
};
const ENROLLMENT_KEY = "dashboard-invitation-enrollment";

export default function InvitationPage() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [hint, setHint] = useState("");
  const [existing, setExisting] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [accountMatches, setAccountMatches] = useState(false);
  const [nativeLink, setNativeLink] = useState(false);
  const [phase, setPhase] = useState<
    | "loading"
    | "choose"
    | "confirmation"
    | "password"
    | "signing-in"
    | "mfa"
    | "pending"
    | "blocked"
  >("loading");
  const [enrollmentId, setEnrollmentId] = useState("");
  const [enrollmentExpiresAt, setEnrollmentExpiresAt] = useState("");
  const [challenge, setChallenge] = useState<PasswordChallenge>();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const initialization = useRef<AbortController | null>(null);

  async function currentInvitation<T>(work: () => Promise<T>): Promise<T> {
    const scope = initialization.current;
    const result = await work();
    if (!scope || scope.signal.aborted || scope !== initialization.current)
      throw new DOMException("Invitation changed", "AbortError");
    return result;
  }
  function requestInvitation<T>(path: string, body: Record<string, unknown>) {
    const signal = initialization.current?.signal;
    return currentInvitation(() =>
      invitationRequest<T>(path, body, { signal }),
    );
  }

  useEffect(() => {
    if (!router.isReady) return;
    let disposed = false;
    let selectionKey: string | undefined;
    const initialize = (hashNavigation = false) => {
      const fromLink = invitationFromFragment(window.location.hash);
      // The fragment scrub triggers router events too; it is not a new invite.
      if (hashNavigation && !fromLink) return;
      const invitationToken = fromLink ?? pendingInvitation();
      const linking =
        new URLSearchParams(window.location.search).get("mode") ===
        "add-password";
      const nextKey = JSON.stringify([invitationToken, linking]);
      if (fromLink) rememberInvitation(fromLink);
      if (window.location.hash) {
        window.history.replaceState(
          window.history.state,
          "",
          window.location.pathname + window.location.search,
        );
        void router.replace(
          { pathname: router.pathname, query: router.query },
          undefined,
          { shallow: true, scroll: false },
        );
      }
      // Native and Next hash events can describe the same navigation.
      if (hashNavigation && nextKey === selectionKey) return;
      selectionKey = nextKey;
      initialization.current?.abort();
      const scope = new AbortController();
      initialization.current = scope;
      const isCurrent = () =>
        !disposed && !scope.signal.aborted && initialization.current === scope;
      setToken(invitationToken);
      setNativeLink(linking);
      setHint("");
      setExisting(false);
      setEmail(null);
      setAccountMatches(false);
      setEnrollmentId("");
      setEnrollmentExpiresAt("");
      setChallenge(undefined);
      setPassword("");
      setConfirmation("");
      setCode("");
      setError("");
      setBusy(false);
      setPhase("loading");
      void (async () => {
        try {
          const response = await accessFetch("/api/auth/me", {
            credentials: "include",
            cache: "no-store",
            signal: scope.signal,
          });
          const me = response.ok ? (await response.json()).user : null;
          if (!isCurrent()) return;
          setEmail(me?.email ?? null);
          const saved = window.sessionStorage.getItem(ENROLLMENT_KEY);
          if (saved) {
            const state = JSON.parse(saved);
            if (
              state.token === invitationToken &&
              state.linking === linking &&
              typeof state.enrollmentId === "string"
            ) {
              const authoritative = await requestInvitation<Enrollment>(
                "enrollment/state",
                { enrollmentId: state.enrollmentId },
              );
              if (!isCurrent()) return;
              if (authoritative.status === "completed") {
                finish();
                return;
              }
              setEnrollmentId(authoritative.enrollmentId);
              setEnrollmentExpiresAt(authoritative.expiresAt);
              if (authoritative.status === "confirmation_required")
                setPhase("confirmation");
              else if (authoritative.status === "password_and_mfa_required") {
                setPhase("password");
                if (
                  state.challenge &&
                  Date.parse(state.challenge.expiresAt) > Date.now()
                ) {
                  const parsed = parsePasswordAuthResult(state.challenge);
                  if (parsed.status === "challenge") {
                    setChallenge(parsed);
                    setPhase("mfa");
                  }
                }
              } else if (authoritative.status === "redirect_required") {
                setPhase("blocked");
                setError(
                  "This earlier account setup needs an administrator’s help. Please contact the person who invited you.",
                );
              } else if (authoritative.status === "in_progress") {
                setPhase("pending");
                setError(
                  "Account setup is still being checked. Check again in a moment.",
                );
              } else if (
                authoritative.status === "manual_reconciliation_required"
              ) {
                setPhase("blocked");
                setError(
                  "Account setup needs an administrator’s help before you can continue. Please contact the person who invited you.",
                );
              }
              return;
            }
          }
          if (linking) {
            if (!me)
              throw new Error("Sign in with Google before adding a password.");
            setPhase("choose");
          } else {
            if (!invitationToken)
              throw new Error(
                "Open the invitation link you received to continue.",
              );
            const details = await requestInvitation<{
              emailHint: string;
              existingAccount: boolean;
              currentAccount: {
                email: string;
                matchesInvitation: boolean;
              } | null;
            }>("invitations/inspect", { invitationToken });
            if (!isCurrent()) return;
            setHint(details.emailHint);
            setExisting(details.existingAccount);
            setEmail(details.currentAccount?.email ?? null);
            setAccountMatches(
              details.currentAccount?.matchesInvitation === true,
            );
            setPhase("choose");
          }
        } catch (failure) {
          if (isCurrent())
            setError(
              failure instanceof Error
                ? failure.message
                : "Unable to open this invitation.",
            );
        }
      })();
    };
    const onHashChange = () => initialize(true);
    initialize();
    window.addEventListener("hashchange", onHashChange);
    router.events.on("hashChangeComplete", onHashChange);
    return () => {
      disposed = true;
      initialization.current?.abort();
      window.removeEventListener("hashchange", onHashChange);
      router.events.off("hashChangeComplete", onHashChange);
    };
    // The listeners also cover same-document navigation after the page mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router.isReady, router.events, router.query.mode]);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    const scope = initialization.current;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure) {
      if (scope !== initialization.current || scope?.signal.aborted) return;
      setError(
        failure instanceof Error ? failure.message : "Please try again.",
      );
    } finally {
      if (scope === initialization.current && !scope?.signal.aborted)
        setBusy(false);
    }
  };
  function saveState(
    next: "confirmation" | "password" | "mfa" | "choose",
    id: string,
    expiresAt: string,
    nextChallenge?: PasswordChallenge,
  ) {
    window.sessionStorage.setItem(
      ENROLLMENT_KEY,
      JSON.stringify({
        token,
        linking: nativeLink,
        phase: next,
        enrollmentId: id,
        expiresAt,
        challenge: nextChallenge,
      }),
    );
    setEnrollmentId(id);
    setEnrollmentExpiresAt(expiresAt);
    setPhase(next);
    setCode("");
  }
  function finish() {
    setPassword("");
    setConfirmation("");
    rememberInvitation(null);
    window.sessionStorage.removeItem(ENROLLMENT_KEY);
    storeAccessContext(null);
    window.location.assign("/app/analytics");
  }
  async function beginPassword(
    id: string,
    expiresAt: string,
    candidate: string,
  ) {
    const scope = initialization.current;
    setPhase("signing-in");
    try {
      const raw = await requestInvitation<unknown>("enrollment/password", {
        enrollmentId: id,
        password: candidate,
        rememberMe: false,
      });
      const result = parsePasswordAuthResult(raw);
      if (result.status !== "challenge" || result.challenge !== "EMAIL_OTP")
        throw new Error(
          "Email verification could not start. Please contact your administrator.",
        );
      setChallenge(result);
      saveState("mfa", id, expiresAt, result);
    } catch (failure) {
      if (scope === initialization.current && !scope?.signal.aborted)
        setPhase("password");
      throw failure;
    } finally {
      if (scope === initialization.current && !scope?.signal.aborted) {
        setPassword("");
        setConfirmation("");
      }
    }
  }
  async function start() {
    const candidate = password;
    const message = newPasswordError(candidate, confirmation);
    if (message) throw new Error(message);
    const result = await requestInvitation<Enrollment>(
      nativeLink ? "enrollment/native-link" : "enrollment/start",
      nativeLink
        ? { password: candidate }
        : {
            invitationToken: token,
            method: "native",
            password: candidate,
          },
    );
    // A resumed setup keeps this value only as a candidate for normal login.
    if (result.status === "confirmation_required") {
      setPassword(candidate);
      setConfirmation("");
      saveState("confirmation", result.enrollmentId, result.expiresAt);
    } else if (result.status === "password_and_mfa_required") {
      saveState("password", result.enrollmentId, result.expiresAt);
      await beginPassword(result.enrollmentId, result.expiresAt, candidate);
    } else if (
      result.status === "in_progress" ||
      result.status === "manual_reconciliation_required"
    ) {
      saveState("choose", result.enrollmentId, result.expiresAt);
      setPhase(result.status === "in_progress" ? "pending" : "blocked");
      throw new Error(
        result.status === "in_progress"
          ? "Account setup is still being checked. Reload this page in a moment before continuing."
          : "Account setup needs an administrator’s help. Please contact the person who invited you.",
      );
    } else throw new Error("Account setup could not start.");
  }

  const choosingAccount =
    phase === "choose" && !nativeLink && (existing || Boolean(email));
  const wrongAccount = choosingAccount && Boolean(email) && !accountMatches;
  async function signInToInvitation() {
    window.location.assign(
      email
        ? await currentInvitation(() => logoutRedirect(window.location.origin))
        : "/?reauth=1",
    );
  }

  return (
    <>
      <Head>
        <title>{nativeLink ? "Add a password" : "Dashboard invitation"}</title>
        <meta name="referrer" content="no-referrer" />
      </Head>
      <main className="container py-5" style={{ maxWidth: 600 }}>
        <div className="card shadow-sm">
          <div className="card-body p-4 p-md-5">
            <p className="text-muted mb-2">Gala Capital Partners</p>
            <h1 className="h3 mb-3">
              {phase === "confirmation"
                ? "Verify your email"
                : phase === "mfa"
                  ? "Check your email"
                  : nativeLink
                    ? "Add a password"
                    : wrongAccount
                      ? "Switch accounts to continue"
                      : choosingAccount
                        ? email
                          ? "Accept your invitation"
                          : "Sign in to accept"
                        : "You’re invited"}
            </h1>
            {hint && <p className="text-muted">Invitation for {hint}</p>}
            {error && (
              <div className="alert alert-danger" role="alert">
                {error}
              </div>
            )}
            {phase === "loading" && !error && (
              <p role="status">Opening your invitation…</p>
            )}
            {choosingAccount ? (
              <>
                {email && (
                  <p>
                    You’re signed in as <strong>{email}</strong>.
                  </p>
                )}
                {wrongAccount || !email ? (
                  <>
                    <p>Sign in with the email that received this invitation.</p>
                    <button
                      className="btn btn-primary w-100"
                      disabled={busy}
                      onClick={() => void run(signInToInvitation)}
                    >
                      {busy
                        ? "Please wait…"
                        : email
                          ? "Switch account"
                          : "Sign in to continue"}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="btn btn-primary w-100"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await requestInvitation("invitations/accept", {
                            invitationToken: token,
                          });
                          finish();
                        })
                      }
                    >
                      {busy ? "Joining…" : "Accept invitation"}
                    </button>
                    <button
                      className="btn btn-link d-block mx-auto mt-2"
                      disabled={busy}
                      onClick={() => void run(signInToInvitation)}
                    >
                      Use another account
                    </button>
                  </>
                )}
              </>
            ) : phase === "choose" ? (
              <>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run(() => start());
                  }}
                >
                  <label className="form-label" htmlFor="invite-password">
                    Password
                  </label>
                  <input
                    id="invite-password"
                    className="form-control mb-2"
                    type="password"
                    autoComplete="new-password"
                    minLength={12}
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <p className="small text-muted">
                    At least 12 characters, with uppercase, lowercase, a number,
                    and a symbol.
                  </p>
                  <label className="form-label" htmlFor="invite-confirmation">
                    Confirm password
                  </label>
                  <input
                    id="invite-confirmation"
                    className="form-control mb-3"
                    type="password"
                    autoComplete="new-password"
                    required
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                  />
                  <button className="btn btn-primary w-100" disabled={busy}>
                    {busy ? "Please wait…" : "Continue"}
                  </button>
                </form>
              </>
            ) : null}
            {(phase === "confirmation" || phase === "mfa") && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    if (phase === "confirmation") {
                      await requestInvitation("enrollment/confirm", {
                        enrollmentId,
                        code,
                      });
                      saveState("password", enrollmentId, enrollmentExpiresAt);
                      if (password)
                        await beginPassword(
                          enrollmentId,
                          enrollmentExpiresAt,
                          password,
                        );
                    } else if (challenge) {
                      const result = await currentInvitation(() =>
                        answerPasswordChallenge({
                          transactionId: challenge.transactionId,
                          code,
                        }),
                      );
                      if (result.status === "authenticated") finish();
                      else {
                        setChallenge(result);
                        saveState(
                          "mfa",
                          enrollmentId,
                          enrollmentExpiresAt,
                          result,
                        );
                      }
                    }
                  });
                }}
              >
                <p>
                  {phase === "confirmation"
                    ? "Enter the code we sent to confirm your email address."
                    : "Enter the newest sign-in code. This is separate from the email confirmation code."}
                </p>
                <label className="form-label" htmlFor="invitation-code">
                  Verification code
                </label>
                <input
                  id="invitation-code"
                  className="form-control mb-3"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={code}
                  onChange={(event) =>
                    setCode(event.target.value.replace(/\D/g, ""))
                  }
                />
                <button className="btn btn-primary w-100" disabled={busy}>
                  {busy ? "Verifying…" : "Verify and continue"}
                </button>
              </form>
            )}
            {phase === "signing-in" && <p role="status">Continuing sign-in…</p>}
            {phase === "password" && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() =>
                    beginPassword(enrollmentId, enrollmentExpiresAt, password),
                  );
                }}
              >
                <p>
                  Your email is confirmed. Enter the password you chose to
                  finish signing in.
                </p>
                <label className="form-label" htmlFor="resume-password">
                  Password
                </label>
                <input
                  id="resume-password"
                  className="form-control mb-3"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button className="btn btn-primary w-100" disabled={busy}>
                  Continue
                </button>
              </form>
            )}
            {phase === "pending" && (
              <button
                className="btn btn-outline-primary"
                onClick={() => window.location.reload()}
              >
                Check again
              </button>
            )}
            <button
              className="btn btn-link mt-3 px-0"
              onClick={() => {
                initialization.current?.abort();
                setPassword("");
                setConfirmation("");
                rememberInvitation(null);
                window.sessionStorage.removeItem(ENROLLMENT_KEY);
                window.location.assign("/");
              }}
            >
              {phase === "choose" && !nativeLink
                ? "Cancel"
                : "Return to sign in"}
            </button>
          </div>
        </div>
      </main>
    </>
  );
}
InvitationPage.layout = "Authenticationlayout";
