import React, { useMemo } from "react";
import { Table } from "react-bootstrap";
import type { WidgetConfig } from "../../types";
import { getSampleData } from "../../data/sampleData";

interface TableWidgetProps {
  widget: WidgetConfig;
}

type TableColumn = {
  field: string;
  label: string;
  format?: string;
  width?: number | string;
};

function formatValue(value: unknown, format?: string): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "string") return value;
  if (typeof value !== "number") return String(value);

  switch (format) {
    case "currency":
      if (value >= 1000000) return `$${(value / 1000000).toFixed(2)}M`;
      if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
      return `$${value.toFixed(0)}`;
    case "percent":
      return `${value.toFixed(1)}%`;
    case "compact":
      if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
      if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
      return value.toFixed(0);
    default:
      return value.toLocaleString();
  }
}

export default function TableWidget({ widget }: TableWidgetProps) {
  const { columns, rows } = useMemo(() => {
    const data = getSampleData(widget.dataSource);

    if (!Array.isArray(data)) {
      return { columns: [] as TableColumn[], rows: [] };
    }

    // Use configured columns or auto-generate from data
    const columns: TableColumn[] =
      (widget.tableOptions?.columns as TableColumn[] | undefined) ||
      Object.keys(data[0] || {})
        .slice(0, 5)
        .map((key) => ({
          field: key,
          label:
            key.charAt(0).toUpperCase() +
            key.slice(1).replace(/([A-Z])/g, " $1"),
          format: undefined,
        }));

    // Sort if configured
    let rows = [...data];
    if (widget.tableOptions?.sortBy) {
      const sortField = widget.tableOptions.sortBy;
      const sortDir = widget.tableOptions.sortDirection === "desc" ? -1 : 1;
      rows.sort((a, b) => {
        const aVal = (a as Record<string, unknown>)[sortField];
        const bVal = (b as Record<string, unknown>)[sortField];
        if (typeof aVal === "number" && typeof bVal === "number") {
          return (aVal - bVal) * sortDir;
        }
        return String(aVal).localeCompare(String(bVal)) * sortDir;
      });
    }

    // Limit rows
    const pageSize = widget.tableOptions?.pageSize || 10;
    rows = rows.slice(0, pageSize);

    return { columns, rows };
  }, [widget]);

  if (rows.length === 0) {
    return (
      <div className="d-flex align-items-center justify-content-center h-100 text-muted">
        No data available
      </div>
    );
  }

  return (
    <div
      className="table-responsive"
      style={{ maxHeight: "100%", overflow: "auto" }}
    >
      <Table hover size="sm" className="mb-0" style={{ fontSize: "12px" }}>
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.field}
                className="text-muted fw-medium border-0"
                style={{
                  backgroundColor: "#1e1e22",
                  position: "sticky",
                  top: 0,
                  width: col.width,
                }}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, idx) => (
            <tr key={idx}>
              {columns.map((col) => (
                <td
                  key={col.field}
                  className="border-0"
                  style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}
                >
                  {formatValue(
                    (row as Record<string, unknown>)[col.field],
                    col.format,
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}
