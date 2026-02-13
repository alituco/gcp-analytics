import React, { useState, useEffect, useMemo } from "react";
import { Modal, Button, Form, Row, Col, ButtonGroup } from "react-bootstrap";
import dynamic from "next/dynamic";
import type {
  WidgetConfig,
  WidgetType,
  DataSourceKey,
  ChartOptions,
} from "../../types";
import {
  dataFields,
  dataSourceLabels,
  getFieldsBySource,
} from "../../data/fieldRegistry";
import {
  getTimeSeriesData,
  getPieChartData,
  getAggregatedValue,
} from "../../data/sampleData";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

interface WidgetConfigModalProps {
  show: boolean;
  widget: WidgetConfig | null;
  isNew: boolean;
  onHide: () => void;
  onSave: (widget: WidgetConfig) => void;
}

const WIDGET_TYPES: { value: WidgetType; label: string; icon: string }[] = [
  { value: "kpi-card", label: "KPI Card", icon: "ri-numbers-line" },
  { value: "line-chart", label: "Line Chart", icon: "ri-line-chart-line" },
  { value: "bar-chart", label: "Bar Chart", icon: "ri-bar-chart-line" },
  { value: "area-chart", label: "Area Chart", icon: "ri-stack-line" },
  { value: "pie-chart", label: "Pie Chart", icon: "ri-pie-chart-line" },
  { value: "donut-chart", label: "Donut Chart", icon: "ri-donut-chart-line" },
  { value: "data-table", label: "Data Table", icon: "ri-table-line" },
];

const COLORS = [
  { value: "#10b981", label: "Green" },
  { value: "#3b82f6", label: "Blue" },
  { value: "#fbbf24", label: "Yellow" },
  { value: "#ef4444", label: "Red" },
  { value: "#8b5cf6", label: "Purple" },
  { value: "#ec4899", label: "Pink" },
  { value: "#06b6d4", label: "Cyan" },
  { value: "#f97316", label: "Orange" },
];

const DEFAULT_WIDGET: Omit<WidgetConfig, "id"> = {
  type: "kpi-card",
  title: "New Widget",
  dataSource: "dailySales",
  primaryField: "sales",
  x: 0,
  y: 0,
  w: 3,
  h: 2,
};

