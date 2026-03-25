import React from "react";
import { Card, Table } from "react-bootstrap";
import type { SegmentRow } from "../types";
import { formatRevCenterLabel } from "../revCenters";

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

export default function SegmentTable({
  data,
  title = "Segment Breakdown",
}: SegmentTableProps) {
  const showRevCenter = data.some((row) => row.revCenterId);
  const showCompSalesColumn = !showRevCenter;

  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">{title}</Card.Title>
      </Card.Header>
      <Card.Body className="p-0">
        <Table className="table mb-0 text-nowrap" responsive>
          <thead>
            <tr className="bg-light">
              <th className="text-muted fw-medium">
                {showRevCenter ? "Rev Center" : "Segment"}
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
            {data.map((row) => {
              const isPositive = row.compSales >= 0;
              const showComp = row.compSales !== null && !isNaN(row.compSales);
              const label = showRevCenter
                ? formatRevCenterLabel(row.revCenterId, row.segment)
                : row.segment;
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
          </tbody>
        </Table>
      </Card.Body>
    </Card>
  );
}
