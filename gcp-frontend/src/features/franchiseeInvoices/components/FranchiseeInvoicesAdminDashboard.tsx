import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import Link from "next/link";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Form,
  InputGroup,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import { getInvoiceAdmin } from "../api/franchiseeInvoicesApi";
import type {
  InvoiceAdminResponse,
  InvoiceAdminStoreSummary,
} from "../api/types";

function fmtRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(2)}%`;
}

function readinessBadge(store: InvoiceAdminStoreSummary) {
  if (!store.storeIsActive) return <Badge bg="secondary">Inactive</Badge>;
  if (!store.inDailySalesChecklist) {
    return <Badge bg="secondary">Not selected</Badge>;
  }
  if (!store.invoiceEmailEnabled) {
    return <Badge bg="secondary">Email off</Badge>;
  }
  if (store.recipients.length === 0) {
    return <Badge bg="warning">Needs email</Badge>;
  }
  if (store.royaltyRate === null || store.adFundRate === null) {
    return <Badge bg="warning">Needs rate</Badge>;
  }
  return <Badge bg="success">Ready</Badge>;
}

function routeFor(storeId: number, page: "emails" | "royalty" | "invoices") {
  return `/app/analytics/franchisee-invoices/stores/${storeId}/${page}`;
}

export default function FranchiseeInvoicesAdminDashboard() {
  const [admin, setAdmin] = useState<InvoiceAdminResponse | null>(null);
  const [query, setQuery] = useState("");
  const [showChecklistOnly, setShowChecklistOnly] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAdmin = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAdmin(await getInvoiceAdmin());
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load invoice admin: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdmin();
  }, [loadAdmin]);

  const filteredStores = useMemo(() => {
    const stores = admin?.stores ?? [];
    const q = query.trim().toLowerCase();
    return stores.filter((store) => {
      if (showChecklistOnly && !store.inDailySalesChecklist) return false;
      if (!q) return true;
      return [
        store.displayName,
        store.storeKey,
        String(store.storeIdNum ?? ""),
        store.franchiseeName ?? "",
        store.recipients.map((r) => r.email).join(" "),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [admin?.stores, query, showChecklistOnly]);

  return (
    <Fragment>
      <Seo title="Franchisee Invoice Admin" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Franchisee Invoice Admin
          </h1>
          <div className="text-muted fs-13">
            One home base. Each store action opens a focused setup page.
          </div>
        </div>
        <Button
          variant="outline-secondary"
          size="sm"
          onClick={() => void loadAdmin()}
          disabled={loading}
        >
          {loading ? <Spinner animation="border" size="sm" /> : "Refresh"}
        </Button>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      <Row className="g-3 mb-3">
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Selected for billing</div>
              <div className="fs-4 fw-semibold">
                {admin?.counts.dailyChecklistStores ?? "—"}
              </div>
              <div className="text-muted fs-12">
                Synced from{" "}
                <Link href="/app/analytics/rusty-plum-daily-sales-report">
                  Plum Daily Sales Report
                </Link>
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Ready to email</div>
              <div className="fs-4 fw-semibold">
                {admin?.counts.emailReadyStores ?? "—"}
              </div>
              <div className="text-muted fs-12">
                Selected + enabled + recipients
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Need email setup</div>
              <div className="fs-4 fw-semibold">
                {admin?.counts.storesMissingRecipients ?? "—"}
              </div>
              <div className="text-muted fs-12">Among selected stores</div>
            </Card.Body>
          </Card>
        </Col>
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Need rate setup</div>
              <div className="fs-4 fw-semibold">
                {admin?.counts.storesMissingRates ?? "—"}
              </div>
              <div className="text-muted fs-12">Royalty or ad fund missing</div>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-3">
          <div>
            <Card.Title className="mb-0">Stores</Card.Title>
            <div className="text-muted fs-12">
              Use the buttons on each row to configure one thing at a time.
            </div>
          </div>
          <Badge bg="secondary">{filteredStores.length}</Badge>
        </Card.Header>
        <Card.Body>
          <Row className="g-2 align-items-center mb-3">
            <Col lg={7}>
              <InputGroup>
                <InputGroup.Text>
                  <i className="ri-search-line" />
                </InputGroup.Text>
                <Form.Control
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search store, franchisee, email..."
                />
              </InputGroup>
            </Col>
            <Col lg={5}>
              <Form.Check
                type="checkbox"
                checked={showChecklistOnly}
                onChange={(e) => setShowChecklistOnly(e.target.checked)}
                label="Only stores selected in daily-sales checklist"
              />
            </Col>
          </Row>

          <div className="table-responsive">
            <Table bordered hover size="sm" className="mb-0 align-middle">
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Franchisee</th>
                  <th>Status</th>
                  <th>Emails</th>
                  <th>Royalty</th>
                  <th>Ad Fund</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={7} className="text-center text-muted py-4">
                      <Spinner animation="border" size="sm" className="me-2" />
                      Loading stores...
                    </td>
                  </tr>
                ) : filteredStores.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center text-muted py-4">
                      No stores match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredStores.map((store) => (
                    <tr key={store.storeId}>
                      <td>
                        <div className="fw-semibold">
                          #{store.storeKey} · {store.displayName}
                        </div>
                        <div className="text-muted fs-12">
                          {store.inDailySalesChecklist
                            ? "In daily-sales checklist"
                            : "Not in daily-sales checklist"}
                        </div>
                      </td>
                      <td>{store.franchiseeName ?? "—"}</td>
                      <td>{readinessBadge(store)}</td>
                      <td>{store.recipients.length}</td>
                      <td>{fmtRate(store.royaltyRate)}</td>
                      <td>{fmtRate(store.adFundRate)}</td>
                      <td>
                        <div className="d-flex flex-wrap gap-2">
                          <Link
                            href={routeFor(store.storeId, "emails")}
                            className="btn btn-sm btn-outline-secondary"
                          >
                            Emails
                          </Link>
                          <Link
                            href={routeFor(store.storeId, "royalty")}
                            className="btn btn-sm btn-outline-secondary"
                          >
                            Rates
                          </Link>
                          <Link
                            href={routeFor(store.storeId, "invoices")}
                            className="btn btn-sm btn-outline-secondary"
                          >
                            Invoices
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>
    </Fragment>
  );
}
