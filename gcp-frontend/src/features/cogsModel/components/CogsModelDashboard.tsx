import React, { Fragment, useMemo, useState } from "react";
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
import { getBrandName } from "@/src/lib/auth/brandSelection";

import type { CogsStoreItemRow } from "../api/types";
import { useCogsModel } from "../hooks/useCogsModel";

function formatCurrencyCents(value: number): string {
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

function formatCurrencyFromCentsDecimal(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  return (value / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

type ItemSortKey =
  | "cogsItemName"
  | "cogsItemCategory"
  | "qtySold"
  | "salesCents"
  | "cogsCents"
  | "foodCostPct"
  | "avgSalesCents"
  | "avgCostCents"
  | "grossMarginCents"
  | "grossMarginPct";

const ITEM_SORT_DEFAULT_DIRECTION: Record<ItemSortKey, "asc" | "desc"> = {
  cogsItemName: "asc",
  cogsItemCategory: "asc",
  qtySold: "desc",
  salesCents: "desc",
  cogsCents: "desc",
  foodCostPct: "desc",
  avgSalesCents: "desc",
  avgCostCents: "desc",
  grossMarginCents: "desc",
  grossMarginPct: "desc",
};

function compareNullableNumber(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function sortIndicator(
  activeKey: ItemSortKey,
  activeDirection: "asc" | "desc",
  key: ItemSortKey,
): string {
  if (activeKey !== key) return "";
  return activeDirection === "asc" ? " ↑" : " ↓";
}

export default function CogsModelDashboard() {
  const {
    brands,
    selectedBrandKey,
    loadingBrands,
    brandError,
    headerBrandLabel,
    storeOptions,
    selectedStoreIdNum,
    selectedStoreLabel,
    loadingStores,
    storesError,
    startDate,
    endDate,
    sourceSystem,
    storeDay,
    detailStoreIdNum,
    storeItems,
    loadingStoreItems,
    storeItemsError,
    filteredCogsItems,
    loadingCogsItems,
    cogsItemsError,
    itemSearch,
    selectedCogsItem,
    selectedCogsItemId,
    reviewCandidates,
    mappedRows,
    loadingMappedRows,
    loadingData,
    dataError,
    costDraft,
    savingMappingDecision,
    savingCost,
    resettingMappings,
    actionMessage,
    actionError,
    resetConfirmText,
    setStartDate,
    setEndDate,
    setSourceSystem,
    setSelectedStoreIdNum,
    setCostDraft,
    setItemSearch,
    setSelectedCogsItemId,
    onSelectBrand,
    refreshData,
    onSelectStoreForItems,
    onApproveCandidate,
    onRejectCandidate,
    onDisapproveMapping,
    onResetMappings,
    onSaveCost,
  } = useCogsModel();

  const [itemSortKey, setItemSortKey] = useState<ItemSortKey>("salesCents");
  const [itemSortDirection, setItemSortDirection] = useState<"asc" | "desc">(
    "desc",
  );
  const [reviewTab, setReviewTab] = useState<"revenue" | "zero">("revenue");
  const [resetInput, setResetInput] = useState("");

  const sortedStoreItemRows = useMemo(() => {
    const rows = [...(storeItems?.rows ?? [])];
    rows.sort((a, b) => {
      let comparison = 0;

      switch (itemSortKey) {
        case "cogsItemName":
          comparison = a.cogsItemName.localeCompare(b.cogsItemName);
          break;
        case "cogsItemCategory":
          comparison = (a.cogsItemCategory ?? "").localeCompare(
            b.cogsItemCategory ?? "",
          );
          break;
        case "qtySold":
          comparison = a.qtySold - b.qtySold;
          break;
        case "salesCents":
          comparison = a.salesCents - b.salesCents;
          break;
        case "cogsCents":
          comparison = a.cogsCents - b.cogsCents;
          break;
        case "foodCostPct":
          comparison = compareNullableNumber(a.foodCostPct, b.foodCostPct);
          break;
        case "avgSalesCents":
          comparison = compareNullableNumber(a.avgSalesCents, b.avgSalesCents);
          break;
        case "avgCostCents":
          comparison = compareNullableNumber(a.avgCostCents, b.avgCostCents);
          break;
        case "grossMarginCents":
          comparison = a.grossMarginCents - b.grossMarginCents;
          break;
        case "grossMarginPct":
          comparison = compareNullableNumber(
            a.grossMarginPct,
            b.grossMarginPct,
          );
          break;
      }

      if (comparison === 0) {
        comparison = a.cogsItemName.localeCompare(b.cogsItemName);
      }

      return itemSortDirection === "asc" ? comparison : comparison * -1;
    });

    return rows;
  }, [itemSortDirection, itemSortKey, storeItems?.rows]);

  const reviewBuckets = useMemo(() => {
    const revenue = reviewCandidates.filter((row) => !row.isZeroSales);
    const zero = reviewCandidates.filter((row) => row.isZeroSales);
    return { revenue, zero };
  }, [reviewCandidates]);

  const activeReviewRows =
    reviewTab === "revenue" ? reviewBuckets.revenue : reviewBuckets.zero;

  const onSortItems = (key: ItemSortKey) => {
    if (itemSortKey === key) {
      setItemSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }

    setItemSortKey(key);
    setItemSortDirection(ITEM_SORT_DEFAULT_DIRECTION[key]);
  };

  const renderSortHeader = (
    label: string,
    key: ItemSortKey,
    align: "start" | "end" = "start",
  ) => (
    <button
      type="button"
      className={`btn btn-link p-0 text-decoration-none fw-semibold ${
        align === "end" ? "w-100 text-end" : ""
      }`}
      onClick={() => onSortItems(key)}
    >
      {label}
      {sortIndicator(itemSortKey, itemSortDirection, key)}
    </button>
  );

  const canRunReset =
    resetInput.trim().toUpperCase() === resetConfirmText.toUpperCase();

  return (
    <Fragment>
      <Seo title="COGS Model" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">COGS Model</h1>
          <div className="text-muted fs-13">
            Guided one-by-one mapping review, costs, and food-cost metrics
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
                onChange={(e) => onSelectBrand(e.target.value)}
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
              <div className="fw-semibold">{headerBrandLabel}</div>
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

          <div style={{ minWidth: 220 }}>
            <Form.Label className="text-muted mb-1">Store Filter</Form.Label>
            <Form.Select
              value={selectedStoreIdNum ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                if (!raw) {
                  setSelectedStoreIdNum(null);
                  return;
                }
                const n = Number.parseInt(raw, 10);
                setSelectedStoreIdNum(Number.isFinite(n) && n > 0 ? n : null);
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

          <div style={{ minWidth: 220 }}>
            <Form.Label className="text-muted mb-1">Source System</Form.Label>
            <Form.Control
              value={sourceSystem}
              onChange={(e) => setSourceSystem(e.target.value)}
              placeholder="plum_items_latest"
            />
          </div>

          <div className="ms-auto d-flex align-items-center gap-2">
            <Badge bg="light" text="dark">
              {selectedStoreLabel}
            </Badge>
            <Button
              type="button"
              onClick={() => void refreshData()}
              disabled={loadingData}
            >
              {loadingData ? "Loading..." : "Refresh"}
            </Button>
          </div>
        </Card.Body>
      </Card>

      {brandError ? <Alert variant="danger">{brandError}</Alert> : null}
      {storesError ? <Alert variant="danger">{storesError}</Alert> : null}
      {cogsItemsError ? <Alert variant="danger">{cogsItemsError}</Alert> : null}
      {dataError ? <Alert variant="danger">{dataError}</Alert> : null}
      {storeItemsError ? (
        <Alert variant="danger">{storeItemsError}</Alert>
      ) : null}
      {actionError ? <Alert variant="danger">{actionError}</Alert> : null}
      {actionMessage ? <Alert variant="success">{actionMessage}</Alert> : null}

      {loadingData ? (
        <Card className="custom-card mb-4">
          <Card.Body className="text-center py-5">
            <Spinner animation="border" />
            <div className="text-muted mt-2">Loading COGS data...</div>
          </Card.Body>
        </Card>
      ) : null}

      <Card className="custom-card mb-4">
        <Card.Header>
          <Card.Title className="mb-0">Admin Reset</Card.Title>
        </Card.Header>
        <Card.Body>
          <div className="text-muted mb-2">
            Removes all existing mappings and purges mapped COGS fact rows for
            the current brand/source. Requires <code>rusty.plum.admin</code>{" "}
            capability.
          </div>
          <Row className="g-2 align-items-end">
            <Col md={6} lg={4}>
              <Form.Label className="mb-1">
                Type {resetConfirmText} to enable
              </Form.Label>
              <Form.Control
                value={resetInput}
                onChange={(e) => setResetInput(e.target.value)}
                placeholder={resetConfirmText}
              />
            </Col>
            <Col md="auto">
              <Button
                variant="danger"
                onClick={() => void onResetMappings()}
                disabled={!canRunReset || resettingMappings}
              >
                {resettingMappings
                  ? "Resetting..."
                  : "Reset Mappings + COGS Facts"}
              </Button>
            </Col>
          </Row>
        </Card.Body>
      </Card>

      <Card className="custom-card mb-4">
        <Card.Header>
          <Card.Title className="mb-0">Direct Mapping Review</Card.Title>
        </Card.Header>
        <Card.Body>
          <Row className="g-3 align-items-end mb-3">
            <Col lg={4}>
              <Form.Label className="mb-1">Recipe Search</Form.Label>
              <Form.Control
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Search name, category, or COGS ID"
              />
            </Col>
            <Col lg={8}>
              <Form.Label className="mb-1">
                Selected Recipe Menu Item
              </Form.Label>
              <Form.Select
                value={selectedCogsItemId ?? ""}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = Number.parseInt(raw, 10);
                  setSelectedCogsItemId(
                    Number.isFinite(parsed) && parsed > 0 ? parsed : null,
                  );
                }}
                disabled={loadingCogsItems}
              >
                <option value="">
                  {loadingCogsItems ? "Loading items..." : "Select recipe item"}
                </option>
                {filteredCogsItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.canonicalName} #{item.id}
                    {item.category
                      ? ` [menuItemCategoryID: ${item.category}]`
                      : ""}
                  </option>
                ))}
              </Form.Select>
            </Col>
          </Row>

          {selectedCogsItem ? (
            <div className="mb-3 text-muted">
              Mapping target: <strong>{selectedCogsItem.canonicalName}</strong>{" "}
              <span className="text-muted">#{selectedCogsItem.id}</span>
              {selectedCogsItem.category
                ? ` · menuItemCategoryID: ${selectedCogsItem.category}`
                : ""}
            </div>
          ) : (
            <Alert variant="warning" className="mb-3">
              Select a recipe menu item before approving candidates.
            </Alert>
          )}

          <div className="d-flex gap-2 mb-3 flex-wrap">
            <Button
              variant={reviewTab === "revenue" ? "primary" : "outline-primary"}
              onClick={() => setReviewTab("revenue")}
            >
              Revenue Candidates ({reviewBuckets.revenue.length})
            </Button>
            <Button
              variant={reviewTab === "zero" ? "secondary" : "outline-secondary"}
              onClick={() => setReviewTab("zero")}
            >
              Zero-Sales / Modifier-like ({reviewBuckets.zero.length})
            </Button>
          </div>

          <Table responsive hover className="mb-0">
            <thead>
              <tr>
                <th>Item ID</th>
                <th>Button Name</th>
                <th className="text-end">Qty</th>
                <th className="text-end">Net Sales</th>
                <th>Seen Window</th>
                <th>ID Reuse Risk</th>
                <th className="text-end">Actions</th>
              </tr>
            </thead>
            <tbody>
              {activeReviewRows.map((row) => (
                <tr key={`${row.itemId}-${row.buttonNameNorm}`}>
                  <td>{row.itemId}</td>
                  <td>{row.buttonNameNorm}</td>
                  <td className="text-end">
                    {row.totalQtySold.toLocaleString("en-US")}
                  </td>
                  <td className="text-end">
                    {formatCurrencyCents(row.totalNetSalesCents)}
                  </td>
                  <td>
                    {row.firstSeenDate} to {row.lastSeenDate}
                  </td>
                  <td>
                    {row.distinctButtonCountForItemId > 1 ? (
                      <Badge bg="warning" text="dark">
                        {row.distinctButtonCountForItemId} buttons for same
                        item_id
                      </Badge>
                    ) : (
                      <Badge bg="success">single button</Badge>
                    )}
                  </td>
                  <td className="text-end">
                    <div className="d-inline-flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => void onApproveCandidate(row)}
                        disabled={savingMappingDecision || !selectedCogsItemId}
                      >
                        Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline-danger"
                        onClick={() => void onRejectCandidate(row)}
                        disabled={savingMappingDecision}
                      >
                        Reject
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {activeReviewRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center text-muted py-3">
                    No candidates in this tab for current filters.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </Table>
        </Card.Body>
      </Card>

      <Card className="custom-card mb-4">
        <Card.Header>
          <Card.Title className="mb-0">
            Current Mappings For Selected Recipe
          </Card.Title>
        </Card.Header>
        <Card.Body className="p-0">
          {loadingMappedRows ? (
            <div className="text-center py-4">
              <Spinner animation="border" size="sm" />
              <div className="text-muted mt-2">Loading mapped rows...</div>
            </div>
          ) : (
            <Table responsive hover className="mb-0">
              <thead>
                <tr>
                  <th>Item ID</th>
                  <th>Button Name</th>
                  <th className="text-end">Qty</th>
                  <th className="text-end">Net Sales</th>
                  <th>Updated</th>
                  <th className="text-end">Actions</th>
                </tr>
              </thead>
              <tbody>
                {mappedRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.itemId ?? "-"}</td>
                    <td>{row.buttonNameNorm}</td>
                    <td className="text-end">
                      {row.totalQtySold.toLocaleString("en-US")}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.totalNetSalesCents)}
                    </td>
                    <td>{row.updatedAt}</td>
                    <td className="text-end">
                      <Button
                        size="sm"
                        variant="outline-danger"
                        onClick={() => void onDisapproveMapping(row)}
                        disabled={savingMappingDecision}
                      >
                        Disapprove
                      </Button>
                    </td>
                  </tr>
                ))}
                {mappedRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center text-muted py-3">
                      {selectedCogsItemId
                        ? "No approved mappings for selected recipe item."
                        : "Select a recipe item to view current mappings."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </Table>
          )}
        </Card.Body>
      </Card>

      {storeDay ? (
        <Row className="mb-4">
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">Qty Sold</div>
                <div className="fw-semibold fs-22">
                  {storeDay.summary.qtySold.toLocaleString("en-US")}
                </div>
              </Card.Body>
            </Card>
          </Col>
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">Sales</div>
                <div className="fw-semibold fs-22">
                  {formatCurrencyCents(storeDay.summary.salesCents)}
                </div>
              </Card.Body>
            </Card>
          </Col>
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">COGS</div>
                <div className="fw-semibold fs-22">
                  {formatCurrencyCents(storeDay.summary.cogsCents)}
                </div>
              </Card.Body>
            </Card>
          </Col>
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">Food Cost %</div>
                <div className="fw-semibold fs-22">
                  {formatPercent(storeDay.summary.foodCostPct)}
                </div>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      ) : null}

      <Row className="mb-4">
        <Col xl={6} className="mb-3">
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">By Store</Card.Title>
            </Card.Header>
            <Card.Body className="p-0">
              <Table className="mb-0" responsive hover>
                <thead>
                  <tr>
                    <th>Store</th>
                    <th className="text-end">Sales</th>
                    <th className="text-end">COGS</th>
                    <th className="text-end">Food Cost %</th>
                  </tr>
                </thead>
                <tbody>
                  {(storeDay?.byStore ?? []).map((row) => (
                    <tr
                      key={row.storeId}
                      className={
                        detailStoreIdNum === row.storeIdNum
                          ? "table-active"
                          : ""
                      }
                    >
                      <td>
                        <button
                          type="button"
                          className="btn btn-link p-0 text-start"
                          onClick={() => onSelectStoreForItems(row.storeIdNum)}
                        >
                          {row.storeName}{" "}
                          <span className="text-muted">#{row.storeIdNum}</span>
                        </button>
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(row.salesCents)}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(row.cogsCents)}
                      </td>
                      <td className="text-end">
                        {formatPercent(row.foodCostPct)}
                      </td>
                    </tr>
                  ))}
                  {(storeDay?.byStore ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-center text-muted py-3">
                        No rows
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
            </Card.Body>
          </Card>
        </Col>

        <Col xl={6} className="mb-3">
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">By Day</Card.Title>
            </Card.Header>
            <Card.Body className="p-0">
              <Table className="mb-0" responsive hover>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th className="text-end">Sales</th>
                    <th className="text-end">COGS</th>
                    <th className="text-end">Food Cost %</th>
                  </tr>
                </thead>
                <tbody>
                  {(storeDay?.byDay ?? []).map((row) => (
                    <tr key={row.businessDate}>
                      <td>{row.businessDate}</td>
                      <td className="text-end">
                        {formatCurrencyCents(row.salesCents)}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(row.cogsCents)}
                      </td>
                      <td className="text-end">
                        {formatPercent(row.foodCostPct)}
                      </td>
                    </tr>
                  ))}
                  {(storeDay?.byDay ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-center text-muted py-3">
                        No rows
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Card className="custom-card mb-4">
        <Card.Header className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
          <Card.Title className="mb-0">Mapped Item Breakdown</Card.Title>
          <div className="text-muted fs-12">
            Click a store in By Store to load item-level metrics
          </div>
        </Card.Header>
        <Card.Body className="p-0">
          {loadingStoreItems ? (
            <div className="text-center py-4">
              <Spinner animation="border" size="sm" />
              <div className="text-muted mt-2">Loading item breakdown...</div>
            </div>
          ) : (
            <Table className="mb-0" responsive hover>
              <thead>
                <tr>
                  <th>{renderSortHeader("Item", "cogsItemName")}</th>
                  <th>{renderSortHeader("Category", "cogsItemCategory")}</th>
                  <th className="text-end">
                    {renderSortHeader("Qty", "qtySold", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Sales", "salesCents", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("COGS", "cogsCents", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Food Cost %", "foodCostPct", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Avg Sale / Unit",
                      "avgSalesCents",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Avg Cost / Unit", "avgCostCents", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Gross Margin",
                      "grossMarginCents",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Margin %", "grossMarginPct", "end")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedStoreItemRows.map((row: CogsStoreItemRow) => (
                  <tr key={`${row.storeId}-${row.cogsItemId}`}>
                    <td>
                      {row.cogsItemName}{" "}
                      <span className="text-muted">#{row.cogsItemId}</span>
                    </td>
                    <td>{row.cogsItemCategory ?? "-"}</td>
                    <td className="text-end">
                      {row.qtySold.toLocaleString("en-US")}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.salesCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.cogsCents)}
                    </td>
                    <td className="text-end">
                      {formatPercent(row.foodCostPct)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyFromCentsDecimal(row.avgSalesCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyFromCentsDecimal(row.avgCostCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.grossMarginCents)}
                    </td>
                    <td className="text-end">
                      {formatPercent(row.grossMarginPct)}
                    </td>
                  </tr>
                ))}
                {sortedStoreItemRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="text-center text-muted py-3">
                      {detailStoreIdNum
                        ? "No mapped item rows for this store and date range."
                        : "Select a store to see mapped item-level details."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </Table>
          )}
        </Card.Body>
      </Card>

      <Card className="custom-card mb-4">
        <Card.Header>
          <Card.Title className="mb-0">Save Cost Version</Card.Title>
        </Card.Header>
        <Card.Body>
          <Form>
            <Row className="g-3">
              <Col md={6}>
                <Form.Label>Store Scope (optional)</Form.Label>
                <Form.Control
                  value={costDraft.storeIdNum}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      storeIdNum: e.target.value,
                    }))
                  }
                  placeholder="blank = brand default"
                />
              </Col>
              <Col md={6}>
                <Form.Label>COGS Item ID</Form.Label>
                <Form.Control
                  value={costDraft.cogsItemId}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      cogsItemId: e.target.value,
                    }))
                  }
                  placeholder="required"
                />
              </Col>
              <Col md={6}>
                <Form.Label>Cost (cents)</Form.Label>
                <Form.Control
                  value={costDraft.costCents}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      costCents: e.target.value,
                    }))
                  }
                  placeholder="e.g. 278"
                />
              </Col>
              <Col md={6}>
                <Form.Label>Effective Start</Form.Label>
                <Form.Control
                  type="date"
                  value={costDraft.effectiveStart}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      effectiveStart: e.target.value,
                    }))
                  }
                />
              </Col>
              <Col md={6}>
                <Form.Label>Source</Form.Label>
                <Form.Control
                  value={costDraft.source}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      source: e.target.value,
                    }))
                  }
                  placeholder="manual"
                />
              </Col>
              <Col md={6}>
                <Form.Label>Notes</Form.Label>
                <Form.Control
                  value={costDraft.notes}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      notes: e.target.value,
                    }))
                  }
                  placeholder="optional"
                />
              </Col>
            </Row>

            <div className="mt-3">
              <Button
                type="button"
                onClick={() => void onSaveCost()}
                disabled={
                  savingCost ||
                  !costDraft.cogsItemId.trim() ||
                  !costDraft.costCents.trim() ||
                  !costDraft.effectiveStart.trim()
                }
              >
                {savingCost ? "Saving..." : "Save Cost Version"}
              </Button>
            </div>
          </Form>
        </Card.Body>
      </Card>
    </Fragment>
  );
}
