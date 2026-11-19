import {
  readSelectedBrand,
  accessFetch,
  storeSelectedBrand,
} from "@/src/lib/access/client";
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
import {
  EmailCodeInput,
  NewPasswordInput,
} from "@/src/features/signIn/ChallengeFields";
import React, { useEffect, useRef, useState } from "react";
import { Form } from "react-bootstrap";

const Page = () => {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [err, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [authConfig, setAuthConfig] = useState<AuthConfiguration | null>(null);
  const [configError, setConfigError] = useState(false);
  const [remember, setRemember] = useState(true);
  const [sessionAvailable, setSessionAvailable] = useState(false);
  const [nativeEmail, setNativeEmail] = useState("");
  const [nativePassword, setNativePassword] = useState("");
  const [nativePasswordVisible, setNativePasswordVisible] = useState(false);
  const [nativeCode, setNativeCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const challengeSubmitting = useRef(false);
  const [fieldError, setFieldError] = useState<
    "native" | "legacy" | "code" | null
  >(null);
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
      setError("");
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
    if (failure.code === "INVALID_AUTH" && !challenge) {
      setFieldError("native");
      return;
    }
    if (challenge && failure.code === "CHALLENGE_EXPIRED") {
      setChallengeExpired(true);
      setError("");
      return;
    }
    if (
      challenge?.challenge === "EMAIL_OTP" &&
      failure.code === "INVALID_CODE"
    ) {
      setFieldError("code");
      return;
    }
    setError(failure.message);
    if (failure.code === "REAUTH_REQUIRED") setRequiresFreshSignIn(true);
  };

  const handleNativePassword = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setFieldError(null);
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

  const submitChallenge = async (code: string) => {
    if (!challenge || challengeExpired || challengeSubmitting.current) return;
    if (challenge.challenge === "EMAIL_OTP" && !isEmailVerificationCode(code))
      return;
    if (challenge.challenge === "NEW_PASSWORD_REQUIRED") {
      const validation = newPasswordError(newPassword);
      if (validation) {
        setError(validation);
        return;
      }
    }
    setError("");
    setFieldError(null);
    challengeSubmitting.current = true;
    setLoading(true);
    try {
      const pending = answerPasswordChallenge({
        transactionId: challenge.transactionId,
        ...(challenge.challenge === "EMAIL_OTP" ? { code } : { newPassword }),
      });
      acceptNativeResult(await pending);
    } catch (error) {
      handleNativeFailure(error);
    } finally {
      challengeSubmitting.current = false;
      setNativeCode("");
      setNewPassword("");
      setLoading(false);
    }
  };

  const startOver = () => {
    const transactionId = challenge?.transactionId;
    setFieldError(null);
    setChallenge(null);
    setChallengeExpired(false);
    setError("");
    setNativePassword("");
    setNativeCode("");
    setNewPassword("");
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
      const selectedBrand = selectAuthenticationBrand(user, existing, true);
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
    setFieldError(null);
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
            true,
          );
          if (selectedBrand) storeSelectedBrand(selectedBrand);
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
    setFieldError(null);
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
        if (res.status === 401 || res.status === 403) setFieldError("legacy");
        else
          setError(
            "Sign-in is temporarily unavailable. Please try again shortly.",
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
  const isCode = challenge?.challenge === "EMAIL_OTP";
  const isNewPassword = challenge?.challenge === "NEW_PASSWORD_REQUIRED";
  const destination = challenge?.deliveryDestination;
  let heading = reauth ? "Confirm sign-in" : "Welcome back";
  let instructions: React.ReactNode = reauth
    ? "Enter your password to continue."
    : "Sign in to see your reports";
  if (isCode) {
    heading = challengeExpired ? "That code expired" : "Check your email";
    instructions = challengeExpired ? (
      "Sign in again to receive a new code."
    ) : destination ? (
      <>
        We sent a 6-digit code to <strong>{destination}</strong>.
      </>
    ) : (
      "Enter the 6-digit code we sent to your email."
    );
  } else if (isNewPassword) {
    heading = challengeExpired
      ? "This sign-in attempt expired"
      : "Choose a new password";
    instructions = challengeExpired
      ? "Sign in again to choose your password."
      : "You’ll use it every time you sign in.";
  }
  const credentialMessage = "Check your email and password and try again.";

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
              {isCode ? (
                "Almost there."
              ) : isNewPassword ? (
                "One quick thing."
              ) : (
                <>
                  Analytics,
                  <br />
                  in one place.
                </>
              )}
            </h1>
            <p className="gcp-login-subheading">
              {isCode
                ? "Check your inbox for a sign-in code."
                : isNewPassword
                  ? "Choose a new password for your account."
                  : "Access daily sales, labor metrics, and operational tools."}
            </p>
          </section>

          <section className="gcp-login-form-stage">
            <div className="gcp-login-card-glow" aria-hidden="true" />
            <div className="gcp-login-card">
              <div className="gcp-login-card-inner">
                {isCode && !challengeExpired && (
                  <button
                    type="button"
                    className="gcp-login-text-button gcp-login-back"
                    onClick={startOver}
                    disabled={loading}
                  >
                    <i className="ri-arrow-left-line" aria-hidden="true" /> Back
                  </button>
                )}
                <div className="gcp-login-card-head">
                  <h2>{heading}</h2>
                  <p>{instructions}</p>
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
                    {challengeExpired && challenge ? (
                      <button
                        className="btn gcp-login-submit w-100"
                        type="button"
                        onClick={startOver}
                        disabled={loading}
                      >
                        Back to sign in
                      </button>
                    ) : authConfig.nativePasswordEnabled ? (
                      <Form
                        onSubmit={
                          challenge
                            ? (event) => {
                                event.preventDefault();
                                void submitChallenge(nativeCode);
                              }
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
                              <Form.Label className="gcp-login-field-label">
                                Email
                              </Form.Label>
                              <input
                                id="cognito-email"
                                className="gcp-login-input"
                                type="email"
                                name="email"
                                required
                                value={nativeEmail}
                                onChange={(event) => {
                                  setNativeEmail(event.target.value);
                                  setFieldError(null);
                                }}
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
                              <Form.Label className="gcp-login-field-label">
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
                                  aria-invalid={fieldError === "native"}
                                  aria-describedby={
                                    fieldError === "native"
                                      ? "native-password-error"
                                      : undefined
                                  }
                                  onChange={(event) => {
                                    setNativePassword(event.target.value);
                                    setFieldError(null);
                                  }}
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
                              {fieldError === "native" && (
                                <p
                                  className="gcp-login-field-error"
                                  id="native-password-error"
                                  role="alert"
                                >
                                  {credentialMessage}
                                </p>
                              )}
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
                                  Keep me signed in for 30 days
                                </label>
                              </div>
                            )}
                          </>
                        ) : isCode ? (
                          <div>
                            <EmailCodeInput
                              value={nativeCode}
                              onChange={(code) => {
                                setNativeCode(code);
                                setFieldError(null);
                              }}
                              onComplete={submitChallenge}
                              disabled={loading}
                              invalid={fieldError === "code"}
                            />
                            {fieldError === "code" && (
                              <p
                                className="gcp-login-field-error"
                                id="email-code-error"
                                role="alert"
                              >
                                That code wasn’t accepted. Check the email and
                                try again.
                              </p>
                            )}
                          </div>
                        ) : (
                          <>
                            <p className="gcp-login-reason">
                              <i
                                className="ri-information-line"
                                aria-hidden="true"
                              />
                              Your account requires a new password to continue.
                            </p>
                            <NewPasswordInput
                              value={newPassword}
                              onChange={setNewPassword}
                              disabled={loading}
                            />
                          </>
                        )}
                        <button
                          type="submit"
                          className="btn gcp-login-submit w-100"
                          disabled={
                            loading ||
                            (isCode && !isEmailVerificationCode(nativeCode)) ||
                            (isNewPassword && !!newPasswordError(newPassword))
                          }
                        >
                          <span>
                            {loading
                              ? "Please wait..."
                              : challenge?.challenge === "EMAIL_OTP"
                                ? "Verify"
                                : isNewPassword
                                  ? "Save and continue"
                                  : reauth
                                    ? "Continue"
                                    : "Sign in"}
                          </span>
                          <i
                            className="ri-arrow-right-line"
                            aria-hidden="true"
                          />
                        </button>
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
                            Keep me signed in for 30 days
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
                          <span>Continue with Google</span>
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
                        <Form.Label className="gcp-login-field-label">
                          Email address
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
                        <Form.Label className="gcp-login-field-label">
                          Password
                        </Form.Label>

                        <div className="position-relative">
                          <input
                            id="signin-password"
                            className="gcp-login-input gcp-login-input--password"
                            name="password"
                            type={passwordVisible ? "text" : "password"}
                            aria-invalid={fieldError === "legacy"}
                            aria-describedby={
                              fieldError === "legacy"
                                ? "legacy-password-error"
                                : undefined
                            }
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
                        {fieldError === "legacy" && (
                          <p
                            className="gcp-login-field-error"
                            id="legacy-password-error"
                            role="alert"
                          >
                            {credentialMessage}
                          </p>
                        )}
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
                  {isCode && !challengeExpired
                    ? "Didn’t get it? Check your spam folder."
                    : "Need help? Contact your administrator."}
                </p>
              </div>
            </div>
          </section>
        </div>
      </main>

      <style jsx global>{`
        html.gcp-login-html,
        body.gcp-login-body,
        body.gcp-login-body #__next {
          min-height: 100%;
          background-color: #0a0e12;
        }

        .gcp-login-page {
          --login-green: #00dc5a;
          --login-text: #e9eff7;
          --login-muted: #8ca2bd;
          --login-help: #8090a3;
          --login-line: rgba(255, 255, 255, 0.09);
          --login-field: rgba(255, 255, 255, 0.035);
          display: grid;
          place-items: center;
          width: 100%;
          min-height: 100vh;
          min-height: 100dvh;
          padding: 1.7rem;
          overflow: clip;
          color: var(--login-text);
          color-scheme: dark;
          background:
            radial-gradient(
              520px 180px at 50% 0,
              rgba(0, 220, 90, 0.08),
              transparent 58%
            ),
            #0a0e12;
          font-family: "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif;
        }

        .gcp-login-canvas {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 420px);
          gap: 2rem;
          width: 100%;
          max-width: 1280px;
          min-height: min(840px, calc(100vh - 3.4rem));
          min-height: min(840px, calc(100dvh - 3.4rem));
          padding: 2rem 2.5rem 2.5rem 2rem;
        }

        .gcp-login-brand-area {
          max-width: 520px;
        }

        .gcp-login-brand-lockup,
        .gcp-login-remember {
          display: flex;
          align-items: center;
        }

        .gcp-login-brand-lockup {
          gap: 0.7rem;
          margin-bottom: 2.1rem;
        }

        .gcp-login-brand-badge {
          display: grid;
          place-items: center;
          width: 32px;
          height: 32px;
          border-radius: 10px;
          background: var(--login-green);
          color: #05210f;
          box-shadow: 0 8px 24px rgba(0, 220, 90, 0.2);
          font-size: 1rem;
          font-weight: 700;
        }

        .gcp-login-brand-wordmark {
          font-size: 20px;
          letter-spacing: -0.02em;
        }

        .gcp-login-heading {
          margin: 0;
          color: #f2f8ff;
          font:
            500 2.75rem/1.04 "Inter",
            "Segoe UI",
            Arial,
            sans-serif;
          letter-spacing: -0.025em;
        }

        .gcp-login-subheading {
          max-width: 36ch;
          margin: 0.8rem 0 0;
          color: #7f93ab;
          font-size: 0.98rem;
          line-height: 1.62;
        }

        .gcp-login-form-stage {
          position: relative;
          align-self: end;
          min-width: 0;
        }

        .gcp-login-card-glow {
          position: absolute;
          inset: -120px;
          background: radial-gradient(
            circle at center,
            rgba(0, 220, 90, 0.3),
            transparent 68%
          );
          opacity: 0.35;
          pointer-events: none;
        }

        .gcp-login-card {
          position: relative;
          border: 1px solid rgba(255, 255, 255, 0.07);
          border-radius: 22px;
          background: rgba(18, 25, 32, 0.72);
          box-shadow: 0 30px 80px rgba(0, 0, 0, 0.45);
          backdrop-filter: blur(14px);
        }

        .gcp-login-card-inner,
        .gcp-login-options,
        .gcp-login-form {
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }

        .gcp-login-card-inner {
          padding: 2.6rem 2.5rem;
        }

        .gcp-login-card-head {
          margin-bottom: 0.35rem;
        }

        .gcp-login-card-head h2 {
          margin: 0;
          color: #f2f8ff;
          font-family: inherit;
          font-size: 1.75rem;
          font-weight: 600;
          letter-spacing: -0.025em;
          line-height: 1.15;
        }

        .gcp-login-card-head p {
          margin: 0.4rem 0 0;
          color: #7f93ab;
          font-size: 0.86rem;
          line-height: 1.45;
          overflow-wrap: anywhere;
        }

        .gcp-login-page .alert,
        .gcp-login-page .mb-3,
        .gcp-login-page .mb-4 {
          margin-bottom: 0 !important;
        }

        .gcp-login-page .gcp-login-field-label {
          display: block;
          margin: 0 0 0.4rem;
          color: var(--login-muted);
          font-size: 0.74rem;
          font-weight: 500;
          letter-spacing: 0.01em;
        }

        .gcp-login-input {
          display: block;
          width: 100%;
          min-height: 48px;
          padding: 0.75rem 0.95rem;
          border: 1px solid var(--login-line);
          border-radius: 12px;
          background: var(--login-field);
          color: var(--login-text);
          font: inherit;
          font-size: 0.9rem;
          line-height: 1.3;
          appearance: none;
        }

        .gcp-login-input:focus {
          outline: none;
          border-color: rgba(0, 220, 90, 0.65);
          background: rgba(255, 255, 255, 0.05);
        }

        .gcp-login-input:read-only {
          background: transparent;
        }

        .gcp-login-input::placeholder {
          color: rgba(233, 239, 247, 0.5);
        }

        .gcp-login-input:-webkit-autofill {
          -webkit-text-fill-color: var(--login-text);
          box-shadow: inset 0 0 0 1000px #1a222a;
          caret-color: var(--login-text);
        }

        .gcp-login-input--password {
          padding-right: 3rem;
        }

        .gcp-login-visibility-btn {
          position: absolute;
          inset: 0 0 0 auto;
          width: 44px;
          border: 0;
          border-radius: 10px;
          background: transparent;
          color: var(--login-muted);
          font-size: 1.06rem;
        }

        .gcp-login-remember {
          gap: 0.5rem;
        }

        .gcp-login-remember .form-check-input {
          width: 16px;
          height: 16px;
          flex: none;
          margin: 0;
          border-color: rgba(255, 255, 255, 0.28);
          border-radius: 4px;
          background-color: var(--login-field);
          cursor: pointer;
        }

        .gcp-login-remember .form-check-input:checked {
          border-color: var(--login-green);
          background-color: var(--login-green);
        }

        .gcp-login-remember label {
          margin: 0;
          color: var(--login-muted);
          font-size: 0.8rem;
          font-weight: 400;
          cursor: pointer;
        }

        .gcp-login-page .gcp-login-submit,
        .gcp-login-google {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.5rem;
          width: 100%;
          min-height: 48px;
          padding: 0.7rem 1rem;
          border: 1px solid transparent;
          border-radius: 12px;
          box-shadow: none;
          font: inherit;
          line-height: 1.35;
        }

        .gcp-login-page .gcp-login-submit {
          margin-top: 0.25rem;
          background-color: var(--login-green);
          color: #04120a;
          font-size: 0.93rem;
          font-weight: 600;
          letter-spacing: -0.005em;
        }

        .gcp-login-page .gcp-login-submit:hover:not(:disabled) {
          background-color: #20e571;
        }

        .gcp-login-page .gcp-login-submit:disabled {
          background-color: #16482e;
          color: #a9bdb1;
          opacity: 1;
        }

        .gcp-login-google {
          display: grid;
          grid-template-columns: 20px 1fr 20px;
          border-color: rgba(255, 255, 255, 0.1);
          background: transparent;
          color: var(--login-text);
          font-size: 0.88rem;
          font-weight: 500;
        }

        .gcp-login-google:hover:not(:disabled) {
          background: rgba(255, 255, 255, 0.04);
        }

        .gcp-login-google:disabled,
        .gcp-login-text-button:disabled {
          opacity: 0.55;
        }

        .gcp-login-divider {
          display: flex;
          align-items: center;
          gap: 0.8rem;
          margin: 0.1rem 0;
          color: var(--login-help);
          font-size: 0.68rem;
          line-height: 1;
        }

        .gcp-login-divider::before,
        .gcp-login-divider::after {
          content: "";
          flex: 1;
          height: 1px;
          background: var(--login-line);
        }

        .gcp-login-text-button {
          display: inline-flex;
          align-items: center;
          align-self: flex-start;
          gap: 0.35rem;
          min-height: 28px;
          padding: 0;
          border: 0;
          border-radius: 4px;
          background: transparent;
          color: var(--login-muted);
          font: inherit;
          font-size: 0.76rem;
        }

        .gcp-login-back {
          margin-bottom: 0.2rem;
        }

        .gcp-login-text-button:hover:not(:disabled),
        .gcp-login-visibility-btn:hover:not(:disabled) {
          color: var(--login-text);
        }

        .gcp-login-page button:focus-visible,
        .gcp-login-remember input:focus-visible {
          outline: 2px solid var(--login-green);
          outline-offset: 3px;
        }

        .gcp-login-help-text {
          margin: 0.4rem 0 0;
          color: var(--login-help);
          font-size: 0.74rem;
          line-height: 1.45;
        }

        .gcp-login-input[aria-invalid="true"],
        .gcp-login-otp:has(input[aria-invalid="true"]) .gcp-login-otp-digit {
          border-color: rgba(255, 107, 107, 0.7);
        }

        .gcp-login-field-error {
          display: flex;
          align-items: baseline;
          gap: 0.4rem;
          margin: 0.45rem 0 0;
          color: #ff8a8a;
          font-size: 0.74rem;
          line-height: 1.45;
        }

        .gcp-login-otp-digit {
          display: grid;
          place-items: center;
          min-width: 0;
          height: 54px;
          border: 1px solid var(--login-line);
          border-radius: 12px;
          background: var(--login-field);
          color: var(--login-text);
          font-size: 1.3rem;
          font-weight: 500;
          font-variant-numeric: tabular-nums;
        }

        .gcp-login-otp-digits {
          gap: 0.5rem;
        }

        .gcp-login-otp:focus-within .gcp-login-otp-digit[data-active="true"] {
          border-color: rgba(0, 220, 90, 0.65);
          background: rgba(255, 255, 255, 0.05);
        }

        .gcp-login-reason {
          display: flex;
          gap: 0.5rem;
          margin: 0;
          padding: 0.7rem 0.85rem;
          border: 1px solid var(--login-line);
          border-radius: 12px;
          color: #9fb3c8;
          font-size: 0.76rem;
          line-height: 1.45;
        }

        .gcp-login-password-checks {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 0.35rem 0.8rem;
          margin: 0.65rem 0 0;
          padding: 0;
          list-style: none;
        }

        .gcp-login-password-check {
          display: flex;
          align-items: center;
          gap: 6px;
          color: var(--login-help);
          font-size: 0.72rem;
          line-height: 1.4;
        }

        .gcp-login-password-check[data-met="true"] {
          color: #cfe9d9;
        }

        .gcp-login-password-check svg {
          flex-shrink: 0;
          color: #66778a;
        }

        .gcp-login-password-check[data-met="true"] svg {
          color: #04120a;
        }

        .gcp-login-password-check[data-met="true"] circle {
          fill: var(--login-green);
          stroke: var(--login-green);
        }

        @media (max-width: 767.98px) {
          .gcp-login-page {
            align-items: start;
            padding: max(1.4rem, env(safe-area-inset-top))
              max(0.85rem, env(safe-area-inset-right))
              max(1.4rem, env(safe-area-inset-bottom))
              max(0.85rem, env(safe-area-inset-left));
          }

          .gcp-login-canvas {
            display: flex;
            flex-direction: column;
            gap: 2.6rem;
            max-width: 420px;
            min-height: 0;
            padding: 0;
          }

          .gcp-login-brand-lockup {
            gap: 0.6rem;
            margin: 0;
          }

          .gcp-login-brand-badge {
            width: 28px;
            height: 28px;
            border-radius: 8px;
            box-shadow: none;
            font-size: 0.85rem;
          }

          .gcp-login-brand-wordmark {
            color: #cfdae7;
            font-size: 1rem;
          }

          .gcp-login-heading,
          .gcp-login-subheading,
          .gcp-login-card-glow {
            display: none;
          }

          .gcp-login-form-stage {
            align-self: stretch;
          }

          .gcp-login-card {
            border: 0;
            border-radius: 0;
            background: transparent;
            box-shadow: none;
            backdrop-filter: none;
          }

          .gcp-login-card-inner {
            padding: 0;
          }

          .gcp-login-input,
          .gcp-login-otp-input {
            font-size: 16px;
          }
        }
      `}</style>
    </>
  );
};

export default Page;
