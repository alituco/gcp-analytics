import React, { Fragment } from "react";
import { Alert, Button, Card, Form, Spinner, Table } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import { useRustyPlumDailySales } from "../hooks/useRustyPlumDailySales";

function displayValue(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") {
    return "-";
  }
  return String(value);
}

export default function RustyPlumDailySalesDashboard() {
  const {
    loading,
    pdfLoading,
    error,
    result,
    busiDate,
    setBusiDate,
    runReport,
    downloadPdf,
  } = useRustyPlumDailySales();

  return (
    <Fragment>
      <Seo title="Rusty Plum Daily Sales Report" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Rusty Plum Daily Sales Report
          </h1>
          <div className="text-muted fs-13">
            Refresh Plum session and return per-store net sales for a business
            date.
          </div>
        </div>
      </div>

      <Card className="custom-card">
        <Card.Body>
          <div className="d-flex align-items-end gap-3 flex-wrap">
            <Form.Group controlId="busiDateInput">
              <Form.Label className="mb-1">busi_date</Form.Label>
              <Form.Control
                type="date"
                value={busiDate}
                onChange={(e) => setBusiDate(e.target.value)}
                disabled={loading}
              />
            </Form.Group>

            <Button
              variant="primary"
              disabled={loading || pdfLoading}
              onClick={runReport}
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

            <Button
              variant="success"
              disabled={loading || pdfLoading}
              onClick={downloadPdf}
            >
              {pdfLoading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Generating PDF...
                </>
              ) : (
                "Generate Plum Hybrid Daily Flash PDF"
              )}
            </Button>
          </div>
        </Card.Body>
      </Card>

      {error ? (
        <Alert variant="danger" className="mt-3 mb-0">
          {error}
        </Alert>
      ) : null}

      {result ? (
        <>
          <Card className="custom-card mt-3">
            <Card.Header>
              <Card.Title className="mb-0">Net Sales By Store</Card.Title>
            </Card.Header>
            <Card.Body>
              <div className="mb-2 text-muted fs-13">
                busi_date: <strong>{result.busiDate || busiDate}</strong>
              </div>
              <div className="table-responsive">
                <Table bordered hover size="sm" className="mb-0">
                  <thead>
                    <tr>
                      <th>store_id</th>
                      <th>ssPK</th>
                      <th>net_sales</th>
                      <th>gross_sales</th>
                      <th>status_code</th>
                      <th>host_used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.stores.map((row) => (
                      <tr key={`${row.ssPK}-${row.store_id}`}>
                        <td>{displayValue(row.store_id)}</td>
                        <td>{displayValue(row.ssPK)}</td>
                        <td>{displayValue(row.net_sales)}</td>
                        <td>{displayValue(row.gross_sales)}</td>
                        <td>{displayValue(row.status_code)}</td>
                        <td>{displayValue(row.host_used)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card.Body>
          </Card>

          <Card className="custom-card mt-3">
            <Card.Header>
              <Card.Title className="mb-0">Plum Session Cookies</Card.Title>
            </Card.Header>
            <Card.Body>
              <Form.Group controlId="plumCookieRaw">
                <Form.Label className="mb-1">Cookie Header</Form.Label>
                <Form.Control
                  as="textarea"
                  rows={5}
                  readOnly
                  value={result.rawCookiesText || ""}
                />
              </Form.Group>

              <Form.Group controlId="plumCookieJson" className="mt-3">
                <Form.Label className="mb-1">cookies.json</Form.Label>
                <Form.Control
                  as="textarea"
                  rows={8}
                  readOnly
                  value={JSON.stringify(result.cookies ?? {}, null, 2)}
                />
              </Form.Group>

              <Form.Group controlId="plumHeaderJson" className="mt-3">
                <Form.Label className="mb-1">headers.json</Form.Label>
                <Form.Control
                  as="textarea"
                  rows={4}
                  readOnly
                  value={JSON.stringify(result.headers ?? {}, null, 2)}
                />
              </Form.Group>
            </Card.Body>
          </Card>
        </>
      ) : null}
    </Fragment>
  );
}
