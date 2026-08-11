import Link from "next/link";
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
  ButtonGroup,
  Card,
  Form,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import {
  downloadDunnReport,
  getDunnReportReadiness,
  getDunnReportRuns,
  getDunnReportSettings,
  putDunnReportSettings,
  putDunnReportStoreOptions,
  sendDunnReport,
} from "../api/dunnDailyReportsApi";
import type {
  DunnDailyReportSettings,
  DunnDailyReportStore,
  DunnReportGroup,
  DunnReportReadiness,
  DunnReportRun,
} from "../api/types";

const GROUP_OPTIONS: Array<{ value: DunnReportGroup; label: string }> = [
  { value: "corporate", label: "Corporate" },
  { value: "zone_1", label: "Zone 1" },
  { value: "zone_2", label: "Zone 2" },
];

const TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
];

function defaultSettings(): DunnDailyReportSettings {
  return {
    brandKey: "dunn_brothers",
    reportKey: "plum_daily_sales",
    storeMode: "include",
    selectedStoreIds: [],
    recipients: ["aaltaraif@galacapitalpartners.com"],
    schedule: {
      enabled: false,
      frequency: "daily",
      dayOfWeek: null,
      dayOfMonth: null,
      timeLocal: "03:30",
      timezone: "America/Los_Angeles",
      manualSendEnabled: true,
    },
    emailTemplate: {
      subject: "Dunn Brothers Daily Sales Reports ({asOf})",
      body: "Attached are the Dunn Brothers Daily Sales and Traffic reports for {asOf}. Stores included: {storeCount}.",
    },
    updatedAt: null,
  };
}

function yesterdayLosAngeles(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const today = new Date(
    `${value("year")}-${value("month")}-${value("day")}T00:00:00Z`,
  );
  today.setUTCDate(today.getUTCDate() - 1);
  return today.toISOString().slice(0, 10);
}

