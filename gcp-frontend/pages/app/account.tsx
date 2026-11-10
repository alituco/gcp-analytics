import React, { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Form, Spinner } from "react-bootstrap";
import { useRouter } from "next/router";
import { useDispatch, useSelector } from "react-redux";

import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import {
  authErrorMessage,
  loadAuthConfiguration,
  logoutRedirect,
  safeAuthRedirect,
} from "@/src/lib/auth/authClient";
import {
  clearSelectedBrand,
  getBrandName,
  getSelectedBrand,
} from "@/src/lib/auth/brandSelection";
import { ThemeChanger } from "@/shared/redux/action";
import * as switcherdata from "@/shared/data/switcherdata/switcherdata";

type AuthMeResponse = {
  user?: {
    email?: string;
    role?: string;
    display_name?: string | null;
    organization?: string | null;
  };
};

type AccountIdentity = {
  email: string;
  role: string;
  displayName: string;
  organization: string | null;
};

const FALLBACK_IDENTITY: AccountIdentity = {
  email: "",
  role: "member",
  displayName: "User",
  organization: null,
};

function normalizeIdentity(payload: AuthMeResponse): AccountIdentity {
  const rawDisplayName = payload?.user?.display_name;
  const rawEmail = payload?.user?.email;
  const rawRole = payload?.user?.role;
  const rawOrganization = payload?.user?.organization;

  const normalizedEmail =
    typeof rawEmail === "string" && rawEmail.trim().length > 0
      ? rawEmail.trim()
      : "";

  const normalizedDisplayName =
    typeof rawDisplayName === "string" && rawDisplayName.trim().length > 0
      ? rawDisplayName.trim()
      : normalizedEmail || "User";

  const normalizedRole =
    typeof rawRole === "string" && rawRole.trim().length > 0
      ? rawRole.trim()
      : "member";

  const normalizedOrganization =
    typeof rawOrganization === "string" && rawOrganization.trim().length > 0
      ? rawOrganization.trim()
      : null;

  return {
    email: normalizedEmail,
    role: normalizedRole,
    displayName: normalizedDisplayName,
    organization: normalizedOrganization,
  };
}

