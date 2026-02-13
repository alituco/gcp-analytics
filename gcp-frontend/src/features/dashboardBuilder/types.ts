// Widget Types
export type WidgetType =
  | "kpi-card"
  | "line-chart"
  | "bar-chart"
  | "pie-chart"
  | "donut-chart"
  | "area-chart"
  | "data-table";

// Data Sources
export type DataSourceKey =
  | "dailySales"
  | "weeklySales"
  | "storeMetrics"
  | "channelBreakdown"
  | "timeHorizons";

// Grid Position & Size
export interface GridPosition {
  x: number;
  y: number;
}

export interface WidgetSize {
  w: number;
  h: number;
}

// Data Field Definition
export type DataCategory =
  | "sales"
  | "traffic"
  | "growth"
  | "store"
  | "time"
  | "channel";
export type DataType = "number" | "currency" | "percent" | "string" | "date";
export type FormatType = "currency" | "number" | "percent" | "compact";

export interface DataField {
  id: string;
  label: string;
  category: DataCategory;
  dataType: DataType;
  aggregatable: boolean;
  source: DataSourceKey;
  description?: string;
}

// Calculated Fields
export interface CalculatedField {
  id: string;
  name: string;
  formula: string;
  format: FormatType;
  dependencies: string[];
}

// Chart Options
export interface ChartOptions {
  chartType: "line" | "bar" | "area" | "pie" | "donut";
  colors?: string[];
  showLegend?: boolean;
  showLabels?: boolean;
  stacked?: boolean;
  curved?: boolean;
}

// KPI Options
export interface KPIOptions {
  format: FormatType;
  comparisonField?: string;
  comparisonLabel?: string;
  icon?: string;
  iconColor?: string;
}

// Table Options
export interface TableColumn {
  field: string;
  label: string;
  format?: FormatType;
  width?: string;
}

export interface TableOptions {
  columns: TableColumn[];
  sortBy?: string;
  sortDirection?: "asc" | "desc";
  pageSize?: number;
}

// Widget Configuration
export interface WidgetConfig {
  id: string;
  type: WidgetType;
  title: string;
  subtitle?: string;
  dataSource: DataSourceKey;

  // Field mapping
  primaryField: string;
  secondaryField?: string;
  categoryField?: string;

  // Visualization options
  chartOptions?: ChartOptions;
  kpiOptions?: KPIOptions;
  tableOptions?: TableOptions;

  // Layout (react-grid-layout format)
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
}

// Dashboard State
export interface Dashboard {
  id: string;
  name: string;
  description?: string;
  widgets: WidgetConfig[];
  calculatedFields: CalculatedField[];
  createdAt: string;
  updatedAt: string;
}

// State Management Actions
export type DashboardAction =
  | { type: "ADD_WIDGET"; payload: WidgetConfig }
  | {
      type: "UPDATE_WIDGET";
      payload: { id: string; config: Partial<WidgetConfig> };
    }
  | { type: "DELETE_WIDGET"; payload: string }
  | { type: "UPDATE_LAYOUT"; payload: WidgetConfig[] }
  | { type: "ADD_CALCULATED_FIELD"; payload: CalculatedField }
  | { type: "DELETE_CALCULATED_FIELD"; payload: string }
  | { type: "UPDATE_CALCULATED_FIELD"; payload: CalculatedField }
  | { type: "LOAD_DASHBOARD"; payload: Dashboard }
  | { type: "SET_NAME"; payload: string }
  | { type: "RESET_DASHBOARD" };

// Modal State
export interface WidgetConfigModalState {
  show: boolean;
  widget: WidgetConfig | null;
  isNew: boolean;
}
