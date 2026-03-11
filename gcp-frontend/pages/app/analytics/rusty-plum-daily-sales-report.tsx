import React, { Fragment, useState } from "react";
import { Alert, Button, Card, Spinner } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import {
  runRustyPlumDailySalesReport,
  type RustyPlumDailySalesReportResponse,
} from "@/src/lib/api/rusty";

export default function RustyPlumDailySalesReportPage() {
  const { checking } = useRequireAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] =
    useState<RustyPlumDailySalesReportResponse | null>(null);

  if (checking) return null;

  return (
    <Fragment>
      <Seo title="Rusty Plum Daily Sales Report" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Rusty Plum Daily Sales Report
          </h1>
          <div className="text-muted fs-13">
            Trigger Plum cookie refresh and return raw cookies JSON.
          </div>
        </div>
      </div>

      <Card className="custom-card">
        <Card.Body>
          <Button
            variant="primary"
            disabled={loading}
            onClick={async () => {
              try {
                setLoading(true);
                setError(null);
                const payload = await runRustyPlumDailySalesReport();
                if (payload.rawCookiesText) {
                  // Debug print requested for visual verification.
                  console.log(
                    "[rusty_plum_daily_sales_report] raw cookies:",
                    payload.rawCookiesText,
                  );
                }
                setResult(payload);
              } catch (err) {
                const message =
                  err instanceof Error ? err.message : "Unknown error";
                setError(message);
              } finally {
                setLoading(false);
              }
            }}
          >
            {loading ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Running...
              </>
            ) : (
              "rusty_plum_daily_sales_report"
            )}
          </Button>
        </Card.Body>
      </Card>

      {error ? (
        <Alert variant="danger" className="mt-3 mb-0">
          {error}
        </Alert>
      ) : null}

      {result ? (
        <Card className="custom-card mt-3">
          <Card.Header>
            <Card.Title className="mb-0">Raw Cookies Text</Card.Title>
          </Card.Header>
          <Card.Body>
            <pre
              style={{
                marginBottom: 0,
                maxHeight: 220,
                overflow: "auto",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {result.rawCookiesText || "<empty>"}
            </pre>
          </Card.Body>
        </Card>
      ) : null}

      {result ? (
        <Card className="custom-card mt-3">
          <Card.Header>
            <Card.Title className="mb-0">Response</Card.Title>
          </Card.Header>
          <Card.Body>
            <pre
              style={{
                marginBottom: 0,
                maxHeight: 480,
                overflow: "auto",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {JSON.stringify(result, null, 2)}
            </pre>
          </Card.Body>
        </Card>
      ) : null}
    </Fragment>
  );
}

RustyPlumDailySalesReportPage.layout = "ContentLayout";
