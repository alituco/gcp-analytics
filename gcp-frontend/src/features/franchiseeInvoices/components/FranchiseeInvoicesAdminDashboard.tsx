import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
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
  Overlay,
  Popover,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { useAuthenticatedUser } from "@/src/lib/auth/AuthenticatedUserContext";
import { dailyReportBrands } from "@/src/lib/auth/moduleAccess";

import {
  generateInvoiceRun,
  generateStoreInvoiceRun,
  getInvoiceAdmin,
  saveInvoiceRunSettings,
  sendInvoiceTestRun,
} from "../api/franchiseeInvoicesApi";
import type {
  FranchiseeInvoiceRunSettings,
  GenerateInvoiceRunResponse,
  InvoiceAdminResponse,
  InvoiceAdminStoreSummary,
  SendInvoiceTestRunResponse,
} from "../api/types";
import InvoiceTestRunModal from "./InvoiceTestRunModal";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const WEEKDAYS = [
  { value: 0, label: "Sunday" },
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
];

type SettingsForm = {
  scheduleEnabled: boolean;
  scheduleDayOfWeek: number;
  scheduleTimeLocal: string;
  scheduleTimezone: string;
  recipientOverrideEmail: string;
  summaryRecipientEmails: string;
  subjectLabel: string;
  missingSalesThreshold: string;
};

function settingsToForm(settings: FranchiseeInvoiceRunSettings): SettingsForm {
  return {
    scheduleEnabled: settings.scheduleEnabled,
    scheduleDayOfWeek: settings.scheduleDayOfWeek,
    scheduleTimeLocal: settings.scheduleTimeLocal,
    scheduleTimezone: settings.scheduleTimezone,
    recipientOverrideEmail: settings.recipientOverrideEmail ?? "",
    summaryRecipientEmails: settings.summaryRecipientEmails.join("\n"),
    subjectLabel: settings.subjectLabel,
    missingSalesThreshold: String(settings.missingSalesThreshold.toFixed(2)),
  };
}

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(d.getDate()).padStart(2, "0")}`;
}

function fmtMoney(value: number | null | undefined): string {
  return USD.format(Number.isFinite(value ?? NaN) ? Number(value) : 0);
}

function fmtTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function invoiceStatusVariant(status: string): string {
  if (status === "sent" || status === "paid") return "success";
  if (status === "pending_email") return "primary";
  if (status === "missing_email" || status === "missing_data") return "warning";
  if (status === "failed" || status === "voided") return "danger";
  return "secondary";
}

function fmtRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(2)}%`;
}

function readinessBadge(
  store: InvoiceAdminStoreSummary,
  hasRecipientOverride: boolean,
) {
  if (!store.storeIsActive) return <Badge bg="secondary">Inactive</Badge>;
  if (!store.inDailySalesChecklist) {
    return <Badge bg="secondary">Not selected</Badge>;
  }
  if (!store.invoiceGenerationEnabled) {
    return <Badge bg="secondary">Invoice off</Badge>;
  }
  if (!store.invoiceEmailEnabled) {
    return <Badge bg="secondary">Email off</Badge>;
  }
  if (!hasRecipientOverride && store.recipients.length === 0) {
    return <Badge bg="warning">Needs email</Badge>;
  }
  if (store.royaltyRate === null || store.adFundRate === null) {
    return <Badge bg="warning">Needs rate</Badge>;
  }
  return <Badge bg="success">Ready</Badge>;
}

function latestInvoiceBadge(
  invoice: { invoiceId: number; status: string } | null,
) {
  if (!invoice) return <span className="text-muted">—</span>;
  return (
    <Link
      href={`/app/analytics/franchisee-invoices/invoices/${invoice.invoiceId}`}
    >
      <Badge bg={invoiceStatusVariant(invoice.status)}>{invoice.status}</Badge>
    </Link>
  );
}

function recipientTypeLabel(type: string): string {
  return type === "cc" ? "CC" : "TO";
}

