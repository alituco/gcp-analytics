import React, { useState } from "react";
import { Card, Table, Badge, Collapse } from "react-bootstrap";
import type { StoreGroup, Store } from "../types";

interface StoreTableProps {
  storeGroups: StoreGroup[];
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

function StoreRow({ store }: { store: Store }) {
  return (
    <tr className="store-row">
      <td className="ps-5">
        <div className="d-flex align-items-center">
          <span className="fw-medium">{store.storeName}</span>
          <Badge
            bg="secondary"
            className="ms-2 opacity-50"
            style={{ fontSize: "10px" }}
          >
            {store.storeId}
          </Badge>
        </div>
        <small className="text-muted">
          {store.city}, {store.state}
        </small>
      </td>
      <td>
        <Badge
          bg={store.type === "corporate" ? "primary-transparent" : "success-transparent"}
          className="text-capitalize"
        >
          {store.region}
        </Badge>
      </td>
      <td className="text-end fw-medium">{formatCurrency(store.weeklySales)}</td>
      <td className="text-end">
        <ChangeIndicator value={store.salesChangePercent} />
      </td>
      <td className="text-end fw-medium">{formatNumber(store.weeklyTraffic)}</td>
      <td className="text-end">
        <ChangeIndicator value={store.trafficChangePercent} />
      </td>
      <td></td>
    </tr>
  );
}

function GroupRow({ group }: { group: StoreGroup }) {
  const [isExpanded, setIsExpanded] = useState(false);

  const bgColor = group.type === "corporate" ? "rgba(139, 92, 246, 0.08)" : "rgba(16, 185, 129, 0.08)";
  const iconColor = group.type === "corporate" ? "#8b5cf6" : "#10b981";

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
        <td>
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
              {group.label} ({group.stores.length})
            </span>
          </div>
        </td>
        <td>
          <Badge bg="primary-transparent">All Regions</Badge>
        </td>
        <td className="text-end fw-semibold">
          {formatCurrency(group.totalSales)}
        </td>
        <td className="text-end">
          <ChangeIndicator value={group.salesChangePercent} />
        </td>
        <td className="text-end fw-semibold">
          {formatNumber(group.totalTraffic)}
        </td>
        <td className="text-end">
          <ChangeIndicator value={group.trafficChangePercent} />
        </td>
        <td className="text-muted fs-12">Click to expand</td>
      </tr>
      <tr>
        <td colSpan={7} className="p-0 border-0">
          <Collapse in={isExpanded}>
            <div>
              <Table className="mb-0 nested-table" hover>
                <tbody>
                  {group.stores.map((store) => (
                    <StoreRow key={store.storeId} store={store} />
                  ))}
                </tbody>
              </Table>
            </div>
          </Collapse>
        </td>
      </tr>
    </>
  );
}

export default function StoreTable({ storeGroups }: StoreTableProps) {
  return (
    <Card className="custom-card">
      <Card.Body className="p-0">
        <div className="table-responsive">
          <Table className="mb-0 store-table" hover>
            <thead>
              <tr>
                <th className="py-3 ps-4">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Store <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th className="py-3">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Region
                  </span>
                </th>
                <th className="py-3 text-end">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Sales <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th className="py-3 text-end">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Sales % <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th className="py-3 text-end">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Traffic <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th className="py-3 text-end">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Traffic % <i className="ri-arrow-up-down-line ms-1"></i>
                  </span>
                </th>
                <th className="py-3">
                  <span className="text-muted fs-11 text-uppercase fw-semibold">
                    Action
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {storeGroups.map((group) => (
                <GroupRow key={group.type} group={group} />
              ))}
            </tbody>
          </Table>
        </div>
      </Card.Body>
    </Card>
  );
}
