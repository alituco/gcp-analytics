import React from "react";
import dynamic from "next/dynamic";
import { Card } from "react-bootstrap";
import type { DemographicSegment } from "../types";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface Props {
  segments: DemographicSegment[];
}

const DemographicPanel: React.FC<Props> = ({ segments }) => {
  const chartOptions: ApexCharts.ApexOptions = {
    chart: {
      type: "donut",
      background: "transparent",
      toolbar: { show: false },
    },
    labels: segments.map((s) => s.type),
    colors: segments.map((s) => s.color),
    legend: {
      show: true,
      position: "bottom",
      labels: { colors: "#cdd5e0" },
      fontSize: "11px",
    },
    dataLabels: { enabled: false },
    plotOptions: {
      pie: {
        donut: {
          size: "68%",
          labels: {
            show: true,
            total: {
              show: true,
              label: "Segments",
              color: "#6e829f",
              fontSize: "11px",
              formatter: () => `${segments.length}`,
            },
          },
        },
      },
    },
    tooltip: {
      theme: "dark",
      y: {
        formatter: (val: number) => `${val}%`,
      },
    },
    stroke: { width: 2, colors: ["#19191c"] },
  };

  return (
    <Card className="custom-card h-100">
      <Card.Header>
        <Card.Title as="h6" className="mb-0 fw-semibold">
          <i className="ri-user-heart-line me-2 text-primary" />
          Customer Demographics
        </Card.Title>
      </Card.Header>
      <Card.Body className="p-3">
        <div style={{ height: 180 }}>
          <SpkApexcharts
            chartOptions={chartOptions}
            chartSeries={segments.map((s) => s.percentage)}
            type="donut"
            height={180}
          />
        </div>

        <div className="mt-3">
          <table
            className="table table-sm mb-0"
            style={{ fontSize: "0.76rem" }}
          >
            <thead>
              <tr
                style={{
                  color: "#6e829f",
                  borderColor: "rgba(255,255,255,0.06)",
                }}
              >
                <th className="fw-normal border-0 ps-0">Segment</th>
                <th className="fw-normal border-0 text-end">%</th>
                <th className="fw-normal border-0 text-end">AOV</th>
                <th className="fw-normal border-0 text-end">Freq (days)</th>
              </tr>
            </thead>
            <tbody>
              {segments.map((seg) => (
                <tr
                  key={seg.type}
                  style={{ borderColor: "rgba(255,255,255,0.04)" }}
                >
                  <td className="ps-0 py-2 border-0">
                    <span
                      style={{
                        display: "inline-block",
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        background: seg.color,
                        marginRight: 6,
                      }}
                    />
                    <span style={{ color: "#cdd5e0" }}>{seg.type}</span>
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#cdd5e0" }}
                  >
                    {seg.percentage}%
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#10b981" }}
                  >
                    ${seg.avgOrderValue.toFixed(2)}
                  </td>
                  <td
                    className="text-end py-2 border-0"
                    style={{ color: "#6e829f" }}
                  >
                    {seg.visitFrequencyDays}d
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card.Body>
    </Card>
  );
};

export default DemographicPanel;
