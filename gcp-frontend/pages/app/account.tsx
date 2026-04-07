import React, { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Form, Spinner } from "react-bootstrap";
import { useRouter } from "next/router";
import { useDispatch, useSelector } from "react-redux";

import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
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
  const { checking } = useRequireAuth();

  const [identity, setIdentity] = useState<AccountIdentity>(FALLBACK_IDENTITY);
  const [loadingIdentity, setLoadingIdentity] = useState(true);
  const [loadingLogout, setLoadingLogout] = useState(false);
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
    try {
      setLoadingLogout(true);
      await fetch(withBase("/api/auth/logout"), {
        method: "POST",
        credentials: "include",
      });
    } catch (_err) {
      // Continue with local sign-out path even if the network call fails.
    } finally {
      clearSelectedBrand();
      await router.push("/");
      setLoadingLogout(false);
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

            {error ? (
              <Alert variant="warning" className="mt-3 mb-0">
                {error}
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
