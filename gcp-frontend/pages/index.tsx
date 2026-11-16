import { readSelectedBrand, accessFetch, storeSelectedBrand } from "@/src/lib/access/client";
import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";
import {
  authErrorMessage,
  cognitoLoginPath,
  loadAuthConfiguration,
  shouldRedirectExistingSession,
  type AuthConfiguration,
} from "@/src/lib/auth/authClient";
import {
  answerPasswordChallenge,
  cancelPasswordChallenge,
  isEmailVerificationCode,
  newPasswordError,
  passwordAuthError,
  startPasswordSignIn,
  type PasswordAuthResult,
  type PasswordChallenge,
} from "@/src/lib/auth/cognitoPassword";
import {
  getAuthLandingPath,
  selectAuthenticationBrand,
  type AuthLandingUser,
} from "@/src/lib/auth/authLanding";
import { useRouter } from "next/router";
import React, { useEffect, useState } from "react";
import { Form } from "react-bootstrap";

const Page = () => {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [err, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [authConfig, setAuthConfig] = useState<AuthConfiguration | null>(null);
  const [configError, setConfigError] = useState(false);
  const [remember, setRemember] = useState(false);
  const [sessionAvailable, setSessionAvailable] = useState(false);
  const [nativeEmail, setNativeEmail] = useState("");
  const [nativePassword, setNativePassword] = useState("");
  const [nativePasswordVisible, setNativePasswordVisible] = useState(false);
  const [nativeCode, setNativeCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [challenge, setChallenge] = useState<PasswordChallenge | null>(null);
  const [challengeExpired, setChallengeExpired] = useState(false);
  const [requiresFreshSignIn, setRequiresFreshSignIn] = useState(false);
  const [showLegacyLogin, setShowLegacyLogin] = useState(false);

  const [data, setData] = useState({
    email: "",
    password: "",
  });

  const { email, password } = data;
  const router = useRouter();
  const reauth = router.query.reauth === "1";

  useEffect(() => {
    if (!challenge) return;
    const expire = () => {
      setChallengeExpired(true);
      setNativeCode("");
      setNewPassword("");
      setConfirmPassword("");
      setError("This sign-in attempt has expired. Start over to continue.");
    };
    const remaining = Date.parse(challenge.expiresAt) - Date.now();
    if (remaining <= 0) {
      expire();
      return;
    }
    const timer = window.setTimeout(expire, Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [challenge]);

  const acceptNativeResult = (result: PasswordAuthResult) => {
    if (result.status === "authenticated") {
      window.location.assign(result.returnTo);
      return;
    }
    setChallenge(result);
    setChallengeExpired(false);
  };

  const handleNativeFailure = (error: unknown) => {
    const failure = passwordAuthError(error);
    setError(failure.message);
    if (failure.code === "CHALLENGE_EXPIRED") setChallengeExpired(true);
    if (failure.code === "REAUTH_REQUIRED") setRequiresFreshSignIn(true);
  };

  const handleNativePassword = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const pending = startPasswordSignIn({
        email: nativeEmail,
        password: nativePassword,
        rememberMe: !reauth && remember,
        reauth,
      });
      setNativePassword("");
      setNativePasswordVisible(false);
      acceptNativeResult(await pending);
    } catch (error) {
      handleNativeFailure(error);
    } finally {
      setNativePassword("");
      setLoading(false);
    }
  };

  const handleNativeChallenge = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (!challenge || challengeExpired) return;
    if (
      challenge.challenge === "EMAIL_OTP" &&
      !isEmailVerificationCode(nativeCode)
    ) {
      setError("Enter the six-digit code from your email.");
      return;
    }
    if (challenge.challenge === "NEW_PASSWORD_REQUIRED") {
      const validation = newPasswordError(newPassword, confirmPassword);
      if (validation) {
        setError(validation);
        return;
      }
    }
    setError("");
    setLoading(true);
    try {
      const pending = answerPasswordChallenge({
        transactionId: challenge.transactionId,
        ...(challenge.challenge === "EMAIL_OTP"
          ? { code: nativeCode }
          : { newPassword }),
      });
      setNativeCode("");
      setNewPassword("");
      setConfirmPassword("");
      acceptNativeResult(await pending);
    } catch (error) {
      handleNativeFailure(error);
    } finally {
      setNativeCode("");
      setNewPassword("");
      setConfirmPassword("");
      setLoading(false);
    }
  };

  const startOver = () => {
    const transactionId = challenge?.transactionId;
    setChallenge(null);
    setChallengeExpired(false);
    setError("");
    setNativePassword("");
    setNativeCode("");
    setNewPassword("");
    setConfirmPassword("");
    if (transactionId) void cancelPasswordChallenge(transactionId);
  };

  useEffect(() => {
    let cancelled = false;
    loadAuthConfiguration()
      .then((config) => {
        if (!cancelled) setAuthConfig(config);
      })
      .catch(() => {
        if (!cancelled) setConfigError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (router.isReady) setError(authErrorMessage(router.query.auth_error));
  }, [router.isReady, router.query.auth_error]);

  const startCognitoLogin = (provider?: "Google") => {
    setLoading(true);
    window.location.assign(cognitoLoginPath(provider, remember));
  };

  const ensureSelectedBrand = async () => {
    if (typeof window === "undefined") return {};
    const existing = readSelectedBrand();

    try {
      const meRes = await accessFetch(withBase("/api/auth/me"), {
        method: "GET",
        credentials: "include",
      });
      if (!meRes.ok) return {};

      const payload = (await meRes.json().catch(() => ({}))) as {
        user?: AuthLandingUser;
      };
      const user = payload.user ?? {};
      const selectedBrand = selectAuthenticationBrand(user, existing);
      if (selectedBrand) storeSelectedBrand(selectedBrand);
      else storeSelectedBrand(null);
      return user;
    } catch {
      return {};
    }
  };

  const routeToDailySales = async () => {
    const user = await ensureSelectedBrand();
    router.push(getAuthLandingPath(user));
  };

  const changeHandler = (e: React.ChangeEvent<HTMLInputElement>) => {
    setData({ ...data, [e.target.name]: e.target.value });
    setError("");
  };

  // A failed Google link or reauthentication keeps the existing session. Keep
  // its callback error visible instead of silently navigating away from it.
  useEffect(() => {
    if (!router.isReady) return;
    let cancelled = false;

    (async () => {
      try {
        const res = await accessFetch(withBase("/api/auth/me"), {
          method: "GET",
          credentials: "include",
        });
        const payload = (await res.json().catch(() => ({}))) as {
          user?: AuthLandingUser & { email?: string };
        };

        if (!cancelled && res.ok) {
          setSessionAvailable(true);
          if (reauth && typeof payload.user?.email === "string")
            setNativeEmail(payload.user.email);
        }
        if (
          !cancelled &&
          shouldRedirectExistingSession(
            res.status,
            router.query.auth_error,
            reauth,
          )
        ) {
          const user = payload.user ?? {};
          const selectedBrand = selectAuthenticationBrand(
            user,
            readSelectedBrand(),
          );
          if (selectedBrand)
            storeSelectedBrand(selectedBrand);
          else storeSelectedBrand(null);
          router.replace(getAuthLandingPath(user));
          return;
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [router, router.isReady, router.query.auth_error, reauth]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    document.documentElement.classList.add("gcp-login-html");
    document.body.classList.add("gcp-login-body");
    return () => {
      document.documentElement.classList.remove("gcp-login-html");
      document.body.classList.remove("gcp-login-body");
    };
  }, []);

  async function loginWithBackend(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await accessFetch(withBase("/api/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          email: data.email.trim().toLowerCase(),
          password: data.password,
        }),
      });

      if (!res.ok) {
        setError(
          res.status === 401 || res.status === 403
            ? "Unable to sign in with those credentials. Please check them and try again."
            : "Sign-in is temporarily unavailable. Please try again shortly.",
        );
        return;
      }

      await routeToDailySales();
    } catch {
      setError("Unable to reach the sign-in service. Please try again.");
    } finally {
      setData((current) => ({ ...current, password: "" }));
      setLoading(false);
    }
  }

  if (checkingSession) return null;

  return (
    <>
      <Seo title="Login" />
      <main className="gcp-login-page">
        <div className="gcp-login-canvas">
          <section className="gcp-login-brand-area">
            <div className="gcp-login-brand-lockup">
              <span className="gcp-login-brand-badge">G</span>
              <span className="gcp-login-brand-wordmark">
                Gala Capital Partners
              </span>
            </div>

            <h1 className="gcp-login-heading">
              Analytics,
              <br />
              in one place.
            </h1>
            <p className="gcp-login-subheading">
              Access daily sales, labor metrics, and operational tools.
            </p>
          </section>

          <section className="gcp-login-form-stage">
            <div className="gcp-login-card-glow" aria-hidden="true" />
            <div className="gcp-login-card">
              <div className="gcp-login-card-inner">
                <div className="gcp-login-status-pill">
                  <span className="gcp-login-status-dot" />
                  Sign in to continue
                </div>

                <div className="gcp-login-card-head">
                  <h2>
                    {challenge?.challenge === "EMAIL_OTP"
                      ? "Check your email"
                      : challenge?.challenge === "NEW_PASSWORD_REQUIRED"
                        ? "Set your password"
                        : reauth
                          ? "Confirm sign-in"
                          : "Welcome back"}
                  </h2>
                  <p>
                    {challenge?.challenge === "EMAIL_OTP"
                      ? `Enter the code sent to ${challenge.deliveryDestination || "your email"}.`
                      : challenge?.challenge === "NEW_PASSWORD_REQUIRED"
                        ? "Choose a password for your account"
                        : reauth
                          ? "Enter your password to continue"
                          : "Enter your credentials to access your account"}
                  </p>
                </div>

                {err ? (
                  <div className="alert alert-danger py-2 mb-3" role="alert">
                    {err}
                    {requiresFreshSignIn ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary d-block mt-2"
                        onClick={() => window.location.assign("/")}
                      >
                        Sign in again
                      </button>
                    ) : (
                      sessionAvailable && (
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-secondary d-block mt-2"
                          onClick={() => void router.push("/app/account")}
                        >
                          Return to account
                        </button>
                      )
                    )}
                  </div>
                ) : null}

                {configError ? (
                  <div className="alert alert-warning" role="alert">
                    Unable to load sign-in options. Please try again.
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary d-block mt-2"
                      onClick={() => window.location.reload()}
                    >
                      Retry
                    </button>
                  </div>
                ) : !authConfig ? (
                  <p role="status">Loading sign-in options...</p>
                ) : null}

                {authConfig?.cognitoEnabled && (
                  <div className="gcp-login-options">
                    {authConfig.nativePasswordEnabled ? (
                      <Form
                        onSubmit={
                          challenge
                            ? handleNativeChallenge
                            : handleNativePassword
                        }
                        className="gcp-login-form"
                      >
                        {!challenge ? (
                          <>
                            <Form.Group
                              controlId="cognito-email"
                              className="mb-3"
                            >
                              <Form.Label
                                className="gcp-login-field-label"
                                style={{ color: "#E9EFF7" }}
                              >
                                Email address
                              </Form.Label>
                              <input
                                id="cognito-email"
                                className="gcp-login-input"
                                type="email"
                                name="email"
                                required
                                value={nativeEmail}
                                onChange={(event) =>
                                  setNativeEmail(event.target.value)
                                }
                                readOnly={reauth && sessionAvailable}
                                disabled={loading}
                                autoComplete="username"
                                placeholder="you@company.com"
                              />
                            </Form.Group>
                            <Form.Group
                              controlId="cognito-password"
                              className="mb-3"
                            >
                              <Form.Label
                                className="gcp-login-field-label"
                                style={{ color: "#E9EFF7" }}
                              >
                                Password
                              </Form.Label>
                              <div className="position-relative">
                                <input
                                  id="cognito-password"
                                  className="gcp-login-input gcp-login-input--password"
                                  type={
                                    nativePasswordVisible ? "text" : "password"
                                  }
                                  name="password"
                                  required
                                  value={nativePassword}
                                  onChange={(event) =>
                                    setNativePassword(event.target.value)
                                  }
                                  disabled={loading}
                                  autoComplete="current-password"
                                  placeholder="Enter your password"
                                />
                                <button
                                  type="button"
                                  className="gcp-login-visibility-btn"
                                  disabled={loading}
                                  aria-label={
                                    nativePasswordVisible
                                      ? "Hide password"
                                      : "Show password"
                                  }
                                  onClick={() =>
                                    setNativePasswordVisible(
                                      (visible) => !visible,
                                    )
                                  }
                                >
                                  <i
                                    className={
                                      nativePasswordVisible
                                        ? "ri-eye-line"
                                        : "ri-eye-off-line"
                                    }
                                    aria-hidden="true"
                                  />
                                </button>
                              </div>
                            </Form.Group>
                            {!reauth && (
                              <div
                                className="gcp-login-remember mb-4"
                                title="Stay signed in on this browser for up to 30 days. Signing out ends access."
                              >
                                <input
                                  id="remember-cognito-login"
                                  type="checkbox"
                                  className="form-check-input"
                                  checked={remember}
                                  onChange={(event) =>
                                    setRemember(event.target.checked)
                                  }
                                  disabled={loading}
                                />
                                <label htmlFor="remember-cognito-login">
                                  Remember me for 30 days
                                </label>
                              </div>
                            )}
                          </>
                        ) : challenge.challenge === "EMAIL_OTP" ? (
                          <>
                            <Form.Group
                              controlId="cognito-email-code"
                              className="mb-3"
                            >
                              <Form.Label
                                className="gcp-login-field-label"
                                style={{ color: "#E9EFF7" }}
                              >
                                Verification code
                              </Form.Label>
                              <input
                                id="cognito-email-code"
                                className="gcp-login-input gcp-login-input--code"
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                pattern="[0-9]{6}"
                                maxLength={6}
                                required
                                autoFocus
                                value={nativeCode}
                                onChange={(event) =>
                                  setNativeCode(event.target.value)
                                }
                                disabled={loading || challengeExpired}
                                placeholder="000000"
                              />
                            </Form.Group>
                          </>
                        ) : (
                          <>
                            <Form.Group
                              controlId="cognito-new-password"
                              className="mb-3"
                            >
                              <Form.Label
                                className="gcp-login-field-label"
                                style={{ color: "#E9EFF7" }}
                              >
                                New password
                              </Form.Label>
                              <input
                                id="cognito-new-password"
                                className="gcp-login-input"
                                type="password"
                                autoComplete="new-password"
                                minLength={12}
                                maxLength={256}
                                required
                                autoFocus
                                value={newPassword}
                                onChange={(event) =>
                                  setNewPassword(event.target.value)
                                }
                                disabled={loading || challengeExpired}
                                aria-describedby="cognito-password-policy"
                              />
                            </Form.Group>
                            <Form.Group
                              controlId="cognito-confirm-password"
                              className="mb-3"
                            >
                              <Form.Label
                                className="gcp-login-field-label"
                                style={{ color: "#E9EFF7" }}
                              >
                                Confirm password
                              </Form.Label>
                              <input
                                id="cognito-confirm-password"
                                className="gcp-login-input"
                                type="password"
                                autoComplete="new-password"
                                minLength={12}
                                maxLength={256}
                                required
                                value={confirmPassword}
                                onChange={(event) =>
                                  setConfirmPassword(event.target.value)
                                }
                                disabled={loading || challengeExpired}
                              />
                            </Form.Group>
                            <p
                              id="cognito-password-policy"
                              className="gcp-login-password-hint"
                            >
                              12+ characters with uppercase, lowercase, a number
                              and a symbol.
                            </p>
                          </>
                        )}
                        <button
                          type="submit"
                          className="btn gcp-login-submit w-100"
                          disabled={loading || challengeExpired}
                        >
                          <span>
                            {loading
                              ? "Please wait..."
                              : challenge?.challenge === "EMAIL_OTP"
                                ? "Verify and sign in"
                                : challenge || reauth
                                  ? "Continue"
                                  : "Sign In"}
                          </span>
                          <i
                            className="ri-arrow-right-line"
                            aria-hidden="true"
                          />
                        </button>
                        {challenge && (
                          <button
                            type="button"
                            className="gcp-login-text-button gcp-login-back"
                            onClick={startOver}
                            disabled={loading}
                            title={
                              challenge.challenge === "EMAIL_OTP"
                                ? "Start over to request a new code"
                                : undefined
                            }
                          >
                            <i
                              className="ri-arrow-left-line"
                              aria-hidden="true"
                            />
                            Back to sign in
                          </button>
                        )}
                      </Form>
                    ) : reauth ? (
                      <p role="alert" className="gcp-login-help-text">
                        Sign-in confirmation is unavailable. Please try again
                        shortly.
                      </p>
                    ) : (
                      <>
                        <div
                          className="gcp-login-remember mb-4"
                          title="Stay signed in on this browser for up to 30 days. Signing out ends access."
                        >
                          <input
                            id="remember-hosted-login"
                            type="checkbox"
                            className="form-check-input"
                            checked={remember}
                            onChange={(event) =>
                              setRemember(event.target.checked)
                            }
                            disabled={loading}
                          />
                          <label htmlFor="remember-hosted-login">
                            Remember me for 30 days
                          </label>
                        </div>
                        <button
                          type="button"
                          className="btn gcp-login-submit w-100"
                          disabled={loading}
                          onClick={() => startCognitoLogin()}
                        >
                          <span>Sign in with email</span>
                          <i
                            className="ri-arrow-right-line"
                            aria-hidden="true"
                          />
                        </button>
                      </>
                    )}
                    {!challenge && !reauth && authConfig.googleEnabled && (
                      <>
                        <div className="gcp-login-divider" aria-hidden="true">
                          <span>or</span>
                        </div>
                        <button
                          type="button"
                          className="gcp-login-google"
                          disabled={loading}
                          onClick={() => startCognitoLogin("Google")}
                          title="Use the Google account with your Dashboard360 email"
                        >
                          <svg
                            width="20"
                            height="20"
                            viewBox="0 0 18 18"
                            fill="none"
                            aria-hidden="true"
                            focusable="false"
                          >
                            <path
                              fill="#4285F4"
                              d="M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.482h4.844c-.209 1.125-.843 2.078-1.796 2.716v2.258h2.909c1.702-1.567 2.683-3.875 2.683-6.615Z"
                            />
                            <path
                              fill="#34A853"
                              d="M9 18c2.43 0 4.468-.806 5.957-2.18l-2.909-2.258c-.806.54-1.836.859-3.048.859-2.344 0-4.328-1.583-5.036-3.71H.957v2.332C2.438 15.983 5.482 18 9 18Z"
                            />
                            <path
                              fill="#FBBC05"
                              d="M3.964 10.711A5.41 5.41 0 0 1 3.682 9c0-.594.102-1.172.282-1.711V4.957H.957A8.996 8.996 0 0 0 0 9c0 1.452.347 2.827.957 4.043l3.007-2.332Z"
                            />
                            <path
                              fill="#EA4335"
                              d="M9 3.579c1.321 0 2.507.454 3.44 1.346l2.581-2.581C13.464.892 11.426 0 9 0 5.482 0 2.438 2.017.957 4.957l3.007 2.332C4.672 5.162 6.656 3.579 9 3.579Z"
                            />
                          </svg>
                          <span>Sign in with Google</span>
                        </button>
                      </>
                    )}
                    {!challenge && !reauth && authConfig.mode === "hybrid" && (
                      <button
                        type="button"
                        className="gcp-login-text-button gcp-login-legacy-toggle"
                        onClick={() =>
                          setShowLegacyLogin((visible) => !visible)
                        }
                        aria-expanded={showLegacyLogin}
                        aria-controls="legacy-signin-form"
                        disabled={loading}
                      >
                        Use existing account sign-in
                        <i
                          className={
                            showLegacyLogin
                              ? "ri-arrow-up-s-line"
                              : "ri-arrow-down-s-line"
                          }
                          aria-hidden="true"
                        />
                      </button>
                    )}
                  </div>
                )}

                {authConfig &&
                  authConfig.mode !== "cognito" &&
                  (authConfig.mode !== "hybrid" ||
                    !authConfig.cognitoEnabled ||
                    showLegacyLogin) &&
                  !challenge &&
                  !reauth && (
                    <Form
                      id="legacy-signin-form"
                      onSubmit={loginWithBackend}
                      className="gcp-login-form"
                    >
                      <Form.Group controlId="signin-email" className="mb-3">
                        <Form.Label
                          className="gcp-login-field-label"
                          style={{ color: "#E9EFF7", opacity: 1 }}
                        >
                          <span style={{ color: "#E9EFF7", opacity: 1 }}>
                            Email address
                          </span>
                        </Form.Label>
                        <input
                          id="signin-email"
                          className="gcp-login-input"
                          type="email"
                          name="email"
                          placeholder="you@company.com"
                          value={email}
                          onChange={changeHandler}
                          autoComplete="email"
                        />
                      </Form.Group>

                      <Form.Group controlId="signin-password" className="mb-3">
                        <Form.Label
                          className="gcp-login-field-label d-flex justify-content-between align-items-center"
                          style={{ color: "#E9EFF7", opacity: 1 }}
                        >
                          <span style={{ color: "#E9EFF7", opacity: 1 }}>
                            Password
                          </span>
                        </Form.Label>

                        <div className="position-relative">
                          <input
                            id="signin-password"
                            className="gcp-login-input gcp-login-input--password"
                            name="password"
                            type={passwordVisible ? "text" : "password"}
                            value={password}
                            onChange={changeHandler}
                            placeholder="Enter your password"
                            autoComplete="current-password"
                          />
                          <button
                            type="button"
                            className="gcp-login-visibility-btn"
                            aria-label={
                              passwordVisible
                                ? "Hide password"
                                : "Show password"
                            }
                            onClick={() => setPasswordVisible((prev) => !prev)}
                          >
                            <i
                              className={
                                passwordVisible
                                  ? "ri-eye-line align-middle"
                                  : "ri-eye-off-line align-middle"
                              }
                            ></i>
                          </button>
                        </div>
                      </Form.Group>

                      <button
                        type="submit"
                        className="btn gcp-login-submit w-100"
                        disabled={loading}
                      >
                        <span>{loading ? "Signing in..." : "Sign In"}</span>
                        <i className="ri-arrow-right-line" />
                      </button>
                    </Form>
                  )}

                <p className="gcp-login-help-text">
                  Need help? Contact your administrator.
                </p>
              </div>
            </div>
          </section>
        </div>
      </main>

      <style jsx>{`
        :global(html.gcp-login-html),
        :global(body.gcp-login-body),
        :global(body.gcp-login-body #__next) {
          background-color: #0a0e12;
          min-height: 100%;
        }

        :global(body.gcp-login-body) {
          overscroll-behavior-y: none;
        }

        .gcp-login-page {
          align-items: center;
          background:
            radial-gradient(
              520px 180px at 50% 0%,
              rgba(0, 220, 90, 0.08),
              rgba(0, 220, 90, 0) 58%
            ),
            #0a0e12;
          display: flex;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          justify-content: center;
          min-height: 100vh;
          overflow-x: hidden;
          padding: clamp(1rem, 2.5vw, 1.7rem);
          width: 100%;
        }

        @supports (height: 100dvh) {
          .gcp-login-page {
            min-height: 100dvh;
          }
        }

        @supports (-webkit-touch-callout: none) {
          .gcp-login-page {
            min-height: -webkit-fill-available;
          }
        }

        .gcp-login-canvas {
          min-height: min(924px, calc(100vh - 3.4rem));
          max-width: 1280px;
          position: relative;
          width: 100%;
        }

        .gcp-login-brand-area {
          left: clamp(0.6rem, 2.4vw, 2rem);
          max-width: 520px;
          position: absolute;
          top: clamp(0.6rem, 2.4vw, 2rem);
        }

        .gcp-login-brand-lockup {
          align-items: center;
          display: inline-flex;
          gap: 0.7rem;
          margin-bottom: 2.1rem;
        }

        .gcp-login-brand-badge {
          align-items: center;
          background: #00dc5a;
          border-radius: 10px;
          box-shadow: 0 8px 24px rgba(0, 220, 90, 0.2);
          color: #05210f;
          display: inline-flex;
          font-size: 1rem;
          font-weight: 700;
          height: 32px;
          justify-content: center;
          width: 32px;
        }

        .gcp-login-brand-wordmark {
          color: #e9eff7;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 20px;
          font-weight: 400;
          letter-spacing: -0.02em;
          line-height: 28px;
        }

        .gcp-login-heading {
          color: #f2f8ff;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: clamp(2.25rem, 3vw, 3rem);
          font-weight: 500;
          letter-spacing: 0.02em;
          line-height: 1.04;
          margin: 0;
        }

        .gcp-login-subheading {
          color: #8ca2bd;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.98rem;
          font-weight: 300;
          letter-spacing: -0.01em;
          line-height: 1.62;
          margin: 0.8rem 0 0;
          max-width: 36ch;
        }

        .gcp-login-form-stage {
          bottom: 0;
          position: absolute;
          right: 0;
          width: min(448px, 100%);
        }

        .gcp-login-card-glow {
          background: radial-gradient(
            circle at 50% 50%,
            rgba(0, 220, 90, 0.3),
            rgba(0, 220, 90, 0) 68%
          );
          inset: -84px -86px;
          pointer-events: none;
          position: absolute;
          z-index: 0;
        }

        .gcp-login-card {
          background: #121920;
          border: 1px solid rgba(255, 255, 255, 0.1);
          border-radius: 24px;
          box-shadow:
            0 24px 80px rgba(0, 0, 0, 0.6),
            0 0 120px rgba(0, 220, 90, 0.2);
          position: relative;
          z-index: 1;
        }

        .gcp-login-card-inner {
          display: flex;
          flex-direction: column;
          gap: 1.25rem;
          padding: clamp(2rem, 3.2vw, 3.1rem);
        }

        .gcp-login-status-pill {
          align-items: center;
          align-self: center;
          background: rgba(0, 220, 90, 0.1);
          border: 1px solid rgba(0, 220, 90, 0.22);
          border-radius: 999px;
          color: #00dc5a;
          display: inline-flex;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.75rem;
          font-weight: 500;
          gap: 0.45rem;
          line-height: 1;
          padding: 0.46rem 0.8rem;
        }

        .gcp-login-status-dot {
          background: rgba(0, 220, 90, 0.52);
          border-radius: 999px;
          box-shadow: 0 0 8px #00dc5a;
          height: 6px;
          width: 6px;
        }

        .gcp-login-card-head h2 {
          color: #f2f8ff;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: clamp(2rem, 2.2vw, 2.25rem);
          font-weight: 600;
          letter-spacing: 0;
          line-height: 1.12;
          margin: 0;
          text-align: center;
        }

        .gcp-login-card-head p {
          color: #8ca2bd;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.86rem;
          letter-spacing: -0.01em;
          line-height: 1.35;
          margin: 0.48rem 0 0;
          text-align: center;
        }

        .gcp-login-field-label {
          color: #e9eff7 !important;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.86rem;
          font-weight: 400;
          line-height: 1.25rem;
          margin-bottom: 0.5rem;
          opacity: 1 !important;
        }

        .gcp-login-input {
          -webkit-appearance: none;
          appearance: none;
          background: #1a2230 !important;
          background-color: #1a2230 !important;
          background-image: none !important;
          border: 1px solid rgba(255, 255, 255, 0.1) !important;
          border-radius: 14px;
          color: #e9eff7 !important;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.86rem;
          line-height: 1.2;
          min-height: 50px;
          outline: none;
          padding: 0.82rem 1rem;
          width: 100%;
        }

        .gcp-login-input--password {
          padding-right: 2.9rem;
        }

        .gcp-login-input--code {
          font-size: 1.4rem;
          font-variant-numeric: tabular-nums;
          letter-spacing: 0.3em;
          min-height: 58px;
          text-align: center;
        }

        .gcp-login-input::placeholder {
          color: rgba(233, 239, 247, 0.5);
        }

        .gcp-login-input:-webkit-autofill,
        .gcp-login-input:-webkit-autofill:hover,
        .gcp-login-input:-webkit-autofill:focus,
        .gcp-login-input:-webkit-autofill:active {
          -webkit-box-shadow: 0 0 0 1000px #1a2230 inset !important;
          -webkit-text-fill-color: #e9eff7 !important;
          caret-color: #e9eff7 !important;
          transition: background-color 9999s ease-in-out 0s;
        }

        .gcp-login-input:focus {
          background: #1a2230 !important;
          background-color: #1a2230 !important;
          border-color: rgba(0, 220, 90, 0.45);
          box-shadow: 0 0 0 0.2rem rgba(0, 220, 90, 0.14);
          color: #e9eff7 !important;
        }

        .gcp-login-inline-link,
        .gcp-login-inline-link:visited,
        .gcp-login-inline-link:active,
        .gcp-login-inline-link:focus {
          color: #8ca2bd;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.72rem;
          font-weight: 400;
          line-height: 1rem;
          text-decoration: none;
          opacity: 1 !important;
        }

        .gcp-login-inline-link:hover {
          color: #a5b8cc !important;
        }

        .gcp-login-visibility-btn {
          align-items: center;
          background: transparent;
          border: 0;
          color: #8ca2bd;
          display: inline-flex;
          height: 100%;
          inset-inline-end: 0.25rem;
          justify-content: center;
          padding: 0 0.55rem;
          position: absolute;
          top: 0;
        }

        .gcp-login-visibility-btn:hover {
          color: #a5b8cc;
        }

        .gcp-login-remember {
          align-items: center;
          display: flex;
          gap: 0.5rem;
        }

        .gcp-login-remember :global(.form-check-input) {
          background: #1a2230;
          border: 1px solid rgba(255, 255, 255, 0.28);
          border-radius: 4px;
          box-shadow: none;
          cursor: pointer;
          flex: 0 0 auto;
          height: 16px;
          margin: 0;
          width: 16px;
        }

        .gcp-login-remember :global(.form-check-input:checked) {
          background-color: #00dc5a;
          border-color: #00dc5a;
        }

        .gcp-login-remember label {
          color: #8ca2bd;
          cursor: pointer;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.84rem;
          font-weight: 500;
          line-height: 1.25rem;
          margin: 0;
        }

        .gcp-login-submit {
          align-items: center;
          background: #00dc5a;
          border: 1px solid #00dc5a;
          border-radius: 14px;
          box-shadow: 0 8px 24px rgba(0, 220, 90, 0.2);
          color: #04120a !important;
          display: inline-flex;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 1rem;
          font-weight: 700;
          gap: 0.5rem;
          justify-content: center;
          min-height: 58px;
        }

        .gcp-login-submit i {
          font-size: 1rem;
          line-height: 1;
        }

        .gcp-login-submit:hover,
        .gcp-login-submit:focus {
          background: #00c851;
          border-color: #00c851;
          color: #04120a !important;
        }

        .gcp-login-submit:disabled {
          background: rgba(0, 220, 90, 0.55);
          border-color: rgba(0, 220, 90, 0.55);
          color: #04120a !important;
        }

        .gcp-login-divider {
          align-items: center;
          color: #7f8ea1;
          display: flex;
          font-size: 0.75rem;
          gap: 0.9rem;
          line-height: 1;
          margin: 1.15rem 0;
        }

        .gcp-login-divider::before,
        .gcp-login-divider::after {
          background: rgba(233, 239, 247, 0.1);
          content: "";
          flex: 1;
          height: 1px;
        }

        .gcp-login-google {
          align-items: center;
          background: #19222c;
          border: 1px solid rgba(233, 239, 247, 0.18);
          border-radius: 14px;
          color: #e9eff7;
          display: grid;
          font: inherit;
          font-size: 0.9rem;
          font-weight: 500;
          gap: 0.75rem;
          grid-template-columns: 20px 1fr 20px;
          min-height: 50px;
          padding: 0.75rem 1rem;
          text-align: center;
          transition:
            background 120ms ease,
            border-color 120ms ease;
          width: 100%;
        }

        .gcp-login-google:hover:not(:disabled) {
          background: #222e3b;
          border-color: rgba(233, 239, 247, 0.3);
        }

        .gcp-login-google:focus-visible,
        .gcp-login-text-button:focus-visible {
          outline: 2px solid rgba(0, 220, 90, 0.65);
          outline-offset: 4px;
        }

        .gcp-login-google:disabled,
        .gcp-login-text-button:disabled {
          cursor: wait;
          opacity: 0.55;
        }

        .gcp-login-text-button {
          align-items: center;
          background: transparent;
          border: 0;
          border-radius: 4px;
          color: #8ca2bd;
          display: flex;
          font: inherit;
          font-size: 0.78rem;
          gap: 0.4rem;
          justify-content: center;
          line-height: 1.4;
          min-height: 32px;
          padding: 0.25rem;
        }

        .gcp-login-text-button:hover:not(:disabled) {
          color: #e9eff7;
        }

        .gcp-login-back,
        .gcp-login-legacy-toggle {
          margin: 1rem auto 0;
        }

        .gcp-login-password-hint {
          color: #8ca2bd;
          font-size: 0.75rem;
          line-height: 1.5;
          margin: -0.25rem 0 1.25rem;
        }

        .gcp-login-help-text {
          color: #7f8ea1;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          font-size: 0.75rem;
          line-height: 1rem;
          margin: 0;
          text-align: center;
        }

        .gcp-login-support-link,
        .gcp-login-support-link:visited,
        .gcp-login-support-link:active,
        .gcp-login-support-link:focus {
          color: #8ca2bd !important;
          text-decoration: none;
          opacity: 1 !important;
        }

        .gcp-login-support-link:hover {
          color: #a5b8cc !important;
        }

        @media (max-width: 1199.98px) {
          .gcp-login-page {
            align-items: flex-start;
            min-height: 100svh;
          }

          .gcp-login-canvas {
            display: flex;
            flex-direction: column;
            gap: 1.75rem;
            min-height: unset;
            padding-top: 0.15rem;
          }

          .gcp-login-brand-area,
          .gcp-login-form-stage {
            max-width: 100%;
            position: static;
            width: 100%;
          }

          .gcp-login-brand-area {
            padding-top: 1.2rem;
          }

          .gcp-login-brand-lockup {
            margin-bottom: 1.4rem;
          }

          .gcp-login-heading {
            font-size: clamp(2rem, 5vw, 2.45rem);
          }

          .gcp-login-form-stage {
            margin: 0 auto;
            max-width: 448px;
          }

          .gcp-login-card-glow {
            inset: -58px -46px;
          }
        }

        @media (max-width: 575.98px) {
          .gcp-login-page {
            padding: 0.85rem 0.85rem 1.2rem;
          }

          .gcp-login-brand-area {
            padding-top: 2.4rem;
          }

          .gcp-login-brand-wordmark {
            font-size: 18px;
          }

          .gcp-login-heading {
            font-size: clamp(1.85rem, 10vw, 2.2rem);
            line-height: 1.08;
          }

          .gcp-login-subheading {
            font-size: 0.88rem;
            line-height: 1.5;
          }

          .gcp-login-card-glow {
            inset: -42px -28px;
          }

          .gcp-login-card {
            border-radius: 18px;
          }

          .gcp-login-card-inner {
            gap: 1.05rem;
            padding: 1.35rem;
          }

          .gcp-login-card-head h2 {
            font-size: 1.95rem;
          }

          .gcp-login-input {
            min-height: 46px;
          }

          .gcp-login-submit {
            min-height: 52px;
          }
        }
      `}</style>
    </>
  );
};

export default Page;
