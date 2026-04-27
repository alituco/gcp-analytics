import Link from "next/link";
import React, { Fragment } from "react";
import { Card, Col, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const IN_PROGRESS_IDS = ["olo", "store-analysis", "leaderboard", "momos"];

const AnalyticsHome = () => {
  const { checking, accessibleBrands, capabilities } = useRequireAuth();

  const renderLoadingSkeleton = () => (
    <Fragment>
      <div className="mb-4">
        <div className="mb-3 placeholder-glow">
          <span className="placeholder col-3 mb-2 d-block" />
          <span className="placeholder col-5 d-block" />
        </div>
        <Row>
          {Array.from({ length: 6 }).map((_, index) => (
            <Col
              key={`analytics-skeleton-${index}`}
              xl={4}
              lg={6}
              className="mb-3"
            >
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="placeholder-glow mb-3">
                    <span className="placeholder col-8 d-block mb-2" />
                    <span className="placeholder col-10 d-block mb-2" />
                    <span className="placeholder col-6 d-block" />
                  </div>
                  <div className="placeholder-glow mt-3">
                    <span
                      className="placeholder col-4 d-inline-block"
                      style={{ minHeight: "32px", borderRadius: "0.5rem" }}
                    />
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      </div>

      <div className="mb-4">
        <div className="mb-3 placeholder-glow">
          <span className="placeholder col-2 mb-2 d-block" />
          <span className="placeholder col-4 d-block" />
        </div>
        <Row>
          {Array.from({ length: 2 }).map((_, index) => (
            <Col key={`plum-skeleton-${index}`} xl={4} lg={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="placeholder-glow mb-3">
                    <span className="placeholder col-7 d-block mb-2" />
                    <span className="placeholder col-10 d-block mb-2" />
                    <span className="placeholder col-5 d-block" />
                  </div>
                  <div className="placeholder-glow mt-3">
                    <span
                      className="placeholder col-4 d-inline-block"
                      style={{ minHeight: "32px", borderRadius: "0.5rem" }}
                    />
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      </div>
    </Fragment>
  );

  const visibleAnalytics = ANALYTICS_REGISTRY.filter((entry) => {
    if (
      entry.requiredBrand &&
      !accessibleBrands.includes(entry.requiredBrand)
    ) {
      return false;
    }
    if (
      entry.requiredCapability &&
      !capabilities.includes(entry.requiredCapability)
    ) {
      return false;
    }
    return true;
  });

  const inProgressItems = IN_PROGRESS_IDS.map((id) =>
    visibleAnalytics.find((entry) => entry.id === id),
  ).filter((entry): entry is (typeof visibleAnalytics)[number] =>
    Boolean(entry),
  );

  const analyticsItems = visibleAnalytics.filter(
    (entry) =>
      (entry.category ?? "analytics") === "analytics" &&
      !IN_PROGRESS_IDS.includes(entry.id),
  );
  const plumAdminItems = visibleAnalytics.filter(
    (entry) => entry.category === "plum_admin",
  );

  const renderSection = (
    title: string,
    subtitle: string,
    items: typeof visibleAnalytics,
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-4">
        <div className="mb-3">
          <h2 className="fw-medium fs-16 mb-1">{title}</h2>
          <div className="text-muted fs-12">{subtitle}</div>
        </div>
        <Row>
          {items.map((a) => (
            <Col key={a.id} xl={4} lg={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between">
                    <div>
                      <h6 className="fw-medium mb-1">{a.title}</h6>
                      {a.description ? (
                        <div className="text-muted fs-12">{a.description}</div>
                      ) : null}
                      {a.status ? (
                        <div className="mt-2">
                          <span className="badge bg-light text-muted">
                            {a.status}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-3">
                    <Link className="btn btn-primary btn-sm" href={a.href}>
                      Open
                    </Link>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      </div>
    );
  };

  const renderInProgressSection = (items: typeof visibleAnalytics) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-4">
        <div className="mb-3">
          <h2 className="fw-medium fs-16 mb-1">In Progress</h2>
          <div className="text-muted fs-12">
            Pages still being finalized. Paths are listed for reference.
          </div>
        </div>
        <Row>
          {items.map((a) => (
            <Col key={a.id} xl={4} lg={6} className="mb-3">
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="d-flex align-items-start justify-content-between">
                    <div>
                      <h6 className="fw-medium mb-1">{a.title}</h6>
                      {a.description ? (
                        <div className="text-muted fs-12">{a.description}</div>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-3">
                    <div className="text-muted fs-11">Path (non-clickable)</div>
                    <code className="d-block text-body fs-12 mt-1">
                      {a.href}
                    </code>
                  </div>
                </Card.Body>
              </Card>
            </Col>
          ))}
        </Row>
      </div>
    );
  };

  return (
    <Fragment>
      <Seo title="Analytics" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2">
        <div></div>
      </div>

      {checking ? renderLoadingSkeleton() : null}

      {!checking
        ? renderSection(
            "Analytics",
            "Dashboards and KPI reporting.",
            analyticsItems,
          )
        : null}
      {!checking
        ? renderSection(
            "Plum Admin Tools",
            "Rusty Plum reporting and ingestion controls.",
            plumAdminItems,
          )
        : null}
      {!checking ? renderInProgressSection(inProgressItems) : null}

      {!checking && visibleAnalytics.length === 0 ? (
        <Row>
          <Col xl={12}>
            <Card className="custom-card">
              <Card.Body>
                <div className="text-muted fs-13">
                  No analytics pages are available for your account.
                </div>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      ) : null}
    </Fragment>
  );
};

AnalyticsHome.layout = "ContentLayout";
export default AnalyticsHome;
