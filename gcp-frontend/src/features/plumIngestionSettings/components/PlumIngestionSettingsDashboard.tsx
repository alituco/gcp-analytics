import React, { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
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
  PlumIngestionBrandKey,
  PlumIngestionRun,
  PlumIngestionSalesAnomaly,
  PlumIngestionSettingsPutBody,
} from "../api/types";
import { usePlumIngestionSettings } from "../hooks/usePlumIngestionSettings";
import { usePlumIngestionBrandAccess } from "../hooks/usePlumIngestionBrandAccess";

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
  if (status === "running" || status === "pending" || status === "partial")
    return "warning";
  if (status === "failed") return "danger";
  return "secondary";
}

function sourceVariant(source: string): "primary" | "info" | "secondary" {
  if (source === "altametrics") return "info";
  if (source === "plum_pos") return "primary";
  if (source === "toast_pos" || source === "mixed") return "info";
  return "secondary";
}

function sourceLabel(source: string): string {
  if (source === "plum_pos") return "Plum";
  if (source === "toast_pos") return "Toast";
  if (source === "altametrics") return "Altametrics";
  if (source === "mixed") return "Plum + Toast";
  return source;
}

function anomalyStatusVariant(
  status: string,
): "danger" | "warning" | "success" | "secondary" {
  if (status === "open") return "danger";
  if (status === "reviewed") return "warning";
  if (status === "resolved") return "success";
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

function formatCount(value: number): string {
  return value.toLocaleString();
}

function formatBusinessDate(value: string): string {
  const date = new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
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
  const router = useRouter();
  const {
    checking: brandAccessLoading,
    availableBrands,
    selectedBrand,
  } = usePlumIngestionBrandAccess();
  const [brandKey, setBrandKey] = useState<PlumIngestionBrandKey>("rusty_taco");
  const {
    settings,
    runs,
    invoiceRuns,
    salesAnomalies,
    laborSummaries,
    sourceSteps,
    sourceRouting,
    settingsLoading,
    runsLoading,
    settingsSaving,
    manualIngestionLoading,
    manualDryIngestionLoading,
    resolvingSalesAnomalyIds,
    error,
    loadRuns,
    saveSettings,
    runManualIngestion,
    runManualDryIngestion,
    resolveSalesAnomaly,
  } = usePlumIngestionSettings(
    brandKey,
    !brandAccessLoading && availableBrands.includes(brandKey),
  );

  const isRusty = brandKey === "rusty_taco";
  const brandLabel = isRusty ? "Rusty Taco" : "Dunn Brothers";

  const [draftSettings, setDraftSettings] =
    useState<PlumIngestionSettingsPutBody>({
      enabled: false,
      scheduleTimeLocal: "01:00",
      scheduleTimezone: "America/Los_Angeles",
      dryRunEnabled: true,
      dryRunTimesLocal: ["17:00", "20:00", "23:00"],
      primaryIngestionTimeLocal: "01:00",
      refreshIngestionTimeLocal: "03:00",
      alertRecipients: [],
    });
  const [targetDate, setTargetDate] = useState<string>(getYesterdayYmd());
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [manualMessage, setManualMessage] = useState<string | null>(null);
  const [dryRunTimeInput, setDryRunTimeInput] = useState("17:00");
  const [alertRecipientInput, setAlertRecipientInput] = useState("");
  const [selectedRun, setSelectedRun] = useState<PlumIngestionRun | null>(null);
  const [selectedInvoiceRun, setSelectedInvoiceRun] =
    useState<PlumInvoiceIngestionRun | null>(null);

  useEffect(() => {
    setDraftSettings({
      enabled: settings.enabled,
      scheduleTimeLocal: settings.scheduleTimeLocal,
      scheduleTimezone: settings.scheduleTimezone,
      dryRunEnabled: settings.dryRunEnabled,
      dryRunTimesLocal: settings.dryRunTimesLocal,
      primaryIngestionTimeLocal: settings.primaryIngestionTimeLocal,
      refreshIngestionTimeLocal: settings.refreshIngestionTimeLocal,
      alertRecipients: settings.alertRecipients,
    });
  }, [settings]);

  useEffect(() => {
    if (!router.isReady || brandAccessLoading) return;
    const requestedBrand = Array.isArray(router.query.brand)
      ? router.query.brand[0]
      : router.query.brand;
    const normalizedRequested =
      requestedBrand === "dunn_brothers" ? "dunn_brothers" : "rusty_taco";
    const fallbackBrand =
      availableBrands.find((brand) => brand === selectedBrand) ??
      availableBrands[0];
    setBrandKey(
      availableBrands.includes(normalizedRequested)
        ? normalizedRequested
        : (fallbackBrand ?? "rusty_taco"),
    );
  }, [
    availableBrands,
    brandAccessLoading,
    router.isReady,
    router.query.brand,
    selectedBrand,
  ]);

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
  const anomalyCountByRunId = useMemo(() => {
    const out = new Map<number, number>();
    for (const anomaly of salesAnomalies) {
      if (anomaly.runId == null) continue;
      out.set(anomaly.runId, (out.get(anomaly.runId) ?? 0) + 1);
    }
    return out;
  }, [salesAnomalies]);
  const selectedRunAnomalies = useMemo<PlumIngestionSalesAnomaly[]>(
    () =>
      selectedRun
        ? salesAnomalies.filter((anomaly) => anomaly.runId === selectedRun.id)
        : [],
    [salesAnomalies, selectedRun],
  );
  const selectedRunSourceSteps = useMemo(
    () =>
      selectedRun
        ? sourceSteps.filter((step) => step.run_id === selectedRun.id)
        : [],
    [selectedRun, sourceSteps],
  );
  const explicitSourceRoutes = useMemo(
    () => sourceRouting.filter((route) => route.source_system !== "plum_pos"),
    [sourceRouting],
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
        dryRunEnabled: payload.dryRunEnabled,
        dryRunTimesLocal: payload.dryRunTimesLocal,
        primaryIngestionTimeLocal: payload.primaryIngestionTimeLocal,
        refreshIngestionTimeLocal: payload.refreshIngestionTimeLocal,
        alertRecipients: payload.alertRecipients,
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

  async function onRunManualDryIngestion() {
    setManualMessage(null);
    setSettingsMessage(null);
    try {
      const payload = await runManualDryIngestion(targetDate);
      setManualMessage(
        `Dry ingestion queued. Run ID: ${payload.run.id}. Rusty Plum runs first, followed by Toast.`,
      );
    } catch {
      // Hook already sets error.
    }
  }

  async function onResolveSalesAnomaly(row: PlumIngestionSalesAnomaly) {
    setManualMessage(null);
    setSettingsMessage(null);
    try {
      const updated = await resolveSalesAnomaly(row.id);
      setSettingsMessage(
        `Resolved flag for ${updated.storeKey} on ${updated.businessDate}`,
      );
    } catch {
      // Hook already sets error.
    }
  }

  function addDryRunTime() {
    const time = dryRunTimeInput.trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setSettingsMessage("Invalid dry-run time");
      return;
    }
    setDraftSettings((prev) => {
      if (prev.dryRunTimesLocal.includes(time)) return prev;
      return {
        ...prev,
        dryRunTimesLocal: [...prev.dryRunTimesLocal, time].sort(),
      };
    });
    setSettingsMessage(null);
  }

  function removeDryRunTime(time: string) {
    setDraftSettings((prev) => ({
      ...prev,
      dryRunTimesLocal: prev.dryRunTimesLocal.filter((x) => x !== time),
    }));
  }

  function addAlertRecipient() {
    const email = alertRecipientInput.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setSettingsMessage(`Invalid alert email: ${email}`);
      return;
    }
    setDraftSettings((prev) => {
      if (prev.alertRecipients.includes(email)) return prev;
      return {
        ...prev,
        alertRecipients: [...prev.alertRecipients, email],
      };
    });
    setAlertRecipientInput("");
    setSettingsMessage(null);
  }

  function removeAlertRecipient(email: string) {
    setDraftSettings((prev) => ({
      ...prev,
      alertRecipients: prev.alertRecipients.filter((x) => x !== email),
    }));
  }

  function selectBrand(nextBrandKey: PlumIngestionBrandKey) {
    if (!availableBrands.includes(nextBrandKey)) return;
    if (nextBrandKey === brandKey) return;
    setBrandKey(nextBrandKey);
    setSettingsMessage(null);
    setManualMessage(null);
    setSelectedRun(null);
    setSelectedInvoiceRun(null);
    void router.replace(
      {
        pathname: router.pathname,
        query: { ...router.query, brand: nextBrandKey },
      },
      undefined,
      { shallow: true },
    );
  }

  if (brandAccessLoading || availableBrands.length === 0) {
    return (
      <div className="d-flex justify-content-center py-5">
        <Spinner animation="border" variant="primary" />
      </div>
    );
  }

  return (
    <Fragment>
      <Seo title="POS Ingestion Settings" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            POS Ingestion Settings
          </h1>
          <div className="text-muted fs-13">
            {isRusty
              ? "Configure Plum and Toast ingestion, trigger manual runs, and track each source independently."
              : "Configure Plum ingestion, trigger manual runs, and track sales and labor results."}
          </div>
        </div>
        <ButtonGroup aria-label="POS ingestion brand">
          {availableBrands.includes("rusty_taco") ? (
            <Button
              variant={isRusty ? "primary" : "outline-primary"}
              onClick={() => selectBrand("rusty_taco")}
            >
              Rusty Taco
            </Button>
          ) : null}
          {availableBrands.includes("dunn_brothers") ? (
            <Button
              variant={!isRusty ? "primary" : "outline-primary"}
              onClick={() => selectBrand("dunn_brothers")}
            >
              Dunn Brothers
            </Button>
          ) : null}
        </ButtonGroup>
      </div>

      {!isRusty ? (
        <Alert variant="secondary" className="mb-3">
          Dunn sales and labor ingestion runs immediately after Rusty Taco. It
          captures sales, transactions, daily labor, and hourly labor.
        </Alert>
      ) : null}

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

      {isRusty ? (
        <Card className="custom-card mb-3">
          <Card.Header>
            <Card.Title className="mb-0">Store POS Routing</Card.Title>
          </Card.Header>
          <Card.Body>
            <div className="text-muted fs-13 mb-3">
              Rusty stores use Plum unless an effective-dated route below
              assigns a different POS source.
            </div>
            <div className="table-responsive">
              <Table bordered hover size="sm" className="mb-0">
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>Source</th>
                    <th>Effective</th>
                    <th>Latest Fetch</th>
                    <th>Readiness</th>
                  </tr>
                </thead>
                <tbody>
                  {explicitSourceRoutes.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-muted">
                        No non-Plum routes configured.
                      </td>
                    </tr>
                  ) : (
                    explicitSourceRoutes.map((route) => {
                      const missing = route.latest_missing_metrics ?? [];
                      return (
                        <tr
                          key={`${route.store_id}-${route.effective_start_date}`}
                        >
                          <td>
                            <span className="fw-semibold">
                              #{route.store_key}
                            </span>{" "}
                            <span className="text-muted">
                              {route.store_name}
                            </span>
                          </td>
                          <td>
                            <Badge bg={sourceVariant(route.source_system)}>
                              {sourceLabel(route.source_system)}
                            </Badge>
                          </td>
                          <td>
                            {route.effective_start_date
                              ? formatBusinessDate(route.effective_start_date)
                              : "-"}
                          </td>
                          <td>
                            {route.latest_business_date
                              ? `${formatBusinessDate(route.latest_business_date)} · ${formatTimestamp(route.latest_successful_fetch_at)}`
                              : "Not fetched yet"}
                          </td>
                          <td>
                            {route.latest_complete_for_daily_sales === true ? (
                              <Badge bg="success">Ready</Badge>
                            ) : route.latest_business_date ? (
                              <>
                                <Badge bg="warning" text="dark">
                                  Metrics incomplete
                                </Badge>
                                {missing.length > 0 ? (
                                  <div className="text-muted fs-12 mt-1">
                                    Missing: {missing.join(", ")}
                                  </div>
                                ) : null}
                              </>
                            ) : (
                              <Badge bg="secondary">Pending first fetch</Badge>
                            )}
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
                  <th>{isRusty ? "Rows Attempted" : "Sales Attempted"}</th>
                  <th>{isRusty ? "Rows Upserted" : "Sales Upserted"}</th>
                  <th>{isRusty ? "Rows Failed" : "Sales Failed"}</th>
                  <th>{isRusty ? "Flags" : "Issues"}</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th>Progress / Error</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="text-center text-muted">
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
                    const flagCount = isRusty
                      ? (anomalyCountByRunId.get(run.id) ?? 0)
                      : run.rowsFailed;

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
                            {sourceLabel(run.sourceUsed)}
                          </Badge>
                        </td>
                        <td>{run.rowsAttempted}</td>
                        <td>{run.rowsUpserted}</td>
                        <td>{run.rowsFailed}</td>
                        <td>
                          {flagCount > 0 ? (
                            <Badge bg="danger">{flagCount}</Badge>
                          ) : (
                            "-"
                          )}
                        </td>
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

      {!isRusty ? (
        <Card className="custom-card mt-3">
          <Card.Header className="d-flex align-items-center justify-content-between">
            <div>
              <Card.Title className="mb-1">Recent Labor Scrapes</Card.Title>
              <div className="text-muted fs-12">
                Persisted Dunn daily and hourly labor coverage
              </div>
            </div>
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
              <Table bordered hover size="sm" className="mb-0 align-middle">
                <thead>
                  <tr>
                    <th>Business Date</th>
                    <th>Status</th>
                    <th>Stores With Labor</th>
                    <th>No Data</th>
                    <th>Daily Rows</th>
                    <th>Hourly Rows</th>
                    <th>Labor Hours</th>
                    <th>Labor Cost</th>
                    <th>Last Scraped</th>
                  </tr>
                </thead>
                <tbody>
                  {laborSummaries.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-muted">
                        {runsLoading
                          ? "Loading labor scrapes..."
                          : "No Dunn labor scrapes found."}
                      </td>
                    </tr>
                  ) : (
                    laborSummaries.map((summary) => {
                      const expectedHourlyRows = summary.dailyRows * 24;
                      const complete =
                        summary.dailyRows > 0 &&
                        summary.hourlyStores === summary.dailyRows &&
                        summary.hourlyRows === expectedHourlyRows;
                      const statusLabel = complete
                        ? "Complete"
                        : summary.hourlyRows === 0
                          ? "Daily only"
                          : "Partial";
                      const statusVariant = complete
                        ? "success"
                        : summary.hourlyRows === 0
                          ? "secondary"
                          : "warning";
                      const noDataTitle =
                        summary.noDataStores.length > 0
                          ? summary.noDataStores.join("\n")
                          : "All stores returned labor data";

                      return (
                        <tr key={summary.businessDate}>
                          <td className="text-nowrap fw-semibold">
                            {formatBusinessDate(summary.businessDate)}
                          </td>
                          <td>
                            <Badge bg={statusVariant}>{statusLabel}</Badge>
                          </td>
                          <td>{formatCount(summary.storesWithData)}</td>
                          <td>
                            <Badge
                              bg={
                                summary.storesNoData > 0 ? "warning" : "success"
                              }
                              text={
                                summary.storesNoData > 0 ? "dark" : undefined
                              }
                              title={noDataTitle}
                            >
                              {formatCount(summary.storesNoData)}
                            </Badge>
                          </td>
                          <td>{formatCount(summary.dailyRows)}</td>
                          <td>
                            {formatCount(summary.hourlyRows)} /{" "}
                            {formatCount(expectedHourlyRows)}
                          </td>
                          <td>{formatMoney(summary.laborHours)}</td>
                          <td>${formatMoney(summary.laborCost)}</td>
                          <td className="text-nowrap">
                            {formatTimestamp(summary.lastScrapedAt)}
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
      ) : null}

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
                    {sourceLabel(selectedRun.sourceUsed)}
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

              {selectedRun.errorText ? (
                <Alert variant="danger" className="mb-3">
                  <div className="fw-semibold mb-1">Run error</div>
                  <div
                    className="font-monospace small"
                    style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                  >
                    {selectedRun.errorText}
                  </div>
                </Alert>
              ) : null}

              {selectedRunSourceSteps.length > 0 ? (
                <>
                  <h6 className="mb-2">Source Steps</h6>
                  <div className="table-responsive mb-3">
                    <Table bordered hover size="sm" className="mb-0">
                      <thead>
                        <tr>
                          <th>Business Date</th>
                          <th>Source</th>
                          <th>Metric</th>
                          <th>Status</th>
                          <th>Attempted</th>
                          <th>Upserted</th>
                          <th>Error</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedRunSourceSteps.map((step) => (
                          <tr key={step.id}>
                            <td>{formatBusinessDate(step.business_date)}</td>
                            <td>
                              <Badge bg={sourceVariant(step.source_system)}>
                                {sourceLabel(step.source_system)}
                              </Badge>
                            </td>
                            <td>{step.metric_type}</td>
                            <td>
                              <Badge bg={runStatusVariant(step.status)}>
                                {step.status}
                              </Badge>
                            </td>
                            <td>{formatCount(step.rows_attempted)}</td>
                            <td>{formatCount(step.rows_upserted)}</td>
                            <td className="text-break">
                              {step.error_text ?? "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </>
              ) : null}

              {isRusty ? (
                <>
                  <h6 className="mb-2">Unresolved Closed Store Sales Flags</h6>
                  {selectedRunAnomalies.length === 0 ? (
                    <div className="text-muted mb-3">
                      No unresolved closed-store sales flags.
                    </div>
                  ) : (
                    <div className="table-responsive mb-3">
                      <Table bordered hover size="sm" className="mb-0">
                        <thead>
                          <tr>
                            <th>Store ID</th>
                            <th>Store</th>
                            <th>Business Date</th>
                            <th>Source</th>
                            <th>Net Sales</th>
                            <th>Transactions</th>
                            <th>Status</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedRunAnomalies.map((row) => {
                            const canResolve =
                              row.status === "open" ||
                              row.status === "reviewed";
                            const isResolving =
                              resolvingSalesAnomalyIds.includes(row.id);

                            return (
                              <tr key={`run-flag-${row.id}`}>
                                <td>{row.storeKey}</td>
                                <td>{row.storeName}</td>
                                <td>{row.businessDate}</td>
                                <td>
                                  <Badge bg={sourceVariant(row.source)}>
                                    {sourceLabel(row.source)}
                                  </Badge>
                                </td>
                                <td>{formatMoney(row.netSales)}</td>
                                <td>{row.transCount}</td>
                                <td>
                                  <Badge bg={anomalyStatusVariant(row.status)}>
                                    {row.status}
                                  </Badge>
                                </td>
                                <td>
                                  {canResolve ? (
                                    <Button
                                      size="sm"
                                      variant="outline-success"
                                      disabled={isResolving}
                                      onClick={() =>
                                        void onResolveSalesAnomaly(row)
                                      }
                                    >
                                      {isResolving ? "Resolving..." : "Resolve"}
                                    </Button>
                                  ) : (
                                    "-"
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
                              {sourceLabel(row.source)}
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

      <Card className={`custom-card mt-3${isRusty ? "" : " d-none"}`}>
        <Card.Header className="d-flex align-items-center justify-content-between">
          <Card.Title className="mb-0">
            Unresolved Closed Store Sales Flags - Last 2 Weeks
          </Card.Title>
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
                  <th>Store ID</th>
                  <th>Store</th>
                  <th>Business Date</th>
                  <th>Source</th>
                  <th>Net Sales</th>
                  <th>Gross Sales</th>
                  <th>Transactions</th>
                  <th>Run ID</th>
                  <th>Status</th>
                  <th>Detected</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {salesAnomalies.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="text-center text-muted">
                      {runsLoading
                        ? "Loading flags..."
                        : "No unresolved closed-store sales flags."}
                    </td>
                  </tr>
                ) : (
                  salesAnomalies.map((row) => {
                    const canResolve =
                      row.status === "open" || row.status === "reviewed";
                    const isResolving = resolvingSalesAnomalyIds.includes(
                      row.id,
                    );

                    return (
                      <tr key={`sales-anomaly-${row.id}`}>
                        <td>{row.storeKey}</td>
                        <td>{row.storeName}</td>
                        <td>{row.businessDate}</td>
                        <td>
                          <Badge bg={sourceVariant(row.source)}>
                            {sourceLabel(row.source)}
                          </Badge>
                        </td>
                        <td>{formatMoney(row.netSales)}</td>
                        <td>{formatMoney(row.grossSales)}</td>
                        <td>{row.transCount}</td>
                        <td>{row.runId ?? "-"}</td>
                        <td>
                          <Badge bg={anomalyStatusVariant(row.status)}>
                            {row.status}
                          </Badge>
                        </td>
                        <td>{formatTimestamp(row.detectedAt)}</td>
                        <td>
                          {canResolve ? (
                            <Button
                              size="sm"
                              variant="outline-success"
                              disabled={isResolving}
                              onClick={() => void onResolveSalesAnomaly(row)}
                            >
                              {isResolving ? "Resolving..." : "Resolve"}
                            </Button>
                          ) : (
                            "-"
                          )}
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

      <Card className={`custom-card mt-3${isRusty ? "" : " d-none"}`}>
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
                            {sourceLabel(run.sourceUsed)}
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
        show={isRusty && selectedInvoiceRun !== null}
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
                    {sourceLabel(selectedInvoiceRun.sourceUsed)}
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
          <Card.Title className="mb-0">
            {brandLabel} Ingestion Settings
          </Card.Title>
          <div className="d-flex gap-2">
            <Link
              href={`/app/analytics/plum-dry-runs?brand=${brandKey}`}
              passHref
              legacyBehavior
            >
              <Button as="a" variant="outline-secondary" size="sm">
                View Dry Runs
              </Button>
            </Link>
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
          </div>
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
            {isRusty ? (
              <>
                <div className="col-md-3">
                  <Form.Group controlId="ingestion-time-local">
                    <Form.Label>First Real Ingestion</Form.Label>
                    <Form.Control
                      type="time"
                      value={draftSettings.primaryIngestionTimeLocal}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          scheduleTimeLocal: e.target.value,
                          primaryIngestionTimeLocal: e.target.value,
                        }))
                      }
                      disabled={settingsLoading}
                    />
                  </Form.Group>
                </div>
                <div className="col-md-3">
                  <Form.Group controlId="ingestion-refresh-time-local">
                    <Form.Label>Updated Ingestion</Form.Label>
                    <Form.Control
                      type="time"
                      value={draftSettings.refreshIngestionTimeLocal}
                      onChange={(e) =>
                        setDraftSettings((prev) => ({
                          ...prev,
                          refreshIngestionTimeLocal: e.target.value,
                        }))
                      }
                      disabled={settingsLoading}
                    />
                  </Form.Group>
                </div>
              </>
            ) : null}
            <div className="col-md-3">
              <Form.Check
                id="ingestion-dry-run-enabled"
                type="switch"
                label="Dry Runs Enabled"
                checked={draftSettings.dryRunEnabled}
                onChange={(e) =>
                  setDraftSettings((prev) => ({
                    ...prev,
                    dryRunEnabled: e.target.checked,
                  }))
                }
                disabled={settingsLoading}
              />
            </div>
            {isRusty ? (
              <>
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
                <div className="col-12">
                  <Form.Label>Dry Run Times</Form.Label>
                  <div className="d-flex gap-2 mb-2">
                    <Form.Control
                      type="time"
                      value={dryRunTimeInput}
                      onChange={(e) => setDryRunTimeInput(e.target.value)}
                      disabled={settingsLoading}
                      style={{ maxWidth: 160 }}
                    />
                    <Button
                      variant="outline-primary"
                      onClick={addDryRunTime}
                      disabled={settingsLoading}
                    >
                      Add
                    </Button>
                  </div>
                  <div className="d-flex flex-wrap gap-2">
                    {draftSettings.dryRunTimesLocal.length === 0 ? (
                      <span className="text-muted fs-13">
                        No dry-run times configured.
                      </span>
                    ) : (
                      draftSettings.dryRunTimesLocal.map((time) => (
                        <Badge
                          bg="light"
                          text="dark"
                          key={time}
                          className="d-flex align-items-center gap-2 border"
                        >
                          <span>{time}</span>
                          <button
                            type="button"
                            className="btn btn-sm p-0 border-0 bg-transparent text-danger"
                            onClick={() => removeDryRunTime(time)}
                            aria-label={`Remove dry-run time ${time}`}
                          >
                            x
                          </button>
                        </Badge>
                      ))
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="col-12 text-muted fs-13">
                Schedule and dry-run times are inherited from Rusty Taco.
              </div>
            )}
            <div className="col-12">
              <Form.Label>Failure Alert Recipients</Form.Label>
              <div className="d-flex gap-2 mb-2">
                <Form.Control
                  type="email"
                  placeholder="admin@example.com"
                  value={alertRecipientInput}
                  onChange={(e) => setAlertRecipientInput(e.target.value)}
                  disabled={settingsLoading}
                />
                <Button
                  variant="outline-primary"
                  onClick={addAlertRecipient}
                  disabled={settingsLoading}
                >
                  Add
                </Button>
              </div>
              <div className="d-flex flex-wrap gap-2">
                {draftSettings.alertRecipients.length === 0 ? (
                  <span className="text-muted fs-13">
                    Default ops-alert recipients.
                  </span>
                ) : (
                  draftSettings.alertRecipients.map((email) => (
                    <Badge
                      bg="light"
                      text="dark"
                      key={email}
                      className="d-flex align-items-center gap-2 border"
                    >
                      <span>{email}</span>
                      <button
                        type="button"
                        className="btn btn-sm p-0 border-0 bg-transparent text-danger"
                        onClick={() => removeAlertRecipient(email)}
                        aria-label={`Remove ${email}`}
                      >
                        x
                      </button>
                    </Badge>
                  ))
                )}
              </div>
            </div>
          </div>
        </Card.Body>
      </Card>

      <Card className="custom-card mt-3">
        <Card.Header>
          <Card.Title className="mb-0">
            {brandLabel} Manual Ingestion
          </Card.Title>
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
                  disabled={manualIngestionLoading || manualDryIngestionLoading}
                />
              </Form.Group>
            </div>
            <div className="col-md-8 d-flex flex-wrap gap-2">
              <Button
                variant="outline-primary"
                onClick={() => void onRunManualIngestion()}
                disabled={
                  manualIngestionLoading ||
                  manualDryIngestionLoading ||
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
              {isRusty ? (
                <Button
                  variant="outline-secondary"
                  onClick={() => void onRunManualDryIngestion()}
                  disabled={
                    manualIngestionLoading ||
                    manualDryIngestionLoading ||
                    !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)
                  }
                >
                  {manualDryIngestionLoading ? (
                    <>
                      <Spinner animation="border" size="sm" className="me-2" />
                      Queueing...
                    </>
                  ) : (
                    "Run Dry Ingestion"
                  )}
                </Button>
              ) : null}
            </div>
          </div>
        </Card.Body>
      </Card>
    </Fragment>
  );
}