function emailIsValid(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function timestamp(value: string | null): string {
  if (!value) return "-";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function statusVariant(status: DunnReportRun["status"]) {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  return "warning";
}

export default function DunnDailyReportsDashboard() {
  const [settings, setSettings] =
    useState<DunnDailyReportSettings>(defaultSettings());
  const [stores, setStores] = useState<DunnDailyReportStore[]>([]);
  const [runs, setRuns] = useState<DunnReportRun[]>([]);
  const [asOf, setAsOf] = useState(yesterdayLosAngeles);
  const [readiness, setReadiness] = useState<DunnReportReadiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [readinessLoading, setReadinessLoading] = useState(false);
  const [action, setAction] = useState<"sales" | "traffic" | "send" | null>(
    null,
  );
  const [recipientInput, setRecipientInput] = useState("");
  const [oneOffRecipient, setOneOffRecipient] = useState("");
  const [message, setMessage] = useState<{
    type: "success" | "danger" | "info";
    text: string;
  } | null>(null);

  const selectedSet = useMemo(
    () => new Set(settings.selectedStoreIds),
    [settings.selectedStoreIds],
  );
  const allSelected =
    stores.length > 0 &&
    stores.every((store) => selectedSet.has(store.storeIdNum));

  const load = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const [payload, reportRuns] = await Promise.all([
        getDunnReportSettings(),
        getDunnReportRuns(10),
      ]);
      setSettings(payload.settings);
      setStores(payload.stores);
      setRuns(reportRuns);
    } catch (error) {
      setMessage({
        type: "danger",
        text:
          error instanceof Error
            ? error.message
            : "Unable to load Dunn reports",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (loading || settings.selectedStoreIds.length === 0 || !asOf) {
      setReadiness(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setReadinessLoading(true);
      try {
        const result = await getDunnReportReadiness({
          asOf,
          storeIds: settings.selectedStoreIds,
        });
        if (!cancelled) setReadiness(result);
      } catch (error) {
        if (!cancelled) {
          setReadiness(null);
          setMessage({
            type: "danger",
            text:
              error instanceof Error
                ? error.message
                : "Unable to check report readiness",
          });
        }
      } finally {
        if (!cancelled) setReadinessLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [asOf, loading, settings.selectedStoreIds]);

  const toggleStore = (storeIdNum: number) => {
    setSettings((current) => {
      const selected = new Set(current.selectedStoreIds);
      if (selected.has(storeIdNum)) selected.delete(storeIdNum);
      else selected.add(storeIdNum);
      return {
        ...current,
        selectedStoreIds: [...selected].sort((a, b) => a - b),
      };
    });
  };

  const toggleAll = () => {
    setSettings((current) => ({
      ...current,
      selectedStoreIds: allSelected
        ? []
        : stores.map((store) => store.storeIdNum).sort((a, b) => a - b),
    }));
  };

  const updateStore = (
    storeIdNum: number,
    update: Partial<DunnDailyReportStore>,
  ) => {
    setStores((current) =>
      current.map((store) =>
        store.storeIdNum === storeIdNum ? { ...store, ...update } : store,
      ),
    );
  };

  const updateGroup = (store: DunnDailyReportStore, value: string) => {
    if (!value) {
      updateStore(store.storeIdNum, {
        reportGroup: null,
        displayOrder: null,
      });
      return;
    }
    const reportGroup = value as DunnReportGroup;
    const nextOrder =
      Math.max(
        0,
        ...stores
          .filter((candidate) => candidate.reportGroup === reportGroup)
          .map((candidate) => candidate.displayOrder ?? 0),
      ) + 1;
    updateStore(store.storeIdNum, {
      reportGroup,
      displayOrder:
        store.reportGroup === reportGroup && store.displayOrder != null
          ? store.displayOrder
          : nextOrder,
    });
  };

  const save = async () => {
    if (settings.selectedStoreIds.length === 0) {
      setMessage({ type: "danger", text: "Select at least one store." });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const optionsResult = await putDunnReportStoreOptions(stores);
      const savedSettings = await putDunnReportSettings(settings);
      setStores(optionsResult.stores);
      setSettings(savedSettings);
      setMessage({ type: "success", text: "Dunn report settings saved." });
    } catch (error) {
      setMessage({
        type: "danger",
        text:
          error instanceof Error ? error.message : "Unable to save settings",
      });
    } finally {
      setSaving(false);
    }
  };

  const addRecipient = () => {
    const email = recipientInput.trim().toLowerCase();
    if (!emailIsValid(email)) {
      setMessage({ type: "danger", text: "Enter a valid email address." });
      return;
    }
    setSettings((current) => ({
      ...current,
      recipients: current.recipients.includes(email)
        ? current.recipients
        : [...current.recipients, email],
    }));
    setRecipientInput("");
  };

  const runDownload = async (kind: "sales" | "traffic") => {
    setAction(kind);
    setMessage(null);
    try {
      await downloadDunnReport({
        asOf,
        storeIds: settings.selectedStoreIds,
        kind,
      });
    } catch (error) {
      setMessage({
        type: "danger",
        text: error instanceof Error ? error.message : "PDF generation failed",
      });
    } finally {
      setAction(null);
    }
  };

  const send = async () => {
    if (oneOffRecipient && !emailIsValid(oneOffRecipient)) {
      setMessage({ type: "danger", text: "Enter a valid one-off email." });
      return;
    }
    setAction("send");
    setMessage(null);
    try {
      const result = await sendDunnReport({
        asOf,
        storeIds: settings.selectedStoreIds,
        recipient: oneOffRecipient.trim() || undefined,
      });
      setMessage({
        type: "success",
        text: `Email sent with ${result.filenames.length} PDFs to ${result.recipients.join(", ")}. Run ID: ${result.runId}`,
      });
      setRuns(await getDunnReportRuns(10));
      setOneOffRecipient("");
    } catch (error) {
      setMessage({
        type: "danger",
        text: error instanceof Error ? error.message : "Email delivery failed",
      });
    } finally {
      setAction(null);
    }
  };

  const reportsReady = readiness?.ready === true;

  return (
    <Fragment>
      <Seo title="Dunn Brothers Daily Reports" />

      <div className="d-flex align-items-center justify-content-between flex-wrap gap-3 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Dunn Brothers Daily Reports
          </h1>
          <div className="text-muted fs-13">
            Sales and traffic delivery controls
          </div>
        </div>
        <ButtonGroup aria-label="Report brand">
          <Link
            href="/app/analytics/rusty-plum-daily-sales-report"
            passHref
            legacyBehavior
          >
            <Button as="a" variant="outline-secondary">
              Rusty Taco
            </Button>
          </Link>
          <Button variant="primary" disabled>
            Dunn Brothers
          </Button>
        </ButtonGroup>
      </div>

      {message ? (
        <Alert
          variant={message.type}
          dismissible
          onClose={() => setMessage(null)}
        >
          {message.text}
        </Alert>
      ) : null}

      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
          <Card.Title className="mb-0">Report Controls</Card.Title>
          <div className="d-flex align-items-center gap-2">
            {readinessLoading ? (
              <Badge bg="secondary">Checking data</Badge>
            ) : reportsReady ? (
              <Badge bg="success">Ready</Badge>
            ) : (
              <Badge bg="warning" text="dark">
                Review required
              </Badge>
            )}
            <Button
              size="sm"
              variant="outline-secondary"
              onClick={() => void load()}
              disabled={loading}
              title="Refresh"
            >
              <i className="ri-refresh-line" />
            </Button>
          </div>
        </Card.Header>
        <Card.Body>
          <div className="d-flex align-items-end flex-wrap gap-3">
            <Form.Group controlId="dunn-report-date">
              <Form.Label>Report date</Form.Label>
              <Form.Control
                type="date"
                value={asOf}
                max={yesterdayLosAngeles()}
                onChange={(event) => setAsOf(event.target.value)}
                disabled={loading || action != null}
              />
            </Form.Group>
            <Button
              variant="success"
              onClick={() => void runDownload("sales")}
              disabled={!reportsReady || action != null}
            >
              {action === "sales" ? (
                <Spinner animation="border" size="sm" className="me-2" />
              ) : (
                <i className="ri-file-download-line me-2" />
              )}
              Sales PDF
            </Button>
            <Button
              variant="outline-info"
              onClick={() => void runDownload("traffic")}
              disabled={!reportsReady || action != null}
            >
              {action === "traffic" ? (
                <Spinner animation="border" size="sm" className="me-2" />
              ) : (
                <i className="ri-file-download-line me-2" />
              )}
              Traffic PDF
            </Button>
            <Button
              variant="primary"
              onClick={() => void send()}
              disabled={!reportsReady || action != null}
            >
              {action === "send" ? (
                <Spinner animation="border" size="sm" className="me-2" />
              ) : (
                <i className="ri-mail-send-line me-2" />
              )}
              Send Both
            </Button>
            <Form.Group controlId="dunn-one-off-email">
              <Form.Label>One-off recipient</Form.Label>
              <Form.Control
                type="email"
                placeholder="Uses configured recipients"
                value={oneOffRecipient}
                onChange={(event) => setOneOffRecipient(event.target.value)}
                disabled={action != null}
                style={{ minWidth: 240 }}
              />
            </Form.Group>
          </div>

          {readiness ? (
            <div className="mt-3 fs-13">
              <span className="text-muted me-3">
                Coverage: {readiness.presentStoreDays}/
                {readiness.expectedStoreDays}
              </span>
              <span className="text-muted">
                Stores: {readiness.expectedStoreCount}
              </span>
              {readiness.missingStoreDays.length > 0 ? (
                <Alert variant="warning" className="mt-3 mb-0 py-2">
                  Missing:{" "}
                  {readiness.missingStoreDays
                    .slice(0, 8)
                    .map(
                      (row) =>
                        `#${row.storeIdNum} ${row.displayName} (${row.businessDate})`,
                    )
                    .join(", ")}
                  {readiness.missingStoreDays.length > 8 ? "..." : ""}
                </Alert>
              ) : null}
              {readiness.unassignedStoreIds.length > 0 ? (
                <Alert variant="warning" className="mt-3 mb-0 py-2">
                  Missing group:{" "}
                  {readiness.unassignedStoreIds
                    .map((storeId) => `#${storeId}`)
                    .join(", ")}
                </Alert>
              ) : null}
            </div>
          ) : null}
        </Card.Body>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
          <Card.Title className="mb-0">Store Checklist</Card.Title>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void save()}
            disabled={saving || loading}
          >
            {saving ? (
              <Spinner animation="border" size="sm" className="me-2" />
            ) : (
              <i className="ri-save-line me-2" />
            )}
            Save Settings
          </Button>
        </Card.Header>
        <Card.Body className="p-0">
          <div className="table-responsive" style={{ maxHeight: 520 }}>
            <Table hover className="mb-0 align-middle">
              <thead className="sticky-top bg-body">
                <tr>
                  <th style={{ width: 72 }}>
                    <Form.Check
                      id="dunn-select-all"
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select all Dunn stores"
                    />
                  </th>
                  <th>Store</th>
                  <th style={{ width: 160 }}>Group</th>
                  <th style={{ width: 100 }}>Order</th>
                  <th style={{ width: 110 }}>Comp</th>
                  <th style={{ width: 140 }}>Last data</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={6} className="text-center text-muted py-4">
                      <Spinner animation="border" size="sm" className="me-2" />
                      Loading stores
                    </td>
                  </tr>
                ) : (
                  stores.map((store) => (
                    <tr key={store.storeIdNum}>
                      <td>
                        <Form.Check
                          id={`dunn-store-${store.storeIdNum}`}
                          type="checkbox"
                          checked={selectedSet.has(store.storeIdNum)}
                          onChange={() => toggleStore(store.storeIdNum)}
                          aria-label={`Include #${store.storeIdNum}`}
                        />
                      </td>
                      <td>
                        <div className="fw-semibold">
                          #{String(store.storeIdNum).padStart(3, "0")}{" "}
                          {store.displayName}
                        </div>
                        {!store.reportGroup ? (
                          <span className="text-warning fs-12">Unassigned</span>
                        ) : null}
                      </td>
                      <td>
                        <Form.Select
                          size="sm"
                          value={store.reportGroup ?? ""}
                          onChange={(event) =>
                            updateGroup(store, event.target.value)
                          }
                        >
                          <option value="">Unassigned</option>
                          {GROUP_OPTIONS.map((group) => (
                            <option key={group.value} value={group.value}>
                              {group.label}
                            </option>
                          ))}
                        </Form.Select>
                      </td>
                      <td>
                        <Form.Control
                          size="sm"
                          type="number"
                          min={1}
                          value={store.displayOrder ?? ""}
                          disabled={!store.reportGroup}
                          onChange={(event) =>
                            updateStore(store.storeIdNum, {
                              displayOrder: event.target.value
                                ? Number.parseInt(event.target.value, 10)
                                : null,
                            })
                          }
                        />
                      </td>
                      <td>
                        <Form.Check
                          id={`dunn-comp-${store.storeIdNum}`}
                          type="switch"
                          checked={store.comp}
                          onChange={(event) =>
                            updateStore(store.storeIdNum, {
                              comp: event.target.checked,
                            })
                          }
                          label={store.comp ? "Comp" : "Non-comp"}
                        />
                      </td>
                      <td>
                        <span
                          className={
                            store.lastBusinessDate &&
                            store.lastBusinessDate >= asOf
                              ? "text-success"
                              : "text-muted"
                          }
                        >
                          {store.lastBusinessDate ?? "-"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Delivery Options</Card.Title>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void save()}
            disabled={saving || loading}
          >
            {saving ? (
              <Spinner animation="border" size="sm" className="me-2" />
            ) : (
              <i className="ri-save-line me-2" />
            )}
            Save
          </Button>
        </Card.Header>
        <Card.Body>
          <div className="row g-4">
            <div className="col-12 col-xl-6">
              <Form.Label>Recipients</Form.Label>
              <div className="d-flex gap-2 mb-2">
                <Form.Control
                  type="email"
                  placeholder="name@example.com"
                  value={recipientInput}
                  onChange={(event) => setRecipientInput(event.target.value)}
                />
                <Button variant="outline-primary" onClick={addRecipient}>
                  <i className="ri-add-line" />
                  <span className="visually-hidden">Add recipient</span>
                </Button>
              </div>
              <div className="d-flex flex-wrap gap-2">
                {settings.recipients.map((email) => (
                  <Badge
                    bg="light"
                    text="dark"
                    className="d-flex align-items-center gap-2 border"
                    key={email}
                  >
                    {email}
                    <button
                      type="button"
                      className="btn btn-sm p-0 border-0 bg-transparent text-danger"
                      onClick={() =>
                        setSettings((current) => ({
                          ...current,
                          recipients: current.recipients.filter(
                            (recipient) => recipient !== email,
                          ),
                        }))
                      }
                      aria-label={`Remove ${email}`}
                    >
                      <i className="ri-close-line" />
                    </button>
                  </Badge>
                ))}
              </div>
            </div>

            <div className="col-12 col-xl-6">
              <div className="row g-3">
                <div className="col-sm-6">
                  <Form.Check
                    id="dunn-schedule-enabled"
                    type="switch"
                    label="Scheduled send"
                    checked={settings.schedule.enabled}
                    onChange={(event) =>
                      setSettings((current) => ({
                        ...current,
                        schedule: {
                          ...current.schedule,
                          enabled: event.target.checked,
                        },
                      }))
                    }
                  />
                </div>
                <div className="col-sm-6">
                  <Form.Check
                    id="dunn-manual-enabled"
                    type="switch"
                    label="Manual send"
                    checked={settings.schedule.manualSendEnabled}
                    onChange={(event) =>
                      setSettings((current) => ({
                        ...current,
                        schedule: {
                          ...current.schedule,
                          manualSendEnabled: event.target.checked,
                        },
                      }))
                    }
                  />
                </div>
                <div className="col-sm-4">
                  <Form.Group controlId="dunn-frequency">
                    <Form.Label>Frequency</Form.Label>
                    <Form.Select
                      value={settings.schedule.frequency}
                      onChange={(event) =>
                        setSettings((current) => ({
                          ...current,
                          schedule: {
                            ...current.schedule,
                            frequency:
                              event.target.value === "weekly" ||
                              event.target.value === "monthly"
                                ? event.target.value
                                : "daily",
                          },
                        }))
                      }
                    >
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </Form.Select>
                  </Form.Group>
                </div>
                <div className="col-sm-4">
                  <Form.Group controlId="dunn-schedule-time">
                    <Form.Label>Time</Form.Label>
                    <Form.Control
                      type="time"
                      value={settings.schedule.timeLocal}
                      onChange={(event) =>
                        setSettings((current) => ({
                          ...current,
                          schedule: {
                            ...current.schedule,
                            timeLocal: event.target.value,
                          },
                        }))
                      }
                    />
                  </Form.Group>
                </div>
                <div className="col-sm-4">
                  <Form.Group controlId="dunn-timezone">
                    <Form.Label>Timezone</Form.Label>
                    <Form.Select
                      value={settings.schedule.timezone}
                      onChange={(event) =>
                        setSettings((current) => ({
                          ...current,
                          schedule: {
                            ...current.schedule,
                            timezone: event.target.value,
                          },
                        }))
                      }
                    >
                      {TIMEZONES.map((timezone) => (
                        <option key={timezone} value={timezone}>
                          {timezone}
                        </option>
                      ))}
                    </Form.Select>
                  </Form.Group>
                </div>
                {settings.schedule.frequency === "weekly" ? (
                  <div className="col-sm-4">
                    <Form.Group controlId="dunn-schedule-weekday">
                      <Form.Label>Send day</Form.Label>
                      <Form.Select
                        value={settings.schedule.dayOfWeek ?? 1}
                        onChange={(event) =>
                          setSettings((current) => ({
                            ...current,
                            schedule: {
                              ...current.schedule,
                              dayOfWeek: Number.parseInt(
                                event.target.value,
                                10,
                              ),
                            },
                          }))
                        }
                      >
                        {[
                          "Sunday",
                          "Monday",
                          "Tuesday",
                          "Wednesday",
                          "Thursday",
                          "Friday",
                          "Saturday",
                        ].map((day, index) => (
                          <option key={day} value={index}>
                            {day}
                          </option>
                        ))}
                      </Form.Select>
                    </Form.Group>
                  </div>
                ) : null}
                {settings.schedule.frequency === "monthly" ? (
                  <div className="col-sm-4">
                    <Form.Group controlId="dunn-schedule-month-day">
                      <Form.Label>Day of month</Form.Label>
                      <Form.Control
                        type="number"
                        min={1}
                        max={31}
                        value={settings.schedule.dayOfMonth ?? 1}
                        onChange={(event) =>
                          setSettings((current) => ({
                            ...current,
                            schedule: {
                              ...current.schedule,
                              dayOfMonth: Number.parseInt(
                                event.target.value,
                                10,
                              ),
                            },
                          }))
                        }
                      />
                    </Form.Group>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="col-12">
              <details className="border rounded p-3">
                <summary className="fw-semibold">Email template</summary>
                <div className="row g-3 mt-1">
                  <div className="col-12">
                    <Form.Group controlId="dunn-email-subject">
                      <Form.Label>Subject</Form.Label>
                      <Form.Control
                        value={settings.emailTemplate.subject}
                        onChange={(event) =>
                          setSettings((current) => ({
                            ...current,
                            emailTemplate: {
                              ...current.emailTemplate,
                              subject: event.target.value,
                            },
                          }))
                        }
                      />
                    </Form.Group>
                  </div>
                  <div className="col-12">
                    <Form.Group controlId="dunn-email-body">
                      <Form.Label>Body</Form.Label>
                      <Form.Control
                        as="textarea"
                        rows={4}
                        value={settings.emailTemplate.body}
                        onChange={(event) =>
                          setSettings((current) => ({
                            ...current,
                            emailTemplate: {
                              ...current.emailTemplate,
                              body: event.target.value,
                            },
                          }))
                        }
                      />
                    </Form.Group>
                  </div>
                </div>
              </details>
            </div>
          </div>
        </Card.Body>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Recent Sends</Card.Title>
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={async () => setRuns(await getDunnReportRuns(10))}
            title="Refresh sends"
          >
            <i className="ri-refresh-line" />
          </Button>
        </Card.Header>
        <Card.Body className="p-0">
          <div className="table-responsive">
            <Table hover className="mb-0">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Trigger</th>
                  <th>Report date</th>
                  <th>Status</th>
                  <th>Requested by</th>
                  <th>Finished</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center text-muted py-4">
                      No sends yet
                    </td>
                  </tr>
                ) : (
                  runs.map((run) => (
                    <tr key={run.id}>
                      <td>{run.id}</td>
                      <td>{run.triggerType}</td>
                      <td>{run.asOfDate}</td>
                      <td>
                        <Badge bg={statusVariant(run.status)}>
                          {run.status}
                        </Badge>
                      </td>
                      <td>{run.requestedByEmail ?? "-"}</td>
                      <td>{timestamp(run.finishedAt)}</td>
                      <td className="text-danger">
                        {run.errorText ? run.errorText.slice(0, 140) : "-"}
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
