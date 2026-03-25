import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import { Card } from "react-bootstrap";
import type { SalesChannelDatum } from "../types";
import { formatRevCenterLabel } from "../revCenters";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface SalesChannelChartProps {
  data?: SalesChannelDatum[];
  title?: string;
}

const defaultData: SalesChannelDatum[] = [
  { channel: "Dine-In", value: 55, color: "#10b981" },
  { channel: "Togo", value: 30, color: "#ef4444" },
  { channel: "Catering", value: 15, color: "#1e40af" },
];

function buildChannelLabel(d: SalesChannelDatum): string {
  return d.revCenterId
    ? formatRevCenterLabel(d.revCenterId, d.channel)
    : d.channel;
}

export default function SalesChannelChart({
  data = defaultData,
  title = "Sales Channel",
}: SalesChannelChartProps) {
  const labels = useMemo(() => data.map(buildChannelLabel), [data]);

  const chartOptions = useMemo(
    () => ({
      chart: {
        type: "donut",
        background: "transparent",
        fontFamily: "Inter, sans-serif",
      },
      colors: data.map((d) => d.color),
      labels,
      legend: {
        position: "bottom",
        labels: { colors: "#6e829f" },
      },
      dataLabels: {
        enabled: true,
        style: {
          fontSize: "12px",
          fontWeight: 500,
        },
        formatter: (val: number) => `${val.toFixed(0)}%`,
      },
      plotOptions: {
        pie: {
          startAngle: 0,
          endAngle: 360,
          donut: {
            size: "65%",
            labels: {
              show: true,
              name: {
                show: true,
                color: "#6e829f",
              },
              value: {
                show: true,
                color: "#fff",
                formatter: (val: number) => `${val}%`,
              },
              total: {
                show: true,
                label: "Total",
                color: "#6e829f",
                formatter: () => "100%",
              },
            },
          },
        },
      },
      stroke: {
        width: 3,
        colors: ["#19191c"],
        lineCap: "round",
      },
      tooltip: {
        theme: "dark",
      },
    }),
    [data, labels],
  );

  const chartSeries = useMemo(() => data.map((d) => d.value), [data]);

  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">{title}</Card.Title>
      </Card.Header>
      <Card.Body>
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={chartSeries}
          type="donut"
          width="100%"
          height={280}
        />
      </Card.Body>
    </Card>
  );
}
