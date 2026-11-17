import { accessFetch } from "@/src/lib/access/client";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";
import { getRustyPlumSettings } from "@/src/features/rustyPlumDailySales/api/rustyPlumDailySalesApi";

import { getPlumIngestionRuns } from "../api/plumIngestionSettingsApi";
import type { PlumIngestionBrandKey, PlumIngestionRun } from "../api/types";
import { usePlumIngestionBrandAccess } from "../hooks/usePlumIngestionBrandAccess";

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

function getTodayYmdInTimezone(timezone: string): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date());
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export default function PlumDryRunsDashboard() {
  const router = useRouter();
  const {
    checking: brandAccessLoading,
    availableBrands,
    selectedBrand,
  } = usePlumIngestionBrandAccess();
  const [brandKey, setBrandKey] = useState<PlumIngestionBrandKey>("rusty_taco");
  const [brandReady, setBrandReady] = useState(false);
  const [runs, setRuns] = useState<PlumIngestionRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<PlumIngestionRun | null>(null);
  const [pdfAsOf, setPdfAsOf] = useState(() =>
    getTodayYmdInTimezone("America/Los_Angeles"),
  );
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const initialPdfAsOfRef = useRef(pdfAsOf);
  const isRusty = brandKey === "rusty_taco";
  const brandLabel = isRusty ? "Rusty Taco" : "Dunn Brothers";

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
  const visibleRuns = useMemo(() => runs.slice(0, 25), [runs]);

  const loadDryRuns = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const payload = await getPlumIngestionRuns(25, {
        brandKey,
        triggerType: "dry_run",
      });
      setRuns(Array.isArray(payload.runs) ? payload.runs : []);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load dry runs: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, [brandKey]);

  const loadPdfPreview = useCallback(async (asOf: string) => {
    try {
      setPdfLoading(true);
      setPdfError(null);
      const settings = await getRustyPlumSettings();
      const storeIds =
        Array.isArray(settings.selectedStoreIds) &&
        settings.selectedStoreIds.length > 0
          ? settings.selectedStoreIds
          : undefined;

      const res = await accessFetch(
        withBase("/api/rusty/plum/daily-flash-pdf"),
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            asOf,
            storeIds,
          }),
        },
      );
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || res.statusText);
      }
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      setPdfUrl((previous) => {
        if (previous) URL.revokeObjectURL(previous);
        return nextUrl;
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setPdfError(`Failed to load PDF preview: ${detail}`);
    } finally {
      setPdfLoading(false);
    }
  }, []);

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
    setBrandReady(true);
  }, [
    availableBrands,
    brandAccessLoading,
    router.isReady,
    router.query.brand,
    selectedBrand,
  ]);

  useEffect(() => {
    if (!brandReady) return;
    void loadDryRuns();
    if (isRusty) void loadPdfPreview(initialPdfAsOfRef.current);
  }, [brandReady, isRusty, loadDryRuns, loadPdfPreview]);

  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  function selectBrand(nextBrandKey: PlumIngestionBrandKey) {
    if (!availableBrands.includes(nextBrandKey)) return;
    if (nextBrandKey === brandKey) return;
    setBrandKey(nextBrandKey);
    setRuns([]);
    setSelectedRun(null);
    setError(null);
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
      <Seo title="Plum Dry Runs" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Plum Dry Runs</h1>
          <div className="text-muted fs-13">
            Scraper health checks before the overnight ingestion window.
          </div>
        </div>
        <div className="d-flex gap-2">
          <ButtonGroup aria-label="Plum dry-run brand">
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
          <Link
            href={`/app/analytics/plum-ingestion-settings?brand=${brandKey}`}
            passHref
            legacyBehavior
          >
            <Button as="a" variant="outline-secondary">
              Back to Ingestion Settings
            </Button>
          </Link>
          <Button
            variant="outline-primary"
            onClick={() => void loadDryRuns()}
            disabled={loading}
          >
            {loading ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Refreshing...
              </>
            ) : (
              "Refresh"
            )}
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="danger" className="mb-3">
          {error}
        </Alert>
      ) : null}

      <Card className="custom-card">
        <Card.Header>
          <Card.Title className="mb-0">
            Latest 25 {brandLabel} Dry Runs
          </Card.Title>
        </Card.Header>
        <Card.Body>
          <div className="table-responsive">
            <Table bordered hover size="sm" className="mb-0">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Target Date</th>
                  <th>Status</th>
                  <th>Source</th>
                  <th>Rows Attempted</th>
                  <th>Rows Usable</th>
                  <th>Rows Failed</th>
                  <th>Created</th>
                  <th>Started</th>
                  <th>Finished</th>
                  <th>Error</th>
                  <th>View</th>
                </tr>
              </thead>
              <tbody>
                {visibleRuns.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="text-center text-muted">
                      {loading ? "Loading dry runs..." : "No dry runs yet."}
                    </td>
                  </tr>
                ) : (
                  visibleRuns.map((run) => (
                    <tr key={run.id}>
                      <td>{run.id}</td>
                      <td>{run.targetBusiDate}</td>
                      <td>
                        <Badge bg={runStatusVariant(run.status)}>
                          {run.status}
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
                      <td>{formatTimestamp(run.createdAt)}</td>
                      <td>{formatTimestamp(run.startedAt)}</td>
                      <td>{formatTimestamp(run.finishedAt)}</td>
                      <td>
                        {run.errorText
                          ? String(run.errorText).slice(0, 120)
                          : "-"}
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          onClick={() => setSelectedRun(run)}
                        >
                          View more
                        </Button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          </div>
        </Card.Body>
      </Card>

      <Card className={`custom-card mt-3${isRusty ? "" : " d-none"}`}>
        <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
          <Card.Title className="mb-0">PDF Preview</Card.Title>
          <div className="d-flex align-items-end gap-2 flex-wrap">
            <Form.Group controlId="dry-run-pdf-as-of">
              <Form.Label className="mb-1">As Of</Form.Label>
              <Form.Control
                type="date"
                value={pdfAsOf}
                onChange={(e) => setPdfAsOf(e.target.value)}
                disabled={pdfLoading}
              />
            </Form.Group>
            <Button
              variant="outline-primary"
              onClick={() => void loadPdfPreview(pdfAsOf)}
              disabled={pdfLoading || !/^\d{4}-\d{2}-\d{2}$/.test(pdfAsOf)}
            >
              {pdfLoading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-2" />
                  Loading...
                </>
              ) : (
                "Refresh PDF"
              )}
            </Button>
          </div>
        </Card.Header>
        <Card.Body>
          {pdfError ? (
            <Alert variant="danger" className="mb-3">
              {pdfError}
            </Alert>
          ) : null}
          {pdfLoading && !pdfUrl ? (
            <div className="text-muted fs-13">
              <Spinner animation="border" size="sm" className="me-2" />
              Loading PDF preview...
            </div>
          ) : pdfUrl ? (
            <iframe
              title={`Rusty Taco Daily Sales Report ${pdfAsOf}`}
              src={pdfUrl}
              style={{
                border: "1px solid rgba(0,0,0,0.12)",
                borderRadius: 6,
                height: "760px",
                width: "100%",
              }}
            />
          ) : (
            <div className="text-muted fs-13">No PDF preview loaded.</div>
          )}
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
            Dry Run Details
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
                  <Badge bg="success">usable {selectedRun.rowsUpserted}</Badge>
                  <Badge bg="danger">failed {selectedRun.rowsFailed}</Badge>
                </div>
              </div>

              {selectedRun.errorText ? (
                <Alert variant="danger">{selectedRun.errorText}</Alert>
              ) : null}

              <h6 className="mb-2">Failed Rows</h6>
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

              <h6 className="mb-2">Usable Rows</h6>
              {selectedUpsertedRows.length === 0 ? (
                <div className="text-muted">No usable rows were found.</div>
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
    </Fragment>
  );
}
