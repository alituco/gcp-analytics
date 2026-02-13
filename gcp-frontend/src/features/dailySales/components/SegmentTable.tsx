import React from "react";
import { Card, Table } from "react-bootstrap";
import type { SegmentRow } from "../types";

interface SegmentTableProps {
  data: SegmentRow[];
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

export default function SegmentTable({ data }: SegmentTableProps) {
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">Segment Breakdown</Card.Title>
      </Card.Header>
      <Card.Body className="p-0">
        <Table className="table mb-0 text-nowrap" responsive>
          <thead>
            <tr className="bg-light">
              <th className="text-muted fw-medium">Segment</th>
              <th className="text-muted fw-medium text-end">Sales</th>
              <th className="text-muted fw-medium text-end">Traffic</th>
              <th className="text-muted fw-medium text-end">Avg Check</th>
              <th className="text-muted fw-medium text-end">Comp Sales %</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => {
              const isPositive = row.compSales >= 0;
              const showComp = row.compSales !== null && !isNaN(row.compSales);
              return (
                <tr key={row.segment}>
                  <td className="fw-semibold">{row.segment}</td>
                  <td className="text-end">{formatCurrency(row.sales)}</td>
                  <td className="text-end">{formatNumber(row.traffic)}</td>
                  <td className="text-end">${row.avgCheck.toFixed(2)}</td>
                  <td
                    className={`text-end fw-medium ${showComp ? (isPositive ? "text-success" : "text-danger") : "text-muted"}`}
                  >
                    {showComp
                      ? `${isPositive ? "+" : ""}${row.compSales.toFixed(1)}%`
                      : "N/A"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card.Body>
    </Card>
  );
}
