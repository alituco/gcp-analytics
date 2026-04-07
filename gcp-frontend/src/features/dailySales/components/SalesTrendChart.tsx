import React, { useEffect, useMemo, useState } from "react";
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

const DESKTOP_TIME_RANGES = ["1D", "1W", "1M", "3M", "YTD", "1Y"];
const MOBILE_TIME_RANGES = ["1W", "1M", "YTD"];

export default function SalesTrendChart({
  data,
  timeRange,
  onTimeRangeChange,
}: SalesTrendChartProps) {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const syncViewport = () => setIsMobile(window.innerWidth <= 767);
    syncViewport();
    window.addEventListener("resize", syncViewport);
    return () => window.removeEventListener("resize", syncViewport);
  }, []);

  useEffect(() => {
    if (isMobile && !MOBILE_TIME_RANGES.includes(timeRange)) {
      onTimeRangeChange("1W");
    }
  }, [isMobile, onTimeRangeChange, timeRange]);

  const visibleTimeRanges = isMobile ? MOBILE_TIME_RANGES : DESKTOP_TIME_RANGES;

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
      colors: ["#00dc5a", "#5ac8fa"],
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
        show: false,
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
      <Card.Header className="daily-sales-trend-header">
        <Card.Title className="mb-0">Purchase Activity</Card.Title>
        <div className="daily-sales-trend-header__controls">
          <div className="daily-sales-trend-header__legend">
            <span
              className="d-inline-block rounded-circle"
              style={{ width: 8, height: 8, backgroundColor: "#00dc5a" }}
            ></span>
            <span className="text-muted fs-12">Sales</span>
            <span
              className="d-inline-block rounded-circle ms-2"
              style={{ width: 8, height: 8, backgroundColor: "#5ac8fa" }}
            ></span>
            <span className="text-muted fs-12">Checks</span>
          </div>
          <ButtonGroup
            size="sm"
            className="daily-sales-trend-header__period-group daily-sales-period-group daily-sales-period-group--compact"
          >
            {visibleTimeRanges.map((range) => (
              <Button
                key={range}
                variant={timeRange === range ? "primary" : "outline-secondary"}
                onClick={() => onTimeRangeChange(range)}
                className="daily-sales-period-btn"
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
