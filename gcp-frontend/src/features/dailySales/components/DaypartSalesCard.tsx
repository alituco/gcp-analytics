import React from "react";
import { Card, Table } from "react-bootstrap";
import type { DaypartSalesDatum } from "../types";

interface DaypartSalesCardProps {
  data: DaypartSalesDatum[];
  loading?: boolean;
}

const formatCurrency = (value: number): string => {
  if (value >= 1000000) return `$${(value / 1000000).toFixed(2)}M`;
  if (value >= 1000) return `$${(value / 1000).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
};

const formatNumber = (value: number): string => value.toLocaleString("en-US");

const formatPercent = (value: number): string => {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}%`;
};

export default function DaypartSalesCard({
  data,
  loading = false,
}: DaypartSalesCardProps) {
  const maxSales = Math.max(...data.map((row) => row.sales), 0);
  const skeletonRows = Array.from(
    { length: Math.max(data.length, 4) },
    (_, index) => index,
  );
  const daypartSummary = data.length
    ? data.map((row) => row.daypart.toLowerCase()).join(", ")
    : "Sales by configured time of day";

  return (
    <Card className="custom-card daypart-sales-card">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <div>
          <Card.Title className="mb-0">Daypart Sales</Card.Title>
          <p className="text-muted fs-12 mb-0">{daypartSummary}</p>
        </div>
        <span className="daypart-sales-card__status">
          {loading ? "Updating" : "Live"}
        </span>
      </Card.Header>
      <Card.Body className="p-0">
        <div className="daypart-sales-card__body">
          {!loading && data.length === 0 ? (
            <div className="daypart-sales-card__empty">
              No daypart sales for this selection.
            </div>
          ) : (
            <div className="table-responsive">
              <Table className="table text-nowrap mb-0 daypart-sales-table">
                <thead>
                  <tr>
                    <th>Daypart</th>
                    <th>Window</th>
                    <th className="text-end">Sales</th>
                    <th className="text-end">Mix</th>
                    <th className="text-end">Checks</th>
                    <th className="text-end">Avg Check</th>
                    <th className="text-end">Vs LY</th>
                  </tr>
                </thead>
                <tbody>
                  {loading
                    ? skeletonRows.map((rowIndex) => (
                        <tr key={rowIndex}>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--name" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--window" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--value ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--mix ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--short ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--short ms-auto" />
                          </td>
                          <td>
                            <div className="daypart-sales-skeleton daypart-sales-skeleton--short ms-auto" />
                          </td>
                        </tr>
                      ))
                    : data.map((row) => {
                        const barWidth =
                          maxSales > 0
                            ? Math.max((row.sales / maxSales) * 100, 4)
                            : 0;
                        const isPositive = row.salesChangePercent >= 0;
                        return (
                          <tr key={row.daypart}>
                            <td>
                              <div className="daypart-sales-table__name">
                                {row.daypart}
                              </div>
                            </td>
                            <td className="text-muted">{row.window}</td>
                            <td className="text-end fw-semibold">
                              {formatCurrency(row.sales)}
                            </td>
                            <td className="text-end">
                              <div className="daypart-sales-table__mix">
                                <span>{row.salesMixPercent.toFixed(1)}%</span>
                                <div className="daypart-sales-table__bar">
                                  <div
                                    className="daypart-sales-table__bar-fill"
                                    style={{ width: `${barWidth}%` }}
                                  />
                                </div>
                              </div>
                            </td>
                            <td className="text-end">
                              {formatNumber(row.traffic)}
                            </td>
                            <td className="text-end">
                              {formatCurrency(row.avgCheck)}
                            </td>
                            <td
                              className={`text-end fw-medium ${
                                isPositive ? "text-success" : "text-danger"
                              }`}
                            >
                              {formatPercent(row.salesChangePercent)}
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </Table>
            </div>
          )}
        </div>
      </Card.Body>

      <style jsx>{`
        .daypart-sales-card__status {
          align-items: center;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.08);
          border-radius: 999px;
          color: #8ea2bd;
          display: inline-flex;
          font-size: 11px;
          font-weight: 600;
          line-height: 1;
          padding: 0.42rem 0.62rem;
          text-transform: uppercase;
        }

        .daypart-sales-card__body {
          min-height: 248px;
          position: relative;
        }

        .daypart-sales-card__empty {
          color: #8ea2bd;
          padding: 2rem 1.25rem;
          text-align: center;
        }

        .daypart-sales-table :global(th) {
          color: #8ea2bd;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0;
          text-transform: uppercase;
        }

        .daypart-sales-table :global(td),
        .daypart-sales-table :global(th) {
          padding: 0.78rem 1rem;
          vertical-align: middle;
        }

        .daypart-sales-table__name {
          color: #f5f8fb;
          font-weight: 700;
        }

        .daypart-sales-table__mix {
          align-items: center;
          display: inline-grid;
          gap: 0.5rem;
          grid-template-columns: 3.2rem 5.5rem;
          justify-content: end;
        }

        .daypart-sales-table__bar {
          background: rgba(255, 255, 255, 0.08);
          border-radius: 999px;
          height: 0.44rem;
          overflow: hidden;
        }

        .daypart-sales-table__bar-fill {
          background: linear-gradient(90deg, #5ac8fa, #00dc5a);
          border-radius: inherit;
          height: 100%;
        }

        .daypart-sales-skeleton {
          animation: daypartPulse 1.35s ease-in-out infinite;
          background: linear-gradient(
            90deg,
            rgba(255, 255, 255, 0.055),
            rgba(255, 255, 255, 0.11),
            rgba(255, 255, 255, 0.055)
          );
          background-size: 220% 100%;
          border-radius: 6px;
          height: 0.84rem;
        }

        .daypart-sales-skeleton--name {
          width: 5.5rem;
        }

        .daypart-sales-skeleton--window {
          width: 7.5rem;
        }

        .daypart-sales-skeleton--value {
          width: 4.7rem;
        }

        .daypart-sales-skeleton--mix {
          width: 8.5rem;
        }

        .daypart-sales-skeleton--short {
          width: 3.7rem;
        }

        @keyframes daypartPulse {
          0% {
            background-position: 120% 0;
          }
          100% {
            background-position: -120% 0;
          }
        }

        @media (max-width: 767.98px) {
          .daypart-sales-card__body {
            min-height: 312px;
          }

          .daypart-sales-table :global(td),
          .daypart-sales-table :global(th) {
            padding: 0.72rem 0.82rem;
          }
        }
      `}</style>
    </Card>
  );
}
