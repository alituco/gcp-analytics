import React, { useEffect, useMemo, useState } from "react";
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
  hidePercentagesOnMobileUntilTap?: boolean;
}

const defaultData: SalesChannelDatum[] = [
  { channel: "Dine-In", value: 55, color: "#00dc5a" },
  { channel: "Togo", value: 30, color: "#ef4444" },
  { channel: "Catering", value: 15, color: "#5ac8fa" },
];

function buildChannelLabel(d: SalesChannelDatum): string {
  return d.revCenterId
    ? formatRevCenterLabel(d.revCenterId, d.channel)
    : d.channel;
}

export default function SalesChannelChart({
  data = defaultData,
  title = "Sales Channel",
  hidePercentagesOnMobileUntilTap = false,
}: SalesChannelChartProps) {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const query = window.matchMedia("(max-width: 767.98px)");
    const update = () => setIsMobile(query.matches);

    update();

    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }

    query.addListener(update);
    return () => query.removeListener(update);
  }, []);

  const hidePercentages = hidePercentagesOnMobileUntilTap && isMobile;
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
        horizontalAlign: "center",
        fontSize: "12px",
        fontWeight: 500,
        labels: { colors: "#cbd8e6" },
        itemMargin: {
          horizontal: 14,
          vertical: 8,
        },
        markers: {
          width: 10,
          height: 10,
          radius: 12,
          offsetX: -2,
          offsetY: 1,
        },
        offsetY: 4,
      },
      dataLabels: {
        enabled: !hidePercentages,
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
                show: !hidePercentages,
                color: "#fff",
                formatter: (val: number) => `${val}%`,
              },
              total: {
                show: !hidePercentages,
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
        y: {
          formatter: (_val: number, ctx: any) => {
            const totals = ctx?.w?.globals?.seriesTotals ?? [];
            const current = totals?.[ctx?.seriesIndex] ?? 0;
            const total = totals.reduce(
              (sum: number, n: number) => sum + (Number.isFinite(n) ? n : 0),
              0,
            );
            const pct = total > 0 ? (current / total) * 100 : 0;
            return `${pct.toFixed(1)}%`;
          },
        },
      },
    }),
    [data, hidePercentages, labels],
  );

  const chartSeries = useMemo(() => data.map((d) => d.value), [data]);
  const chartHeight = useMemo(() => {
    if (!isMobile) return 280;
    const estimatedRows = Math.ceil(labels.length / 2);
    const extraRows = Math.max(0, estimatedRows - 4);
    return 280 + extraRows * 18;
  }, [isMobile, labels.length]);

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
          height={chartHeight}
        />
      </Card.Body>
    </Card>
  );
}
