import React, { Fragment, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Form,
  Modal,
  ProgressBar,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import type {
  PlumInvoiceIngestionRun,
  PlumIngestionRun,
  PlumIngestionSettingsPutBody,
} from "../api/types";
import { usePlumIngestionSettings } from "../hooks/usePlumIngestionSettings";

const US_TIMEZONE_OPTIONS = [
  { value: "America/New_York", label: "America/New_York" },
  { value: "America/Chicago", label: "America/Chicago" },
  { value: "America/Denver", label: "America/Denver" },
  { value: "America/Phoenix", label: "America/Phoenix" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles" },
  { value: "America/Anchorage", label: "America/Anchorage" },
  { value: "Pacific/Honolulu", label: "Pacific/Honolulu" },
] as const;
const NO_INVOICES_LABEL = "NO INVOICES FOR THE STORE";

function runStatusVariant(
  status: string,
): "success" | "warning" | "danger" | "secondary" {
  if (status === "succeeded") return "success";
  if (status === "running" || status === "pending") return "warning";
  if (status === "failed") return "danger";
  return "secondary";
}

function sourceVariant(source: string): "primary" | "info" | "secondary" {
  if (source === "altametrics") return "info";
  if (source === "plum_pos") return "primary";
  return "secondary";
}

function formatTimestamp(value: string | null): string {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function formatMoney(value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return n.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatFailureReason(value: string): string {
  return value.replace(/_/g, " ");
}

function getYesterdayYmd(): string {
  const now = new Date();
  now.setDate(now.getDate() - 1);
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export default function PlumIngestionSettingsDashboard() {
  const {
    settings,
    runs,
    invoiceRuns,
    settingsLoading,
    runsLoading,
    settingsSaving,
    manualIngestionLoading,
    error,
    loadRuns,
    saveSettings,
    runManualIngestion,
  } = usePlumIngestionSettings();

  const [draftSettings, setDraftSettings] =
    useState<PlumIngestionSettingsPutBody>({
      enabled: false,
      scheduleTimeLocal: "03:30",
      scheduleTimezone: "America/Phoenix",
    });
  const [targetDate, setTargetDate] = useState<string>(getYesterdayYmd());
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [manualMessage, setManualMessage] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<PlumIngestionRun | null>(null);
  const [selectedInvoiceRun, setSelectedInvoiceRun] =
    useState<PlumInvoiceIngestionRun | null>(null);

  useEffect(() => {
    setDraftSettings({
      enabled: settings.enabled,
      scheduleTimeLocal: settings.scheduleTimeLocal,
      scheduleTimezone: settings.scheduleTimezone,
    });
  }, [settings]);

  const isTimezoneValid = useMemo(
    () =>
      US_TIMEZONE_OPTIONS.some(
        (tz) => tz.value === draftSettings.scheduleTimezone,
      ),
    [draftSettings.scheduleTimezone],
  );
  const selectedFailedRows = useMemo(
    () =>
      Array.isArray(selectedRun?.failedRows) ? selectedRun.failedRows : [],
    [selectedRun],
  );
  const selectedUpsertedRows = useMemo(
    () =>
      Array.isArray(selectedRun?.upsertedRows) ? selectedRun.upsertedRows : [],
    [selectedRun],
  );
  const selectedInvoiceFailedRows = useMemo(
    () =>
      Array.isArray(selectedInvoiceRun?.failedRows)
        ? selectedInvoiceRun.failedRows
        : [],
    [selectedInvoiceRun],
  );
  const selectedInvoiceUpsertedRows = useMemo(
    () =>
      Array.isArray(selectedInvoiceRun?.upsertedRows)
        ? selectedInvoiceRun.upsertedRows
        : [],
    [selectedInvoiceRun],
  );

  async function onSaveSettings() {
    setSettingsMessage(null);
    setManualMessage(null);
    try {
      const payload = await saveSettings({
        ...draftSettings,
        scheduleTimezone: isTimezoneValid
          ? draftSettings.scheduleTimezone
          : "America/Phoenix",
      });
      setDraftSettings({
        enabled: payload.enabled,
        scheduleTimeLocal: payload.scheduleTimeLocal,
        scheduleTimezone: payload.scheduleTimezone,
      });
      setSettingsMessage("Ingestion settings saved");
    } catch {
      // Hook already sets error.
    }
  }

  async function onRunManualIngestion() {
    setManualMessage(null);
    setSettingsMessage(null);
    try {
      const payload = await runManualIngestion(targetDate);
      setManualMessage(
        `Manual ingestion queued. Run ID: ${payload.run.id}, target date: ${payload.run.targetBusiDate}`,
      );
    } catch {
      // Hook already sets error.
    }
  }

  return (
    <Fragment>
      <Seo title="Plum Ingestion Settings" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Plum Ingestion Settings
          </h1>
          <div className="text-muted fs-13">
            Configure ingestion schedule, trigger manual ingestion, and track
            run history.
          </div>
        </div>
      </div>

      {error ? (
        <Alert variant="danger" className="mb-3">
          {error}
        </Alert>
      ) : null}

      {settingsMessage ? (
        <Alert variant="success" className="mb-3">
          {settingsMessage}
        </Alert>
      ) : null}

      {manualMessage ? (
        <Alert variant="info" className="mb-3">
          {manualMessage}
        </Alert>
      ) : null}

      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Last 10 Sales/Labor Runs</Card.Title>
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={() => void loadRuns(10)}
            disabled={runsLoading}
          >
            {runsLoading ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Refreshing...
              </>
            ) : (
              "Refresh"
            )}
          </Button>
        </Card.Header>
        <Card.Body>
          <div className="table-responsive">
            <Table bordered hover size="sm" className="mb-0">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Trigger</th>
                  <th>Target Date</th>
                  <th>Status</th>
                  <th>Source</th>
                  <th>Rows Attempted</th>
                  <th>Rows Upserted</th>
                  <th>Rows Failed</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th>Progress / Error</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="text-center text-muted">
                      {runsLoading ? "Loading runs..." : "No runs yet."}
                    </td>
                  </tr>
                ) : (
                  runs.map((run) => {
                    const isActive =
                      run.status === "pending" || run.status === "running";
                    const progressPct =
                      isActive && run.rowsAttempted > 0
                        ? Math.round(
                            ((run.rowsUpserted + run.rowsFailed) /
                              run.rowsAttempted) *
                              100,
                          )
                        : null;

                    return (
                      <tr key={run.id}>
                        <td>{run.id}</td>
                        <td>{run.triggerType}</td>
                        <td>{run.targetBusiDate}</td>
                        <td>
                          <Badge bg={runStatusVariant(run.status)}>
                            {isActive ? (
                              <>
                                <Spinner
                                  animation="border"
                                  size="sm"
                                  className="me-1"
                                />
                                {run.status}
                              </>
                            ) : (
                              run.status
                            )}
                          </Badge>
                        </td>
                        <td>
                          <Badge bg={sourceVariant(run.sourceUsed)}>
                            {run.sourceUsed}
                          </Badge>
                        </td>
                        <td>{run.rowsAttempted}</td>
                        <td>{run.rowsUpserted}</td>
                        <td>{run.rowsFailed}</td>
                        <td>{formatTimestamp(run.startedAt)}</td>
                        <td>{formatTimestamp(run.finishedAt)}</td>
                        <td>
                          {isActive && progressPct !== null ? (
                            <ProgressBar
                              now={progressPct}
                              label={`${progressPct}%`}
                              animated
                              striped
                              variant="info"
                              style={{ minWidth: 80 }}
                            />
                          ) : run.errorText ? (
                            <span
                              className="text-danger"
                              title={String(run.errorText)}
                            >
                              {String(run.errorText).slice(0, 120)}
                            </span>
                          ) : isActive ? (
                            <span className="text-muted fst-italic">
                              Waiting…
                            </span>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="text-nowrap">
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            onClick={() => setSelectedRun(run)}
                          >
                            View more
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>

      <Modal
        show={selectedRun !== null}
        onHide={() => setSelectedRun(null)}
        size="xl"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>
            Run Details
            {selectedRun ? ` #${selectedRun.id}` : ""}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {selectedRun ? (
            <>
              <div className="mb-3">
                <div className="d-flex flex-wrap gap-2">
                  <Badge bg={runStatusVariant(selectedRun.status)}>
                    {selectedRun.status}
                  </Badge>
                  <Badge bg={sourceVariant(selectedRun.sourceUsed)}>
                    {selectedRun.sourceUsed}
                  </Badge>
                  <Badge bg="secondary">
                    target {selectedRun.targetBusiDate}
                  </Badge>
                  <Badge bg="dark">attempted {selectedRun.rowsAttempted}</Badge>
                  <Badge bg="success">
                    upserted {selectedRun.rowsUpserted}
                  </Badge>
                  <Badge bg="danger">failed {selectedRun.rowsFailed}</Badge>
                </div>
              </div>

              <h6 className="mb-2">Failed Rows (Store IDs)</h6>
              {selectedFailedRows.length === 0 ? (
                <div className="text-muted mb-3">No failed rows.</div>
              ) : (
                <div className="table-responsive mb-3">
                  <Table bordered hover size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Store ID</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedFailedRows.map((row, idx) => (
                        <tr key={`${row.storeKey}-${row.reason}-${idx}`}>
                          <td>{idx + 1}</td>
                          <td>{row.storeKey}</td>
                          <td>{formatFailureReason(row.reason)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}

              <h6 className="mb-2">Upserted Rows</h6>
              {selectedUpsertedRows.length === 0 ? (
                <div className="text-muted">No rows were upserted.</div>
              ) : (
                <div className="table-responsive">
                  <Table bordered hover size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>Store ID</th>
                        <th>Store Key</th>
                        <th>Business Date</th>
                        <th>Transactions</th>
                        <th>Net Sales</th>
                        <th>Gross Sales</th>
                        <th>Tax</th>
                        <th>No Data</th>
                        <th>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedUpsertedRows.map((row, idx) => (
                        <tr
                          key={`${selectedRun.id}-${row.storeId}-${row.businessDate}-${idx}`}
                        >
                          <td>{row.storeId}</td>
                          <td>{row.storeKey}</td>
                          <td>{row.businessDate}</td>
                          <td>{row.transCount}</td>
                          <td>{formatMoney(row.netSales)}</td>
                          <td>{formatMoney(row.grossSales)}</td>
                          <td>{formatMoney(row.tax)}</td>
                          <td>
                            <Badge bg={row.noData ? "secondary" : "success"}>
                              {row.noData ? "yes" : "no"}
                            </Badge>
                          </td>
                          <td>
                            <Badge bg={sourceVariant(row.source)}>
                              {row.source}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}
            </>
          ) : null}
        </Modal.Body>
      </Modal>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Last 10 Invoice Runs</Card.Title>
          <Button
            size="sm"
            variant="outline-secondary"
            onClick={() => void loadRuns(10)}
            disabled={runsLoading}
          >
            {runsLoading ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Refreshing...
              </>
            ) : (
              "Refresh"
            )}
          </Button>
        </Card.Header>
        <Card.Body>
          <div className="table-responsive">
            <Table bordered hover size="sm" className="mb-0">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Trigger</th>
                  <th>Date Range</th>
                  <th>Status</th>
                  <th>Source</th>
                  <th>Stores Attempted</th>
                  <th>Total Rows Upserted</th>
                  <th>Stores Failed</th>
                  <th>No-Invoice Stores</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th>Progress / Error</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {invoiceRuns.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="text-center text-muted">
                      {runsLoading ? "Loading runs..." : "No invoice runs yet."}
                    </td>
                  </tr>
                ) : (
                  invoiceRuns.map((run) => {
                    const isActive =
                      run.status === "pending" || run.status === "running";
                    const noInvoiceStoreCount = run.upsertedRows.filter(
                      (row) => row.invoices === 0,
                    ).length;
                    const progressPct =
                      isActive && run.rowsAttempted > 0
                        ? Math.round(
                            ((run.rowsUpserted + run.rowsFailed) /
                              run.rowsAttempted) *
                              100,
                          )
                        : null;

                    return (
                      <tr key={`invoice-${run.id}`}>
                        <td>{run.id}</td>
                        <td>{run.triggerType}</td>
                        <td>
                          {run.targetStartDate} → {run.targetEndDate}
                        </td>
                        <td>
                          <Badge bg={runStatusVariant(run.status)}>
                            {isActive ? (
                              <>
                                <Spinner
                                  animation="border"
                                  size="sm"
                                  className="me-1"
                                />
                                {run.status}
                              </>
                            ) : (
                              run.status
                            )}
                          </Badge>
                        </td>
                        <td>
                          <Badge bg={sourceVariant(run.sourceUsed)}>
                            {run.sourceUsed}
                          </Badge>
                        </td>
                        <td>{run.rowsAttempted}</td>
                        <td>{run.rowsUpserted}</td>
                        <td>{run.rowsFailed}</td>
                        <td>{noInvoiceStoreCount}</td>
                        <td>{formatTimestamp(run.startedAt)}</td>
                        <td>{formatTimestamp(run.finishedAt)}</td>
                        <td>
                          {isActive && progressPct !== null ? (
                            <ProgressBar
                              now={progressPct}
                              label={`${progressPct}%`}
                              animated
                              striped
                              variant="info"
                              style={{ minWidth: 80 }}
                            />
                          ) : run.errorText ? (
                            <span
                              className="text-danger"
                              title={String(run.errorText)}
                            >
                              {String(run.errorText).slice(0, 120)}
                            </span>
                          ) : isActive ? (
                            <span className="text-muted fst-italic">
                              Waiting…
                            </span>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="text-nowrap">
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            onClick={() => setSelectedInvoiceRun(run)}
                          >
                            View more
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>

      <Modal
        show={selectedInvoiceRun !== null}
        onHide={() => setSelectedInvoiceRun(null)}
        size="xl"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>
            Invoice Run Details
            {selectedInvoiceRun ? ` #${selectedInvoiceRun.id}` : ""}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {selectedInvoiceRun ? (
            <>
              <div className="mb-3">
                <div className="d-flex flex-wrap gap-2">
                  <Badge bg={runStatusVariant(selectedInvoiceRun.status)}>
                    {selectedInvoiceRun.status}
                  </Badge>
                  <Badge bg={sourceVariant(selectedInvoiceRun.sourceUsed)}>
                    {selectedInvoiceRun.sourceUsed}
                  </Badge>
                  <Badge bg="secondary">
                    target {selectedInvoiceRun.targetStartDate} →{" "}
                    {selectedInvoiceRun.targetEndDate}
                  </Badge>
                  <Badge bg="dark">
                    attempted {selectedInvoiceRun.rowsAttempted}
                  </Badge>
                  <Badge bg="success">
                    upserted {selectedInvoiceRun.rowsUpserted}
                  </Badge>
                  <Badge bg="danger">
                    failed {selectedInvoiceRun.rowsFailed}
                  </Badge>
                </div>
              </div>

              <h6 className="mb-2">Failed Stores</h6>
              {selectedInvoiceFailedRows.length === 0 ? (
                <div className="text-muted mb-3">No failed stores.</div>
              ) : (
                <div className="table-responsive mb-3">
                  <Table bordered hover size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Store ID</th>
                        <th>ssPK</th>
                        <th>Reason</th>
                        <th>HTTP</th>
                        <th>Host</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedInvoiceFailedRows.map((row, idx) => (
                        <tr key={`${row.storeKey}-${row.reason}-${idx}`}>
                          <td>{idx + 1}</td>
                          <td>{row.storeKey}</td>
                          <td>{row.ssPK ?? "-"}</td>
                          <td>{formatFailureReason(row.reason)}</td>
                          <td>{row.statusCode ?? "-"}</td>
                          <td>{row.hostUsed ?? "-"}</td>
                          <td title={row.detail ?? ""}>
                            {row.detail ? row.detail.slice(0, 120) : "-"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}

              <h6 className="mb-2">Store Results</h6>
              {selectedInvoiceUpsertedRows.length === 0 ? (
                <div className="text-muted">No successful store results.</div>
              ) : (
                <div className="table-responsive">
                  <Table bordered hover size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>Store ID</th>
                        <th>ssPK</th>
                        <th>Invoice Rows</th>
                        <th>Item Rows</th>
                        <th>Supplier Rows</th>
                        <th>Host</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedInvoiceUpsertedRows.map((row, idx) => {
                        const hasNoInvoices = row.invoices === 0;
                        return (
                          <tr
                            key={`${selectedInvoiceRun.id}-${row.storeKey}-${row.ssPK}-${idx}`}
                          >
                            <td>{row.storeKey}</td>
                            <td>{row.ssPK}</td>
                            <td>{row.invoices}</td>
                            <td>{row.items}</td>
                            <td>{row.suppliers}</td>
                            <td>{row.hostUsed ?? "-"}</td>
                            <td>
                              {hasNoInvoices ? (
                                <Badge bg="secondary">
                                  {NO_INVOICES_LABEL}
                                </Badge>
                              ) : (
                                <Badge bg="success">HAS INVOICES</Badge>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </Table>
                </div>
              )}
            </>
          ) : null}
        </Modal.Body>
      </Modal>

      <Card className="custom-card mt-3">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">Ingestion Settings</Card.Title>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void onSaveSettings()}
            disabled={settingsLoading || settingsSaving}
          >
            {settingsSaving ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Saving...
              </>
            ) : (
              "Save Settings"
            )}
          </Button>
        </Card.Header>
        <Card.Body>
          <div className="row g-3">
            <div className="col-md-3">
              <Form.Check
                id="ingestion-enabled"
                type="switch"
                label="Ingestion Enabled"
                checked={draftSettings.enabled}
                onChange={(e) =>
                  setDraftSettings((prev) => ({
                    ...prev,
                    enabled: e.target.checked,
                  }))
                }
                disabled={settingsLoading}
              />
            </div>
            <div className="col-md-3">
              <Form.Group controlId="ingestion-time-local">
                <Form.Label>Ingestion Time</Form.Label>
                <Form.Control
                  type="time"
                  value={draftSettings.scheduleTimeLocal}
                  onChange={(e) =>
                    setDraftSettings((prev) => ({
                      ...prev,
                      scheduleTimeLocal: e.target.value,
                    }))
                  }
                  disabled={settingsLoading}
                />
              </Form.Group>
            </div>
            <div className="col-md-6">
              <Form.Group controlId="ingestion-timezone">
                <Form.Label>Timezone</Form.Label>
                <Form.Select
                  value={draftSettings.scheduleTimezone}
                  onChange={(e) =>
                    setDraftSettings((prev) => ({
                      ...prev,
                      scheduleTimezone: e.target.value,
                    }))
                  }
                  disabled={settingsLoading}
                >
                  {US_TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
            </div>
          </div>
        </Card.Body>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header>
          <Card.Title className="mb-0">Manual Ingestion</Card.Title>
        </Card.Header>
        <Card.Body>
          <div className="row g-3 align-items-end">
            <div className="col-md-4">
              <Form.Group controlId="manual-ingestion-date">
                <Form.Label>Target Business Date</Form.Label>
                <Form.Control
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  disabled={manualIngestionLoading}
                />
              </Form.Group>
            </div>
            <div className="col-md-4">
              <Button
                variant="outline-primary"
                onClick={() => void onRunManualIngestion()}
                disabled={
                  manualIngestionLoading ||
                  !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)
                }
              >
                {manualIngestionLoading ? (
                  <>
                    <Spinner animation="border" size="sm" className="me-2" />
                    Queueing...
                  </>
                ) : (
                  "Run Manual Ingestion"
                )}
              </Button>
            </div>
          </div>
        </Card.Body>
      </Card>
    </Fragment>
  );
}
