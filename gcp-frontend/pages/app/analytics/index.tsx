import Link from "next/link";
import React, { Fragment } from "react";
import { Card, Col, Row } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { ANALYTICS_REGISTRY } from "@/src/config/analyticsRegistry";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const AnalyticsHome = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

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
        {ANALYTICS_REGISTRY.map((a) => (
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
    </Fragment>
  );
};

AnalyticsHome.layout = "ContentLayout";
export default AnalyticsHome;
