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
  Modal,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getBrandName, setSelectedBrand } from "@/src/lib/auth/brandSelection";

import {
  fetchAccessibleBrands,
  fetchCogsComboItemReceiptExamples,
  fetchCogsReceiptDetails,
  fetchCogsSalesSyncAdmin,
  fetchCogsStoreItems,
  fetchStoreOptions,
  saveCogsSalesSyncAdmin,
  startCogsSalesSync,
  type StoreOption,
} from "../../cogsModel/api/cogsModelApi";
import {
  getCogsBrandDisabledMessage,
  isCogsBrandEnabled,
} from "../../cogsModel/cogsBrandSupport";
import type {
  CogsMappingReceiptExample,
  CogsReceiptDetail,
  CogsSalesSyncAdminResponse,
  CogsStoreItemRow,
} from "../../cogsModel/api/types";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const DEFAULT_SOURCE_SYSTEM = "plum_items_latest_v2";
const DEFAULT_SALES_SOURCE_SYSTEM = "plum_items_latest_v2";
const RECEIPT_PAGE_SIZE = 5;

function toYmdLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysLocalYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const next = new Date(y, m - 1, d, 0, 0, 0, 0);
  next.setDate(next.getDate() + deltaDays);
  return toYmdLocal(next);
}

function formatDateTime(value: string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatCurrencyFromCents(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  return (value / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatPercent(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  return `${value.toFixed(2)}%`;
}

function formatVariancePct(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${value.toFixed(2)} pp`;
}

function varianceClassName(value: number | null): string {
  if (value === null || value === undefined || value === 0) {
    return "text-muted";
  }
  return value < 0 ? "text-success" : "text-danger";
}

function formatAveragePrice(
  totalCents: number | null,
  qty: number | null,
): string {
  if (totalCents === null || totalCents === undefined) return "N/A";
  if (qty === null || qty === undefined) return "N/A";
  if (!Number.isFinite(totalCents) || !Number.isFinite(qty) || qty <= 0) {
    return "N/A";
  }
  return formatCurrencyFromCents(totalCents / qty);
}

function computePercent(
  numerator: number | null,
  denominator: number | null,
): number | null {
  if (numerator === null || numerator === undefined) return null;
  if (denominator === null || denominator === undefined) return null;
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (denominator <= 0) return null;
  return (numerator / denominator) * 100;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function comboAttributedSalesCents(row: CogsStoreItemRow): number {
  const comboAttributed = toFiniteNumber(row.comboAttributedNetSalesCents, NaN);
  if (Number.isFinite(comboAttributed)) {
    return Math.max(0, comboAttributed);
  }
  const attributed = toFiniteNumber(row.attributedNetSalesCents, 0);
  const raw = toFiniteNumber(row.rawNetSalesCents, 0);
  return Math.max(0, attributed - raw);
}

function comboQtySold(row: CogsStoreItemRow): number {
  const qty = toFiniteNumber(row.comboQtySold, NaN);
  if (Number.isFinite(qty)) {
    return Math.max(0, qty);
  }
  return 0;
}

function comboAvgAttributedSalesCents(row: CogsStoreItemRow): number | null {
  if (row.comboAvgSalesCents !== null && row.comboAvgSalesCents !== undefined) {
    return row.comboAvgSalesCents;
  }
  const qty = comboQtySold(row);
  if (qty <= 0) return null;
  return comboAttributedSalesCents(row) / qty;
}

function sortByStoreId(a: StoreOption, b: StoreOption): number {
  return a.storeIdNum - b.storeIdNum;
}

function mergeStoreItemRows(rows: CogsStoreItemRow[]): CogsStoreItemRow[] {
  type Accumulator = {
    cogsItemId: number;
    cogsItemName: string;
    cogsItemCategory: string | null;
    qtySold: number;
    salesCents: number;
    rawNetSalesCents: number;
    attributedNetSalesCents: number;
    comboQtySold: number;
    comboAttributedNetSalesCents: number;
    cogsCents: number;
    dbSellingWeightedSum: number;
    dbSellingWeightQty: number;
    dbSellingSimpleSum: number;
    dbSellingSimpleCount: number;
    dbCostWeightedSum: number;
    dbCostWeightQty: number;
    dbCostSimpleSum: number;
    dbCostSimpleCount: number;
  };

  const byItemId = new Map<number, Accumulator>();

  for (const row of rows) {
    const existing = byItemId.get(row.cogsItemId);
    const acc: Accumulator = existing ?? {
      cogsItemId: row.cogsItemId,
      cogsItemName: row.cogsItemName,
      cogsItemCategory: row.cogsItemCategory,
      qtySold: 0,
      salesCents: 0,
      rawNetSalesCents: 0,
      attributedNetSalesCents: 0,
      comboQtySold: 0,
      comboAttributedNetSalesCents: 0,
      cogsCents: 0,
      dbSellingWeightedSum: 0,
      dbSellingWeightQty: 0,
      dbSellingSimpleSum: 0,
      dbSellingSimpleCount: 0,
      dbCostWeightedSum: 0,
      dbCostWeightQty: 0,
      dbCostSimpleSum: 0,
      dbCostSimpleCount: 0,
    };

    const qty = Math.max(0, toFiniteNumber(row.qtySold, 0));
    const salesCents = toFiniteNumber(row.salesCents, 0);
    const rawNetSalesCents = toFiniteNumber(row.rawNetSalesCents, salesCents);
    const attributedNetSalesCents = toFiniteNumber(
      row.attributedNetSalesCents,
      salesCents,
    );
    const comboQtySold = Math.max(0, toFiniteNumber(row.comboQtySold, 0));
    const comboAttributedNetSalesCents = toFiniteNumber(
      row.comboAttributedNetSalesCents,
      0,
    );
    const cogsCents = toFiniteNumber(row.cogsCents, 0);

    acc.qtySold += qty;
    acc.salesCents += attributedNetSalesCents;
    acc.rawNetSalesCents += rawNetSalesCents;
    acc.attributedNetSalesCents += attributedNetSalesCents;
    acc.comboQtySold += comboQtySold;
    acc.comboAttributedNetSalesCents += comboAttributedNetSalesCents;
    acc.cogsCents += cogsCents;

    if (
      row.dbSellingPriceCents !== null &&
      row.dbSellingPriceCents !== undefined
    ) {
      acc.dbSellingSimpleSum += row.dbSellingPriceCents;
      acc.dbSellingSimpleCount += 1;
      if (qty > 0) {
        acc.dbSellingWeightedSum += row.dbSellingPriceCents * qty;
        acc.dbSellingWeightQty += qty;
      }
    }

    if (row.dbCostCents !== null && row.dbCostCents !== undefined) {
      acc.dbCostSimpleSum += row.dbCostCents;
      acc.dbCostSimpleCount += 1;
      if (qty > 0) {
        acc.dbCostWeightedSum += row.dbCostCents * qty;
        acc.dbCostWeightQty += qty;
      }
    }

    if (!existing) {
      byItemId.set(row.cogsItemId, acc);
    }
  }

  return [...byItemId.values()].map((acc) => {
    const avgSalesCents = acc.qtySold > 0 ? acc.salesCents / acc.qtySold : null;
    const comboAvgSalesCents =
      acc.comboQtySold > 0
        ? acc.comboAttributedNetSalesCents / acc.comboQtySold
        : null;
    const avgCostCents = acc.qtySold > 0 ? acc.cogsCents / acc.qtySold : null;
    const grossMarginCents = acc.salesCents - acc.cogsCents;
    const grossMarginPct =
      acc.salesCents > 0 ? (grossMarginCents / acc.salesCents) * 100 : null;
    const foodCostPct =
      acc.salesCents > 0 ? (acc.cogsCents / acc.salesCents) * 100 : null;
    const dbSellingPriceCents =
      acc.dbSellingWeightQty > 0
        ? acc.dbSellingWeightedSum / acc.dbSellingWeightQty
        : acc.dbSellingSimpleCount > 0
          ? acc.dbSellingSimpleSum / acc.dbSellingSimpleCount
          : null;
    const dbCostCents =
      acc.dbCostWeightQty > 0
        ? acc.dbCostWeightedSum / acc.dbCostWeightQty
        : acc.dbCostSimpleCount > 0
          ? acc.dbCostSimpleSum / acc.dbCostSimpleCount
          : null;

    return {
      storeId: 0,
      storeIdNum: 0,
      storeName: "All accessible stores",
      cogsItemId: acc.cogsItemId,
      cogsItemName: acc.cogsItemName,
      cogsItemCategory: acc.cogsItemCategory,
      qtySold: acc.qtySold,
      salesCents: acc.salesCents,
      rawNetSalesCents: acc.rawNetSalesCents,
      attributedNetSalesCents: acc.attributedNetSalesCents,
      comboQtySold: acc.comboQtySold,
      comboAttributedNetSalesCents: acc.comboAttributedNetSalesCents,
      comboAvgSalesCents,
      cogsCents: acc.cogsCents,
      foodCostPct,
      avgSalesCents,
      avgCostCents,
      grossMarginCents,
      grossMarginPct,
      dbSellingPriceCents,
      dbCostCents,
    };
  });
}

type SortKey =
  | "item"
  | "qtySold"
  | "totalNetSales"
  | "avgSales"
  | "dbSelling"
  | "dbCost"
  | "dbFoodCostPct"
  | "salesFoodCostPct"
  | "foodCostVariancePct";

function compareNullableNumber(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function sortIndicator(
  activeKey: SortKey,
  activeDirection: "asc" | "desc",
  key: SortKey,
): string {
  if (activeKey !== key) return "";
  return activeDirection === "asc" ? " ↑" : " ↓";
}

export default function CogsItemPricingDashboard() {
  const { hasCapability } = useRequireAuth({ redirectIfNoBrand: false });
  const canManageCogsSync = hasCapability("rusty.plum.admin");
  const [brands, setBrands] = useState<string[]>([]);
  const [selectedBrandKey, setSelectedBrandKey] = useState<string>("");
  const [loadingBrands, setLoadingBrands] = useState(true);
  const [brandError, setBrandError] = useState<string | null>(null);

  const [storeOptions, setStoreOptions] = useState<StoreOption[]>([]);
  const [selectedStoreIdNum, setSelectedStoreIdNum] = useState<number | null>(
    null,
  );
  const [loadingStores, setLoadingStores] = useState(false);
  const [storesError, setStoresError] = useState<string | null>(null);

  const [startDate, setStartDate] = useState<string>(() => {
    const end = toYmdLocal(new Date());
    return addDaysLocalYmd(end, -27);
  });
  const [endDate, setEndDate] = useState<string>(() => toYmdLocal(new Date()));

  const [rows, setRows] = useState<CogsStoreItemRow[]>([]);
  const [loadingRows, setLoadingRows] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [itemSearch, setItemSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("item");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [showComboReceiptModal, setShowComboReceiptModal] = useState(false);
  const [comboReceiptTargetRow, setComboReceiptTargetRow] =
    useState<CogsStoreItemRow | null>(null);
  const [comboReceiptExamples, setComboReceiptExamples] = useState<
    CogsMappingReceiptExample[]
  >([]);
  const [loadingComboReceiptExamples, setLoadingComboReceiptExamples] =
    useState(false);
  const [loadingMoreComboReceiptExamples, setLoadingMoreComboReceiptExamples] =
    useState(false);
  const [comboReceiptExamplesError, setComboReceiptExamplesError] = useState<
    string | null
  >(null);
  const [comboReceiptExamplesHasMore, setComboReceiptExamplesHasMore] =
    useState(false);
  const [selectedComboReceiptExample, setSelectedComboReceiptExample] =
    useState<CogsMappingReceiptExample | null>(null);
  const [loadingComboReceiptDetail, setLoadingComboReceiptDetail] =
    useState(false);
  const [comboReceiptDetail, setComboReceiptDetail] =
    useState<CogsReceiptDetail | null>(null);
  const [comboReceiptDetailError, setComboReceiptDetailError] = useState<
    string | null
  >(null);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncAdmin, setSyncAdmin] = useState<CogsSalesSyncAdminResponse | null>(
    null,
  );
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncSaving, setSyncSaving] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncStartDate, setSyncStartDate] = useState("2026-03-01");
  const [syncEndDate, setSyncEndDate] = useState(() =>
    addDaysLocalYmd(toYmdLocal(new Date()), -1),
  );
  const [syncScheduleEnabled, setSyncScheduleEnabled] = useState(true);
  const [syncScheduleTime, setSyncScheduleTime] = useState("05:00");
  const [syncScheduleTimezone, setSyncScheduleTimezone] = useState(
    "America/Los_Angeles",
  );
  const [syncLookbackDays, setSyncLookbackDays] = useState(7);
  const [syncAlertRecipients, setSyncAlertRecipients] = useState(
    "aaltaraif@galacapitalpartners.com",
  );

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        setLoadingBrands(true);
        setBrandError(null);
        const accessible = await fetchAccessibleBrands();
        if (cancelled) return;
        setBrands(accessible);
        const enabledBrands = accessible.filter(isCogsBrandEnabled);
        if (enabledBrands.length === 0) {
          setSelectedBrandKey("");
          return;
        }
        const initial = enabledBrands.includes("rusty_taco")
          ? "rusty_taco"
          : enabledBrands[0];
        setSelectedBrandKey(initial);
        setSelectedBrand(initial);
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error ? error.message : "Failed to load brands";
        setBrandError(detail);
      } finally {
        if (!cancelled) setLoadingBrands(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedBrandKey) {
      setStoreOptions([]);
      setSelectedStoreIdNum(null);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        setLoadingStores(true);
        setStoresError(null);
        const stores = await fetchStoreOptions(selectedBrandKey, "cogs-items");
        if (cancelled) return;
        const sorted = [...stores].sort(sortByStoreId);
        setStoreOptions(sorted);
        setSelectedStoreIdNum((prev) => {
          if (prev && sorted.some((store) => store.storeIdNum === prev))
            return prev;
          return null;
        });
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error ? error.message : "Failed to load stores";
        setStoresError(detail);
      } finally {
        if (!cancelled) setLoadingStores(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedBrandKey]);

  const refreshRows = useCallback(async () => {
    if (!selectedBrandKey) {
      setRows([]);
      setRowsError(null);
      return;
    }

    if (storeOptions.length === 0) {
      setRows([]);
      setRowsError(null);
      return;
    }

    try {
      setLoadingRows(true);
      setRowsError(null);
      if (selectedStoreIdNum) {
        const payload = await fetchCogsStoreItems({
          brandKey: selectedBrandKey,
          startDate,
          endDate,
          sourceSystem: DEFAULT_SOURCE_SYSTEM,
          salesSourceSystem: DEFAULT_SALES_SOURCE_SYSTEM,
          storeIdNum: selectedStoreIdNum,
        });
        setRows(payload.rows);
      } else {
        const payloads = await Promise.all(
          storeOptions.map((store) =>
            fetchCogsStoreItems({
              brandKey: selectedBrandKey,
              startDate,
              endDate,
              sourceSystem: DEFAULT_SOURCE_SYSTEM,
              salesSourceSystem: DEFAULT_SALES_SOURCE_SYSTEM,
              storeIdNum: store.storeIdNum,
            }),
          ),
        );
        const combinedRows = payloads.flatMap((payload) => payload.rows);
        setRows(mergeStoreItemRows(combinedRows));
      }
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load item-level COGS pricing rows";
      setRowsError(detail);
    } finally {
      setLoadingRows(false);
    }
  }, [selectedBrandKey, selectedStoreIdNum, startDate, endDate, storeOptions]);

  useEffect(() => {
    void refreshRows();
  }, [refreshRows]);

  const selectedStoreLabel = useMemo(() => {
    if (!selectedStoreIdNum) return "All accessible stores";
    return (
      storeOptions.find((store) => store.storeIdNum === selectedStoreIdNum)
        ?.label ?? `Store #${selectedStoreIdNum}`
    );
  }, [selectedStoreIdNum, storeOptions]);

  const showBrandSelect =
    brands.length > 1 || brands.some((brand) => !isCogsBrandEnabled(brand));

  const filteredRows = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      return (
        row.cogsItemName.toLowerCase().includes(q) ||
        (row.cogsItemCategory ?? "").toLowerCase().includes(q) ||
        String(row.cogsItemId) === q
      );
    });
  }, [itemSearch, rows]);

  const sortedRows = useMemo(() => {
    const nextRows = [...filteredRows];
    nextRows.sort((a, b) => {
      const aDbFoodCostPct = computePercent(
        a.dbCostCents,
        a.dbSellingPriceCents,
      );
      const bDbFoodCostPct = computePercent(
        b.dbCostCents,
        b.dbSellingPriceCents,
      );
      const aSalesFoodCostPct = computePercent(a.dbCostCents, a.avgSalesCents);
      const bSalesFoodCostPct = computePercent(b.dbCostCents, b.avgSalesCents);
      const aFoodCostVariancePct =
        aSalesFoodCostPct === null || aDbFoodCostPct === null
          ? null
          : aSalesFoodCostPct - aDbFoodCostPct;
      const bFoodCostVariancePct =
        bSalesFoodCostPct === null || bDbFoodCostPct === null
          ? null
          : bSalesFoodCostPct - bDbFoodCostPct;

      let comparison = 0;
      switch (sortKey) {
        case "item":
          comparison =
            a.cogsItemName.localeCompare(b.cogsItemName) ||
            a.cogsItemId - b.cogsItemId;
          break;
        case "qtySold":
          comparison = a.qtySold - b.qtySold;
          break;
        case "totalNetSales":
          comparison = a.salesCents - b.salesCents;
          break;
        case "avgSales":
          comparison = compareNullableNumber(a.avgSalesCents, b.avgSalesCents);
          break;
        case "dbSelling":
          comparison = compareNullableNumber(
            a.dbSellingPriceCents,
            b.dbSellingPriceCents,
          );
          break;
        case "dbCost":
          comparison = compareNullableNumber(a.dbCostCents, b.dbCostCents);
          break;
        case "dbFoodCostPct":
          comparison = compareNullableNumber(aDbFoodCostPct, bDbFoodCostPct);
          break;
        case "salesFoodCostPct":
          comparison = compareNullableNumber(
            aSalesFoodCostPct,
            bSalesFoodCostPct,
          );
          break;
        case "foodCostVariancePct":
          comparison = compareNullableNumber(
            aFoodCostVariancePct,
            bFoodCostVariancePct,
          );
          break;
      }

      if (comparison === 0) {
        comparison =
          a.cogsItemName.localeCompare(b.cogsItemName) ||
          a.cogsItemId - b.cogsItemId;
      }
      return sortDirection === "asc" ? comparison : comparison * -1;
    });

    return nextRows;
  }, [filteredRows, sortDirection, sortKey]);

  const standaloneRows = useMemo(
    () => sortedRows.filter((row) => row.rawNetSalesCents > 0),
    [sortedRows],
  );

  const comboRows = useMemo(
    () =>
      [...filteredRows]
        .filter((row) => comboAttributedSalesCents(row) > 0)
        .sort((a, b) => {
          const salesDiff =
            comboAttributedSalesCents(b) - comboAttributedSalesCents(a);
          if (salesDiff !== 0) return salesDiff;
          const qtyDiff = comboQtySold(b) - comboQtySold(a);
          if (qtyDiff !== 0) return qtyDiff;
          return (
            a.cogsItemName.localeCompare(b.cogsItemName) ||
            a.cogsItemId - b.cogsItemId
          );
        }),
    [filteredRows],
  );

  const comboReceiptAverageSharePct = useMemo(() => {
    let attributedTotal = 0;
    let comboTotal = 0;

    for (const example of comboReceiptExamples) {
      const parentTotal = Number(example.matchedComboParentNetSalesCents ?? 0);
      if (!Number.isFinite(parentTotal) || parentTotal <= 0) continue;
      comboTotal += parentTotal;
      attributedTotal += Number(example.matchedAttributedNetSalesCents ?? 0);
    }

    if (comboTotal <= 0) return null;
    return (attributedTotal / comboTotal) * 100;
  }, [comboReceiptExamples]);

  const onSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }

    setSortKey(key);
    setSortDirection(key === "item" ? "asc" : "desc");
  };

  const renderSortHeader = (
    label: string,
    key: SortKey,
    align: "start" | "end" = "start",
  ) => (
    <button
      type="button"
      className={`btn btn-link p-0 text-decoration-none fw-semibold ${
        align === "end" ? "w-100 text-end" : ""
      }`}
      onClick={() => onSort(key)}
    >
      {label}
      {sortIndicator(sortKey, sortDirection, key)}
    </button>
  );

  const renderItemsTable = (
    sectionRows: CogsStoreItemRow[],
    emptyMessage: string,
  ) => (
    <Table className="mb-0" responsive hover>
      <thead>
        <tr>
          <th>{renderSortHeader("Item", "item")}</th>
          <th className="text-end">
            {renderSortHeader("Qty Sold (Sales)", "qtySold", "end")}
          </th>
          <th className="text-end">
            {renderSortHeader(
              "Total Net Sales (Sales)",
              "totalNetSales",
              "end",
            )}
          </th>
          <th className="text-end">
            {renderSortHeader("Avg Selling Price (Sales)", "avgSales", "end")}
          </th>
          <th className="text-end">
            {renderSortHeader(
              "Avg Selling Price (USFoods DB)",
              "dbSelling",
              "end",
            )}
          </th>
          <th className="text-end">
            {renderSortHeader("Cost / Unit (USFoods DB)", "dbCost", "end")}
          </th>
          <th className="text-end">
            {renderSortHeader("Theoretical Cost %", "dbFoodCostPct", "end")}
          </th>
          <th className="text-end">
            {renderSortHeader("Actual Cost %", "salesFoodCostPct", "end")}
          </th>
          <th className="text-end">
            {renderSortHeader("Variance", "foodCostVariancePct", "end")}
          </th>
        </tr>
      </thead>
      <tbody>
        {sectionRows.map((row) => {
          const dbFoodCostPct = computePercent(
            row.dbCostCents,
            row.dbSellingPriceCents,
          );
          const salesFoodCostPct = computePercent(
            row.dbCostCents,
            row.avgSalesCents,
          );
          const foodCostVariancePct =
            salesFoodCostPct === null || dbFoodCostPct === null
              ? null
              : salesFoodCostPct - dbFoodCostPct;

          return (
            <tr key={`${row.storeId}-${row.cogsItemId}`}>
              <td>
                {row.cogsItemName}{" "}
                <span className="text-muted">#{row.cogsItemId}</span>
              </td>
              <td className="text-end">
                {Number.isFinite(row.qtySold)
                  ? row.qtySold.toLocaleString("en-US")
                  : "N/A"}
              </td>
              <td className="text-end">
                {formatCurrencyFromCents(row.salesCents)}
              </td>
              <td className="text-end">
                {formatCurrencyFromCents(row.avgSalesCents)}
              </td>
              <td className="text-end">
                {formatCurrencyFromCents(row.dbSellingPriceCents)}
              </td>
              <td className="text-end">
                {formatCurrencyFromCents(row.dbCostCents)}
              </td>
              <td className="text-end">{formatPercent(dbFoodCostPct)}</td>
              <td className="text-end">{formatPercent(salesFoodCostPct)}</td>
              <td
                className={`text-end fw-semibold ${varianceClassName(
                  foodCostVariancePct,
                )}`}
              >
                {formatVariancePct(foodCostVariancePct)}
              </td>
            </tr>
          );
        })}
        {sectionRows.length === 0 ? (
          <tr>
            <td colSpan={9} className="text-center text-muted py-3">
              {emptyMessage}
            </td>
          </tr>
        ) : null}
      </tbody>
    </Table>
  );

  const renderComboTable = (
    sectionRows: CogsStoreItemRow[],
    emptyMessage: string,
  ) => (
    <Table className="mb-0" responsive hover>
      <thead>
        <tr>
          <th>Item</th>
          <th className="text-end">Qty Sold (In Combos)</th>
          <th className="text-end">Total Net Sales (In Combos)</th>
          <th className="text-end">Avg Attributed Price (In Combos)</th>
          <th className="text-end">Avg Selling Price (USFoods DB)</th>
          <th className="text-end">Cost / Unit (USFoods DB)</th>
          <th className="text-end">Actions</th>
        </tr>
      </thead>
      <tbody>
        {sectionRows.map((row) => (
          <tr key={`combo-${row.storeId}-${row.cogsItemId}`}>
            <td>
              {row.cogsItemName}{" "}
              <span className="text-muted">#{row.cogsItemId}</span>
            </td>
            <td className="text-end">
              {comboQtySold(row).toLocaleString("en-US")}
            </td>
            <td className="text-end">
              {formatCurrencyFromCents(comboAttributedSalesCents(row))}
            </td>
            <td className="text-end">
              {formatCurrencyFromCents(comboAvgAttributedSalesCents(row))}
            </td>
            <td className="text-end">
              {formatCurrencyFromCents(row.dbSellingPriceCents)}
            </td>
            <td className="text-end">
              {formatCurrencyFromCents(row.dbCostCents)}
            </td>
            <td className="text-end">
              <Button
                size="sm"
                variant="outline-primary"
                onClick={() => void onOpenComboReceipts(row)}
                disabled={loadingComboReceiptExamples}
              >
                View Receipts
              </Button>
            </td>
          </tr>
        ))}
        {sectionRows.length === 0 ? (
          <tr>
            <td colSpan={7} className="text-center text-muted py-3">
              {emptyMessage}
            </td>
          </tr>
        ) : null}
      </tbody>
    </Table>
  );

  const onOpenComboReceipts = async (target: CogsStoreItemRow) => {
    if (!selectedBrandKey) return;

    setComboReceiptTargetRow(target);
    setShowComboReceiptModal(true);
    setComboReceiptExamples([]);
    setComboReceiptExamplesError(null);
    setComboReceiptExamplesHasMore(false);
    setLoadingMoreComboReceiptExamples(false);
    setSelectedComboReceiptExample(null);
    setComboReceiptDetail(null);
    setComboReceiptDetailError(null);

    try {
      setLoadingComboReceiptExamples(true);
      const payload = await fetchCogsComboItemReceiptExamples({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem: DEFAULT_SOURCE_SYSTEM,
        cogsItemId: target.cogsItemId,
        limit: RECEIPT_PAGE_SIZE,
        offset: 0,
        storeIdNum: selectedStoreIdNum,
      });
      setComboReceiptExamples(payload.rows);
      setComboReceiptExamplesHasMore(payload.rows.length === RECEIPT_PAGE_SIZE);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load combo receipt examples";
      setComboReceiptExamplesError(detail);
      setComboReceiptExamplesHasMore(false);
    } finally {
      setLoadingComboReceiptExamples(false);
    }
  };

  const onLoadMoreComboReceipts = async () => {
    if (!selectedBrandKey || !comboReceiptTargetRow) return;
    if (loadingComboReceiptExamples || loadingMoreComboReceiptExamples) return;
    if (!comboReceiptExamplesHasMore) return;

    try {
      setLoadingMoreComboReceiptExamples(true);
      setComboReceiptExamplesError(null);

      const payload = await fetchCogsComboItemReceiptExamples({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem: DEFAULT_SOURCE_SYSTEM,
        cogsItemId: comboReceiptTargetRow.cogsItemId,
        limit: RECEIPT_PAGE_SIZE,
        offset: comboReceiptExamples.length,
        storeIdNum: selectedStoreIdNum,
      });

      setComboReceiptExamples((prev) => [...prev, ...payload.rows]);
      setComboReceiptExamplesHasMore(payload.rows.length === RECEIPT_PAGE_SIZE);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load more combo receipts";
      setComboReceiptExamplesError(detail);
    } finally {
      setLoadingMoreComboReceiptExamples(false);
    }
  };

  const onCloseComboReceipts = () => {
    setShowComboReceiptModal(false);
    setComboReceiptTargetRow(null);
    setComboReceiptExamples([]);
    setComboReceiptExamplesError(null);
    setComboReceiptExamplesHasMore(false);
    setLoadingComboReceiptExamples(false);
    setLoadingMoreComboReceiptExamples(false);
    setSelectedComboReceiptExample(null);
    setLoadingComboReceiptDetail(false);
    setComboReceiptDetail(null);
    setComboReceiptDetailError(null);
  };

  const onViewComboReceiptDetail = async (
    example: CogsMappingReceiptExample,
  ) => {
    if (!selectedBrandKey) return;

    setSelectedComboReceiptExample(example);
    setComboReceiptDetail(null);
    setComboReceiptDetailError(null);

    try {
      setLoadingComboReceiptDetail(true);
      const payload = await fetchCogsReceiptDetails({
        brandKey: selectedBrandKey,
        businessDate: example.businessDate,
        storeIdNum: example.storeIdNum,
        receiptKey: example.receiptKey,
        sourceSystem: DEFAULT_SOURCE_SYSTEM,
      });
      setComboReceiptDetail(payload.receipt);
      if (!payload.receipt) {
        setComboReceiptDetailError("No receipt details found for this check.");
      }
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load receipt detail";
      setComboReceiptDetailError(detail);
    } finally {
      setLoadingComboReceiptDetail(false);
    }
  };

  const loadSyncAdmin = useCallback(
    async (refreshForm = false) => {
      if (!selectedBrandKey || !canManageCogsSync) return;
      try {
        setSyncLoading(true);
        setSyncError(null);
        const payload = await fetchCogsSalesSyncAdmin(selectedBrandKey);
        setSyncAdmin(payload);
        if (refreshForm) {
          setSyncScheduleEnabled(payload.settings.scheduleEnabled);
          setSyncScheduleTime(payload.settings.scheduleTimeLocal);
          setSyncScheduleTimezone(payload.settings.scheduleTimezone);
          setSyncLookbackDays(payload.settings.lookbackDays);
          setSyncAlertRecipients(payload.settings.alertRecipients.join(", "));
        }
      } catch (error) {
        setSyncError(
          error instanceof Error
            ? error.message
            : "Failed to load COGS scheduler",
        );
      } finally {
        setSyncLoading(false);
      }
    },
    [canManageCogsSync, selectedBrandKey],
  );

  useEffect(() => {
    if (!showSyncModal) return;
    void loadSyncAdmin(true);
    const interval = window.setInterval(() => {
      void loadSyncAdmin();
    }, 5000);
    return () => window.clearInterval(interval);
  }, [loadSyncAdmin, showSyncModal]);

  const onSaveSyncSettings = async () => {
    if (!selectedBrandKey) return;
    try {
      setSyncSaving(true);
      setSyncError(null);
      await saveCogsSalesSyncAdmin({
        brandKey: selectedBrandKey,
        settings: {
          scheduleEnabled: syncScheduleEnabled,
          scheduleTimeLocal: syncScheduleTime,
          scheduleTimezone: syncScheduleTimezone,
          lookbackDays: syncLookbackDays,
          alertRecipients: syncAlertRecipients
            .split(/[\n,]/)
            .map((email) => email.trim())
            .filter(Boolean),
        },
      });
      await loadSyncAdmin(true);
    } catch (error) {
      setSyncError(
        error instanceof Error
          ? error.message
          : "Failed to save COGS scheduler",
      );
    } finally {
      setSyncSaving(false);
    }
  };

  const onStartSync = async () => {
    if (!selectedBrandKey) return;
    try {
      setSyncSaving(true);
      setSyncError(null);
      await startCogsSalesSync({
        brandKey: selectedBrandKey,
        startDate: syncStartDate,
        endDate: syncEndDate,
        triggerType: syncStartDate === "2026-03-01" ? "backfill" : "manual",
      });
      await loadSyncAdmin();
    } catch (error) {
      setSyncError(
        error instanceof Error ? error.message : "Failed to start COGS sync",
      );
    } finally {
      setSyncSaving(false);
    }
  };

  return (
    <Fragment>
      <Seo title="COGS Item Pricing" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            COGS Item Pricing
          </h1>
          <div className="text-muted fs-13">
            Store item selling-price and food-cost comparisons (Sales vs USFoods
            DB)
          </div>
        </div>
        {canManageCogsSync && selectedBrandKey === "rusty_taco" ? (
          <Button
            variant="outline-primary"
            onClick={() => setShowSyncModal(true)}
          >
            <i className="ri-refresh-line me-1" />
            Athena Scheduler
          </Button>
        ) : null}
      </div>

      <Card className="custom-card mb-4">
        <Card.Body className="d-flex flex-wrap align-items-end gap-3">
          {showBrandSelect ? (
            <div style={{ minWidth: 220 }}>
              <Form.Label className="text-muted mb-1">Brand</Form.Label>
              <Form.Select
                value={selectedBrandKey}
                onChange={(e) => {
                  const next = e.target.value;
                  if (!isCogsBrandEnabled(next)) return;
                  setSelectedBrandKey(next);
                  setSelectedBrand(next);
                }}
                disabled={loadingBrands}
              >
                {!selectedBrandKey ? (
                  <option value="" disabled>
                    Select brand
                  </option>
                ) : null}
                {brands.map((brand) => {
                  const disabledMessage = getCogsBrandDisabledMessage(brand);
                  return (
                    <option
                      key={brand}
                      value={brand}
                      disabled={disabledMessage !== null}
                      title={disabledMessage ?? undefined}
                    >
                      {disabledMessage
                        ? `${getBrandName(brand)} - ${disabledMessage}`
                        : getBrandName(brand)}
                    </option>
                  );
                })}
              </Form.Select>
            </div>
          ) : (
            <div style={{ minWidth: 220 }}>
              <Form.Label className="text-muted mb-1">Brand</Form.Label>
              <div className="fw-semibold">
                {selectedBrandKey ? getBrandName(selectedBrandKey) : "-"}
              </div>
            </div>
          )}

          <div>
            <Form.Label className="text-muted mb-1">Start Date</Form.Label>
            <Form.Control
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>

          <div>
            <Form.Label className="text-muted mb-1">End Date</Form.Label>
            <Form.Control
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>

          <div style={{ minWidth: 260 }}>
            <Form.Label className="text-muted mb-1">Store</Form.Label>
            <Form.Select
              value={selectedStoreIdNum ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                if (!raw) {
                  setSelectedStoreIdNum(null);
                  return;
                }
                const parsed = Number.parseInt(raw, 10);
                setSelectedStoreIdNum(
                  Number.isFinite(parsed) && parsed > 0 ? parsed : null,
                );
              }}
              disabled={loadingStores}
            >
              <option value="">All accessible stores</option>
              {storeOptions.map((store) => (
                <option key={store.storeIdNum} value={store.storeIdNum}>
                  {store.label}
                </option>
              ))}
            </Form.Select>
          </div>

          <div style={{ minWidth: 260 }}>
            <Form.Label className="text-muted mb-1">Item Search</Form.Label>
            <Form.Control
              value={itemSearch}
              onChange={(e) => setItemSearch(e.target.value)}
              placeholder="Search item name, category, or COGS ID"
            />
          </div>

          <div className="ms-auto d-flex align-items-center gap-2">
            <Badge bg="light" text="dark">
              {selectedStoreLabel}
            </Badge>
            <Button
              type="button"
              onClick={() => void refreshRows()}
              disabled={loadingRows}
            >
              {loadingRows ? "Loading..." : "Refresh"}
            </Button>
          </div>
        </Card.Body>
      </Card>

      {brandError ? <Alert variant="danger">{brandError}</Alert> : null}
      {storesError ? <Alert variant="danger">{storesError}</Alert> : null}
      {rowsError ? <Alert variant="danger">{rowsError}</Alert> : null}

      <Row className="g-4">
        <Col xs={12}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
              <div>
                <Card.Title className="mb-0">Standalone Items</Card.Title>
                <div className="text-muted fs-12 mt-1">
                  Items with raw net sales greater than $0 in the selected
                  range.
                </div>
              </div>
              <div className="text-muted fs-12">
                {standaloneRows.length.toLocaleString("en-US")} items
              </div>
            </Card.Header>
            <Card.Body className="p-0">
              {loadingRows ? (
                <div className="text-center py-4">
                  <Spinner animation="border" size="sm" />
                  <div className="text-muted mt-2">
                    Loading item pricing rows...
                  </div>
                </div>
              ) : (
                renderItemsTable(
                  standaloneRows,
                  selectedStoreIdNum
                    ? "No standalone rows for the selected filters."
                    : "No standalone rows for the selected filters across all accessible stores.",
                )
              )}
            </Card.Body>
          </Card>
        </Col>

        <Col xs={12}>
          <Card className="custom-card h-100">
            <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
              <div>
                <Card.Title className="mb-0">Combo Items</Card.Title>
                <div className="text-muted fs-12 mt-1">
                  Only combo sales: totals and attributed average prices are
                  computed from combo lines only.
                </div>
              </div>
              <div className="text-muted fs-12">
                {comboRows.length.toLocaleString("en-US")} items
              </div>
            </Card.Header>
            <Card.Body className="p-0">
              {loadingRows ? (
                <div className="text-center py-4">
                  <Spinner animation="border" size="sm" />
                  <div className="text-muted mt-2">
                    Loading item pricing rows...
                  </div>
                </div>
              ) : (
                renderComboTable(
                  comboRows,
                  selectedStoreIdNum
                    ? "No combo rows for the selected filters."
                    : "No combo rows for the selected filters across all accessible stores.",
                )
              )}
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Modal
        show={showSyncModal}
        onHide={() => setShowSyncModal(false)}
        size="lg"
        centered
      >
        <Modal.Header closeButton>
          <div>
            <Modal.Title>COGS Athena Scheduler</Modal.Title>
            <div className="text-muted fs-12 mt-1">
              Refreshes Rusty item sales directly from Athena.
            </div>
          </div>
        </Modal.Header>
        <Modal.Body>
          {syncError ? <Alert variant="danger">{syncError}</Alert> : null}

          {syncLoading && !syncAdmin ? (
            <div className="text-center py-4">
              <Spinner animation="border" size="sm" />
            </div>
          ) : (
            <>
              <Row className="g-3 mb-4">
                <Col md={4}>
                  <div className="text-muted fs-12">Last update</div>
                  <div className="fw-semibold">
                    {formatDateTime(syncAdmin?.coverage.lastLoadedAt ?? null)}
                  </div>
                </Col>
                <Col md={4}>
                  <div className="text-muted fs-12">Data through</div>
                  <div className="fw-semibold">
                    {syncAdmin?.coverage.maxBusinessDate ?? "No data"}
                  </div>
                </Col>
                <Col md={4}>
                  <div className="text-muted fs-12">Next scheduled run</div>
                  <div className="fw-semibold">
                    {formatDateTime(syncAdmin?.nextRunAt ?? null)}
                  </div>
                </Col>
              </Row>

              {syncAdmin?.activeRun ? (
                <Alert variant="info" className="d-flex gap-2 mb-4">
                  <Spinner animation="border" size="sm" />
                  <span>
                    Syncing {syncAdmin.activeRun.targetStartDate} through{" "}
                    {syncAdmin.activeRun.targetEndDate}
                  </span>
                </Alert>
              ) : null}

              <div className="border-top pt-3 mb-4">
                <div className="fw-semibold mb-3">Daily schedule</div>
                <Row className="g-3 align-items-end">
                  <Col md={3}>
                    <Form.Check
                      type="switch"
                      id="cogs-sync-enabled"
                      label="Enabled"
                      checked={syncScheduleEnabled}
                      onChange={(event) =>
                        setSyncScheduleEnabled(event.target.checked)
                      }
                    />
                  </Col>
                  <Col md={3}>
                    <Form.Label>Time</Form.Label>
                    <Form.Control
                      type="time"
                      value={syncScheduleTime}
                      onChange={(event) =>
                        setSyncScheduleTime(event.target.value)
                      }
                    />
                  </Col>
                  <Col md={3}>
                    <Form.Label>Timezone</Form.Label>
                    <Form.Control
                      value={syncScheduleTimezone}
                      onChange={(event) =>
                        setSyncScheduleTimezone(event.target.value)
                      }
                    />
                  </Col>
                  <Col md={3}>
                    <Form.Label>Lookback days</Form.Label>
                    <Form.Control
                      type="number"
                      min={1}
                      max={90}
                      value={syncLookbackDays}
                      onChange={(event) =>
                        setSyncLookbackDays(
                          Number.parseInt(event.target.value, 10) || 1,
                        )
                      }
                    />
                  </Col>
                </Row>
                <Row className="g-3 mt-1">
                  <Col>
                    <Form.Label>Failure email recipients</Form.Label>
                    <Form.Control
                      as="textarea"
                      rows={2}
                      value={syncAlertRecipients}
                      placeholder="name@example.com"
                      onChange={(event) =>
                        setSyncAlertRecipients(event.target.value)
                      }
                    />
                    <Form.Text className="text-muted">
                      Separate multiple addresses with commas or new lines.
                    </Form.Text>
                  </Col>
                </Row>
                <div className="d-flex justify-content-end mt-3">
                  <Button
                    variant="outline-primary"
                    onClick={() => void onSaveSyncSettings()}
                    disabled={syncSaving}
                  >
                    Save schedule
                  </Button>
                </div>
              </div>

              <div className="border-top pt-3">
                <div className="fw-semibold mb-3">Run Athena sync</div>
                <Row className="g-3 align-items-end">
                  <Col md={4}>
                    <Form.Label>Start date</Form.Label>
                    <Form.Control
                      type="date"
                      value={syncStartDate}
                      max={syncEndDate}
                      onChange={(event) => setSyncStartDate(event.target.value)}
                    />
                  </Col>
                  <Col md={4}>
                    <Form.Label>End date</Form.Label>
                    <Form.Control
                      type="date"
                      value={syncEndDate}
                      min={syncStartDate}
                      onChange={(event) => setSyncEndDate(event.target.value)}
                    />
                  </Col>
                  <Col md={4}>
                    <Button
                      className="w-100"
                      onClick={() => void onStartSync()}
                      disabled={syncSaving || Boolean(syncAdmin?.activeRun)}
                    >
                      {syncSaving ? (
                        <Spinner animation="border" size="sm" />
                      ) : (
                        <>
                          <i className="ri-play-line me-1" />
                          Start sync
                        </>
                      )}
                    </Button>
                  </Col>
                </Row>
              </div>

              {syncAdmin?.recentRuns.length ? (
                <div className="border-top pt-3 mt-4">
                  <div className="fw-semibold mb-2">Recent runs</div>
                  <Table responsive size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Range</th>
                        <th className="text-end">Rows</th>
                        <th>Finished</th>
                      </tr>
                    </thead>
                    <tbody>
                      {syncAdmin.recentRuns.slice(0, 5).map((run) => (
                        <tr key={run.id}>
                          <td>
                            <Badge
                              bg={
                                run.status === "succeeded"
                                  ? "success"
                                  : run.status === "failed"
                                    ? "danger"
                                    : "warning"
                              }
                            >
                              {run.status}
                            </Badge>
                          </td>
                          <td>
                            {run.targetStartDate} to {run.targetEndDate}
                          </td>
                          <td className="text-end">
                            {run.affectedRows.toLocaleString("en-US")}
                          </td>
                          <td>{formatDateTime(run.finishedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              ) : null}
            </>
          )}
        </Modal.Body>
      </Modal>

      <Modal
        show={showComboReceiptModal}
        onHide={onCloseComboReceipts}
        size="xl"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>
            Combo Receipt Examples
            {comboReceiptTargetRow ? (
              <span className="text-muted fs-13">
                {" "}
                · {comboReceiptTargetRow.cogsItemName} #
                {comboReceiptTargetRow.cogsItemId}
              </span>
            ) : null}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {loadingComboReceiptExamples ? (
            <div className="text-center py-4">
              <Spinner animation="border" size="sm" />
              <div className="text-muted mt-2">
                Loading combo receipt examples...
              </div>
            </div>
          ) : null}

          {comboReceiptExamplesError ? (
            <Alert variant="danger">{comboReceiptExamplesError}</Alert>
          ) : null}

          {!loadingComboReceiptExamples ? (
            <>
              <div className="d-flex justify-content-end mb-2">
                <Badge bg="light" text="dark">
                  Avg % Of Combo Total (Loaded Receipts):{" "}
                  {formatPercent(comboReceiptAverageSharePct)}
                </Badge>
              </div>
              <Table responsive hover className="mb-3">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Store</th>
                    <th>Receipt Key</th>
                    <th className="text-end">Combo Qty</th>
                    <th className="text-end">Combo Raw Sales</th>
                    <th className="text-end">Combo Total</th>
                    <th className="text-end">Combo Attributed Sales</th>
                    <th className="text-end">% Of Combo Total</th>
                    <th className="text-end">Combo Avg Attributed Price</th>
                    <th className="text-end">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {comboReceiptExamples.map((example) => (
                    <tr
                      key={`${example.storeIdNum}-${example.businessDate}-${example.receiptKey}`}
                    >
                      <td>{example.businessDate}</td>
                      <td>
                        {example.storeName
                          ? `${example.storeName} (#${example.storeIdNum})`
                          : `Store #${example.storeIdNum}`}
                      </td>
                      <td>{example.receiptKey}</td>
                      <td className="text-end">
                        {example.matchedQty.toLocaleString("en-US")}
                      </td>
                      <td className="text-end">
                        {formatCurrencyFromCents(example.matchedNetSalesCents)}
                      </td>
                      <td className="text-end">
                        {formatCurrencyFromCents(
                          example.matchedComboParentNetSalesCents ?? null,
                        )}
                      </td>
                      <td className="text-end">
                        {formatCurrencyFromCents(
                          example.matchedAttributedNetSalesCents,
                        )}
                      </td>
                      <td className="text-end">
                        {formatPercent(example.matchedComboSharePct ?? null)}
                      </td>
                      <td className="text-end">
                        {formatAveragePrice(
                          example.matchedAttributedNetSalesCents,
                          example.matchedQty,
                        )}
                      </td>
                      <td className="text-end">
                        <Button
                          size="sm"
                          variant="outline-primary"
                          onClick={() => void onViewComboReceiptDetail(example)}
                          disabled={
                            loadingComboReceiptDetail &&
                            selectedComboReceiptExample?.receiptKey ===
                              example.receiptKey &&
                            selectedComboReceiptExample?.businessDate ===
                              example.businessDate &&
                            selectedComboReceiptExample?.storeIdNum ===
                              example.storeIdNum
                          }
                        >
                          {loadingComboReceiptDetail &&
                          selectedComboReceiptExample?.receiptKey ===
                            example.receiptKey
                            ? "Loading..."
                            : "View Full Receipt"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {comboReceiptExamples.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="text-center text-muted py-3">
                        No combo receipts found for this item in the selected
                        date/store filters.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>

              {comboReceiptExamples.length > 0 ? (
                <div className="d-flex justify-content-end align-items-center gap-2 mb-3">
                  {loadingMoreComboReceiptExamples ? (
                    <span className="text-muted fs-13 d-inline-flex align-items-center gap-2">
                      <Spinner animation="border" size="sm" />
                      Loading more...
                    </span>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline-secondary"
                    onClick={() => void onLoadMoreComboReceipts()}
                    disabled={
                      loadingMoreComboReceiptExamples ||
                      loadingComboReceiptExamples ||
                      !comboReceiptExamplesHasMore
                    }
                  >
                    {comboReceiptExamplesHasMore
                      ? `Load ${RECEIPT_PAGE_SIZE} More Receipts`
                      : "No More Receipts"}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}

          {comboReceiptDetailError ? (
            <Alert variant="danger">{comboReceiptDetailError}</Alert>
          ) : null}

          {comboReceiptDetail ? (
            <div>
              <div className="fw-semibold mb-2">Receipt Breakdown</div>
              <div className="text-muted mb-2">
                {comboReceiptDetail.storeName
                  ? `${comboReceiptDetail.storeName} (#${comboReceiptDetail.storeIdNum})`
                  : `Store #${comboReceiptDetail.storeIdNum}`}{" "}
                · {comboReceiptDetail.businessDate} ·{" "}
                {comboReceiptDetail.receiptKey}
                {comboReceiptDetail.orderType
                  ? ` · ${comboReceiptDetail.orderType}`
                  : ""}
              </div>

              <Table responsive hover>
                <thead>
                  <tr>
                    <th>Item ID</th>
                    <th>Button Name</th>
                    <th className="text-end">Qty</th>
                    <th className="text-end">Net Sales</th>
                    <th className="text-end">Avg Price</th>
                  </tr>
                </thead>
                <tbody>
                  {comboReceiptDetail.lines.map((line, index) => (
                    <tr key={`${line.itemId}-${line.buttonNameNorm}-${index}`}>
                      <td>{line.itemId || "-"}</td>
                      <td>{line.buttonName || line.buttonNameNorm}</td>
                      <td className="text-end">
                        {line.qty.toLocaleString("en-US")}
                      </td>
                      <td className="text-end">
                        {formatCurrencyFromCents(line.netSalesCents)}
                      </td>
                      <td className="text-end">
                        {formatAveragePrice(line.netSalesCents, line.qty)}
                      </td>
                    </tr>
                  ))}
                  {comboReceiptDetail.lines.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-muted py-3">
                        No line items found for this receipt.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={2}>Total</th>
                    <th className="text-end">
                      {comboReceiptDetail.totalQty.toLocaleString("en-US")}
                    </th>
                    <th className="text-end">
                      {formatCurrencyFromCents(
                        comboReceiptDetail.totalNetSalesCents,
                      )}
                    </th>
                    <th className="text-end">
                      {formatAveragePrice(
                        comboReceiptDetail.totalNetSalesCents,
                        comboReceiptDetail.totalQty,
                      )}
                    </th>
                  </tr>
                </tfoot>
              </Table>
            </div>
          ) : null}
        </Modal.Body>
      </Modal>
    </Fragment>
  );
}
