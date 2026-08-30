import Link from "next/link";
import { useRouter } from "next/router";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getInvoiceDetail } from "@/src/features/franchiseeInvoices/api/franchiseeInvoicesApi";
import type { FranchiseeInvoiceDetail } from "@/src/features/franchiseeInvoices/api/types";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmtMoney(value: number | null | undefined): string {
  return USD.format(Number.isFinite(value ?? NaN) ? Number(value) : 0);
}

function fmtRateBps(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value / 100).toFixed(2)}%`;
}

function fmtTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function statusVariant(status: string): string {
  if (status === "sent" || status === "paid") return "success";
  if (status === "pending_email") return "primary";
  if (status === "missing_email" || status === "missing_data") return "warning";
  if (status === "failed" || status === "voided") return "danger";
  return "secondary";
}

function InvoiceDetailPage() {
  const { checking } = useRequireAnalyticsModule("franchisee-invoices", {
    brandOverride: "rusty_taco",
    requiredBrand: "rusty_taco",
    requiredCapability: "rusty.plum.admin",
  });
  const router = useRouter();
  const invoiceId = useMemo(() => {
    const raw = router.query.invoiceId;
    const value = Array.isArray(raw) ? raw[0] : raw;
    const parsed = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [router.query.invoiceId]);

  const [invoice, setInvoice] = useState<FranchiseeInvoiceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAudit, setShowAudit] = useState(false);

  const loadInvoice = useCallback(async () => {
    if (!invoiceId) return;
    setLoading(true);
    setError(null);
    try {
      const payload = await getInvoiceDetail(invoiceId);
      setInvoice(payload.invoice);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load invoice: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, [invoiceId]);

  useEffect(() => {
    if (checking || !invoiceId) return;
    void loadInvoice();
  }, [checking, invoiceId, loadInvoice]);

  if (checking) return null;

  return (
    <Fragment>
      <Seo title="Franchisee Invoice Detail" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Invoice Detail</h1>
          <div className="text-muted fs-13">
            {invoice
              ? `${invoice.invoiceNumber} · ${invoice.storeKey ?? "—"} ${invoice.storeName ?? ""}`
              : "Rendered invoice and delivery audit."}
          </div>
        </div>
        <Link
          href="/app/analytics/franchisee-invoices"
          className="btn btn-outline-secondary btn-sm"
        >
          Back to Invoice Admin
        </Link>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      {loading ? (
        <Card className="custom-card">
          <Card.Body className="text-center text-muted py-5">
            <Spinner animation="border" size="sm" className="me-2" />
            Loading invoice...
          </Card.Body>
        </Card>
      ) : !invoice ? (
        <Alert variant="warning">Invoice not found.</Alert>
      ) : (
        <Fragment>
          <Row className="g-3 mb-3">
            <Col md={3}>
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">Status</div>
                  <Badge bg={statusVariant(invoice.status)}>
                    {invoice.status}
                  </Badge>
                  <div className="mt-3 text-muted fs-12">Sent</div>
                  <div className="fw-semibold">
                    {fmtTimestamp(invoice.sentAt)}
                  </div>
                </Card.Body>
              </Card>
            </Col>
            <Col md={3}>
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">Net Sales</div>
                  <div className="fs-5 fw-semibold">
                    {fmtMoney(invoice.netSalesBasis)}
                  </div>
                  <div className="text-muted fs-12">
                    {invoice.periodStart} to {invoice.periodEnd}
                  </div>
                </Card.Body>
              </Card>
            </Col>
            <Col md={3}>
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">Royalty</div>
                  <div className="fs-5 fw-semibold">
                    {fmtMoney(invoice.royaltyAmount)}
                  </div>
                  <div className="text-muted fs-12">
                    Ad fund {fmtMoney(invoice.adFundAmount)}
                  </div>
                </Card.Body>
              </Card>
            </Col>
            <Col md={3}>
              <Card className="custom-card h-100">
                <Card.Body>
                  <div className="text-muted fs-12">Total</div>
                  <div className="fs-5 fw-semibold">
                    {fmtMoney(invoice.totalAmount)}
                  </div>
                  <div className="text-muted fs-12">
                    Balance {fmtMoney(invoice.balanceDue)}
                  </div>
                </Card.Body>
              </Card>
            </Col>
          </Row>

          {invoice.reviewReason ? (
            <Alert variant="warning">{invoice.reviewReason}</Alert>
          ) : null}

          <Card className="custom-card mb-3">
            <Card.Header>
              <Card.Title className="mb-0">Rendered Invoice</Card.Title>
            </Card.Header>
            <Card.Body>
              {invoice.html ? (
                <iframe
                  title={invoice.invoiceNumber}
                  srcDoc={invoice.html}
                  style={{
                    width: "100%",
                    minHeight: 720,
                    border: "1px solid #d8dee9",
                    background: "white",
                  }}
                />
              ) : (
                <div className="text-muted">No rendered HTML stored.</div>
              )}
            </Card.Body>
          </Card>

          <div className="d-flex justify-content-end mb-3">
            <Button
              variant="outline-secondary"
              size="sm"
              onClick={() => setShowAudit((prev) => !prev)}
            >
              {showAudit ? "Hide audit details" : "Show audit details"}
            </Button>
          </div>

          {showAudit ? (
            <Row className="g-3">
              <Col xl={8}>
                <Card className="custom-card">
                  <Card.Header>
                    <Card.Title className="mb-0">Lines</Card.Title>
                  </Card.Header>
                  <Card.Body>
                    <div className="table-responsive">
                      <Table
                        bordered
                        hover
                        size="sm"
                        className="mb-0 align-middle"
                      >
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Type</th>
                            <th>Fee</th>
                            <th>Rate</th>
                            <th>Net Sales</th>
                            <th>Amount</th>
                            <th>Source</th>
                          </tr>
                        </thead>
                        <tbody>
                          {invoice.lines.length === 0 ? (
                            <tr>
                              <td
                                colSpan={7}
                                className="text-center text-muted py-4"
                              >
                                No line items.
                              </td>
                            </tr>
                          ) : (
                            invoice.lines.map((line) => (
                              <tr key={line.lineId}>
                                <td>{line.businessDate ?? "—"}</td>
                                <td>
                                  <Badge
                                    bg={
                                      line.lineType ===
                                      "prior_period_adjustment"
                                        ? "info"
                                        : "secondary"
                                    }
                                  >
                                    {line.lineType}
                                  </Badge>
                                </td>
                                <td>{line.feeType}</td>
                                <td>
                                  {fmtRateBps(line.rateBps)}
                                  {line.metadata.rateMissing ? (
                                    <Badge bg="warning" className="ms-2">
                                      0%
                                    </Badge>
                                  ) : null}
                                </td>
                                <td>{fmtMoney(line.netSalesSnapshot)}</td>
                                <td>{fmtMoney(line.lineAmount)}</td>
                                <td>
                                  {line.sourceSalesId
                                    ? `plum_daily_store_sales:${line.sourceSalesId}`
                                    : "—"}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </Table>
                    </div>
                  </Card.Body>
                </Card>
              </Col>
              <Col xl={4}>
                <Card className="custom-card">
                  <Card.Header>
                    <Card.Title className="mb-0">Deliveries</Card.Title>
                  </Card.Header>
                  <Card.Body>
                    <div className="table-responsive">
                      <Table
                        bordered
                        hover
                        size="sm"
                        className="mb-0 align-middle"
                      >
                        <thead>
                          <tr>
                            <th>Recipient</th>
                            <th>Status</th>
                            <th>Time</th>
                          </tr>
                        </thead>
                        <tbody>
                          {invoice.deliveries.length === 0 ? (
                            <tr>
                              <td
                                colSpan={3}
                                className="text-center text-muted py-4"
                              >
                                No delivery attempts.
                              </td>
                            </tr>
                          ) : (
                            invoice.deliveries.map((delivery) => (
                              <tr key={delivery.deliveryId}>
                                <td>{delivery.recipientEmail}</td>
                                <td>
                                  <Badge bg={statusVariant(delivery.status)}>
                                    {delivery.status}
                                  </Badge>
                                </td>
                                <td>
                                  {fmtTimestamp(
                                    delivery.sentAt ??
                                      delivery.failedAt ??
                                      delivery.attemptedAt,
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </Table>
                    </div>
                  </Card.Body>
                </Card>
              </Col>
            </Row>
          ) : null}
        </Fragment>
      )}
    </Fragment>
  );
}

InvoiceDetailPage.layout = "ContentLayout";

export default InvoiceDetailPage;