export default function AccountPage() {
  const router = useRouter();
  const dispatch = useDispatch();
  const themeMode = useSelector((state: any) => state.dataThemeMode);
  const { checking, user } = useRequireAuth();

  const [identity, setIdentity] = useState<AccountIdentity>(FALLBACK_IDENTITY);
  const [loadingIdentity, setLoadingIdentity] = useState(true);
  const [loadingLogout, setLoadingLogout] = useState(false);
  const [loadingGoogleLink, setLoadingGoogleLink] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadAuthConfiguration()
      .then((config) => {
        if (!cancelled)
          setGoogleEnabled(config.cognitoEnabled && config.googleEnabled);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [loadingSwitchBrand, setLoadingSwitchBrand] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (checking) return;

    let cancelled = false;
    (async () => {
      try {
        setLoadingIdentity(true);
        setError(null);

        const res = await fetch(withBase("/api/auth/me"), {
          credentials: "include",
        });

        if (!res.ok) {
          throw new Error("Unable to load account details.");
        }

        const payload = (await res.json()) as AuthMeResponse;
        if (!cancelled) {
          setIdentity(normalizeIdentity(payload));
        }
      } catch (err) {
        if (!cancelled) {
          setIdentity(FALLBACK_IDENTITY);
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load account details.",
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingIdentity(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [checking]);

  const selectedBrand = useMemo(() => getSelectedBrand(), []);
  const selectedBrandLabel = selectedBrand ? getBrandName(selectedBrand) : null;

  const selectedTheme =
    themeMode === "robinhood" || themeMode === "dark" ? themeMode : "robinhood";

  const handleSwitchBrand = async () => {
    setLoadingSwitchBrand(true);
    clearSelectedBrand();
    await router.push("/brand-select");
    setLoadingSwitchBrand(false);
  };

  const handleLogout = async () => {
    setLoadingLogout(true);
    setError(null);
    try {
      const destination = await logoutRedirect(window.location.origin);
      clearSelectedBrand();
      window.location.assign(destination);
    } catch {
      setError("Unable to sign out. Please try again.");
    } finally {
      setLoadingLogout(false);
    }
  };

  const handleGoogleLink = async () => {
    setLoadingGoogleLink(true);
    setError(null);
    try {
      const response = await fetch(withBase("/api/auth/google/link"), {
        method: "POST",
        credentials: "include",
      });
      const payload = await response.json().catch(() => ({}));
      if (response.ok && payload.redirectUrl) {
        window.location.assign(
          safeAuthRedirect(payload.redirectUrl, window.location.origin),
        );
      } else if (
        (payload.error === "REAUTH_REQUIRED" ||
          payload.code === "REAUTH_REQUIRED") &&
        payload.reauthUrl
      ) {
        window.location.assign(
          safeAuthRedirect(payload.reauthUrl, window.location.origin),
        );
      } else {
        setError(
          authErrorMessage(payload.code ?? payload.error ?? "link_failed"),
        );
      }
    } catch {
      setError("Unable to connect Google right now. Please try again.");
    } finally {
      setLoadingGoogleLink(false);
    }
  };

  const applyThemePatch = (value: any) => {
    dispatch(ThemeChanger(value) as any);
  };

  const handleThemeChange = (nextTheme: "light" | "dark" | "robinhood") => {
    if (nextTheme === "light") {
      switcherdata.Light(applyThemePatch, "clicked");
      return;
    }
    if (nextTheme === "dark") {
      switcherdata.Dark(applyThemePatch, "clicked");
      return;
    }
    switcherdata.Robinhood(applyThemePatch, "clicked");
  };

  if (checking) return null;

  return (
    <>
      <Seo title="Account" />

      <section className="mobile-account-page">
        <Card className="custom-card mobile-account-page__card">
          <Card.Body>
            <div className="mobile-account-page__header">
              <span className="mobile-account-page__avatar" aria-hidden="true">
                <i className="ri-user-3-line"></i>
              </span>
              <div>
                <h1 className="mobile-account-page__title mb-1">Account</h1>
                <p className="mobile-account-page__subtitle mb-0">
                  Manage your session and brand access.
                </p>
              </div>
            </div>

            {error || authErrorMessage(router.query.auth_error) ? (
              <Alert variant="warning" className="mt-3 mb-0">
                {error || authErrorMessage(router.query.auth_error)}
              </Alert>
            ) : null}

            {loadingIdentity ? (
              <div className="mobile-account-page__loading">
                <Spinner animation="border" size="sm" />
                <span>Loading account details...</span>
              </div>
            ) : (
              <>
                <Form.Group className="mobile-account-page__theme-group">
                  <Form.Label className="mobile-account-page__theme-label mb-1">
                    Theme
                  </Form.Label>
                  <Form.Select
                    value={selectedTheme}
                    onChange={(e) =>
                      handleThemeChange(
                        e.target.value as "light" | "dark" | "robinhood",
                      )
                    }
                    aria-label="Theme selector"
                  >
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                    <option value="robinhood">Robinhood</option>
                  </Form.Select>
                </Form.Group>

                <div className="mobile-account-page__details">
                  <div className="mobile-account-page__detail-row">
                    <span className="mobile-account-page__label">Name</span>
                    <span className="mobile-account-page__value">
                      {identity.displayName}
                    </span>
                  </div>
                  <div className="mobile-account-page__detail-row">
                    <span className="mobile-account-page__label">Role</span>
                    <span className="mobile-account-page__value">
                      {identity.role}
                    </span>
                  </div>
                  <div className="mobile-account-page__detail-row">
                    <span className="mobile-account-page__label">
                      Organization
                    </span>
                    <span className="mobile-account-page__value">
                      {identity.organization ?? "N/A"}
                    </span>
                  </div>
                  <div className="mobile-account-page__detail-row">
                    <span className="mobile-account-page__label">Brand</span>
                    <span className="mobile-account-page__value">
                      {selectedBrandLabel ?? "No brand selected"}
                    </span>
                  </div>
                  <div className="mobile-account-page__detail-row">
                    <span className="mobile-account-page__label">Email</span>
                    <span className="mobile-account-page__value">
                      {identity.email || "N/A"}
                    </span>
                  </div>
                </div>
              </>
            )}

            {googleEnabled &&
              user?.authProvider &&
              user.authProvider !== "legacy" && (
                <div className="mt-3">
                  {user.googleLinked ? (
                    <p className="text-success mb-0">
                      <i
                        className="ri-checkbox-circle-line me-1"
                        aria-hidden="true"
                      />
                      Google account connected
                    </p>
                  ) : (
                    <>
                      <Button
                        variant="outline-primary"
                        onClick={() => void handleGoogleLink()}
                        disabled={loadingGoogleLink || loadingLogout}
                      >
                        {loadingGoogleLink ? "Connecting..." : "Connect Google"}
                      </Button>
                      <p className="small text-muted mt-2 mb-0">
                        Use the Google account with your approved email address.
                        If asked to confirm your sign-in, use your password and
                        the code emailed to you, then select Connect Google
                        again.
                      </p>
                    </>
                  )}
                </div>
              )}

            <div className="mobile-account-page__actions">
              <Button
                className="mobile-account-page__action-btn"
                variant="outline-primary"
                onClick={() => void handleSwitchBrand()}
                disabled={loadingSwitchBrand || loadingLogout}
              >
                {loadingSwitchBrand ? "Switching..." : "Switch Brand"}
              </Button>
              <Button
                className="mobile-account-page__action-btn"
                variant="danger"
                onClick={() => void handleLogout()}
                disabled={loadingLogout || loadingSwitchBrand}
              >
                {loadingLogout ? "Logging out..." : "Log Out"}
              </Button>
            </div>
          </Card.Body>
        </Card>
      </section>
    </>
  );
}

AccountPage.layout = "ContentLayout";
