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
  Form,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import {
  getInvoiceAdminStore,
  saveInvoiceAdminStoreConfig,
} from "@/src/features/franchiseeInvoices/api/franchiseeInvoicesApi";
import type {
  InvoiceAdminRecipient,
  InvoiceAdminStoreDetail,
  InvoiceRecipientType,
} from "@/src/features/franchiseeInvoices/api/types";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function StoreInvoiceEmailsPage() {
  const { checking } = useRequireAnalyticsModule("franchisee-invoices", {
    brandOverride: "rusty_taco",
    requiredBrand: "rusty_taco",
    requiredCapability: "rusty.plum.admin",
  });
  const router = useRouter();
  const storeId = useMemo(() => {
    const raw = router.query.storeId;
    const value = Array.isArray(raw) ? raw[0] : raw;
    const parsed = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [router.query.storeId]);

  const [store, setStore] = useState<InvoiceAdminStoreDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [invoiceGenerationEnabled, setInvoiceGenerationEnabled] =
    useState(true);
  const [invoiceEmailEnabled, setInvoiceEmailEnabled] = useState(true);
  const [missingSalesThreshold, setMissingSalesThreshold] = useState("100.00");
  const [draftRecipients, setDraftRecipients] = useState<
    InvoiceAdminRecipient[]
  >([]);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientType, setRecipientType] =
    useState<InvoiceRecipientType>("to");

  const loadStore = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    setError(null);
    try {
      const payload = await getInvoiceAdminStore(storeId);
      setStore(payload.store);
      setInvoiceGenerationEnabled(payload.store.invoiceGenerationEnabled);
      setInvoiceEmailEnabled(payload.store.invoiceEmailEnabled);
      setMissingSalesThreshold(payload.store.missingSalesThreshold.toFixed(2));
      setDraftRecipients(payload.store.recipients);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load email setup: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    if (checking || !storeId) return;
    void loadStore();
  }, [checking, loadStore, storeId]);

  const addRecipient = useCallback(() => {
    const email = recipientEmail.trim().toLowerCase();
    if (!email) return;
    if (!EMAIL_RE.test(email)) {
      setError(`Invalid email: ${email}`);
      return;
    }
    const duplicate = draftRecipients.some(
      (r) => r.email === email && r.recipientType === recipientType,
    );
    if (duplicate) {
      setError(`Duplicate ${recipientType.toUpperCase()} recipient: ${email}`);
      return;
    }
    setDraftRecipients((prev) => [
      ...prev,
      {
        id: -Date.now(),
        email,
        recipientName: recipientName.trim() || null,
        recipientType,
        isActive: true,
      },
    ]);
    setRecipientEmail("");
    setRecipientName("");
    setRecipientType("to");
    setError(null);
  }, [draftRecipients, recipientEmail, recipientName, recipientType]);

  const removeRecipient = useCallback(
    (email: string, type: InvoiceRecipientType) => {
      setDraftRecipients((prev) =>
        prev.filter((r) => !(r.email === email && r.recipientType === type)),
      );
    },
    [],
  );

  const saveConfig = useCallback(async () => {
    if (!storeId) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const threshold = Number(missingSalesThreshold);
      if (!Number.isFinite(threshold) || threshold < 0) {
        setError("Missing-sales threshold must be a non-negative number.");
        return;
      }
      const payload = await saveInvoiceAdminStoreConfig(storeId, {
        invoiceGenerationEnabled,
        invoiceEmailEnabled,
        missingSalesThreshold: threshold,
        recipients: draftRecipients.map((r) => ({
          email: r.email,
          recipientName: r.recipientName,
          recipientType: r.recipientType,
        })),
      });
      setStore(payload.store);
      setInvoiceGenerationEnabled(payload.store.invoiceGenerationEnabled);
      setInvoiceEmailEnabled(payload.store.invoiceEmailEnabled);
      setMissingSalesThreshold(payload.store.missingSalesThreshold.toFixed(2));
      setDraftRecipients(payload.store.recipients);
      setMessage("Invoice email config saved.");
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to save email setup: ${detail}`);
    } finally {
      setSaving(false);
    }
  }, [
    draftRecipients,
    invoiceEmailEnabled,
    invoiceGenerationEnabled,
    missingSalesThreshold,
    storeId,
  ]);

  if (checking) return null;

  return (
    <Fragment>
      <Seo title="Store Invoice Email Setup" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Invoice Email Setup
          </h1>
          <div className="text-muted fs-13">
            {store
              ? `#${store.storeKey} · ${store.displayName}`
              : "Configure who receives invoices for this store."}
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
      {message ? <Alert variant="success">{message}</Alert> : null}

      {loading ? (
        <Card className="custom-card">
          <Card.Body className="text-center text-muted py-5">
            <Spinner animation="border" size="sm" className="me-2" />
            Loading email setup...
          </Card.Body>
        </Card>
      ) : !store ? (
        <Alert variant="warning">Store not found.</Alert>
      ) : (
        <Row className="g-3">
          <Col lg={4}>
            <Card className="custom-card h-100">
              <Card.Header>
                <Card.Title className="mb-0">Store</Card.Title>
              </Card.Header>
              <Card.Body>
                <div className="mb-3">
                  <div className="text-muted fs-12">Store</div>
                  <div className="fw-semibold">
                    #{store.storeKey} · {store.displayName}
                  </div>
                </div>
                <div className="mb-3">
                  <div className="text-muted fs-12">Franchisee</div>
                  <div className="fw-semibold">
                    {store.franchiseeName ?? "—"}
                  </div>
                </div>
                <div className="mb-3">
                  <div className="text-muted fs-12">Daily sales checklist</div>
                  <Badge
                    bg={store.inDailySalesChecklist ? "success" : "secondary"}
                  >
                    {store.inDailySalesChecklist ? "Included" : "Not included"}
                  </Badge>
                </div>
                <div className="text-muted fs-12">
                  A store only receives invoices when it is in the invoice
                  checklist and email sending is enabled.
                </div>
              </Card.Body>
            </Card>
          </Col>

          <Col lg={8}>
            <Card className="custom-card">
              <Card.Header>
                <Card.Title className="mb-0">Recipients</Card.Title>
              </Card.Header>
              <Card.Body>
                <Row className="g-3 mb-3">
                  <Col md={5}>
                    <Form.Check
                      type="switch"
                      checked={invoiceGenerationEnabled}
                      onChange={(e) =>
                        setInvoiceGenerationEnabled(e.target.checked)
                      }
                      label="Enable invoice generation for this store"
                    />
                  </Col>
                  <Col md={4}>
                    <Form.Check
                      type="switch"
                      checked={invoiceEmailEnabled}
                      onChange={(e) => setInvoiceEmailEnabled(e.target.checked)}
                      label="Enable invoice emails"
                    />
                  </Col>
                  <Col md={3}>
                    <Form.Label>Missing threshold</Form.Label>
                    <Form.Control
                      value={missingSalesThreshold}
                      onChange={(e) => setMissingSalesThreshold(e.target.value)}
                    />
                  </Col>
                </Row>

                <Row className="g-2 align-items-end mb-3">
                  <Col md={5}>
                    <Form.Label>Email</Form.Label>
                    <Form.Control
                      value={recipientEmail}
                      onChange={(e) => setRecipientEmail(e.target.value)}
                      placeholder="email@example.com"
                    />
                  </Col>
                  <Col md={4}>
                    <Form.Label>Name optional</Form.Label>
                    <Form.Control
                      value={recipientName}
                      onChange={(e) => setRecipientName(e.target.value)}
                      placeholder="Name"
                    />
                  </Col>
                  <Col md={1}>
                    <Form.Label>Type</Form.Label>
                    <Form.Select
                      value={recipientType}
                      onChange={(e) =>
                        setRecipientType(e.target.value === "cc" ? "cc" : "to")
                      }
                    >
                      <option value="to">To</option>
                      <option value="cc">CC</option>
                    </Form.Select>
                  </Col>
                  <Col md={2}>
                    <Button
                      variant="outline-secondary"
                      className="w-100"
                      onClick={addRecipient}
                    >
                      Add
                    </Button>
                  </Col>
                </Row>

                <div className="table-responsive mb-3">
                  <Table bordered hover size="sm" className="mb-0 align-middle">
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Email</th>
                        <th>Name</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {draftRecipients.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="text-center text-muted">
                            No invoice recipients configured.
                          </td>
                        </tr>
                      ) : (
                        draftRecipients.map((r) => (
                          <tr key={`${r.recipientType}:${r.email}`}>
                            <td>{r.recipientType.toUpperCase()}</td>
                            <td>{r.email}</td>
                            <td>{r.recipientName ?? "—"}</td>
                            <td className="text-end">
                              <Button
                                size="sm"
                                variant="outline-secondary"
                                onClick={() =>
                                  removeRecipient(r.email, r.recipientType)
                                }
                              >
                                Remove
                              </Button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </Table>
                </div>

                <Button
                  variant="secondary"
                  onClick={() => void saveConfig()}
                  disabled={saving}
                >
                  {saving ? (
                    <>
                      <Spinner animation="border" size="sm" className="me-2" />
                      Saving...
                    </>
                  ) : (
                    "Save Email Setup"
                  )}
                </Button>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      )}
    </Fragment>
  );
}

StoreInvoiceEmailsPage.layout = "ContentLayout";

export default StoreInvoiceEmailsPage;
