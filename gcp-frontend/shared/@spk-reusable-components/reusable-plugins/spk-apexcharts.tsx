import React, { useRef, useEffect } from "react";

interface ApexchartsComponentProps {
  chartOptions: any;
  chartSeries: any;
  height?: string | number;
  width?: string | number;
  type?:
    | "line"
    | "bar"
    | "pie"
    | "area"
    | "scatter"
    | "radar"
    | "candlestick"
    | any;
}

const Spkapexcharts: React.FC<ApexchartsComponentProps> = ({
  chartOptions,
  chartSeries,
  height = 350,
  width = "100%",
  type = "line",
}) => {
  const divRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<any>(null);

  useEffect(() => {
    let alive = true;

    const init = async () => {
      if (!alive || !divRef.current) return;

      const AC = (await import("apexcharts")).default;

      if (!alive || !divRef.current) return;

      // Destroy any existing chart instance
      if (chartRef.current) {
        try {
          chartRef.current.destroy();
        } catch (_) {}
        chartRef.current = null;
      }

      const finalType =
        (chartOptions?.chart?.type as string | undefined) ?? type;
      const finalHeight =
        (chartOptions?.chart?.height as number | string | undefined) ?? height;

      const opts = {
        ...chartOptions,
        series: chartSeries,
        chart: {
          width,
          ...(chartOptions?.chart ?? {}),
          type: finalType,
          height: finalHeight,
          background:
            (chartOptions?.chart?.background as string | undefined) ??
            "transparent",
        },
      };

      const chart = new AC(divRef.current, opts);
      await chart.render();

      if (alive) {
        chartRef.current = chart;
      } else {
        chart.destroy();
      }
    };

    init();

    return () => {
      alive = false;
      if (chartRef.current) {
        try {
          chartRef.current.destroy();
        } catch (_) {}
        chartRef.current = null;
      }
    };
  }, [chartOptions, chartSeries, type, height, width]);

  return <div ref={divRef} />;
};

export default Spkapexcharts;
