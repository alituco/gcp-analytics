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
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { fetchStores, type Store } from "@/src/lib/api/stores";

import {
  downloadDailySalesTrafficCsv,
  type DailySalesTrafficColumn,
} from "../api/dataExportApi";

type ExportStoreOption = {
  idNum: number;
  storeKey: string;
  displayName: string;
  franchiseeName: string;
};

const COLUMN_OPTIONS: Array<{
  id: DailySalesTrafficColumn;
  label: string;
}> = [
  { id: "business_date", label: "Business Date" },
  { id: "store_number", label: "Store Number" },
  { id: "franchisee_name", label: "Franchisee Name" },
  { id: "daily_sales", label: "Daily Sales" },
  { id: "daily_traffic", label: "Daily Traffic" },
];

const DEFAULT_COLUMNS = COLUMN_OPTIONS.map((column) => column.id);

function formatLocalYmd(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function shiftDate(ymd: string, days: number): string {
  const [year, month, day] = ymd.split("-").map((v) => Number.parseInt(v, 10));
  const d = new Date(year, month - 1, day);
  d.setDate(d.getDate() + days);
  return formatLocalYmd(d);
}

function getDefaultDateRange() {
  const end = new Date();
  end.setDate(end.getDate() - 1);
  const endDate = formatLocalYmd(end);
  return {
    startDate: shiftDate(endDate, -6),
    endDate,
  };
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export default function DataExportDashboard() {
  const defaultRange = useMemo(() => getDefaultDateRange(), []);
  const [startDate, setStartDate] = useState(defaultRange.startDate);
  const [endDate, setEndDate] = useState(defaultRange.endDate);
  const [stores, setStores] = useState<ExportStoreOption[]>([]);
  const [selectedStoreIds, setSelectedStoreIds] = useState<number[]>([]);
  const [selectedColumns, setSelectedColumns] =
    useState<DailySalesTrafficColumn[]>(DEFAULT_COLUMNS);
  const [storeSearch, setStoreSearch] = useState("");
  const [storesLoading, setStoresLoading] = useState(false);
  const [exportLoading, setExportLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setStoresLoading(true);
        setError(null);
        const list = await fetchStores("rusty_taco");
        if (cancelled) return;

        const parsed = list
          .map((store: Store) => {
            const idNum = normalizeStoreIdNum(store.store_key);
            if (idNum === null) return null;
            return {
              idNum,
              storeKey: String(store.store_key),
              displayName: String(store.display_name),
              franchiseeName: String(store.franchisee_name ?? ""),
            };
          })
          .filter((store): store is ExportStoreOption => store !== null)
          .sort((a, b) => a.idNum - b.idNum);

        setStores(parsed);
        setSelectedStoreIds(parsed.map((store) => store.idNum));
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to load stores: ${detail}`);
      } finally {
        if (!cancelled) setStoresLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const selectedStoreSet = useMemo(
    () => new Set(selectedStoreIds),
    [selectedStoreIds],
  );
  const selectedColumnSet = useMemo(
    () => new Set(selectedColumns),
    [selectedColumns],
  );

  const filteredStores = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    if (!q) return stores;
    return stores.filter((store) => {
      const haystack = [
        store.idNum,
        store.storeKey,
        store.displayName,
        store.franchiseeName,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [storeSearch, stores]);

  const allStoresSelected =
    stores.length > 0 &&
    stores.every((store) => selectedStoreSet.has(store.idNum));
  const filteredStoresSelected =
    filteredStores.length > 0 &&
    filteredStores.every((store) => selectedStoreSet.has(store.idNum));

  const toggleStore = useCallback((storeId: number) => {
    setSelectedStoreIds((prev) => {
      const next = new Set(prev);
      if (next.has(storeId)) {
        next.delete(storeId);
      } else {
        next.add(storeId);
      }
      return [...next].sort((a, b) => a - b);
    });
  }, []);

  const toggleAllStores = useCallback(() => {
    setSelectedStoreIds((prev) =>
      prev.length === stores.length ? [] : stores.map((store) => store.idNum),
    );
  }, [stores]);

  const toggleVisibleStores = useCallback(() => {
    setSelectedStoreIds((prev) => {
      const next = new Set(prev);
      if (filteredStores.every((store) => next.has(store.idNum))) {
        filteredStores.forEach((store) => next.delete(store.idNum));
      } else {
        filteredStores.forEach((store) => next.add(store.idNum));
      }
      return [...next].sort((a, b) => a - b);
    });
  }, [filteredStores]);

  const toggleColumn = useCallback((column: DailySalesTrafficColumn) => {
    setSelectedColumns((prev) => {
      const next = new Set(prev);
      if (next.has(column)) {
        next.delete(column);
      } else {
        next.add(column);
      }
      return COLUMN_OPTIONS.map((option) => option.id).filter((id) =>
        next.has(id),
      );
    });
  }, []);

  const handleExport = useCallback(async () => {
    setError(null);
    if (!startDate || !endDate) {
      setError("Select a start and end date.");
      return;
    }
    if (startDate > endDate) {
      setError("Start date must be on or before end date.");
      return;
    }
    if (selectedStoreIds.length === 0) {
      setError("Select at least one store.");
      return;
    }
    if (selectedColumns.length === 0) {
      setError("Select at least one column.");
      return;
    }

    try {
      setExportLoading(true);
      await downloadDailySalesTrafficCsv({
        startDate,
        endDate,
        storeIds: selectedStoreIds,
        columns: selectedColumns,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(detail);
    } finally {
      setExportLoading(false);
    }
  }, [endDate, selectedColumns, selectedStoreIds, startDate]);

  return (
    <Fragment>
      <Seo title="Export Data" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Export Data</h1>
          <div className="text-muted fs-13">
            Daily Plum sales and traffic CSV exports.
          </div>
        </div>
        <Badge bg="primary" className="d-inline-flex align-items-center gap-1">
          <i className="ri-file-download-line" />
          CSV
        </Badge>
      </div>

      {error ? (
        <Alert variant="danger" className="mb-3">
          {error}
        </Alert>
      ) : null}

      <Row className="g-3">
        <Col xl={4}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">Export Type</Card.Title>
            </Card.Header>
            <Card.Body>
              <div className="border rounded p-3 bg-light bg-opacity-50">
                <Form.Check
                  id="export-type-sales-traffic"
                  type="radio"
                  checked
                  readOnly
                  label={
                    <span className="d-flex align-items-start gap-2">
                      <i className="ri-bar-chart-2-line text-primary fs-18" />
                      <span>
                        <span className="d-block fw-semibold">
                          Daily Sales & Traffic
                        </span>
                        <span className="d-block text-muted fs-12">
                          Sales, traffic, store, and franchisee columns
                        </span>
                      </span>
                    </span>
                  }
                />
              </div>

              <div className="mt-4">
                <Form.Label>Date Range</Form.Label>
                <Row className="g-2">
                  <Col sm={6}>
                    <Form.Control
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      disabled={exportLoading}
                    />
                  </Col>
                  <Col sm={6}>
                    <Form.Control
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      disabled={exportLoading}
                    />
                  </Col>
                </Row>
              </div>

              <div className="mt-4">
                <Form.Label>Columns</Form.Label>
                <div className="d-grid gap-2">
                  {COLUMN_OPTIONS.map((column) => (
                    <Form.Check
                      key={column.id}
                      id={`export-column-${column.id}`}
                      type="checkbox"
                      label={column.label}
                      checked={selectedColumnSet.has(column.id)}
                      onChange={() => toggleColumn(column.id)}
                      disabled={exportLoading}
                    />
                  ))}
                </div>
              </div>
            </Card.Body>
          </Card>
        </Col>

        <Col xl={5}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
              <Card.Title className="mb-0">Stores</Card.Title>
              <Badge bg="light" text="dark" className="border">
                {selectedStoreIds.length} selected
              </Badge>
            </Card.Header>
            <Card.Body>
              <div className="d-flex gap-2 mb-3">
                <Form.Control
                  type="search"
                  placeholder="Search stores"
                  value={storeSearch}
                  onChange={(e) => setStoreSearch(e.target.value)}
                  disabled={storesLoading}
                />
                <Button
                  variant="outline-secondary"
                  onClick={toggleVisibleStores}
                  disabled={storesLoading || filteredStores.length === 0}
                >
                  {filteredStoresSelected ? "Clear" : "Select"}
                </Button>
              </div>

              <div
                className="border rounded p-2"
                style={{ maxHeight: 420, overflowY: "auto" }}
              >
                {storesLoading ? (
                  <div className="text-muted fs-13">
                    <Spinner animation="border" size="sm" className="me-2" />
                    Loading stores...
                  </div>
                ) : stores.length === 0 ? (
                  <div className="text-muted fs-13">
                    No Rusty stores available.
                  </div>
                ) : (
                  <>
                    <Form.Check
                      id="export-stores-select-all"
                      type="checkbox"
                      label={
                        <span className="fw-semibold">
                          {allStoresSelected
                            ? "All stores selected"
                            : "All stores"}
                        </span>
                      }
                      checked={allStoresSelected}
                      onChange={toggleAllStores}
                      disabled={exportLoading}
                      className="mb-2 pb-2 border-bottom"
                    />
                    {filteredStores.map((store) => (
                      <Form.Check
                        key={store.idNum}
                        id={`export-store-${store.idNum}`}
                        type="checkbox"
                        checked={selectedStoreSet.has(store.idNum)}
                        onChange={() => toggleStore(store.idNum)}
                        disabled={exportLoading}
                        className="mb-2"
                        label={
                          <span className="d-flex flex-column">
                            <span className="fw-semibold">
                              {store.displayName} #{store.idNum}
                            </span>
                            {store.franchiseeName ? (
                              <span className="text-muted fs-12">
                                {store.franchiseeName}
                              </span>
                            ) : null}
                          </span>
                        }
                      />
                    ))}
                  </>
                )}
              </div>
            </Card.Body>
          </Card>
        </Col>

        <Col xl={3}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">Report</Card.Title>
            </Card.Header>
            <Card.Body className="d-flex flex-column">
              <div className="d-grid gap-3">
                <div>
                  <div className="text-muted fs-12">Range</div>
                  <div className="fw-semibold">
                    {startDate} to {endDate}
                  </div>
                </div>
                <div>
                  <div className="text-muted fs-12">Stores</div>
                  <div className="fw-semibold">{selectedStoreIds.length}</div>
                </div>
                <div>
                  <div className="text-muted fs-12">Columns</div>
                  <div className="d-flex flex-wrap gap-1 mt-1">
                    {selectedColumns.map((column) => (
                      <Badge
                        bg="light"
                        text="dark"
                        className="border"
                        key={column}
                      >
                        {COLUMN_OPTIONS.find((option) => option.id === column)
                          ?.label ?? column}
                      </Badge>
                    ))}
                  </div>
                </div>
              </div>

              <Button
                variant="primary"
                className="mt-auto"
                disabled={storesLoading || exportLoading}
                onClick={() => void handleExport()}
              >
                {exportLoading ? (
                  <>
                    <Spinner animation="border" size="sm" className="me-2" />
                    Exporting...
                  </>
                ) : (
                  <>
                    <i className="ri-download-2-line me-1" />
                    Export CSV
                  </>
                )}
              </Button>
            </Card.Body>
          </Card>
        </Col>
      </Row>
    </Fragment>
  );
}
