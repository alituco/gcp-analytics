import React, { useMemo, useState } from "react";
import { Card, Table } from "react-bootstrap";
import type { SegmentRow } from "../types";
import { formatRevCenterLabel } from "../revCenters";
import { ROOT_NODES, getLabelForRevCenter } from "../data/revCenterHierarchy";

interface SegmentTableProps {
  data: SegmentRow[];
  title?: string;
}

const formatCurrency = (value: number): string => {
  if (value >= 1000000) {
    return `$${(value / 1000000).toFixed(2)}M`;
  }
  if (value >= 1000) {
    return `$${(value / 1000).toFixed(0)}K`;
  }
  return `$${value.toFixed(2)}`;
};

const formatNumber = (value: number): string => {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}K`;
  }
  return value.toLocaleString();
};

interface RevCenterLeafRow extends SegmentRow {
  revCenterId: string;
  label: string;
}

interface RevCenterGroupRow {
  id: string;
  label: string;
  color: string;
  children: RevCenterLeafRow[];
  sales: number;
  traffic: number;
  avgCheck: number;
}

function buildRevCenterGroup(
  id: string,
  label: string,
  color: string,
  children: RevCenterLeafRow[],
): RevCenterGroupRow {
  const sortedChildren = [...children].sort((a, b) => b.sales - a.sales);
  const sales = sortedChildren.reduce((sum, row) => sum + row.sales, 0);
  const traffic = sortedChildren.reduce((sum, row) => sum + row.traffic, 0);
  const avgCheck = traffic > 0 ? sales / traffic : 0;

  return {
    id,
    label,
    color,
    children: sortedChildren,
    sales,
    traffic,
    avgCheck,
  };
}

function withAlpha(hexColor: string, alpha: number): string {
  const clean = hexColor.replace("#", "").trim();
  if (clean.length !== 6) {
    return `rgba(107, 114, 128, ${alpha})`;
  }

  const red = Number.parseInt(clean.slice(0, 2), 16);
  const green = Number.parseInt(clean.slice(2, 4), 16);
  const blue = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

export default function SegmentTable({
  data,
  title = "Segment Breakdown",
}: SegmentTableProps) {
  const showRevCenter = data.some((row) => row.revCenterId);
  const showCompSalesColumn = !showRevCenter;
  const [expandedGroupIds, setExpandedGroupIds] = useState<string[]>([]);

  const revCenterGroups = useMemo<RevCenterGroupRow[]>(() => {
    if (!showRevCenter) return [];

    const leaves = data
      .filter((row): row is SegmentRow & { revCenterId: string } =>
        Boolean(row.revCenterId),
      )
      .map((row) => {
        const revCenterId = String(row.revCenterId).trim();
        return {
          ...row,
          revCenterId,
          label: getLabelForRevCenter(revCenterId),
        };
      });

    const byRevCenterId = new Map(
      leaves.map((row) => [row.revCenterId, row] as const),
    );
    const handledRevCenterIds = new Set<string>();
    const groups: RevCenterGroupRow[] = [];

    ROOT_NODES.forEach((rootNode) => {
      const children = (rootNode.childIds ?? [])
        .map((childId) => byRevCenterId.get(childId))
        .filter((row): row is RevCenterLeafRow => Boolean(row));

      if (children.length === 0) {
        return;
      }

      children.forEach((child) => handledRevCenterIds.add(child.revCenterId));
      groups.push(
        buildRevCenterGroup(
          rootNode.id,
          rootNode.label,
          rootNode.color,
          children,
        ),
      );
    });

    const unmatchedLeaves = leaves.filter(
      (row) => !handledRevCenterIds.has(row.revCenterId),
    );
    if (unmatchedLeaves.length > 0) {
      groups.push(
        buildRevCenterGroup(
          "other",
          "Other / Unmapped",
          "#6b7280",
          unmatchedLeaves,
        ),
      );
    }

    return groups;
  }, [data, showRevCenter]);

  const toggleGroup = (groupId: string) => {
    setExpandedGroupIds((prev) =>
      prev.includes(groupId)
        ? prev.filter((id) => id !== groupId)
        : [...prev, groupId],
    );
  };

  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">{title}</Card.Title>
      </Card.Header>
      <Card.Body className="p-0">
        <Table
          className="table mb-0 text-nowrap daily-sales-segment-table"
          responsive
        >
          <thead>
            <tr className="bg-light">
              <th className="text-muted fw-medium">
                {showRevCenter ? "Order Breakdown" : "Segment"}
              </th>
              <th className="text-muted fw-medium text-end">Sales</th>
              <th className="text-muted fw-medium text-end">Traffic</th>
              <th className="text-muted fw-medium text-end">Avg Check</th>
              {showCompSalesColumn ? (
                <th className="text-muted fw-medium text-end">Comp Sales %</th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {showRevCenter
              ? revCenterGroups.map((group) => {
                  const isExpanded = expandedGroupIds.includes(group.id);
                  return (
                    <React.Fragment key={group.id}>
                      <tr
                        className="daily-sales-segment-table__group-row"
                        style={{
                          backgroundColor: withAlpha(group.color, 0.12),
                        }}
                        onClick={() => toggleGroup(group.id)}
                      >
                        <td className="fw-semibold">
                          <div className="d-flex align-items-center">
                            <i
                              className={`ri-arrow-${isExpanded ? "down" : "right"}-s-line fs-18 me-2`}
                              style={{ color: group.color }}
                            ></i>
                            <span
                              className="daily-sales-segment-table__dot me-2"
                              style={{ backgroundColor: group.color }}
                            />
                            <span>
                              {group.label} ({group.children.length})
                            </span>
                          </div>
                        </td>
                        <td className="text-end fw-semibold">
                          {formatCurrency(group.sales)}
                        </td>
                        <td className="text-end fw-semibold">
                          {formatNumber(group.traffic)}
                        </td>
                        <td className="text-end fw-semibold">
                          ${group.avgCheck.toFixed(2)}
                        </td>
                      </tr>
                      {isExpanded
                        ? group.children.map((child) => (
                            <tr
                              className="daily-sales-segment-table__child-row"
                              key={`${group.id}-${child.revCenterId}`}
                            >
                              <td className="ps-4">
                                <div className="d-flex align-items-center">
                                  <span
                                    className="daily-sales-segment-table__child-dot me-2"
                                    style={{ backgroundColor: group.color }}
                                  />
                                  <span className="fw-medium">
                                    {child.label}
                                  </span>
                                </div>
                              </td>
                              <td className="text-end">
                                {formatCurrency(child.sales)}
                              </td>
                              <td className="text-end">
                                {formatNumber(child.traffic)}
                              </td>
                              <td className="text-end">
                                ${child.avgCheck.toFixed(2)}
                              </td>
                            </tr>
                          ))
                        : null}
                    </React.Fragment>
                  );
                })
              : data.map((row) => {
                  const isPositive = row.compSales >= 0;
                  const showComp =
                    row.compSales !== null && !isNaN(row.compSales);
                  const label = formatRevCenterLabel(
                    row.revCenterId,
                    row.segment,
                  );
                  return (
                    <tr key={`${row.segment}-${row.revCenterId ?? "unknown"}`}>
                      <td className="fw-semibold">{label}</td>
                      <td className="text-end">{formatCurrency(row.sales)}</td>
                      <td className="text-end">{formatNumber(row.traffic)}</td>
                      <td className="text-end">${row.avgCheck.toFixed(2)}</td>
                      {showCompSalesColumn ? (
                        <td
                          className={`text-end fw-medium ${showComp ? (isPositive ? "text-success" : "text-danger") : "text-muted"}`}
                        >
                          {showComp
                            ? `${isPositive ? "+" : ""}${row.compSales.toFixed(1)}%`
                            : "N/A"}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
            {showRevCenter && revCenterGroups.length === 0 ? (
              <tr>
                <td className="text-muted" colSpan={4}>
                  No rev center data for the selected filters.
                </td>
              </tr>
            ) : null}
          </tbody>
        </Table>
      </Card.Body>
    </Card>
  );
}
