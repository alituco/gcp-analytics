import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/router";
import {
  Alert,
  Badge,
  Button,
  ButtonGroup,
  Card,
  Col,
  Form,
  Modal,
  OverlayTrigger,
  Row,
  Spinner,
  Tooltip,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import {
  getSelectedBrand,
  setSelectedBrand,
} from "@/src/lib/auth/brandSelection";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

import {
  downloadDailySalesTrafficCsv,
  downloadDunnLtoDailyFrequencyCsv,
  fetchDailySalesTrafficExportStores,
  fetchDunnLtoCampaigns,
  fetchDunnLtoReadiness,
  type DailySalesTrafficColumn,
  type DailySalesTrafficExportStore,
  type DataExportBrand,
  type DunnLtoCampaign,
  type DunnLtoExportCampaign,
  type DunnLtoReadinessResponse,
} from "../api/dataExportApi";

type ExportType = "daily_sales_traffic";
type ExportBrand = DataExportBrand;

const COLUMN_OPTIONS: Array<{
  id: DailySalesTrafficColumn;
  label: string;
}> = [
  { id: "business_date", label: "Business Date" },
  { id: "store_number", label: "Store Number" },
  { id: "store_name", label: "Store Name" },
  { id: "franchisee_name", label: "Franchisee Name" },
  { id: "daily_sales", label: "Daily Sales" },
  { id: "daily_traffic", label: "Daily Traffic" },
];

const DEFAULT_COLUMNS = COLUMN_OPTIONS.map((column) => column.id);
const MIN_EXPORT_DATE = "2025-01-01";

const EXPORT_TYPES: Array<{
  id: ExportType;
  title: string;
  subtitle: string;
  icon: string;
}> = [
  {
    id: "daily_sales_traffic",
    title: "Daily Sales & Traffic",
    subtitle: "Sales, traffic, store, and franchisee columns",
    icon: "ri-bar-chart-2-line",
  },
];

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

function formatDisplayDate(ymd: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${ymd}T00:00:00.000Z`));
}

function queryBrand(value: string | string[] | undefined): ExportBrand | null {
  const normalized = Array.isArray(value) ? value[0] : value;
  return normalized === "rusty_taco" || normalized === "dunn_brothers"
    ? normalized
    : null;
}

export default function DataExportDashboard() {
  const router = useRouter();
  const defaultRange = useMemo(() => getDefaultDateRange(), []);
  const { checking, user, hasBrandAccess, hasCapability } = useRequireAuth({
    redirectIfNoBrand: false,
  });
  const canExportBrand = (brand: ExportBrand) =>
    user?.access
      ? Boolean(
          user.access.effectiveModulesByBrand[brand]?.includes("export-data"),
        )
      : hasBrandAccess(brand);
  const canExportRusty = canExportBrand("rusty_taco");
  const canExportDunn = canExportBrand("dunn_brothers");
  const canExportDunnLto = canExportDunn && hasCapability("dunn.lto.export");
  const availableBrands = useMemo<ExportBrand[]>(() => {
    const brands: ExportBrand[] = [];
    if (canExportRusty) brands.push("rusty_taco");
    if (canExportDunn) brands.push("dunn_brothers");
    return brands;
  }, [canExportDunn, canExportRusty]);
  const [activeBrand, setActiveBrand] = useState<ExportBrand>("rusty_taco");
  const storesInitializedRef = useRef(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedExportType, setSelectedExportType] =
    useState<ExportType | null>(null);
  const [startDate, setStartDate] = useState(defaultRange.startDate);
  const [endDate, setEndDate] = useState(defaultRange.endDate);
  const [stores, setStores] = useState<DailySalesTrafficExportStore[]>([]);
  const [selectedStoreIds, setSelectedStoreIds] = useState<number[]>([]);
  const [selectedColumns, setSelectedColumns] =
    useState<DailySalesTrafficColumn[]>(DEFAULT_COLUMNS);
  const [storeSearch, setStoreSearch] = useState("");
  const [compStoresOnly, setCompStoresOnly] = useState(false);
  const [activeStoresOnly, setActiveStoresOnly] = useState(false);
  const [storesLoading, setStoresLoading] = useState(false);
  const [exportLoading, setExportLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dunnCampaigns, setDunnCampaigns] = useState<DunnLtoExportCampaign[]>(
    [],
  );
  const [dunnCampaignsLoading, setDunnCampaignsLoading] = useState(true);
  const [dunnCampaignsError, setDunnCampaignsError] = useState<string | null>(
    null,
  );
  const [dunnModalOpen, setDunnModalOpen] = useState(false);
  const [dunnCampaign, setDunnCampaign] = useState<DunnLtoCampaign>("");
  const [dunnStartDate, setDunnStartDate] = useState("");
  const [dunnEndDate, setDunnEndDate] = useState(defaultRange.endDate);
  const [dunnExportLoading, setDunnExportLoading] = useState(false);
  const [dunnError, setDunnError] = useState<string | null>(null);
  const [dunnReadiness, setDunnReadiness] =
    useState<DunnLtoReadinessResponse | null>(null);
  const [dunnReadinessLoading, setDunnReadinessLoading] = useState(false);
  const [dunnReadinessError, setDunnReadinessError] = useState<string | null>(
    null,
  );
  const dunnCampaignOption = dunnCampaigns.find(
    (campaign) => campaign.key === dunnCampaign,
  );

  useEffect(() => {
    if (checking || !router.isReady || availableBrands.length === 0) return;

    const requestedBrand = queryBrand(router.query.brand);
    const storedBrand = queryBrand(getSelectedBrand() ?? undefined);
    const nextBrand =
      (requestedBrand && availableBrands.includes(requestedBrand)
        ? requestedBrand
        : null) ??
      (storedBrand && availableBrands.includes(storedBrand)
        ? storedBrand
        : availableBrands[0]);

    setActiveBrand(nextBrand);
    setSelectedBrand(nextBrand);
  }, [availableBrands, checking, router.isReady, router.query.brand]);

  useEffect(() => {
    storesInitializedRef.current = false;
    setStores([]);
    setSelectedStoreIds([]);
    setStoreSearch("");
  }, [activeBrand]);

  useEffect(() => {
    if (!selectedExportType || !endDate) return;
    let cancelled = false;
    (async () => {
      try {
        setStoresLoading(true);
        setError(null);
        const payload = await fetchDailySalesTrafficExportStores(
          activeBrand,
          endDate,
        );
        if (cancelled) return;

        const parsed = payload.stores.sort(
          (a, b) => a.storeIdNum - b.storeIdNum,
        );
        const availableIds = new Set(parsed.map((store) => store.storeIdNum));
        const wasInitialized = storesInitializedRef.current;
        setStores(parsed);
        setSelectedStoreIds((prev) => {
          if (!wasInitialized) {
            return parsed.map((store) => store.storeIdNum);
          }
          return prev.filter((id) => availableIds.has(id));
        });
        storesInitializedRef.current = true;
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
  }, [activeBrand, endDate, selectedExportType]);

  useEffect(() => {
    if (!canExportDunnLto || activeBrand !== "dunn_brothers") return;
    let cancelled = false;
    setDunnCampaignsLoading(true);
    setDunnCampaignsError(null);
    void fetchDunnLtoCampaigns()
      .then((campaigns) => {
        if (cancelled) return;
        setDunnCampaigns(campaigns);
      })
      .catch((err) => {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setDunnCampaignsError(detail);
      })
      .finally(() => {
        if (!cancelled) setDunnCampaignsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeBrand, canExportDunnLto]);

  useEffect(() => {
    if (!dunnModalOpen) return;
    let cancelled = false;

    (async () => {
      try {
        setDunnReadinessLoading(true);
        setDunnReadinessError(null);
        setDunnReadiness(null);
        const payload = await fetchDunnLtoReadiness();
        if (cancelled) return;
        setDunnReadiness(payload);
        const latest = payload.latestCompleteDate ?? "";
        const campaignEnd =
          latest &&
          dunnCampaignOption?.effectiveEndDate &&
          latest > dunnCampaignOption.effectiveEndDate
            ? dunnCampaignOption.effectiveEndDate
            : latest;
        setDunnEndDate(
          campaignEnd &&
            dunnCampaignOption?.effectiveStartDate &&
            campaignEnd < dunnCampaignOption.effectiveStartDate
            ? ""
            : campaignEnd,
        );
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error ? err.message : "unknown error";
        setDunnReadinessError(detail);
        setDunnEndDate("");
      } finally {
        if (!cancelled) setDunnReadinessLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    dunnCampaignOption?.effectiveEndDate,
    dunnCampaignOption?.effectiveStartDate,
    dunnModalOpen,
  ]);

  const selectedStoreSet = useMemo(
    () => new Set(selectedStoreIds),
    [selectedStoreIds],
  );
  const selectedColumnSet = useMemo(
    () => new Set(selectedColumns),
    [selectedColumns],
  );

  const eligibleStores = useMemo(
    () =>
      stores.filter((store) => {
        if (compStoresOnly && !store.comp) return false;
        if (activeStoresOnly && !store.hasRecentData) return false;
        return true;
      }),
    [activeStoresOnly, compStoresOnly, stores],
  );

  const eligibleStoreIds = useMemo(
    () => new Set(eligibleStores.map((store) => store.storeIdNum)),
    [eligibleStores],
  );

  useEffect(() => {
    setSelectedStoreIds((prev) =>
      prev.filter((storeId) => eligibleStoreIds.has(storeId)),
    );
  }, [eligibleStoreIds]);

  const filteredStores = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    if (!q) return eligibleStores;
    return eligibleStores.filter((store) => {
      const haystack = [
        store.storeIdNum,
        store.storeKey,
        store.displayName,
        store.franchiseeName,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [eligibleStores, storeSearch]);

  const effectiveSelectedStoreIds = useMemo(
    () => selectedStoreIds.filter((storeId) => eligibleStoreIds.has(storeId)),
    [eligibleStoreIds, selectedStoreIds],
  );

  const allStoresSelected =
    eligibleStores.length > 0 &&
    eligibleStores.every((store) => selectedStoreSet.has(store.storeIdNum));
  const filteredStoresSelected =
    filteredStores.length > 0 &&
    filteredStores.every((store) => selectedStoreSet.has(store.storeIdNum));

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
      eligibleStores.every((store) => prev.includes(store.storeIdNum))
        ? []
        : eligibleStores.map((store) => store.storeIdNum),
    );
  }, [eligibleStores]);

  const toggleVisibleStores = useCallback(() => {
    setSelectedStoreIds((prev) => {
      const next = new Set(prev);
      if (filteredStores.every((store) => next.has(store.storeIdNum))) {
        filteredStores.forEach((store) => next.delete(store.storeIdNum));
      } else {
        filteredStores.forEach((store) => next.add(store.storeIdNum));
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
    if (startDate < MIN_EXPORT_DATE || endDate < MIN_EXPORT_DATE) {
      setError(`Dates cannot be earlier than ${MIN_EXPORT_DATE}.`);
      return;
    }
    if (effectiveSelectedStoreIds.length === 0) {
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
        brand: activeBrand,
        startDate,
        endDate,
        storeIds: effectiveSelectedStoreIds,
        columns: selectedColumns,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(detail);
    } finally {
      setExportLoading(false);
    }
  }, [
    activeBrand,
    effectiveSelectedStoreIds,
    endDate,
    selectedColumns,
    startDate,
  ]);

  const openNewExport = useCallback(() => {
    setError(null);
    setModalOpen(true);
    setSelectedExportType(null);
  }, []);

  const selectExportType = useCallback((exportType: ExportType) => {
    setError(null);
    setSelectedExportType(exportType);
  }, []);

  const selectedExportTypeMeta = EXPORT_TYPES.find(
    (exportType) => exportType.id === selectedExportType,
  );
  const activeBrandLabel =
    activeBrand === "dunn_brothers" ? "Dunn Brothers" : "Rusty Taco";
  const canExportActiveBrand =
    (activeBrand === "rusty_taco" && canExportRusty) ||
    (activeBrand === "dunn_brothers" && canExportDunn);

  const activeStoreCount = stores.filter((store) => store.hasRecentData).length;
  const compStoreCount = stores.filter((store) => store.comp).length;
  const defaultColumnLabels = COLUMN_OPTIONS.map((column) => column.label);
  const dunnLatestCompleteDate = dunnReadiness?.latestCompleteDate ?? null;
  const dunnMaxExportDate =
    dunnLatestCompleteDate &&
    dunnCampaignOption?.effectiveEndDate &&
    dunnLatestCompleteDate > dunnCampaignOption.effectiveEndDate
      ? dunnCampaignOption.effectiveEndDate
      : dunnLatestCompleteDate;
  const dunnReadinessBlocked =
    dunnReadinessLoading ||
    Boolean(dunnReadinessError) ||
    !dunnLatestCompleteDate ||
    Boolean(
      dunnCampaignOption &&
      dunnMaxExportDate &&
      dunnMaxExportDate < dunnCampaignOption.effectiveStartDate,
    );
  const dunnCampaignAwaitingStart = Boolean(
    dunnCampaignOption &&
    dunnLatestCompleteDate &&
    dunnLatestCompleteDate < dunnCampaignOption.effectiveStartDate,
  );
  const dunnPendingMessage = dunnLatestCompleteDate
    ? `Data processing is pending. The latest available end date is ${formatDisplayDate(
        dunnLatestCompleteDate,
      )}.`
    : "Data processing is pending. No complete export date is available yet.";

  const handleDunnEndDateChange = useCallback(
    (nextDate: string) => {
      if (dunnMaxExportDate && nextDate > dunnMaxExportDate) {
        setDunnError(
          `The latest available date for this campaign is ${formatDisplayDate(
            dunnMaxExportDate,
          )}.`,
        );
        return;
      }
      setDunnError(null);
      setDunnEndDate(nextDate);
    },
    [dunnMaxExportDate],
  );

  const handleDunnExport = useCallback(async () => {
    setDunnError(null);
    if (!dunnCampaignOption) {
      setDunnError("Select a published Dunn LTO campaign.");
      return;
    }
    if (dunnReadinessBlocked || !dunnLatestCompleteDate) {
      setDunnError("Unable to verify Dunn data readiness. Please try again.");
      return;
    }
    if (!dunnStartDate || !dunnEndDate) {
      setDunnError("Select a start and end date.");
      return;
    }
    if (dunnStartDate > dunnEndDate) {
      setDunnError("Start date must be on or before end date.");
      return;
    }
    if (dunnStartDate < dunnCampaignOption.effectiveStartDate) {
      setDunnError(
        `Start date cannot be earlier than ${dunnCampaignOption.effectiveStartDate}.`,
      );
      return;
    }
    if (
      dunnCampaignOption.effectiveEndDate &&
      dunnEndDate > dunnCampaignOption.effectiveEndDate
    ) {
      setDunnError(
        `End date cannot be later than ${dunnCampaignOption.effectiveEndDate}.`,
      );
      return;
    }
    if (dunnEndDate > dunnLatestCompleteDate) {
      setDunnError(
        `Data processing is pending. The latest available end date is ${formatDisplayDate(
          dunnLatestCompleteDate,
        )}.`,
      );
      return;
    }

    try {
      setDunnExportLoading(true);
      await downloadDunnLtoDailyFrequencyCsv({
        campaign: dunnCampaign,
        startDate: dunnStartDate,
        endDate: dunnEndDate,
      });
      setDunnModalOpen(false);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setDunnError(detail);
    } finally {
      setDunnExportLoading(false);
    }
  }, [
    dunnCampaign,
    dunnCampaignOption,
    dunnEndDate,
    dunnLatestCompleteDate,
    dunnReadinessBlocked,
    dunnStartDate,
  ]);

  const openDunnExport = useCallback((campaign: DunnLtoExportCampaign) => {
    setDunnCampaign(campaign.key);
    setDunnStartDate(campaign.effectiveStartDate);
    setDunnEndDate("");
    setDunnError(null);
    setDunnReadiness(null);
    setDunnReadinessLoading(true);
    setDunnReadinessError(null);
    setDunnModalOpen(true);
  }, []);

  const selectBrand = useCallback(
    (nextBrand: ExportBrand) => {
      if (!availableBrands.includes(nextBrand)) return;
      setActiveBrand(nextBrand);
      setSelectedBrand(nextBrand);
      setModalOpen(false);
      setDunnModalOpen(false);
      void router.replace(
        {
          pathname: "/app/analytics/export-data",
          query: { brand: nextBrand },
        },
        undefined,
        { shallow: true, scroll: false },
      );
    },
    [availableBrands, router],
  );

  return (
    <Fragment>
      <Seo title="Export Data" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Export Data</h1>
          <div className="text-muted fs-13">
            Download operational datasets as CSV files.
          </div>
        </div>
        {!checking && availableBrands.length > 0 ? (
          <ButtonGroup aria-label="Export brand">
            {canExportRusty ? (
              <Button
                variant={
                  activeBrand === "rusty_taco" ? "primary" : "outline-secondary"
                }
                onClick={() => selectBrand("rusty_taco")}
                aria-pressed={activeBrand === "rusty_taco"}
              >
                Rusty Taco
              </Button>
            ) : null}
            {canExportDunn ? (
              <Button
                variant={
                  activeBrand === "dunn_brothers"
                    ? "primary"
                    : "outline-secondary"
                }
                onClick={() => selectBrand("dunn_brothers")}
                aria-pressed={activeBrand === "dunn_brothers"}
              >
                Dunn Brothers
              </Button>
            ) : null}
          </ButtonGroup>
        ) : null}
      </div>

      {!checking && availableBrands.length === 0 ? (
        <Alert variant="info">
          No data exports are enabled for your current brand access.
        </Alert>
      ) : null}

      {canExportActiveBrand ? (
        <Card className="custom-card">
          <Card.Body>
            <div className="d-flex align-items-start justify-content-between gap-3 flex-wrap mb-4">
              <div>
                <div className="d-flex align-items-center gap-2 mb-1">
                  <h2 className="fs-18 fw-semibold mb-0">
                    Daily Sales & Traffic Report
                  </h2>
                  <Badge bg="primary-transparent" text="primary">
                    {activeBrandLabel}
                  </Badge>
                </div>
                <div className="text-muted fs-13">
                  Export {activeBrandLabel} store-level sales and traffic data
                  for reporting, reconciliation, and offline analysis.
                </div>
              </div>
              <Button variant="primary" onClick={openNewExport}>
                <i className="ri-add-line me-1" />
                New Report
              </Button>
            </div>

            <Row className="g-4">
              <Col xl={6}>
                <div className="border-start border-3 border-primary ps-3 h-100">
                  <div className="text-muted fs-12 mb-1">Dataset</div>
                  <div className="fw-semibold">
                    {activeBrand === "dunn_brothers"
                      ? "Dunn Daily Report Sales"
                      : "Rusty Plum Daily Sales"}
                  </div>
                  <div className="text-muted fs-12">
                    Business date, store, franchisee, daily sales, and daily
                    traffic.
                  </div>
                </div>
              </Col>
              <Col xl={6}>
                <div className="border-start border-3 border-info ps-3 h-100">
                  <div className="text-muted fs-12 mb-1">Store Selection</div>
                  <div className="fw-semibold">All eligible stores</div>
                  <div className="text-muted fs-12">
                    Filter by comp status, recent data, or store search before
                    downloading.
                  </div>
                </div>
              </Col>
              <Col xl={6}>
                <div className="border-start border-3 border-success ps-3 h-100">
                  <div className="text-muted fs-12 mb-1">Default Columns</div>
                  <div className="d-flex flex-wrap gap-1">
                    {defaultColumnLabels.map((label) => (
                      <Badge
                        bg="light"
                        text="dark"
                        className="border"
                        key={label}
                      >
                        {label}
                      </Badge>
                    ))}
                  </div>
                </div>
              </Col>
            </Row>
          </Card.Body>
        </Card>
      ) : null}

      {activeBrand === "dunn_brothers" && canExportDunnLto ? (
        <Card className="custom-card">
          <Card.Body>
            <div className="d-flex align-items-center gap-2 mb-3">
              <h2 className="fs-18 fw-semibold mb-0">
                Dunn Brothers LTO Item Frequency
              </h2>
              <Badge bg="info-transparent" text="info">
                Dunn Brothers
              </Badge>
            </div>

            {dunnCampaignsError ? (
              <Alert variant="danger" className="mb-3">
                Unable to load published campaigns: {dunnCampaignsError}
              </Alert>
            ) : null}

            {dunnCampaignsLoading ? (
              <div className="text-muted py-3">
                <Spinner animation="border" size="sm" className="me-2" />
                Loading published campaigns…
              </div>
            ) : dunnCampaigns.length === 0 && !dunnCampaignsError ? (
              <Alert variant="warning" className="mb-3">
                No published Dunn LTO campaigns are available.
              </Alert>
            ) : (
              <Row className="g-3">
                {dunnCampaigns.map((option) => (
                  <Col lg={6} key={option.key}>
                    <div className="border rounded p-3 h-100 d-flex flex-column">
                      <div className="fw-semibold mb-1">{option.label}</div>
                      <div className="text-muted fs-13 mb-3 flex-grow-1">
                        {option.description}
                      </div>
                      <div className="text-muted fs-12 mb-3">
                        {option.approvedPairCount} approved pairs ·{" "}
                        {option.approvedItemCount}/{option.workbookItemCount}{" "}
                        item IDs
                        {option.pendingItemCount > 0
                          ? ` · ${option.pendingItemCount} pending`
                          : ""}
                      </div>
                      <Button
                        variant="primary"
                        className="align-self-start"
                        onClick={() => openDunnExport(option)}
                      >
                        <i className="ri-download-2-line me-1" />
                        Export {option.label} CSV
                      </Button>
                    </div>
                  </Col>
                ))}
              </Row>
            )}

            <div className="d-flex flex-wrap gap-1 mt-3">
              {[
                "Business Date",
                "Store ID",
                "Item ID",
                "Item Name",
                "Quantity",
                "Net Sales",
              ].map((label) => (
                <Badge bg="light" text="dark" className="border" key={label}>
                  {label}
                </Badge>
              ))}
            </div>
          </Card.Body>
        </Card>
      ) : null}

      <Modal
        show={modalOpen}
        onHide={() => setModalOpen(false)}
        size={selectedExportType ? "xl" : "lg"}
        centered
        backdrop={exportLoading ? "static" : true}
      >
        <Modal.Header closeButton={!exportLoading}>
          <Modal.Title>
            {selectedExportType
              ? `Configure ${activeBrandLabel} Export`
              : "Choose Export Type"}
          </Modal.Title>
        </Modal.Header>

        <Modal.Body>
          {error ? (
            <Alert variant="danger" className="mb-3">
              {error}
            </Alert>
          ) : null}

          {!selectedExportType ? (
            <div className="d-grid gap-3">
              {EXPORT_TYPES.map((exportType) => (
                <button
                  type="button"
                  className="border rounded bg-transparent text-start p-3 d-flex align-items-center gap-3"
                  key={exportType.id}
                  onClick={() => selectExportType(exportType.id)}
                >
                  <span className="avatar avatar-md bg-primary-transparent text-primary">
                    <i className={`${exportType.icon} fs-20`} />
                  </span>
                  <span className="flex-fill">
                    <span className="d-block fw-semibold">
                      {exportType.title}
                    </span>
                    <span className="d-block text-muted fs-12">
                      {exportType.subtitle}
                    </span>
                  </span>
                  <i className="ri-arrow-right-s-line fs-22 text-muted" />
                </button>
              ))}
            </div>
          ) : (
            <Row className="g-3">
              <Col xl={4}>
                <div className="border rounded p-3 h-100">
                  <div className="d-flex align-items-center justify-content-between gap-2 mb-3">
                    <h6 className="mb-0">Date Range</h6>
                    <Button
                      size="sm"
                      variant="outline-secondary"
                      onClick={() => setSelectedExportType(null)}
                      disabled={exportLoading}
                    >
                      <i className="ri-arrow-left-line me-1" />
                      Type
                    </Button>
                  </div>
                  <Row className="g-2">
                    <Col sm={6}>
                      <Form.Label>Start</Form.Label>
                      <Form.Control
                        type="date"
                        min={MIN_EXPORT_DATE}
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        disabled={exportLoading}
                      />
                    </Col>
                    <Col sm={6}>
                      <Form.Label>End</Form.Label>
                      <Form.Control
                        type="date"
                        min={MIN_EXPORT_DATE}
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        disabled={exportLoading}
                      />
                    </Col>
                  </Row>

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
                </div>
              </Col>

              <Col xl={5}>
                <div className="border rounded p-3 h-100">
                  <div className="d-flex align-items-center justify-content-between gap-2 flex-wrap mb-3">
                    <h6 className="mb-0">Stores</h6>
                    <Badge bg="light" text="dark" className="border">
                      {effectiveSelectedStoreIds.length} selected
                    </Badge>
                  </div>

                  <div className="d-flex flex-wrap gap-3 mb-3">
                    <Form.Check
                      id="export-comp-stores-only"
                      type="switch"
                      label={`Comp stores only (${compStoreCount})`}
                      checked={compStoresOnly}
                      onChange={(e) => setCompStoresOnly(e.target.checked)}
                      disabled={storesLoading || exportLoading}
                    />
                    <Form.Check
                      id="export-active-stores-only"
                      type="switch"
                      label={`Active stores only (${activeStoreCount})`}
                      checked={activeStoresOnly}
                      onChange={(e) => setActiveStoresOnly(e.target.checked)}
                      disabled={storesLoading || exportLoading}
                    />
                  </div>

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
                    style={{ maxHeight: 360, overflowY: "auto" }}
                  >
                    {storesLoading ? (
                      <div className="text-muted fs-13">
                        <Spinner
                          animation="border"
                          size="sm"
                          className="me-2"
                        />
                        Loading stores...
                      </div>
                    ) : stores.length === 0 ? (
                      <div className="text-muted fs-13">
                        No {activeBrandLabel} stores available.
                      </div>
                    ) : filteredStores.length === 0 ? (
                      <div className="text-muted fs-13">
                        No stores match the current filters.
                      </div>
                    ) : (
                      <>
                        <Form.Check
                          id="export-stores-select-all"
                          type="checkbox"
                          label={
                            <span className="fw-semibold">
                              {allStoresSelected
                                ? "All eligible stores selected"
                                : "All eligible stores"}
                            </span>
                          }
                          checked={allStoresSelected}
                          onChange={toggleAllStores}
                          disabled={exportLoading}
                          className="mb-2 pb-2 border-bottom"
                        />
                        {filteredStores.map((store) => (
                          <Form.Check
                            key={store.storeIdNum}
                            id={`export-store-${store.storeIdNum}`}
                            type="checkbox"
                            checked={selectedStoreSet.has(store.storeIdNum)}
                            onChange={() => toggleStore(store.storeIdNum)}
                            disabled={exportLoading}
                            className="mb-2"
                            label={
                              <span className="d-flex flex-column">
                                <span className="fw-semibold">
                                  {store.displayName} #{store.storeIdNum}
                                </span>
                                <span className="d-flex align-items-center gap-1 flex-wrap">
                                  {store.franchiseeName ? (
                                    <span className="text-muted fs-12">
                                      {store.franchiseeName}
                                    </span>
                                  ) : null}
                                  {store.comp ? (
                                    <Badge bg="primary">Comp</Badge>
                                  ) : (
                                    <Badge bg="secondary">Non-Comp</Badge>
                                  )}
                                  {store.hasRecentData ? (
                                    <Badge bg="success">Active</Badge>
                                  ) : (
                                    <Badge
                                      bg="light"
                                      text="dark"
                                      className="border"
                                    >
                                      No Recent Data
                                    </Badge>
                                  )}
                                </span>
                              </span>
                            }
                          />
                        ))}
                      </>
                    )}
                  </div>
                </div>
              </Col>

              <Col xl={3}>
                <div className="border rounded p-3 h-100 d-flex flex-column">
                  <h6 className="mb-3">Report</h6>
                  <div className="d-grid gap-3">
                    <div>
                      <div className="text-muted fs-12">Type</div>
                      <div className="fw-semibold">
                        {selectedExportTypeMeta?.title}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted fs-12">Range</div>
                      <div className="fw-semibold">
                        {startDate} to {endDate}
                      </div>
                    </div>
                    <div>
                      <div className="text-muted fs-12">Stores</div>
                      <div className="fw-semibold">
                        {effectiveSelectedStoreIds.length}
                      </div>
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
                            {COLUMN_OPTIONS.find(
                              (option) => option.id === column,
                            )?.label ?? column}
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
                        <Spinner
                          animation="border"
                          size="sm"
                          className="me-2"
                        />
                        Exporting...
                      </>
                    ) : (
                      <>
                        <i className="ri-download-2-line me-1" />
                        Export CSV
                      </>
                    )}
                  </Button>
                </div>
              </Col>
            </Row>
          )}
        </Modal.Body>
      </Modal>

      <Modal
        show={dunnModalOpen && Boolean(dunnCampaignOption)}
        onHide={() => setDunnModalOpen(false)}
        centered
        backdrop={dunnExportLoading ? "static" : true}
      >
        <Modal.Header closeButton={!dunnExportLoading}>
          <Modal.Title>
            Dunn Brothers {dunnCampaignOption?.label ?? "LTO"} Export
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {dunnError ? <Alert variant="danger">{dunnError}</Alert> : null}
          {dunnReadinessError ? (
            <Alert variant="danger">
              Unable to verify data readiness. Please close this dialog and try
              again.
            </Alert>
          ) : null}
          {dunnCampaignAwaitingStart ? (
            <Alert variant="warning">
              This campaign begins on {dunnCampaignOption?.effectiveStartDate},
              after the latest complete Dunn date of {dunnLatestCompleteDate}.
            </Alert>
          ) : null}
          <p className="text-muted fs-13">
            {dunnCampaignOption?.description} Includes all Dunn Brothers stores
            with closed Plum checks in the selected range.
          </p>
          <Row className="g-3">
            <Col sm={6}>
              <Form.Label>Start date</Form.Label>
              <Form.Control
                type="date"
                min={dunnCampaignOption?.effectiveStartDate}
                max={dunnMaxExportDate ?? undefined}
                value={dunnStartDate}
                onChange={(event) => setDunnStartDate(event.target.value)}
                disabled={dunnExportLoading || dunnReadinessBlocked}
              />
            </Col>
            <Col sm={6}>
              <Form.Label className="d-flex align-items-center gap-1">
                End date
                {dunnReadiness && !dunnReadiness.isComplete ? (
                  <OverlayTrigger
                    placement="top"
                    overlay={
                      <Tooltip id="dunn-data-readiness-tooltip">
                        {dunnPendingMessage}
                      </Tooltip>
                    }
                  >
                    <span
                      className="text-warning"
                      role="img"
                      aria-label={dunnPendingMessage}
                      tabIndex={0}
                    >
                      <i className="ri-information-line" />
                    </span>
                  </OverlayTrigger>
                ) : null}
              </Form.Label>
              <Form.Control
                type="date"
                min={dunnCampaignOption?.effectiveStartDate}
                max={dunnMaxExportDate ?? undefined}
                value={dunnEndDate}
                onChange={(event) =>
                  handleDunnEndDateChange(event.target.value)
                }
                disabled={dunnExportLoading || dunnReadinessBlocked}
              />
              {dunnReadinessLoading ? (
                <Form.Text className="text-muted">
                  Checking data readiness...
                </Form.Text>
              ) : dunnReadiness && !dunnReadiness.isComplete ? (
                <Form.Text className="text-warning">
                  {dunnPendingMessage}
                </Form.Text>
              ) : null}
            </Col>
          </Row>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-secondary"
            onClick={() => setDunnModalOpen(false)}
            disabled={dunnExportLoading}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleDunnExport()}
            disabled={dunnExportLoading || dunnReadinessBlocked}
          >
            {dunnExportLoading ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Exporting...
              </>
            ) : (
              <>
                <i className="ri-download-2-line me-1" />
                Export {dunnCampaignOption?.label ?? "LTO"} CSV
              </>
            )}
          </Button>
        </Modal.Footer>
      </Modal>
    </Fragment>
  );
}
