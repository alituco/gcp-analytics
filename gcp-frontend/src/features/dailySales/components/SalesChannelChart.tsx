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
  const totalValue = useMemo(
    () => data.reduce((sum, item) => sum + item.value, 0),
    [data],
  );
  const legendItems = useMemo(
    () =>
      data.map((item, idx) => ({
        color: item.color,
        label: labels[idx],
        percent: totalValue > 0 ? (item.value / totalValue) * 100 : 0,
      })),
    [data, labels, totalValue],
  );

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
        show: false,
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
    if (!isMobile) return 250;
    return 220;
  }, [isMobile]);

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

        <div
          className="sales-channel-legend"
          role="list"
          aria-label={`${title} legend`}
        >
          {legendItems.map((item) => (
            <div
              key={item.label}
              className="sales-channel-legend__item"
              role="listitem"
              title={item.label}
            >
              <span
                className="sales-channel-legend__dot"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              <span className="sales-channel-legend__text">{item.label}</span>
              {!isMobile ? (
                <span className="sales-channel-legend__pct">
                  {item.percent.toFixed(0)}%
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </Card.Body>

      <style jsx>{`
        .sales-channel-legend {
          display: grid;
          gap: 0.7rem 1rem;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          margin-top: 0.45rem;
        }

        .sales-channel-legend__item {
          align-items: center;
          display: flex;
          gap: 0.5rem;
          min-width: 0;
        }

        .sales-channel-legend__dot {
          border-radius: 999px;
          flex: 0 0 12px;
          height: 12px;
          width: 12px;
        }

        .sales-channel-legend__text {
          color: #e9eff7;
          font-size: 0.8rem;
          font-weight: 600;
          letter-spacing: 0;
          line-height: 1.1rem;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .sales-channel-legend__pct {
          color: #8ca2bd;
          flex: 0 0 auto;
          font-size: 0.75rem;
          font-weight: 500;
          margin-left: auto;
        }

        @media (max-width: 575.98px) {
          .sales-channel-legend {
            gap: 0.62rem 0.9rem;
            margin-top: 0.35rem;
          }

          .sales-channel-legend__text {
            font-size: 0.78rem;
            line-height: 1.06rem;
          }
        }
      `}</style>
    </Card>
  );
}
