import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Alert, Badge, Button, Card, Form, Spinner } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import RecentReportSends from "@/src/features/dailyReports/components/RecentReportSends";
import ReportStoreChecklist from "@/src/features/dailyReports/components/ReportStoreChecklist";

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

type DunnDailyReportsDashboardProps = {
  embedded?: boolean;
};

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
      body: "Attached are the Dunn Brothers Daily Sales, Traffic, Daily Comparison, and WTD Summary reports for {asOf}. Stores included: {storeCount}.",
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

export default function DunnDailyReportsDashboard({
  embedded = false,
}: DunnDailyReportsDashboardProps) {
  const [settings, setSettings] =
    useState<DunnDailyReportSettings>(defaultSettings());
  const [stores, setStores] = useState<DunnDailyReportStore[]>([]);
  const [runs, setRuns] = useState<DunnReportRun[]>([]);
  const [asOf, setAsOf] = useState(yesterdayLosAngeles);
  const [readiness, setReadiness] = useState<DunnReportReadiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [managementOpen, setManagementOpen] = useState(false);
  const [readinessLoading, setReadinessLoading] = useState(false);
  const [action, setAction] = useState<
    "sales" | "traffic" | "daily-comparison" | "wtd" | "send" | null
  >(null);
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

  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      setRuns(await getDunnReportRuns(10));
    } catch (error) {
      setMessage({
        type: "danger",
        text:
          error instanceof Error
            ? error.message
            : "Unable to load recent sends",
      });
    } finally {
      setRunsLoading(false);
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

  const setStoreSelection = (storeIds: number[], selected: boolean) => {
    setSettings((current) => {
      const next = new Set(current.selectedStoreIds);
      for (const storeId of storeIds) {
        if (selected) next.add(storeId);
        else next.delete(storeId);
      }
      return {
        ...current,
        selectedStoreIds: [...next].sort((a, b) => a - b),
      };
    });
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
      const [optionsResult, savedSettings] = await Promise.all([
        putDunnReportStoreOptions(stores),
        putDunnReportSettings(settings),
      ]);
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

  const runDownload = async (
    kind: "sales" | "traffic" | "daily-comparison" | "wtd",
  ) => {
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
      await loadRuns();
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
      {!embedded ? (
        <>
          <Seo title="Dunn Brothers Daily Reports" />
          <div className="d-flex align-items-center justify-content-between flex-wrap gap-3 mb-4">
            <div>
              <h1 className="page-title fw-semibold fs-20 mb-1">
                Dunn Brothers Daily Reports
              </h1>
            </div>
          </div>
        </>
      ) : null}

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
            <Button
              size="sm"
              variant={managementOpen ? "secondary" : "outline-secondary"}
              onClick={() => setManagementOpen((current) => !current)}
              aria-expanded={managementOpen}
            >
              <i className="ri-settings-3-line me-1" />
              Settings &amp; history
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
              variant="outline-primary"
              onClick={() => void runDownload("daily-comparison")}
              disabled={!reportsReady || action != null}
            >
              {action === "daily-comparison" ? (
                <Spinner animation="border" size="sm" className="me-2" />
              ) : (
                <i className="ri-file-download-line me-2" />
              )}
              Daily Comparison PDF
            </Button>
            <Button
              variant="outline-primary"
              onClick={() => void runDownload("wtd")}
              disabled={!reportsReady || action != null}
            >
              {action === "wtd" ? (
                <Spinner animation="border" size="sm" className="me-2" />
              ) : (
                <i className="ri-file-download-line me-2" />
              )}
              WTD PDF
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
              Send Reports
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

      {managementOpen ? (
        <>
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
              <ReportStoreChecklist
                idPrefix="dunn-report"
                stores={stores}
                selectedStoreIds={selectedSet}
                getStoreId={(store) => store.storeIdNum}
                getSearchText={(store) =>
                  [
                    store.storeIdNum,
                    store.storeKey,
                    store.displayName,
                    store.reportGroup ?? "unassigned",
                    store.comp ? "comp" : "non-comp",
                    store.lastBusinessDate ?? "",
                  ].join(" ")
                }
                renderStore={(store) => (
                  <>
                    <div className="fw-semibold">
                      {"#" + String(store.storeIdNum).padStart(3, "0") + " "}
                      {store.displayName}
                    </div>
                    {!store.reportGroup ? (
                      <span className="text-warning fs-12">Unassigned</span>
                    ) : null}
                  </>
                )}
                columns={[
                  {
                    key: "group",
                    label: "Group",
                    width: 160,
                    render: (store: DunnDailyReportStore) => (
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
                    ),
                  },
                  {
                    key: "order",
                    label: "Order",
                    width: 100,
                    render: (store: DunnDailyReportStore) => (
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
                    ),
                  },
                  {
                    key: "comp",
                    label: "Comp",
                    width: 120,
                    render: (store: DunnDailyReportStore) => (
                      <Form.Check
                        id={"dunn-comp-" + store.storeIdNum}
                        type="switch"
                        checked={store.comp}
                        onChange={(event) =>
                          updateStore(store.storeIdNum, {
                            comp: event.target.checked,
                          })
                        }
                        label={store.comp ? "Comp" : "Non-comp"}
                      />
                    ),
                  },
                  {
                    key: "last-data",
                    label: "Last data",
                    width: 140,
                    render: (store: DunnDailyReportStore) => (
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
                    ),
                  },
                ]}
                loading={loading}
                disabled={saving || loading}
                emptyText="No Dunn Brothers stores available."
                onToggleStore={toggleStore}
                onSetStoreSelection={setStoreSelection}
              />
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
                      onChange={(event) =>
                        setRecipientInput(event.target.value)
                      }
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

          <RecentReportSends
            runs={runs}
            loading={runsLoading}
            onRefresh={loadRuns}
          />
        </>
      ) : null}
    </Fragment>
  );
}
