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
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getBrandName, setSelectedBrand } from "@/src/lib/auth/brandSelection";

import {
  fetchAccessibleBrands,
  fetchCogsStoreItems,
  fetchStoreOptions,
  type StoreOption,
} from "../../cogsModel/api/cogsModelApi";
import type { CogsStoreItemRow } from "../../cogsModel/api/types";

const DEFAULT_SOURCE_SYSTEM = "plum_items_latest_v2";
const DEFAULT_SALES_SOURCE_SYSTEM = "plum_items_latest";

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

    const qty =
      Number.isFinite(row.qtySold) && row.qtySold > 0 ? row.qtySold : 0;
    acc.qtySold += row.qtySold;
    acc.salesCents += row.salesCents;
    acc.cogsCents += row.cogsCents;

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
  | "salesFoodCostPct";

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

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        setLoadingBrands(true);
        setBrandError(null);
        const accessible = await fetchAccessibleBrands();
        if (cancelled) return;
        setBrands(accessible);
        if (accessible.length === 0) {
          setSelectedBrandKey("");
          return;
        }
        const initial = accessible.includes("rusty_taco")
          ? "rusty_taco"
          : accessible[0];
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
        const stores = await fetchStoreOptions(selectedBrandKey);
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
      </div>

      <Card className="custom-card mb-4">
        <Card.Body className="d-flex flex-wrap align-items-end gap-3">
          {brands.length > 1 ? (
            <div style={{ minWidth: 220 }}>
              <Form.Label className="text-muted mb-1">Brand</Form.Label>
              <Form.Select
                value={selectedBrandKey}
                onChange={(e) => {
                  const next = e.target.value;
                  setSelectedBrandKey(next);
                  setSelectedBrand(next);
                }}
                disabled={loadingBrands}
              >
                {brands.map((brand) => (
                  <option key={brand} value={brand}>
                    {getBrandName(brand)}
                  </option>
                ))}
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

      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
          <Card.Title className="mb-0">Items Sold</Card.Title>
          <div className="text-muted fs-12">
            {filteredRows.length.toLocaleString("en-US")} items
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
                    {renderSortHeader(
                      "Avg Selling Price (Sales)",
                      "avgSales",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Avg Selling Price (USFoods DB)",
                      "dbSelling",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Cost / Unit (USFoods DB)",
                      "dbCost",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Food Cost % (USFoods DB)",
                      "dbFoodCostPct",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Food Cost % (Sales)",
                      "salesFoodCostPct",
                      "end",
                    )}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => {
                  const dbFoodCostPct = computePercent(
                    row.dbCostCents,
                    row.dbSellingPriceCents,
                  );
                  const salesFoodCostPct = computePercent(
                    row.dbCostCents,
                    row.avgSalesCents,
                  );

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
                      <td className="text-end">
                        {formatPercent(dbFoodCostPct)}
                      </td>
                      <td className="text-end">
                        {formatPercent(salesFoodCostPct)}
                      </td>
                    </tr>
                  );
                })}
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center text-muted py-3">
                      {selectedStoreIdNum
                        ? "No rows for the selected filters."
                        : "No rows for the selected filters across all accessible stores."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </Table>
          )}
        </Card.Body>
      </Card>
    </Fragment>
  );
}
