import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import { Card } from "react-bootstrap";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface SalesChannelData {
  channel: string;
  value: number;
  color: string;
}

interface SalesChannelChartProps {
  data?: SalesChannelData[];
}

const defaultData: SalesChannelData[] = [
  { channel: "Dine-In", value: 55, color: "#10b981" },
  { channel: "Togo", value: 30, color: "#ef4444" },
  { channel: "Catering", value: 15, color: "#1e40af" },
];

export default function SalesChannelChart({
  data = defaultData,
}: SalesChannelChartProps) {
  const chartOptions = useMemo(
    () => ({
      chart: {
        type: "donut",
        background: "transparent",
        fontFamily: "Inter, sans-serif",
      },
      colors: data.map((d) => d.color),
      labels: data.map((d) => d.channel),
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
    [data],
  );

  const chartSeries = useMemo(() => data.map((d) => d.value), [data]);

  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title className="mb-0">Sales Channel</Card.Title>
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
