import React, { useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, Form, Modal, Spinner } from "react-bootstrap";

import type {
  SendInvoiceTestRunBody,
  SendInvoiceTestRunResponse,
} from "../api/types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_TEST_INVOICE_EMAILS = 60;
const MAX_TEST_TOTAL_EMAILS = MAX_TEST_INVOICE_EMAILS + 1;
const US_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const LA_YMD = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "America/Los_Angeles",
});
const LA_TIMESTAMP = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Los_Angeles",
  timeZoneName: "short",
});

type InvoiceTestRunModalProps = {
  show: boolean;
  expectedInvoiceCount: number | null;
  onHide: () => void;
  onSend: (body: SendInvoiceTestRunBody) => Promise<SendInvoiceTestRunResponse>;
  onSendingChange: (sending: boolean) => void;
  onCompleted?: (result: SendInvoiceTestRunResponse) => void;
};

function createUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(
    12,
    16,
  )}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function todayInLosAngeles(): string {
  const parts = LA_YMD.formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (!year || !month || !day) {
    throw new Error("Could not determine the current Los Angeles date.");
  }
  return `${year}-${month}-${day}`;
}

function previousWeekForAsOf(asOf: string): {
  start: string;
  end: string;
} | null {
  const parsed = new Date(`${asOf}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  const daysSinceMonday = (parsed.getUTCDay() + 6) % 7;
  const currentMonday = addUtcDays(parsed, -daysSinceMonday);
  return {
    start: addUtcDays(currentMonday, -7).toISOString().slice(0, 10),
    end: addUtcDays(currentMonday, -1).toISOString().slice(0, 10),
  };
}

function formatYmd(value: string): string {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? value : US_DATE.format(parsed);
}

function formatGeneratedAt(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : LA_TIMESTAMP.format(parsed);
}

function accountingExportLabel(
  accountingExport: SendInvoiceTestRunResponse["accountingExports"]["royalty"],
): string {
  if (accountingExport.status === "attached") {
    return `${accountingExport.filename ?? "Accounting CSV"} (${accountingExport.rowCount} rows)`;
  }
  if (accountingExport.status === "empty") {
    return "No accounting CSV rows were available.";
  }
  return accountingExport.error
    ? `Accounting CSV failed: ${accountingExport.error}`
    : "Accounting CSV generation failed.";
}

export default function InvoiceTestRunModal({
  show,
  expectedInvoiceCount,
  onHide,
  onSend,
  onSendingChange,
  onCompleted,
}: InvoiceTestRunModalProps) {
  const [asOf, setAsOf] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [recipientTouched, setRecipientTouched] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SendInvoiceTestRunResponse | null>(null);

  const period = useMemo(() => previousWeekForAsOf(asOf), [asOf]);
  const normalizedRecipient = recipientEmail.trim().toLowerCase();
  const recipientIsValid = EMAIL_RE.test(normalizedRecipient);

  useEffect(() => {
    if (!show) return;
    setAsOf(todayInLosAngeles());
    setRecipientEmail("");
    setRecipientTouched(false);
    setConfirmed(false);
    setIdempotencyKey(createUuid());
    setSubmitted(false);
    setSending(false);
    setError(null);
    setResult(null);
    onSendingChange(false);
  }, [onSendingChange, show]);

  const handleRecipientChange = (value: string) => {
    setRecipientEmail(value);
    setConfirmed(false);
    setError(null);
    setResult(null);
    setIdempotencyKey(createUuid());
    setSubmitted(false);
  };

  const handleHide = () => {
    if (!sending) onHide();
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setRecipientTouched(true);
    if (
      !asOf ||
      !recipientIsValid ||
      !confirmed ||
      sending ||
      !idempotencyKey
    ) {
      return;
    }

    let requestAsOf = asOf;
    if (!submitted) {
      requestAsOf = todayInLosAngeles();
      if (requestAsOf !== asOf) {
        setAsOf(requestAsOf);
        setConfirmed(false);
        setError(
          "The Los Angeles business date changed. Review the updated billing period and confirm again.",
        );
        return;
      }
    }
    setSubmitted(true);
    setSending(true);
    onSendingChange(true);
    setError(null);
    setResult(null);
    try {
      const response = await onSend({
        asOf: requestAsOf,
        recipientEmail: normalizedRecipient,
        idempotencyKey,
        confirmation: true,
      });
      setResult(response);
      onCompleted?.(response);
    } catch (sendError) {
      const detail =
        sendError instanceof Error ? sendError.message : "unknown error";
      setError(detail);
      if (detail.includes("current Los Angeles business date")) {
        setAsOf(todayInLosAngeles());
        setConfirmed(false);
        setIdempotencyKey(createUuid());
        setSubmitted(false);
      }
    } finally {
      setSending(false);
      onSendingChange(false);
    }
  };

  const resetForAnotherTest = () => {
    setConfirmed(false);
    setRecipientTouched(false);
    setIdempotencyKey(createUuid());
    setSubmitted(false);
    setError(null);
    setResult(null);
  };

  const resultHasWarnings = result
    ? result.counts.invoiceEmailsPrepared !== result.counts.invoiceEmailsSent ||
      result.counts.missingData > 0 ||
      result.counts.missingEmail > 0 ||
      result.counts.missingRateWarnings > 0 ||
      result.counts.failed > 0 ||
      !result.summaryEmailSent ||
      result.accountingExports.royalty.status !== "attached" ||
      result.accountingExports.adFund.status !== "attached"
    : false;

  return (
    <Modal
      show={show}
      onHide={handleHide}
      centered
      size="lg"
      scrollable
      backdrop={sending ? "static" : true}
      keyboard={!sending}
    >
      <Form onSubmit={(event) => void handleSubmit(event)} noValidate>
        <Modal.Header closeButton={!sending}>
          <Modal.Title>Send Test Invoice Run</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {result ? (
            <div aria-live="polite">
              <Alert variant={resultHasWarnings ? "warning" : "success"}>
                <div className="fw-semibold mb-1">
                  {resultHasWarnings
                    ? "Test run completed with items to review."
                    : "Test run sent successfully."}
                </div>
                All test messages were redirected to {result.recipientEmail}.
              </Alert>

              <div className="border rounded p-3 d-grid gap-2">
                <div className="d-flex justify-content-between gap-3">
                  <span className="text-muted">Billing period</span>
                  <span className="text-end fw-semibold">
                    {formatYmd(result.periodStart)}–
                    {formatYmd(result.periodEnd)}
                  </span>
                </div>
                <div className="d-flex justify-content-between gap-3">
                  <span className="text-muted">Invoice emails</span>
                  <span className="text-end fw-semibold">
                    {result.counts.invoiceEmailsSent} of{" "}
                    {result.counts.invoiceEmailsPrepared} sent
                  </span>
                </div>
                <div className="d-flex justify-content-between gap-3">
                  <span className="text-muted">Master summary</span>
                  <Badge bg={result.summaryEmailSent ? "success" : "danger"}>
                    {result.summaryEmailSent ? "Sent" : "Not sent"}
                  </Badge>
                </div>
                <div className="d-flex justify-content-between gap-3">
                  <span className="text-muted">Royalty CSV</span>
                  <span className="text-end">
                    {accountingExportLabel(result.accountingExports.royalty)}
                  </span>
                </div>
                <div className="d-flex justify-content-between gap-3">
                  <span className="text-muted">Advertising Fund CSV</span>
                  <span className="text-end">
                    {accountingExportLabel(result.accountingExports.adFund)}
                  </span>
                </div>
                <div className="d-flex justify-content-between gap-3">
                  <span className="text-muted">Generated</span>
                  <span className="text-end">
                    {formatGeneratedAt(result.generatedAt)}
                  </span>
                </div>
              </div>

              {result.counts.missingData > 0 ||
              result.counts.missingEmail > 0 ||
              result.counts.missingRateWarnings > 0 ||
              result.counts.failed > 0 ? (
                <Alert variant="warning" className="mt-3 mb-0">
                  Missing data: {result.counts.missingData} · Missing email:{" "}
                  {result.counts.missingEmail} · Missing-rate warnings:{" "}
                  {result.counts.missingRateWarnings} · Failed:{" "}
                  {result.counts.failed}
                </Alert>
              ) : null}

              {result.failures.length > 0 ? (
                <div className="mt-3">
                  <div className="fw-semibold mb-1">Failures</div>
                  <ul className="mb-0 ps-3">
                    {result.failures.map((failure, index) => (
                      <li key={`${failure.storeKey}:${index}`}>
                        #{failure.storeKey}: {failure.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="text-muted fs-12 mt-3">
                Test audit #{result.testRunId}
                {result.idempotentReplay ? " (previous result replayed)" : ""}.
                Only a test audit was recorded. No production invoices, delivery
                records, or statuses were changed. A new package to this address
                has a five-minute cooldown.
              </div>
            </div>
          ) : (
            <>
              {error ? (
                <Alert variant="danger" aria-live="polite">
                  {error}
                </Alert>
              ) : null}

              <p className="text-muted fs-13">
                This builds last week&apos;s invoices with the production email
                templates and redirects every message to one test inbox.
              </p>

              <div className="border rounded p-3 mb-3">
                <div className="text-muted fs-12">Test billing period</div>
                <div className="fw-semibold">
                  {period
                    ? `${formatYmd(period.start)}–${formatYmd(period.end)}`
                    : `Week before ${asOf}`}
                </div>
                <div className="text-muted fs-12 mt-1">
                  Previous completed Monday–Sunday week as of {formatYmd(asOf)}{" "}
                  in Los Angeles.
                </div>
              </div>

              <Form.Group
                controlId="invoice-test-run-recipient"
                className="mb-3"
              >
                <Form.Label>Test recipient</Form.Label>
                <Form.Control
                  type="email"
                  value={recipientEmail}
                  onChange={(event) =>
                    handleRecipientChange(event.target.value)
                  }
                  onBlur={() => setRecipientTouched(true)}
                  placeholder="name@example.com"
                  autoComplete="email"
                  autoFocus
                  required
                  disabled={sending}
                  isInvalid={recipientTouched && !recipientIsValid}
                />
                <Form.Control.Feedback type="invalid">
                  Enter a valid email address.
                </Form.Control.Feedback>
              </Form.Group>

              <Alert variant="warning" className="mb-3">
                <div className="fw-semibold mb-1">This sends many emails.</div>
                <div>
                  The enforced safety cap is {MAX_TEST_TOTAL_EMAILS} total
                  messages: up to {MAX_TEST_INVOICE_EMAILS} individual invoice
                  emails + 1 master summary email. The backend refuses a package
                  that would exceed this cap.
                </div>
                {expectedInvoiceCount !== null ? (
                  <div className="mt-2">
                    Current page estimate: {expectedInvoiceCount} enabled store
                    {expectedInvoiceCount === 1 ? "" : "s"}. The actual package
                    may be smaller after production eligibility checks.
                  </div>
                ) : null}
              </Alert>

              <Form.Check
                id="invoice-test-run-confirmation"
                type="checkbox"
                checked={confirmed}
                onChange={(event) => {
                  setConfirmed(event.target.checked);
                  setError(null);
                }}
                disabled={sending || !recipientIsValid}
                label={`I understand this test may send as many as ${MAX_TEST_TOTAL_EMAILS} emails (${MAX_TEST_INVOICE_EMAILS} invoices + 1 master summary), all only to ${
                  recipientIsValid ? normalizedRecipient : "the test recipient"
                }, and configured production recipient lists will not be used.`}
              />

              <div className="text-muted fs-12 mt-3">
                Test messages are labeled TEST. This records only a test audit;
                it does not create or replace production invoices.
              </div>
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          {result ? (
            <>
              <Button variant="outline-primary" onClick={resetForAnotherTest}>
                Send Another Test
              </Button>
              <Button variant="primary" onClick={handleHide}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline-secondary"
                onClick={handleHide}
                disabled={sending}
              >
                Cancel
              </Button>
              <Button
                variant="info"
                type="submit"
                disabled={
                  sending ||
                  !recipientIsValid ||
                  !confirmed ||
                  !asOf ||
                  !idempotencyKey
                }
              >
                {sending ? (
                  <>
                    <Spinner animation="border" size="sm" className="me-2" />
                    Preparing and sending test emails...
                  </>
                ) : (
                  <>
                    <i className="ri-mail-send-line me-1" />
                    Send Test Emails
                  </>
                )}
              </Button>
            </>
          )}
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
