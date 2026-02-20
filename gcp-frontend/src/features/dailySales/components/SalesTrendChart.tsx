import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import { Card, ButtonGroup, Button } from "react-bootstrap";
import type { DailyDataPoint } from "../types";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface SalesTrendChartProps {
  data: DailyDataPoint[];
  timeRange: string;
  onTimeRangeChange: (range: string) => void;
}

const TIME_RANGES = ["1D", "1W", "1M", "3M", "YTD", "1Y"];

export default function SalesTrendChart({
  data,
  timeRange,
  onTimeRangeChange,
}: SalesTrendChartProps) {
  const chartOptions = useMemo(() => {
    const categories = data.map((d) => {
      // Parse as local date to avoid timezone-shift (YYYY-MM-DD → UTC → wrong local day)
      const [y, m, day] = d.date.split("-").map(Number);
      const date = new Date(y, m - 1, day);
      return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      });
    });

    return {
      chart: {
        type: "bar",
        toolbar: { show: false },
        background: "transparent",
        fontFamily: "Inter, sans-serif",
      },
      plotOptions: {
        bar: {
          columnWidth: "60%",
          borderRadius: 2,
        },
      },
      colors: ["#10b981", "#1e40af"],
      stroke: {
        width: [0, 3],
        curve: "smooth",
      },
      fill: {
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
          rotate: -45,
          rotateAlways: data.length > 15,
        },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: [
        {
          title: { text: "Sales ($)", style: { color: "#6e829f" } },
          labels: {
            style: { colors: "#6e829f" },
            formatter: (val: number) =>
              val >= 1000 ? `$${(val / 1000).toFixed(0)}K` : `$${val}`,
          },
        },
        {
          opposite: true,
          title: { text: "Checks", style: { color: "#6e829f" } },
          labels: {
            style: { colors: "#6e829f" },
            formatter: (val: number) => Math.round(val).toString(),
          },
        },
      ],
      legend: {
        position: "top",
        horizontalAlign: "left",
        labels: { colors: "#6e829f" },
      },
      grid: {
        borderColor: "rgba(255,255,255,0.1)",
        strokeDashArray: 4,
      },
      tooltip: {
        shared: true,
        intersect: false,
        theme: "dark",
        x: {
          formatter: (
            _val: number,
            { dataPointIndex }: { dataPointIndex: number },
          ) => categories[dataPointIndex] ?? "",
        },
        y: {
          formatter: (val: number, { seriesIndex }: { seriesIndex: number }) =>
            seriesIndex === 0
              ? `$${val.toLocaleString()}`
              : val.toLocaleString(),
        },
      },
    };
  }, [data]);

  const chartSeries = useMemo(
    () => [
      {
        name: "Sales",
        type: "bar",
        data: data.map((d) => d.sales),
      },
      {
        name: "Checks",
        type: "line",
        data: data.map((d) => d.traffic),
      },
    ],
    [data],
  );

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex justify-content-between align-items-center">
        <Card.Title className="mb-0">Purchase Activity</Card.Title>
        <div className="d-flex align-items-center gap-3">
          <div className="d-flex align-items-center gap-2">
            <span
              className="d-inline-block rounded-circle"
              style={{ width: 8, height: 8, backgroundColor: "#10b981" }}
            ></span>
            <span className="text-muted fs-12">Sales</span>
            <span
              className="d-inline-block rounded-circle ms-2"
              style={{ width: 8, height: 8, backgroundColor: "#1e40af" }}
            ></span>
            <span className="text-muted fs-12">Checks</span>
          </div>
          <ButtonGroup size="sm">
            {TIME_RANGES.map((range) => (
              <Button
                key={range}
                variant={timeRange === range ? "primary" : "outline-secondary"}
                onClick={() => onTimeRangeChange(range)}
                className="px-2 py-1"
                style={{ fontSize: "11px" }}
              >
                {range}
              </Button>
            ))}
          </ButtonGroup>
        </div>
      </Card.Header>
      <Card.Body>
        <SpkApexcharts
          chartOptions={chartOptions}
          chartSeries={chartSeries}
          type="line"
          width="100%"
          height={350}
        />
      </Card.Body>
    </Card>
  );
}
