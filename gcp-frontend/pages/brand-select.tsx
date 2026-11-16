import {
  accessFetch,
  storeSelectedBrand,
  parseAccessView,
  enterAccountAccess,
} from "@/src/lib/access/client";
import {
  getAuthLandingPath,
  type AuthLandingUser,
} from "@/src/lib/auth/authLanding";
import Seo from "@/shared/layouts-components/seo/seo";
import Link from "next/link";
import { useRouter } from "next/router";
import React, { Fragment, useEffect, useState } from "react";
import { Card, Col } from "react-bootstrap";
import { withBase } from "@/src/lib/api/client";

const BrandData: Record<string, { name: string; logo: string; color: string }> =
  {
    rusty_taco: {
      name: "Rusty Taco",
      logo: "/assets/images/brand-logos/rusty-taco.png",
      color: "#e63946",
    },
    dunn_brothers: {
      name: "Dunn Brothers",
      logo: "/assets/images/brand-logos/dunn-brothers.png",
      color: "#2a9d8f",
    },
  };

const ENABLED_BRANDS = new Set(["rusty_taco", "dunn_brothers"]);

const formatBrandName = (brandKey: string) =>
  brandKey
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const BrandSelectPage = () => {
  const router = useRouter();
  const [landingUser, setLandingUser] = useState<AuthLandingUser>({});
  const [brands, setBrands] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        // Check if user is logged in
        const meRes = await accessFetch(withBase("/api/auth/me"), {
          credentials: "include",
        });

        if (!meRes.ok) {
          router.replace("/");
          return;
        }

        const me = await meRes.json();
        const user: AuthLandingUser = {
          ...me.user,
          access: parseAccessView(me.user?.access),
        };
        if (user.access?.selectedContext === "account") enterAccountAccess();
        setLandingUser(user);

        // Fetch accessible brands
        const brandsRes = await accessFetch(withBase("/api/auth/brands"), {
          credentials: "include",
        });

        if (!brandsRes.ok) {
          setError("Failed to load brands");
          return;
        }

        const data = await brandsRes.json();
        const accessibleBrands = data.brands || [];

        if (accessibleBrands.length === 0) {
          setError("No brands available. Contact your administrator.");
          return;
        }

        const enabledBrands = accessibleBrands.filter((brandKey: string) =>
          ENABLED_BRANDS.has(brandKey),
        );

        // If only one enabled brand, auto-select and redirect
        if (enabledBrands.length === 1 && accessibleBrands.length === 1) {
          storeSelectedBrand(enabledBrands[0]);
          router.replace(getAuthLandingPath(user));
          return;
        }

        if (enabledBrands.length === 0) {
          setError(
            "Your available brands are not enabled yet. Check back soon.",
          );
        }

        setBrands(accessibleBrands);
      } catch (err: any) {
        setError(err?.message || "Network error");
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  const selectBrand = (brandKey: string) => {
    storeSelectedBrand(brandKey);
    router.push(getAuthLandingPath(landingUser));
  };

  useEffect(() => {
    document.querySelector("body")?.classList.add("authentication-background");
    return () => {
      document
        .querySelector("body")
        ?.classList.remove("authentication-background");
    };
  }, []);

  if (loading) {
    return (
      <div className="container">
        <div className="row justify-content-center align-items-center authentication authentication-basic h-100">
          <Col xxl={6} xl={7} lg={8} md={10} sm={12}>
            <div className="text-center">
              <div className="spinner-border text-primary" role="status">
                <span className="visually-hidden">Loading...</span>
              </div>
            </div>
          </Col>
        </div>
      </div>
    );
  }

  return (
    <Fragment>
      <Seo title="Select Brand" />
      <div className="container">
        <div className="row justify-content-center align-items-center authentication authentication-basic h-100 pt-3">
          <Col xxl={8} xl={9} lg={10} md={12}>
            <div className="mb-4 text-center">
              <Link
                href="#!"
                className="d-inline-flex justify-content-center w-100"
              >
                <span
                  className="gcp-auth-wordmark"
                  aria-label="Gala Capital Partners"
                >
                  Gala Capital Partners
                </span>
              </Link>
            </div>

            <Card className="custom-card my-4">
              <Card.Body className="p-5">
                <h4 className="text-center mb-3">Select Your Brand</h4>
                <p className="text-center text-muted mb-4">
                  Choose which brand you want to view
                </p>

                {error && (
                  <div className="alert alert-danger text-center mb-4">
                    {error}
                  </div>
                )}

                <div className="row g-4">
                  {brands.map((brandKey) => {
                    const knownBrand = BrandData[brandKey];
                    const brand = knownBrand || {
                      name: formatBrandName(brandKey),
                      logo: "",
                      color: "#6c757d",
                    };
                    const isEnabled = ENABLED_BRANDS.has(brandKey);
                    const tooltipText = `${brand.name} is visible but not selectable yet`;

                    return (
                      <Col key={brandKey} md={6}>
                        <Card
                          className={`custom-card border h-100 ${
                            isEnabled
                              ? "cursor-pointer hover-card"
                              : "disabled-card"
                          }`}
                          onClick={
                            isEnabled ? () => selectBrand(brandKey) : undefined
                          }
                          title={isEnabled ? undefined : tooltipText}
                          style={{
                            cursor: isEnabled ? "pointer" : "not-allowed",
                            transition: "all 0.3s ease",
                            opacity: isEnabled ? 1 : 0.72,
                          }}
                        >
                          <Card.Body className="text-center p-4">
                            <div
                              className="mb-3 d-flex align-items-center justify-content-center"
                              style={{ minHeight: "80px" }}
                            >
                              <h3 className="mb-0">{brand.name}</h3>
                            </div>
                            <button
                              className={`btn w-100 ${
                                isEnabled
                                  ? "btn-primary"
                                  : "btn-outline-secondary"
                              }`}
                              disabled={!isEnabled}
                              title={isEnabled ? undefined : tooltipText}
                              style={{
                                backgroundColor: isEnabled
                                  ? brand.color
                                  : undefined,
                                borderColor: isEnabled
                                  ? brand.color
                                  : undefined,
                              }}
                            >
                              {isEnabled
                                ? `Select ${brand.name}`
                                : `${brand.name} (Coming Soon)`}
                            </button>
                          </Card.Body>
                        </Card>
                      </Col>
                    );
                  })}
                </div>
              </Card.Body>
            </Card>
          </Col>
        </div>
      </div>

      <style jsx>{`
        .hover-card:hover {
          transform: translateY(-4px);
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
        }

        .disabled-card:hover {
          box-shadow: none;
        }
      `}</style>
    </Fragment>
  );
};

export default BrandSelectPage;
