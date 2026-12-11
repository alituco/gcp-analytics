import React, { useMemo, useState } from "react";
import { Card, OverlayTrigger, Table, Tooltip } from "react-bootstrap";
import type { SegmentRow } from "../types";
import { formatRevCenterLabel } from "../revCenters";
import {
  RUSTY_REV_CENTER_HIERARCHY,
  getHierarchyLabel,
  getHierarchyTooltip,
  type RevCenterHierarchyConfig,
} from "../data/revCenterHierarchy";

interface SegmentTableProps {
  data: SegmentRow[];
  title?: string;
  showComparison?: boolean;
  hierarchy?: RevCenterHierarchyConfig;
  coverageNote?: string;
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

function RevenueCenterLabel({
  hierarchy,
  revCenterId,
  label,
}: {
  hierarchy: RevCenterHierarchyConfig;
  revCenterId: string;
  label: string;
}) {
  const tooltip = getHierarchyTooltip(hierarchy, revCenterId);
  if (!tooltip) return <>{label}</>;

  const tooltipId = `rev-center-${revCenterId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  return (
    <OverlayTrigger
      placement="top"
      overlay={
        <Tooltip className="daily-sales-rev-center-tooltip" id={tooltipId}>
          {tooltip}
        </Tooltip>
      }
    >
      <span
        className="d-inline-flex align-items-center gap-1"
        role="note"
        tabIndex={0}
        aria-label={`${label}. ${tooltip}`}
      >
        <span>{label}</span>
        <i className="ri-information-line text-muted" aria-hidden="true" />
      </span>
    </OverlayTrigger>
  );
}

export default function SegmentTable({
  data,
  title = "Segment Breakdown",
  showComparison = true,
  hierarchy = RUSTY_REV_CENTER_HIERARCHY,
  coverageNote,
}: SegmentTableProps) {
  const showRevCenter = data.some((row) => row.revCenterId);
  const showCompSalesColumn = showComparison && !showRevCenter;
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
          label: getHierarchyLabel(hierarchy, revCenterId),
        };
      });

    const byRevCenterId = new Map(
      leaves.map((row) => [row.revCenterId, row] as const),
    );
    const handledRevCenterIds = new Set<string>();
    const groups: RevCenterGroupRow[] = [];

    hierarchy.rootNodes.forEach((rootNode) => {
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
          hierarchy.unmatchedLabel ?? "No Data",
          "#6b7280",
          unmatchedLeaves,
        ),
      );
    }

    return groups;
  }, [data, hierarchy, showRevCenter]);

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
        {coverageNote && (
          <p className="text-muted fs-12 mb-2">{coverageNote}</p>
        )}
        <div className="daily-sales-segment-table__desktop">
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
                  <th className="text-muted fw-medium text-end">
                    Comp Sales %
                  </th>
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
                                      <RevenueCenterLabel
                                        hierarchy={hierarchy}
                                        revCenterId={child.revCenterId}
                                        label={child.label}
                                      />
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
                      <tr
                        key={`${row.segment}-${row.revCenterId ?? "unknown"}`}
                      >
                        <td className="fw-semibold">{label}</td>
                        <td className="text-end">
                          {formatCurrency(row.sales)}
                        </td>
                        <td className="text-end">
                          {formatNumber(row.traffic)}
                        </td>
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
        </div>

        <div className="daily-sales-segment-mobile">
          {showRevCenter
            ? revCenterGroups.map((group) => {
                const isExpanded = expandedGroupIds.includes(group.id);
                return (
                  <div
                    className="daily-sales-segment-mobile__group"
                    key={group.id}
                  >
                    <button
                      type="button"
                      className="daily-sales-segment-mobile__card daily-sales-segment-mobile__card--button"
                      style={{
                        borderColor: withAlpha(group.color, 0.26),
                        backgroundColor: withAlpha(group.color, 0.08),
                      }}
                      onClick={() => toggleGroup(group.id)}
                    >
                      <span className="daily-sales-segment-mobile__topline">
                        <span className="daily-sales-segment-mobile__name-wrap">
                          <i
                            className={`ri-arrow-${isExpanded ? "down" : "right"}-s-line`}
                            style={{ color: group.color }}
                          />
                          <span
                            className="daily-sales-segment-table__dot"
                            style={{ backgroundColor: group.color }}
                          />
                          <span className="daily-sales-segment-mobile__name">
                            {group.label}
                          </span>
                        </span>
                        <span className="daily-sales-segment-mobile__count">
                          {group.children.length}
                        </span>
                      </span>
                      <span className="daily-sales-segment-mobile__metrics">
                        <span>
                          <small>Sales</small>
                          <strong>{formatCurrency(group.sales)}</strong>
                        </span>
                        <span>
                          <small>Traffic</small>
                          <strong>{formatNumber(group.traffic)}</strong>
                        </span>
                        <span>
                          <small>Avg Check</small>
                          <strong>${group.avgCheck.toFixed(2)}</strong>
                        </span>
                      </span>
                    </button>

                    {isExpanded ? (
                      <div className="daily-sales-segment-mobile__children">
                        {group.children.map((child) => (
                          <div
                            className="daily-sales-segment-mobile__child"
                            key={`${group.id}-${child.revCenterId}`}
                          >
                            <div className="daily-sales-segment-mobile__child-name">
                              <span
                                className="daily-sales-segment-table__child-dot"
                                style={{ backgroundColor: group.color }}
                              />
                              <span>
                                <RevenueCenterLabel
                                  hierarchy={hierarchy}
                                  revCenterId={child.revCenterId}
                                  label={child.label}
                                />
                              </span>
                            </div>
                            <div className="daily-sales-segment-mobile__metrics">
                              <span>
                                <small>Sales</small>
                                <strong>{formatCurrency(child.sales)}</strong>
                              </span>
                              <span>
                                <small>Traffic</small>
                                <strong>{formatNumber(child.traffic)}</strong>
                              </span>
                              <span>
                                <small>Avg Check</small>
                                <strong>${child.avgCheck.toFixed(2)}</strong>
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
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
                  <div
                    className="daily-sales-segment-mobile__card"
                    key={`${row.segment}-${row.revCenterId ?? "unknown"}`}
                  >
                    <span className="daily-sales-segment-mobile__topline">
                      <span className="daily-sales-segment-mobile__name">
                        {label}
                      </span>
                      {showCompSalesColumn ? (
                        <span
                          className={`daily-sales-segment-mobile__comp ${showComp ? (isPositive ? "is-positive" : "is-negative") : "is-muted"}`}
                        >
                          {showComp
                            ? `${isPositive ? "+" : ""}${row.compSales.toFixed(1)}%`
                            : "N/A"}
                        </span>
                      ) : null}
                    </span>
                    <span className="daily-sales-segment-mobile__metrics">
                      <span>
                        <small>Sales</small>
                        <strong>{formatCurrency(row.sales)}</strong>
                      </span>
                      <span>
                        <small>Traffic</small>
                        <strong>{formatNumber(row.traffic)}</strong>
                      </span>
                      <span>
                        <small>Avg Check</small>
                        <strong>${row.avgCheck.toFixed(2)}</strong>
                      </span>
                    </span>
                  </div>
                );
              })}
          {showRevCenter && revCenterGroups.length === 0 ? (
            <div className="daily-sales-segment-mobile__empty">
              No rev center data for the selected filters.
            </div>
          ) : null}
        </div>

        <style jsx global>{`
          .daily-sales-segment-mobile {
            display: none;
          }

          @media (max-width: 767.98px) {
            .daily-sales-segment-table__desktop {
              display: none;
            }

            .daily-sales-segment-mobile {
              display: flex;
              flex-direction: column;
              gap: 0.75rem;
              padding: 0.85rem;
            }

            .daily-sales-segment-mobile__group {
              display: flex;
              flex-direction: column;
              gap: 0.5rem;
            }

            .daily-sales-segment-mobile__card,
            .daily-sales-segment-mobile__child {
              background: rgba(255, 255, 255, 0.025);
              border: 1px solid rgba(255, 255, 255, 0.07);
              border-radius: 12px;
              color: inherit;
              display: flex;
              flex-direction: column;
              gap: 0.75rem;
              min-width: 0;
              padding: 0.85rem;
              text-align: left;
              width: 100%;
            }

            .daily-sales-segment-mobile__card--button {
              cursor: pointer;
            }

            .daily-sales-segment-mobile__card--button:focus-visible {
              outline: 2px solid rgba(0, 220, 90, 0.52);
              outline-offset: 2px;
            }

            .daily-sales-segment-mobile__children {
              display: flex;
              flex-direction: column;
              gap: 0.45rem;
              padding-left: 0.45rem;
            }

            .daily-sales-segment-mobile__child {
              background: rgba(15, 23, 42, 0.34);
              gap: 0.62rem;
              padding: 0.72rem 0.78rem;
            }

            .daily-sales-segment-mobile__topline,
            .daily-sales-segment-mobile__name-wrap,
            .daily-sales-segment-mobile__child-name {
              align-items: center;
              display: flex;
              gap: 0.5rem;
              min-width: 0;
            }

            .daily-sales-segment-mobile__topline {
              justify-content: space-between;
            }

            .daily-sales-segment-mobile__name,
            .daily-sales-segment-mobile__child-name span:last-child {
              color: #e9eff7;
              font-size: 0.86rem;
              font-weight: 700;
              letter-spacing: 0;
              line-height: 1.25;
              min-width: 0;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
            }

            .daily-sales-segment-mobile__count,
            .daily-sales-segment-mobile__comp {
              align-items: center;
              background: rgba(255, 255, 255, 0.055);
              border: 1px solid rgba(255, 255, 255, 0.08);
              border-radius: 999px;
              color: #8ca2bd;
              display: inline-flex;
              flex: 0 0 auto;
              font-size: 0.68rem;
              font-weight: 700;
              height: 1.35rem;
              justify-content: center;
              min-width: 1.35rem;
              padding: 0 0.45rem;
            }

            .daily-sales-segment-mobile__comp.is-positive {
              background: rgba(0, 220, 90, 0.1);
              border-color: rgba(0, 220, 90, 0.22);
              color: #00dc5a;
            }

            .daily-sales-segment-mobile__comp.is-negative {
              background: rgba(255, 90, 90, 0.1);
              border-color: rgba(255, 90, 90, 0.22);
              color: #ff6b6b;
            }

            .daily-sales-segment-mobile__metrics {
              display: grid;
              gap: 0.55rem;
              grid-template-columns: repeat(3, minmax(0, 1fr));
            }

            .daily-sales-segment-mobile__metrics span {
              background: rgba(255, 255, 255, 0.025);
              border: 1px solid rgba(255, 255, 255, 0.055);
              border-radius: 10px;
              display: flex;
              flex-direction: column;
              gap: 0.12rem;
              min-width: 0;
              padding: 0.45rem 0.5rem;
            }

            .daily-sales-segment-mobile__metrics small {
              color: #6e829f;
              font-size: 0.62rem;
              font-weight: 600;
              letter-spacing: 0.02em;
              line-height: 1;
              text-transform: uppercase;
            }

            .daily-sales-segment-mobile__metrics strong {
              color: #f4f8ff;
              font-size: 0.82rem;
              font-weight: 700;
              letter-spacing: 0;
              line-height: 1.22;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
            }

            .daily-sales-segment-mobile__empty {
              color: #8ca2bd;
              font-size: 0.82rem;
              padding: 0.5rem;
            }
          }

          @media (max-width: 380px) {
            .daily-sales-segment-mobile__metrics {
              gap: 0.42rem;
            }

            .daily-sales-segment-mobile__metrics span {
              padding: 0.42rem;
            }

            .daily-sales-segment-mobile__metrics strong {
              font-size: 0.76rem;
            }
          }
        `}</style>
      </Card.Body>
    </Card>
  );
}
