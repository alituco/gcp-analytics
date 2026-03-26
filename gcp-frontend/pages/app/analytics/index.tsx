import Link from "next/link";
import React, { Fragment } from "react";
import { Card, Col, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const AnalyticsHome = () => {
  const { checking, accessibleBrands, capabilities } = useRequireAuth();
  if (checking) return null;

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

  return (
    <Fragment>
      <Seo title="Analytics" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2">
        <div>
          <h1 className="page-title fw-medium fs-18 mb-0">Analytics</h1>
          <div className="mt-2 text-muted fs-12">Pick a report.</div>
        </div>
      </div>

      <Row>
        {visibleAnalytics.map((a) => (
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
        {visibleAnalytics.length === 0 ? (
          <Col xl={12}>
            <Card className="custom-card">
              <Card.Body>
                <div className="text-muted fs-13">
                  No analytics pages are available for your account.
                </div>
              </Card.Body>
            </Card>
          </Col>
        ) : null}
      </Row>
    </Fragment>
  );
};

AnalyticsHome.layout = "ContentLayout";
export default AnalyticsHome;
