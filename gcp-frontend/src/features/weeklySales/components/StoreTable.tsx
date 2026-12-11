import React, { useState, useMemo } from "react";
import {
  Card,
  Table,
  Badge,
  Collapse,
  Button,
  ButtonGroup,
} from "react-bootstrap";
import Link from "next/link";
import type { StoreGroup, Store, StoreViewFilter } from "../types";
import type { AnalyticsBrand } from "@/src/lib/api/analyticsBrands";
import { weeklyTotals } from "../weeklyTotals";

interface StoreTableProps {
  storeGroups: StoreGroup[];
  brandKey: AnalyticsBrand;
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function ChangeIndicator({ value }: { value: number }) {
  if (!Number.isFinite(value)) return <span>—</span>;
  const isPositive = value >= 0;
  return (
    <span
      className={`d-inline-flex align-items-center ${
        isPositive ? "text-success" : "text-danger"
      }`}
    >
      <i
        className={`ri-arrow-${isPositive ? "up" : "down"}-s-line fs-14 me-1`}
      ></i>
      <span className="fw-medium">
        {isPositive ? "+" : ""}
        {value.toFixed(1)}%
      </span>
    </span>
  );
}

// Column widths for consistent alignment
const COL_WIDTHS = {
  store: "30%",
  region: "12%",
  sales: "14%",
  salesPercent: "12%",
  traffic: "12%",
  trafficPercent: "10%",
  action: "10%",
};

function StoreRow({
  store,
  brandKey,
}: {
  store: Store;
  brandKey: AnalyticsBrand;
}) {
  return (
    <tr className="store-row">
      <td style={{ width: COL_WIDTHS.store, paddingLeft: "48px" }}>
        <div className="d-flex align-items-center">
          <span className="fw-medium">{store.storeName}</span>
          <Badge
            bg="secondary"
            className="ms-2 opacity-50"
            style={{ fontSize: "10px" }}
          >
            {store.storeId}
          </Badge>
          {store.isComp && (
            <Badge
              bg="info-transparent"
              className="ms-2"
              style={{ fontSize: "9px" }}
            >
              COMP
            </Badge>
          )}
        </div>
        {store.city || store.state ? (
          <small className="text-muted">
            {[store.city, store.state].filter(Boolean).join(", ")}
          </small>
        ) : null}
      </td>
      <td style={{ width: COL_WIDTHS.region }}>
        <Badge
          bg={
            store.type === "corporate"
              ? "primary-transparent"
              : "success-transparent"
          }
          className="text-capitalize"
        >
          {store.region}
        </Badge>
      </td>
      <td style={{ width: COL_WIDTHS.sales }} className="text-end fw-medium">
        {store.reported === false ? "—" : formatCurrency(store.weeklySales)}
      </td>
      <td style={{ width: COL_WIDTHS.salesPercent }} className="text-end">
        <ChangeIndicator value={store.salesChangePercent} />
      </td>
      <td style={{ width: COL_WIDTHS.traffic }} className="text-end fw-medium">
        {store.reported === false ? "—" : formatNumber(store.weeklyTraffic)}
      </td>
      <td style={{ width: COL_WIDTHS.trafficPercent }} className="text-end">
        <ChangeIndicator value={store.trafficChangePercent} />
      </td>
      <td style={{ width: COL_WIDTHS.action }}>
        <Link
          href={`/app/analytics/store/${store.storeId}?brand=${brandKey}`}
          passHref
          legacyBehavior
        >
          <Button
            as="a"
            variant="outline-primary"
            size="sm"
            className="py-1 px-2"
            style={{ fontSize: "11px" }}
          >
            More Details
          </Button>
        </Link>
      </td>
    </tr>
  );
}

function GroupRow({
  group,
  viewFilter,
  brandKey,
}: {
  group: StoreGroup;
  viewFilter: StoreViewFilter;
  brandKey: AnalyticsBrand;
}) {
  const [isExpanded, setIsExpanded] = useState(false);

  const bgColor =
    group.type === "corporate"
      ? "rgba(139, 92, 246, 0.08)"
      : "rgba(16, 185, 129, 0.08)";
  const iconColor = group.type === "corporate" ? "#8b5cf6" : "#10b981";

  // Filter stores based on view filter
  const filteredStores = useMemo(() => {
    if (viewFilter === "comp") {
      return group.stores.filter((s) => s.isComp);
    }
    return group.stores;
  }, [group.stores, viewFilter]);

  // Recalculate totals for filtered stores
  const totals = useMemo(
    () => weeklyTotals(filteredStores, brandKey === "mooyah"),
    [filteredStores, brandKey],
  );
  const comparisonTitle =
    brandKey === "mooyah"
      ? `${totals.matchedCompStores} matched comp ${totals.matchedCompStores === 1 ? "store" : "stores"}`
      : undefined;

  if (filteredStores.length === 0) return null;

  return (
    <>
      <tr
        className="group-row"
        style={{
          backgroundColor: bgColor,
          cursor: "pointer",
        }}
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <td style={{ width: COL_WIDTHS.store }}>
          <div className="d-flex align-items-center">
            <i
              className={`ri-arrow-${isExpanded ? "down" : "right"}-s-line fs-18 me-2`}
              style={{ color: iconColor }}
            ></i>
            <i
              className={`ri-${
                group.type === "corporate" ? "building-line" : "store-2-line"
              } fs-16 me-2`}
              style={{ color: iconColor }}
            ></i>
            <span className="fw-semibold">
              {group.label} ({filteredStores.length})
            </span>
          </div>
        </td>
        <td style={{ width: COL_WIDTHS.region }}>
          <Badge bg="primary-transparent">All Regions</Badge>
        </td>
        <td
          style={{ width: COL_WIDTHS.sales }}
          className="text-end fw-semibold"
        >
          {formatCurrency(totals.totalSales)}
        </td>
        <td
          style={{ width: COL_WIDTHS.salesPercent }}
          className="text-end"
          title={comparisonTitle}
        >
          <ChangeIndicator value={totals.salesChangePercent} />
        </td>
        <td
          style={{ width: COL_WIDTHS.traffic }}
          className="text-end fw-semibold"
        >
          {formatNumber(totals.totalTraffic)}
        </td>
        <td
          style={{ width: COL_WIDTHS.trafficPercent }}
          className="text-end"
          title={comparisonTitle}
        >
          <ChangeIndicator value={totals.trafficChangePercent} />
        </td>
        <td style={{ width: COL_WIDTHS.action }} className="text-muted fs-12">
          Click to expand
        </td>
      </tr>
      {isExpanded &&
        filteredStores.map((store) => (
          <StoreRow key={store.storeId} store={store} brandKey={brandKey} />
        ))}
    </>
  );
}

export default function StoreTable({ storeGroups, brandKey }: StoreTableProps) {
  const [viewFilter, setViewFilter] = useState<StoreViewFilter>("system");

  // Count comp stores
  const compStoreCount = useMemo(() => {
    return storeGroups.reduce(
      (sum, group) => sum + group.stores.filter((s) => s.isComp).length,
      0,
    );
  }, [storeGroups]);

  const totalStoreCount = useMemo(() => {
    return storeGroups.reduce((sum, group) => sum + group.stores.length, 0);
  }, [storeGroups]);

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex justify-content-between align-items-center flex-wrap gap-3">
        <Card.Title className="mb-0 fs-15">Store Performance</Card.Title>
        <div className="d-flex align-items-center gap-3 flex-wrap">
          <div className="d-flex align-items-center gap-2">
            <span className="text-muted fs-12">View:</span>
            <ButtonGroup size="sm">
              <Button
                variant={
                  viewFilter === "system" ? "primary" : "outline-secondary"
                }
                onClick={() => setViewFilter("system")}
                className="px-3 py-1"
                style={{ fontSize: "11px" }}
              >
                System-Wide ({totalStoreCount})
              </Button>
              <Button
                variant={
                  viewFilter === "comp" ? "primary" : "outline-secondary"
                }
                onClick={() => setViewFilter("comp")}
                className="px-3 py-1"
                style={{ fontSize: "11px" }}
              >
                Comp Stores ({compStoreCount})
              </Button>
            </ButtonGroup>
          </div>
        </div>
      </Card.Header>
      <Card.Body className="p-0">
        <div className="table-responsive">
          <Table
            className="mb-0 store-table"
            hover
            style={{ tableLayout: "fixed" }}
          >
            <thead>
              <tr>
                <th style={{ width: COL_WIDTHS.store }} className="py-3 ps-4">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Store <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th style={{ width: COL_WIDTHS.region }} className="py-3">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Region
                  </span>
                </th>
                <th
                  style={{ width: COL_WIDTHS.sales }}
                  className="py-3 text-end"
                >
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Sales <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th
                  style={{ width: COL_WIDTHS.salesPercent }}
                  className="py-3 text-end"
                >
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    {brandKey === "mooyah" ? "Comp Sales %" : "Sales %"}{" "}
                    <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th
                  style={{ width: COL_WIDTHS.traffic }}
                  className="py-3 text-end"
                >
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Traffic <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th
                  style={{ width: COL_WIDTHS.trafficPercent }}
                  className="py-3 text-end"
                >
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    {brandKey === "mooyah" ? "Comp Traffic %" : "Traffic %"}{" "}
                    <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th style={{ width: COL_WIDTHS.action }} className="py-3">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Action
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {storeGroups.map((group) => (
                <GroupRow
                  key={group.type}
                  group={group}
                  viewFilter={viewFilter}
                  brandKey={brandKey}
                />
              ))}
            </tbody>
          </Table>
        </div>
      </Card.Body>
    </Card>
  );
}
