import React from "react";
import { Card, Table } from "react-bootstrap";

interface QuartileRow {
  quartile: string;
  auv: number;
  delta: number;
  isHighlighted?: boolean;
}

interface QuartileTableProps {
  data: QuartileRow[];
}

export default function QuartileTable({ data }: QuartileTableProps) {
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">AUV by Quartile</Card.Title>
      </Card.Header>
      <Card.Body className="p-0">
        <Table className="table mb-0 text-nowrap" responsive>
          <thead>
            <tr className="bg-light">
              <th className="text-muted fw-medium">Quartile</th>
              <th className="text-muted fw-medium text-end">AUV ($K)</th>
              <th className="text-muted fw-medium text-end">Delta ($K)</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row, idx) => {
              const isTotal = row.quartile === "Total";
              const isHighlighted = Boolean(row.isHighlighted) && !isTotal;
              const isPositive = row.delta >= 0;
              return (
                <tr
                  key={idx}
                  className={`${isTotal ? "fw-semibold bg-light" : ""} ${isHighlighted ? "daily-sales-quartile-table__highlight" : ""}`}
                >
                  <td>
                    <div className="d-flex align-items-center justify-content-between gap-2">
                      <span>{row.quartile}</span>
                      {isHighlighted ? (
                        <span className="daily-sales-quartile-table__badge">
                          Your Store
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="text-end">{row.auv.toLocaleString()}</td>
                  <td
                    className={`text-end ${isPositive ? "text-success" : "text-danger"}`}
                  >
                    {isPositive ? "+" : ""}${Math.abs(row.delta)}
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