function runResultMessage(result: GenerateInvoiceRunResponse): string {
  const counts = result.counts;
  const parts = [
    `created ${counts.invoicesCreated}`,
    `sent ${counts.invoicesSent}`,
  ];
  if (counts.skippedExisting > 0) {
    parts.push(`skipped existing ${counts.skippedExisting}`);
  }
  if (counts.overriddenExisting > 0) {
    parts.push(`overrode ${counts.overriddenExisting}`);
  }
  parts.push(`adjustments ${fmtMoney(counts.adjustmentAmount)}`);
  parts.push(`missing data ${counts.missingData}`);
  parts.push(`missing email ${counts.missingEmail}`);
  if (counts.failed > 0) {
    parts.push(`failed ${counts.failed}`);
  }
  return `Run ${result.runId}: ${parts.join(", ")}.`;
}

function EmailPreviewContent({
  store,
  recipientOverrideEmail,
}: {
  store: InvoiceAdminStoreSummary;
  recipientOverrideEmail: string | null | undefined;
}) {
  const override = recipientOverrideEmail?.trim() || "";
  const recipients = store.recipients.filter((r) => r.isActive);
  const toRecipients = recipients.filter((r) => r.recipientType !== "cc");
  const ccRecipients = recipients.filter((r) => r.recipientType === "cc");

  return (
    <>
      {override ? (
        <div className="mb-3">
          <div className="d-flex align-items-center gap-2 mb-1">
            <Badge bg="info">Canary override</Badge>
            <span className="fw-semibold">Actual recipient</span>
          </div>
          <div className="text-break">{override}</div>
        </div>
      ) : null}

      {!store.invoiceEmailEnabled ? (
        <Alert variant="warning" className="py-2 px-3 mb-3">
          Invoice emails are disabled for this store.
        </Alert>
      ) : null}

      {!override && recipients.length === 0 ? (
        <Alert variant="warning" className="py-2 px-3 mb-3">
          No active recipients. This store will be marked missing email.
        </Alert>
      ) : null}

      <div className="fw-semibold mb-2">
        {override ? "Configured store recipients" : "Store recipients"}
      </div>
      {recipients.length === 0 ? (
        <div className="text-muted">No store recipients configured.</div>
      ) : (
        <div className="d-grid gap-2">
          {[...toRecipients, ...ccRecipients].map((recipient) => (
            <div
              key={`${recipient.recipientType}:${recipient.email}`}
              className="border rounded p-2"
            >
              <div className="d-flex align-items-center gap-2">
                <Badge
                  bg={
                    recipient.recipientType === "cc" ? "secondary" : "primary"
                  }
                >
                  {recipientTypeLabel(recipient.recipientType)}
                </Badge>
                <span className="text-break">{recipient.email}</span>
              </div>
              {recipient.recipientName ? (
                <div className="text-muted fs-12 mt-1">
                  {recipient.recipientName}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function EmailPreviewTrigger({
  store,
  recipientOverrideEmail,
  children,
}: {
  store: InvoiceAdminStoreSummary;
  recipientOverrideEmail: string | null | undefined;
  children: React.ReactElement;
}) {
  const targetRef = useRef<HTMLSpanElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [show, setShow] = useState(false);

  const clearHideTimer = () => {
    if (!hideTimerRef.current) return;
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  };

  const openPreview = () => {
    clearHideTimer();
    setShow(true);
  };

  const closePreview = () => {
    clearHideTimer();
    hideTimerRef.current = setTimeout(() => setShow(false), 120);
  };

  return (
    <>
      <span
        ref={targetRef}
        className="d-inline-flex"
        onMouseEnter={openPreview}
        onMouseLeave={closePreview}
        onFocus={openPreview}
        onBlur={closePreview}
      >
        {children}
      </span>
      <Overlay
        target={targetRef.current}
        show={show}
        placement="left"
        rootClose
        onHide={() => setShow(false)}
      >
        {(overlayProps) => (
          <Popover
            {...overlayProps}
            id={`invoice-email-preview-${store.storeId}`}
            className="shadow"
            onMouseEnter={openPreview}
            onMouseLeave={closePreview}
            style={{ ...overlayProps.style, zIndex: 1080 }}
          >
            <Popover.Header as="h6">
              #{store.storeKey} · {store.displayName}
            </Popover.Header>
            <Popover.Body style={{ minWidth: 280, maxWidth: 380 }}>
              <EmailPreviewContent
                store={store}
                recipientOverrideEmail={recipientOverrideEmail}
              />
            </Popover.Body>
          </Popover>
        )}
      </Overlay>
    </>
  );
}

function routeFor(storeId: number, page: "emails" | "royalty" | "invoices") {
  return `/app/analytics/franchisee-invoices/stores/${storeId}/${page}`;
}

export default function FranchiseeInvoicesAdminDashboard() {
  const canOpenDailyReport = dailyReportBrands(useAuthenticatedUser()).includes(
    "rusty_taco",
  );
  const [admin, setAdmin] = useState<InvoiceAdminResponse | null>(null);
  const [settingsForm, setSettingsForm] = useState<SettingsForm | null>(null);
  const [asOf, setAsOf] = useState(todayYmd());
  const [query, setQuery] = useState("");
  const [showChecklistOnly, setShowChecklistOnly] = useState(true);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [testRunModalOpen, setTestRunModalOpen] = useState(false);
  const [testEmailSending, setTestEmailSending] = useState(false);
  const [sendingStoreId, setSendingStoreId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadAdmin = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await getInvoiceAdmin();
      setAdmin(payload);
      setSettingsForm(settingsToForm(payload.settings));
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load invoice admin: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, []);

  const saveSettings = useCallback(async () => {
    if (!settingsForm) return;
    const threshold = Number(settingsForm.missingSalesThreshold);
    if (!Number.isFinite(threshold) || threshold < 0) {
      setError("Missing-sales threshold must be a non-negative number.");
      return;
    }
    setSavingSettings(true);
    setError(null);
    setMessage(null);
    try {
      const payload = await saveInvoiceRunSettings({
        scheduleEnabled: settingsForm.scheduleEnabled,
        scheduleDayOfWeek: settingsForm.scheduleDayOfWeek,
        scheduleTimeLocal: settingsForm.scheduleTimeLocal,
        scheduleTimezone: settingsForm.scheduleTimezone,
        recipientOverrideEmail:
          settingsForm.recipientOverrideEmail.trim() || null,
        summaryRecipientEmails: settingsForm.summaryRecipientEmails
          .split(/[\s,;]+/)
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
        subjectLabel: settingsForm.subjectLabel.trim(),
        missingSalesThreshold: threshold,
      });
      setSettingsForm(settingsToForm(payload.settings));
      setAdmin((prev) =>
        prev ? { ...prev, settings: payload.settings } : prev,
      );
      setMessage("Invoice run settings saved.");
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to save settings: ${detail}`);
    } finally {
      setSavingSettings(false);
    }
  }, [settingsForm]);

  const runInvoices = useCallback(
    async (forceExisting = false) => {
      if (
        forceExisting &&
        !window.confirm(
          "Override existing invoices for this selected week? Existing invoices will be voided and replaced before sending new emails.",
        )
      ) {
        return;
      }
      setGenerating(true);
      setError(null);
      setMessage(null);
      try {
        const result = await generateInvoiceRun({
          asOf,
          sendEmails: true,
          forceExisting,
        });
        setMessage(runResultMessage(result));
        await loadAdmin();
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to generate invoices: ${detail}`);
      } finally {
        setGenerating(false);
      }
    },
    [asOf, loadAdmin],
  );

  const sendStoreInvoice = useCallback(
    async (store: InvoiceAdminStoreSummary) => {
      if (
        !window.confirm(
          `Send invoice for #${store.storeKey} ${store.displayName}? If this store already has an invoice for the selected week, it will be voided and replaced.`,
        )
      ) {
        return;
      }
      setSendingStoreId(store.storeId);
      setError(null);
      setMessage(null);
      try {
        const result = await generateStoreInvoiceRun(store.storeId, {
          asOf,
          sendEmails: true,
          forceExisting: true,
          storeId: store.storeId,
        });
        setMessage(`#${store.storeKey}: ${runResultMessage(result)}`);
        await loadAdmin();
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to send store invoice: ${detail}`);
      } finally {
        setSendingStoreId(null);
      }
    },
    [asOf, loadAdmin],
  );

  const openTestRunModal = useCallback(() => {
    setError(null);
    setMessage(null);
    setTestRunModalOpen(true);
  }, []);

  const handleTestRunCompleted = useCallback(
    (result: SendInvoiceTestRunResponse) => {
      const summary = result.summaryEmailSent
        ? "and the master summary"
        : "but the master summary was not sent";
      const detail = `Test audit #${result.testRunId} sent ${result.counts.invoiceEmailsSent} invoice email${
        result.counts.invoiceEmailsSent === 1 ? "" : "s"
      } ${summary} to ${result.recipientEmail}.`;
      const hasWarnings =
        result.counts.invoiceEmailsPrepared !==
          result.counts.invoiceEmailsSent ||
        result.counts.missingData > 0 ||
        result.counts.missingEmail > 0 ||
        result.counts.missingRateWarnings > 0 ||
        result.counts.failed > 0 ||
        !result.summaryEmailSent ||
        result.accountingExports.royalty.status !== "attached" ||
        result.accountingExports.adFund.status !== "attached";
      if (hasWarnings) {
        setError(`${detail} The test completed with items to review.`);
        setMessage(null);
      } else {
        setMessage(detail);
        setError(null);
      }
    },
    [],
  );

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
      {message ? <Alert variant="success">{message}</Alert> : null}

      <Row className="g-3 mb-3">
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Selected for billing</div>
              <div className="fs-4 fw-semibold">
                {admin?.counts.dailyChecklistStores ?? "—"}
              </div>
              {canOpenDailyReport && (
                <div className="text-muted fs-12">
                  Synced from{" "}
                  <Link href="/app/analytics/daily-reports?brand=rusty_taco">
                    Plum Daily Sales Report
                  </Link>
                </div>
              )}
            </Card.Body>
          </Card>
        </Col>
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Invoice checklist</div>
              <div className="fs-4 fw-semibold">
                {admin?.counts.invoiceChecklistStores ?? "—"}
              </div>
              <div className="text-muted fs-12">
                Enabled for weekly invoice generation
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
                Enabled + recipients or canary override
              </div>
            </Card.Body>
          </Card>
        </Col>
        <Col md={3}>
          <Card className="custom-card h-100">
            <Card.Body>
              <div className="text-muted fs-12">Need review</div>
              <div className="fs-4 fw-semibold">
                {(admin?.counts.storesMissingRecipients ?? 0) +
                  (admin?.counts.storesMissingRates ?? 0)}
              </div>
              <div className="text-muted fs-12">
                Missing recipients or rates
              </div>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Row className="g-3 mb-3">
        <Col xl={5}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">Run Settings</Card.Title>
            </Card.Header>
            <Card.Body>
              {settingsForm ? (
                <Row className="g-3">
                  <Col md={6}>
                    <Form.Check
                      type="switch"
                      checked={settingsForm.scheduleEnabled}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? { ...prev, scheduleEnabled: e.target.checked }
                            : prev,
                        )
                      }
                      label="Scheduled send enabled"
                    />
                  </Col>
                  <Col md={6}>
                    <Form.Label>Canary subject label</Form.Label>
                    <Form.Control
                      value={settingsForm.subjectLabel}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? { ...prev, subjectLabel: e.target.value }
                            : prev,
                        )
                      }
                    />
                  </Col>
                  <Col md={4}>
                    <Form.Label>Day</Form.Label>
                    <Form.Select
                      value={settingsForm.scheduleDayOfWeek}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? {
                                ...prev,
                                scheduleDayOfWeek: Number(e.target.value),
                              }
                            : prev,
                        )
                      }
                    >
                      {WEEKDAYS.map((day) => (
                        <option key={day.value} value={day.value}>
                          {day.label}
                        </option>
                      ))}
                    </Form.Select>
                  </Col>
                  <Col md={4}>
                    <Form.Label>Time</Form.Label>
                    <Form.Control
                      type="time"
                      value={settingsForm.scheduleTimeLocal}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? { ...prev, scheduleTimeLocal: e.target.value }
                            : prev,
                        )
                      }
                    />
                  </Col>
                  <Col md={4}>
                    <Form.Label>Timezone</Form.Label>
                    <Form.Control
                      value={settingsForm.scheduleTimezone}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? { ...prev, scheduleTimezone: e.target.value }
                            : prev,
                        )
                      }
                    />
                  </Col>
                  <Col md={8}>
                    <Form.Label>Recipient override</Form.Label>
                    <Form.Control
                      value={settingsForm.recipientOverrideEmail}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? {
                                ...prev,
                                recipientOverrideEmail: e.target.value,
                              }
                            : prev,
                        )
                      }
                      placeholder="aaltaraif@galacapitalpartners.com"
                    />
                  </Col>
                  <Col md={8}>
                    <Form.Label>Master summary recipients</Form.Label>
                    <Form.Control
                      as="textarea"
                      rows={3}
                      value={settingsForm.summaryRecipientEmails}
                      onChange={(e) =>
                        setSettingsForm((prev) =>
                          prev
                            ? {
                                ...prev,
                                summaryRecipientEmails: e.target.value,
                              }
                            : prev,
                        )
                      }
                      placeholder={"president@example.com\nfinance@example.com"}
                    />
                    <div className="text-muted fs-12 mt-1">
                      Receives one internal summary after full invoice runs.
                    </div>
                  </Col>
                  <Col md={4}>
                    <Form.Label>Missing threshold</Form.Label>
                    <InputGroup>
                      <InputGroup.Text>$</InputGroup.Text>
                      <Form.Control
                        value={settingsForm.missingSalesThreshold}
                        onChange={(e) =>
                          setSettingsForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  missingSalesThreshold: e.target.value,
                                }
                              : prev,
                          )
                        }
                      />
                    </InputGroup>
                  </Col>
                  <Col xs={12}>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void saveSettings()}
                      disabled={savingSettings || testEmailSending}
                    >
                      {savingSettings ? (
                        <Spinner animation="border" size="sm" />
                      ) : (
                        "Save Settings"
                      )}
                    </Button>
                  </Col>
                </Row>
              ) : (
                <div className="text-muted">Settings unavailable.</div>
              )}
            </Card.Body>
          </Card>
        </Col>

        <Col xl={7}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
              <div>
                <Card.Title className="mb-0">Manual Run</Card.Title>
                <div className="text-muted fs-12">
                  Live runs use the selected date. Test runs always use the
                  current previous completed week in Los Angeles time.
                </div>
              </div>
              <div className="d-flex align-items-end flex-wrap gap-2">
                <div>
                  <Form.Label className="mb-1">As of</Form.Label>
                  <Form.Control
                    type="date"
                    size="sm"
                    value={asOf}
                    onChange={(e) => setAsOf(e.target.value)}
                    disabled={generating || testEmailSending}
                  />
                </div>
                <Button
                  variant="outline-info"
                  size="sm"
                  onClick={openTestRunModal}
                  disabled={
                    testEmailSending ||
                    generating ||
                    loading ||
                    savingSettings ||
                    sendingStoreId !== null
                  }
                  title="Tests the current previous completed week in Los Angeles time"
                >
                  <i className="ri-mail-send-line me-1" />
                  Send Test Run
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void runInvoices(false)}
                  disabled={
                    generating ||
                    testEmailSending ||
                    loading ||
                    sendingStoreId !== null
                  }
                >
                  {generating ? (
                    <Spinner animation="border" size="sm" />
                  ) : (
                    "Generate + Send"
                  )}
                </Button>
                <Button
                  variant="outline-danger"
                  size="sm"
                  onClick={() => void runInvoices(true)}
                  disabled={
                    generating ||
                    testEmailSending ||
                    loading ||
                    sendingStoreId !== null
                  }
                >
                  Override + Send
                </Button>
              </div>
            </Card.Header>
            <Card.Body>
              <div className="table-responsive">
                <Table bordered hover size="sm" className="mb-0 align-middle">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Store</th>
                      <th>Status</th>
                      <th>Total</th>
                      <th>Sent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(admin?.recentInvoices ?? []).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center text-muted py-4">
                          No invoice runs yet.
                        </td>
                      </tr>
                    ) : (
                      (admin?.recentInvoices ?? [])
                        .slice(0, 8)
                        .map((invoice) => (
                          <tr key={invoice.invoiceId}>
                            <td>
                              <Link
                                href={`/app/analytics/franchisee-invoices/invoices/${invoice.invoiceId}`}
                              >
                                {invoice.invoiceNumber}
                              </Link>
                              {invoice.warningCount > 0 ? (
                                <Badge bg="warning" className="ms-2">
                                  {invoice.warningCount}
                                </Badge>
                              ) : null}
                            </td>
                            <td>
                              {invoice.storeKey ? `#${invoice.storeKey}` : "—"}{" "}
                              {invoice.storeName ?? ""}
                              <div className="text-muted fs-12">
                                Net sales {fmtMoney(invoice.netSalesBasis)}
                              </div>
                            </td>
                            <td>
                              <Badge bg={invoiceStatusVariant(invoice.status)}>
                                {invoice.status}
                              </Badge>
                            </td>
                            <td>
                              <div className="fw-semibold">
                                {fmtMoney(invoice.totalAmount)}
                              </div>
                              <div className="text-muted fs-12">
                                Royalty {fmtMoney(invoice.royaltyAmount)} · Ad
                                fund {fmtMoney(invoice.adFundAmount)}
                                {invoice.adjustmentAmount !== 0
                                  ? ` · Adj ${fmtMoney(invoice.adjustmentAmount)}`
                                  : ""}
                              </div>
                            </td>
                            <td>{fmtTimestamp(invoice.sentAt)}</td>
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
                  <th>Status</th>
                  <th>Emails</th>
                  <th>Rates</th>
                  <th>Latest</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={6} className="text-center text-muted py-4">
                      <Spinner animation="border" size="sm" className="me-2" />
                      Loading stores...
                    </td>
                  </tr>
                ) : filteredStores.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center text-muted py-4">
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
                          {store.franchiseeName ?? "No franchisee"} · Missing
                          below {fmtMoney(store.missingSalesThreshold)}
                        </div>
                      </td>
                      <td>
                        {readinessBadge(
                          store,
                          Boolean(admin?.settings.recipientOverrideEmail),
                        )}
                        {!store.invoiceGenerationEnabled ? (
                          <div className="text-muted fs-12 mt-1">
                            Generation off
                          </div>
                        ) : null}
                        {!store.invoiceEmailEnabled ? (
                          <div className="text-muted fs-12 mt-1">Email off</div>
                        ) : null}
                      </td>
                      <td>
                        <EmailPreviewTrigger
                          store={store}
                          recipientOverrideEmail={
                            admin?.settings.recipientOverrideEmail
                          }
                        >
                          <span
                            className="d-inline-flex align-items-center gap-1"
                            role="button"
                            tabIndex={0}
                          >
                            {admin?.settings.recipientOverrideEmail ? (
                              <Badge bg="info">Override</Badge>
                            ) : (
                              store.recipients.length
                            )}
                            <i className="ri-eye-line text-muted" />
                          </span>
                        </EmailPreviewTrigger>
                      </td>
                      <td>
                        <div>Royalty {fmtRate(store.royaltyRate)}</div>
                        <div className="text-muted fs-12">
                          Ad fund {fmtRate(store.adFundRate)}
                        </div>
                      </td>
                      <td>{latestInvoiceBadge(store.lastInvoice)}</td>
                      <td>
                        <div className="d-flex flex-wrap gap-2">
                          <Button
                            variant="outline-primary"
                            size="sm"
                            onClick={() => void sendStoreInvoice(store)}
                            disabled={
                              generating ||
                              testEmailSending ||
                              loading ||
                              sendingStoreId === store.storeId
                            }
                          >
                            {sendingStoreId === store.storeId ? (
                              <Spinner animation="border" size="sm" />
                            ) : (
                              "Send"
                            )}
                          </Button>
                          <EmailPreviewTrigger
                            store={store}
                            recipientOverrideEmail={
                              admin?.settings.recipientOverrideEmail
                            }
                          >
                            <Link
                              href={routeFor(store.storeId, "emails")}
                              className="btn btn-sm btn-outline-secondary"
                            >
                              Emails
                            </Link>
                          </EmailPreviewTrigger>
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

      <InvoiceTestRunModal
        show={testRunModalOpen}
        expectedInvoiceCount={
          admin
            ? admin.stores.filter(
                (store) =>
                  store.storeIsActive && store.invoiceGenerationEnabled,
              ).length
            : null
        }
        onHide={() => setTestRunModalOpen(false)}
        onSend={sendInvoiceTestRun}
        onSendingChange={setTestEmailSending}
        onCompleted={handleTestRunCompleted}
      />
    </Fragment>
  );
}
