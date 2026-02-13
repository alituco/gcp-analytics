import React, { useMemo } from "react";
import dynamic from "next/dynamic";
import type { WidgetConfig } from "../../types";
import { getTimeSeriesData, getPieChartData } from "../../data/sampleData";
import { getFieldById } from "../../data/fieldRegistry";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface ChartWidgetProps {
  widget: WidgetConfig;
}

const DEFAULT_COLORS = ["#10b981", "#3b82f6", "#fbbf24", "#ef4444", "#8b5cf6"];

export default function ChartWidget({ widget }: ChartWidgetProps) {
  const chartType = widget.chartOptions?.chartType || "line";
  const colors = widget.chartOptions?.colors || DEFAULT_COLORS;

  const { options, series, type } = useMemo(() => {
    const isPieOrDonut = chartType === "pie" || chartType === "donut";

    if (isPieOrDonut) {
      const labelField = widget.categoryField || "channel";
      const valueField = widget.primaryField || "sales";
      const { labels, series: pieData } = getPieChartData(
        widget.dataSource,
        labelField,
        valueField,
      );

      return {
        type: chartType as "pie" | "donut",
        series: pieData,
        options: {
          chart: {
            type: chartType,
            background: "transparent",
            fontFamily: "Inter, sans-serif",
          },
          labels,
          colors,
          stroke: {
            width: 0,
          },
          dataLabels: {
            enabled: true,
            style: {
              fontSize: "12px",
              colors: ["#fff"],
            },
            dropShadow: { enabled: false },
          },
          legend: {
            show: widget.chartOptions?.showLegend ?? true,
            position: "bottom" as const,
            labels: { colors: "#6e829f" },
          },
          plotOptions: {
            pie: {
              donut: {
                size: chartType === "donut" ? "65%" : "0%",
                labels: {
                  show: chartType === "donut",
                  name: { color: "#6e829f" },
                  value: {
                    color: "#fff",
                    formatter: (val: string) => {
                      const num = parseFloat(val);
                      if (num >= 1000000)
                        return `$${(num / 1000000).toFixed(1)}M`;
                      if (num >= 1000) return `$${(num / 1000).toFixed(0)}K`;
                      return val;
                    },
                  },
                  total: {
                    show: true,
                    label: "Total",
                    color: "#6e829f",
                    formatter: (w: { globals: { seriesTotals: number[] } }) => {
                      const total = w.globals.seriesTotals.reduce(
                        (a, b) => a + b,
                        0,
                      );
                      if (total >= 1000000)
                        return `$${(total / 1000000).toFixed(1)}M`;
                      if (total >= 1000)
                        return `$${(total / 1000).toFixed(0)}K`;
                      return String(total);
                    },
                  },
                },
              },
            },
          },
          tooltip: {
            theme: "dark",
            y: {
              formatter: (val: number) => {
                if (val >= 1000000) return `$${(val / 1000000).toFixed(2)}M`;
                if (val >= 1000) return `$${(val / 1000).toFixed(1)}K`;
                return `$${val}`;
              },
            },
          },
        },
      };
    }

    // Line, bar, area charts
    const fields = [widget.primaryField];
    if (widget.secondaryField) fields.push(widget.secondaryField);

    const { categories, series: seriesData } = getTimeSeriesData(
      widget.dataSource,
      fields,
    );

    const formattedSeries = seriesData.map((s, i) => {
      const field = getFieldById(fields[i]);
      return {
        name: field?.label || s.name,
        type: chartType === "area" ? "area" : chartType,
        data: s.data,
      };
    });

    return {
      type: chartType as "line" | "bar" | "area",
      series: formattedSeries,
      options: {
        chart: {
          type: chartType,
          toolbar: { show: false },
          background: "transparent",
          fontFamily: "Inter, sans-serif",
          zoom: { enabled: false },
        },
        colors: colors.slice(0, fields.length),
        stroke: {
          width: chartType === "bar" ? 0 : 3,
          curve:
            widget.chartOptions?.curved !== false
              ? ("smooth" as const)
              : ("straight" as const),
        },
        fill: {
          type: chartType === "area" ? "gradient" : "solid",
          gradient: {
            shade: "dark",
            type: "vertical",
            opacityFrom: 0.4,
            opacityTo: 0.05,
            stops: [0, 100],
          },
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
        yaxis: {
          labels: {
            style: { colors: "#6e829f" },
            formatter: (val: number) => {
              if (val >= 1000000) return `$${(val / 1000000).toFixed(1)}M`;
              if (val >= 1000) return `$${(val / 1000).toFixed(0)}K`;
              return String(val);
            },
          },
        },
        legend: {
          show: widget.chartOptions?.showLegend ?? false,
          position: "top" as const,
          labels: { colors: "#6e829f" },
        },
        grid: {
          borderColor: "rgba(255,255,255,0.1)",
          strokeDashArray: 4,
          padding: { left: 10, right: 10 },
        },
        tooltip: {
          theme: "dark",
          shared: true,
          intersect: false,
          y: {
            formatter: (val: number) => {
              if (val >= 1000000) return `$${(val / 1000000).toFixed(2)}M`;
              if (val >= 1000) return `$${(val / 1000).toFixed(1)}K`;
              return `$${val}`;
            },
          },
        },
        markers: {
          size: chartType === "line" ? 4 : 0,
          strokeWidth: 0,
          hover: { size: 6 },
        },
        plotOptions: {
          bar: {
            borderRadius: 4,
            columnWidth: "60%",
          },
        },
      },
    };
  }, [widget, chartType, colors]);

  return (
    <div style={{ height: "100%", minHeight: 200 }}>
      <SpkApexcharts
        chartOptions={options}
        chartSeries={series}
        type={type}
        width="100%"
        height="100%"
      />
    </div>
  );
}