export default function WidgetConfigModal({
  show,
  widget,
  isNew,
  onHide,
  onSave,
}: WidgetConfigModalProps) {
  const [config, setConfig] = useState<
    Omit<WidgetConfig, "id"> & { id?: string }
  >(widget || DEFAULT_WIDGET);

  useEffect(() => {
    if (widget) {
      setConfig(widget);
    } else {
      setConfig(DEFAULT_WIDGET);
    }
  }, [widget, show]);

  const availableFields = useMemo(
    () => getFieldsBySource(config.dataSource),
    [config.dataSource],
  );

  const handleChange = (field: string, value: unknown) => {
    setConfig((prev) => ({ ...prev, [field]: value }));
  };

  const handleChartOptionChange = (field: string, value: unknown) => {
    setConfig((prev) => ({
      ...prev,
      chartOptions: { ...prev.chartOptions, [field]: value } as ChartOptions,
    }));
  };

  const handleSave = () => {
    const widgetToSave: WidgetConfig = {
      ...config,
      id: config.id || `widget_${Date.now()}`,
      // Set size based on widget type
      w: config.type === "kpi-card" ? 3 : config.type === "data-table" ? 12 : 6,
      h: config.type === "kpi-card" ? 2 : config.type === "data-table" ? 4 : 3,
    };
    onSave(widgetToSave);
    onHide();
  };

  const isPieOrDonut =
    config.type === "pie-chart" || config.type === "donut-chart";
  const isChart = config.type.includes("chart");
  const isKPI = config.type === "kpi-card";
  const isTable = config.type === "data-table";

  return (
    <Modal show={show} onHide={onHide} size="xl" centered>
      <Modal.Header
        closeButton
        style={{ borderBottom: "1px solid rgba(255,255,255,0.1)" }}
      >
        <Modal.Title>{isNew ? "Add Widget" : "Configure Widget"}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <Row>
          {/* Left side - Preview */}
          <Col
            md={5}
            className="border-end"
            style={{ borderColor: "rgba(255,255,255,0.1) !important" }}
          >
            <h6 className="text-muted mb-3">Preview</h6>
            <div
              className="rounded p-3"
              style={{
                backgroundColor: "#19191c",
                minHeight: 250,
                border: "1px solid rgba(255,255,255,0.1)",
              }}
            >
              <div className="fw-semibold mb-2">{config.title}</div>
              <WidgetPreview config={config} />
            </div>
          </Col>

          {/* Right side - Configuration */}
          <Col md={7}>
            <h6 className="text-muted mb-3">Settings</h6>

            {/* Title */}
            <Form.Group className="mb-3">
              <Form.Label className="fs-12 text-muted">Title</Form.Label>
              <Form.Control
                size="sm"
                value={config.title}
                onChange={(e) => handleChange("title", e.target.value)}
                placeholder="Widget title"
              />
            </Form.Group>

            {/* Widget Type */}
            <Form.Group className="mb-3">
              <Form.Label className="fs-12 text-muted">Widget Type</Form.Label>
              <div className="d-flex flex-wrap gap-2">
                {WIDGET_TYPES.map((t) => (
                  <Button
                    key={t.value}
                    size="sm"
                    variant={
                      config.type === t.value ? "primary" : "outline-secondary"
                    }
                    onClick={() => handleChange("type", t.value)}
                    className="d-flex align-items-center gap-1"
                  >
                    <i className={t.icon}></i>
                    <span className="fs-11">{t.label}</span>
                  </Button>
                ))}
              </div>
            </Form.Group>

            {/* Data Source */}
            <Form.Group className="mb-3">
              <Form.Label className="fs-12 text-muted">Data Source</Form.Label>
              <Form.Select
                size="sm"
                value={config.dataSource}
                onChange={(e) =>
                  handleChange("dataSource", e.target.value as DataSourceKey)
                }
              >
                {Object.entries(dataSourceLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </Form.Select>
            </Form.Group>

            {/* Primary Field */}
            <Form.Group className="mb-3">
              <Form.Label className="fs-12 text-muted">
                Primary Field
              </Form.Label>
              <Form.Select
                size="sm"
                value={config.primaryField}
                onChange={(e) => handleChange("primaryField", e.target.value)}
              >
                {availableFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </Form.Select>
            </Form.Group>

            {/* Secondary Field (for charts with multiple series) */}
            {isChart && !isPieOrDonut && (
              <Form.Group className="mb-3">
                <Form.Label className="fs-12 text-muted">
                  Secondary Field (optional)
                </Form.Label>
                <Form.Select
                  size="sm"
                  value={config.secondaryField || ""}
                  onChange={(e) =>
                    handleChange("secondaryField", e.target.value || undefined)
                  }
                >
                  <option value="">None</option>
                  {availableFields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
            )}

            {/* Category Field (for pie/donut) */}
            {isPieOrDonut && (
              <Form.Group className="mb-3">
                <Form.Label className="fs-12 text-muted">
                  Category Field
                </Form.Label>
                <Form.Select
                  size="sm"
                  value={config.categoryField || "channel"}
                  onChange={(e) =>
                    handleChange("categoryField", e.target.value)
                  }
                >
                  <option value="channel">Channel</option>
                  <option value="horizon">Time Horizon</option>
                </Form.Select>
              </Form.Group>
            )}

            {/* Chart Options */}
            {isChart && (
              <Form.Group className="mb-3">
                <Form.Label className="fs-12 text-muted">
                  Primary Color
                </Form.Label>
                <div className="d-flex gap-2 flex-wrap">
                  {COLORS.map((c) => (
                    <Button
                      key={c.value}
                      size="sm"
                      variant="outline-secondary"
                      className="p-0"
                      style={{
                        width: 28,
                        height: 28,
                        backgroundColor: c.value,
                        border:
                          config.chartOptions?.colors?.[0] === c.value
                            ? "2px solid #fff"
                            : "none",
                      }}
                      onClick={() =>
                        handleChartOptionChange("colors", [c.value])
                      }
                    />
                  ))}
                </div>
              </Form.Group>
            )}

            {isChart && (
              <Form.Group className="mb-3">
                <Form.Check
                  type="switch"
                  id="show-legend"
                  label="Show Legend"
                  checked={config.chartOptions?.showLegend ?? false}
                  onChange={(e) =>
                    handleChartOptionChange("showLegend", e.target.checked)
                  }
                />
              </Form.Group>
            )}
          </Col>
        </Row>
      </Modal.Body>
      <Modal.Footer style={{ borderTop: "1px solid rgba(255,255,255,0.1)" }}>
        <Button variant="secondary" onClick={onHide}>
          Cancel
        </Button>
        <Button variant="primary" onClick={handleSave}>
          {isNew ? "Add Widget" : "Save Changes"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

// Preview component
function WidgetPreview({ config }: { config: Omit<WidgetConfig, "id"> }) {
  const isKPI = config.type === "kpi-card";
  const isPieOrDonut =
    config.type === "pie-chart" || config.type === "donut-chart";
  const isTable = config.type === "data-table";

  if (isKPI) {
    const value = getAggregatedValue(
      config.dataSource,
      config.primaryField,
      "last",
    );
    const formatted =
      value >= 1000000
        ? `$${(value / 1000000).toFixed(2)}M`
        : value >= 1000
          ? `$${(value / 1000).toFixed(1)}K`
          : `$${value}`;

    return (
      <div className="text-center py-4">
        <div style={{ fontSize: "2rem", fontWeight: 600 }}>{formatted}</div>
        <div className="text-muted fs-12 mt-1">{config.primaryField}</div>
      </div>
    );
  }

  if (isTable) {
    return (
      <div className="text-center py-4 text-muted">
        <i className="ri-table-line fs-24 mb-2 d-block"></i>
        <span className="fs-12">Data Table Preview</span>
      </div>
    );
  }

  // Chart preview
  const chartType = config.type.replace("-chart", "") as
    | "line"
    | "bar"
    | "area"
    | "pie"
    | "donut";
  const colors = config.chartOptions?.colors || ["#10b981"];

  if (isPieOrDonut) {
    const { labels, series } = getPieChartData(
      config.dataSource,
      config.categoryField || "channel",
      config.primaryField,
    );

    return (
      <SpkApexcharts
        chartOptions={{
          chart: { type: chartType, background: "transparent" },
          labels,
          colors,
          stroke: { width: 0 },
          legend: { show: false },
          dataLabels: { enabled: false },
        }}
        chartSeries={series}
        type={chartType}
        height={180}
      />
    );
  }

  const fields = [config.primaryField];
  if (config.secondaryField) fields.push(config.secondaryField);
  const { categories, series } = getTimeSeriesData(config.dataSource, fields);

  return (
    <SpkApexcharts
      chartOptions={{
        chart: {
          type: chartType,
          toolbar: { show: false },
          background: "transparent",
          zoom: { enabled: false },
        },
        colors,
        stroke: { width: chartType === "bar" ? 0 : 2, curve: "smooth" },
        fill: {
          type: chartType === "area" ? "gradient" : "solid",
          gradient: { opacityFrom: 0.4, opacityTo: 0.05 },
        },
        xaxis: {
          categories,
          labels: { show: false },
          axisBorder: { show: false },
        },
        yaxis: { labels: { show: false } },
        grid: { show: false },
        dataLabels: { enabled: false },
        tooltip: { enabled: false },
      }}
      chartSeries={series.map((s) => ({ ...s, type: chartType }))}
      type={chartType}
      height={180}
    />
  );
}
