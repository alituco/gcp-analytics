import React, { useMemo, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Card } from "react-bootstrap";
import type { WeeklyDataPoint } from "../types";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface WeeklyTrendChartProps {
  data: WeeklyDataPoint[];
  title?: string;
}

export default function WeeklyTrendChart({ data }: WeeklyTrendChartProps) {
  const [chartKey, setChartKey] = useState(0);

  // Force chart re-render after mount to fix ApexCharts dashArray bug with mixed series
  useEffect(() => {
    const timer = setTimeout(() => {
      setChartKey((k) => k + 1);
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  const salesTrafficOptions = useMemo(() => {
    const categories = data.map((d) => d.weekLabel);

    return {
      chart: {
        type: "line",
        toolbar: { show: false },
        background: "transparent",
        fontFamily: "Inter, sans-serif",
        zoom: { enabled: false },
      },
      colors: ["#10b981", "#3b82f6"],
      stroke: {
        width: [3, 3],
        curve: "smooth" as const,
        dashArray: [0, 5],
      },
      fill: {
        type: ["gradient", "solid"],
        gradient: {
          shade: "dark",
          type: "vertical",
          opacityFrom: 0.4,
          opacityTo: 0.05,
          stops: [0, 100],
        },
        opacity: [1, 1],
      },
      dataLabels: { enabled: false },
      xaxis: {
        categories,
        labels: {
          style: {
            colors: "#6e829f",
            fontSize: "11px",
          },
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: [
        {
          title: {
            text: "Sales ($)",
            style: { color: "#6e829f", fontSize: "11px" },
          },
          labels: {
            style: { colors: "#6e829f" },
            formatter: (val: number) =>
              val >= 1000000
                ? `$${(val / 1000000).toFixed(1)}M`
                : val >= 1000
                  ? `$${(val / 1000).toFixed(0)}K`
                  : `$${val}`,
          },
        },
        {
          opposite: true,
          title: {
            text: "Traffic",
            style: { color: "#6e829f", fontSize: "11px" },
          },
          labels: {
            style: { colors: "#6e829f" },
            formatter: (val: number) =>
              val >= 1000
                ? `${(val / 1000).toFixed(0)}K`
                : Math.round(val).toString(),
          },
        },
      ],
      legend: {
        show: false,
      },
      grid: {
        borderColor: "rgba(255,255,255,0.1)",
        strokeDashArray: 4,
        padding: {
          left: 10,
          right: 10,
        },
      },
      tooltip: {
        theme: "dark",
        shared: true,
        intersect: false,
        y: {
          formatter: (val: number, { seriesIndex }: { seriesIndex: number }) =>
            seriesIndex === 0
              ? `$${val.toLocaleString()}`
              : val.toLocaleString(),
        },
      },
      markers: {
        size: 4,
        strokeWidth: 0,
        hover: {
          size: 6,
        },
      },
    };
  }, [data]);

  const series = useMemo(
    () => [
      {
        name: "Weekly Sales",
        type: "area",
        data: data.map((d) => d.sales),
      },
      {
        name: "Weekly Traffic",
        type: "line",
        data: data.map((d) => d.traffic),
      },
    ],
    [data],
  );

  return (
    <Card className="custom-card h-100">
      <Card.Header className="d-flex justify-content-between align-items-center flex-wrap gap-2">
        <Card.Title className="mb-0 fs-15">
          Weekly Sales &amp; Traffic Trend
        </Card.Title>
        <div className="d-flex align-items-center gap-3">
          <div className="d-flex align-items-center gap-2">
            <span
              className="d-inline-block rounded-circle"
              style={{ width: 8, height: 8, backgroundColor: "#10b981" }}
            ></span>
            <span className="text-muted fs-12">Sales</span>
          </div>
          <div className="d-flex align-items-center gap-2">
            <span
              className="d-inline-block rounded-circle"
              style={{ width: 8, height: 8, backgroundColor: "#3b82f6" }}
            ></span>
            <span className="text-muted fs-12">Traffic</span>
          </div>
        </div>
      </Card.Header>
      <Card.Body>
        <SpkApexcharts
          key={chartKey}
          chartOptions={salesTrafficOptions}
          chartSeries={series}
          type="line"
          width="100%"
          height={300}
        />
      </Card.Body>
    </Card>
  );
}
