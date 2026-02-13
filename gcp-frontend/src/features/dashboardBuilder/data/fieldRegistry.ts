import type { DataField, DataSourceKey } from "../types";

export const dataFields: DataField[] = [
  // Sales fields
  {
    id: "sales",
    label: "Sales",
    category: "sales",
    dataType: "currency",
    aggregatable: true,
    source: "dailySales",
    description: "Total sales amount",
  },
  {
    id: "weeklySales",
    label: "Weekly Sales",
    category: "sales",
    dataType: "currency",
    aggregatable: true,
    source: "weeklySales",
    description: "Total weekly sales",
  },
  {
    id: "avgTicket",
    label: "Average Ticket",
    category: "sales",
    dataType: "currency",
    aggregatable: false,
    source: "dailySales",
    description: "Average transaction amount",
  },

  // Traffic fields
  {
    id: "traffic",
    label: "Traffic",
    category: "traffic",
    dataType: "number",
    aggregatable: true,
    source: "dailySales",
    description: "Customer traffic count",
  },
  {
    id: "weeklyTraffic",
    label: "Weekly Traffic",
    category: "traffic",
    dataType: "number",
    aggregatable: true,
    source: "weeklySales",
    description: "Total weekly traffic",
  },

  // Growth fields
  {
    id: "salesChangePercent",
    label: "Sales Change %",
    category: "growth",
    dataType: "percent",
    aggregatable: false,
    source: "weeklySales",
    description: "Week-over-week sales change",
  },
  {
    id: "trafficChangePercent",
    label: "Traffic Change %",
    category: "growth",
    dataType: "percent",
    aggregatable: false,
    source: "weeklySales",
    description: "Week-over-week traffic change",
  },
  {
    id: "industryGrowthPercent",
    label: "Industry Growth %",
    category: "growth",
    dataType: "percent",
    aggregatable: false,
    source: "weeklySales",
    description: "Industry benchmark growth",
  },

  // Store fields
  {
    id: "storeCount",
    label: "Store Count",
    category: "store",
    dataType: "number",
    aggregatable: true,
    source: "storeMetrics",
    description: "Number of stores",
  },
  {
    id: "corporateStores",
    label: "Corporate Stores",
    category: "store",
    dataType: "number",
    aggregatable: true,
    source: "storeMetrics",
    description: "Number of corporate stores",
  },
  {
    id: "franchiseStores",
    label: "Franchise Stores",
    category: "store",
    dataType: "number",
    aggregatable: true,
    source: "storeMetrics",
    description: "Number of franchise stores",
  },

  // Channel fields
  {
    id: "dineInSales",
    label: "Dine-In Sales",
    category: "channel",
    dataType: "currency",
    aggregatable: true,
    source: "channelBreakdown",
    description: "Dine-in channel sales",
  },
  {
    id: "toGoSales",
    label: "To-Go Sales",
    category: "channel",
    dataType: "currency",
    aggregatable: true,
    source: "channelBreakdown",
    description: "To-go channel sales",
  },
  {
    id: "cateringSales",
    label: "Catering Sales",
    category: "channel",
    dataType: "currency",
    aggregatable: true,
    source: "channelBreakdown",
    description: "Catering channel sales",
  },

  // Time fields
  {
    id: "ptdSales",
    label: "PTD Sales",
    category: "time",
    dataType: "currency",
    aggregatable: false,
    source: "timeHorizons",
    description: "Period-to-date sales",
  },
  {
    id: "qtdSales",
    label: "QTD Sales",
    category: "time",
    dataType: "currency",
    aggregatable: false,
    source: "timeHorizons",
    description: "Quarter-to-date sales",
  },
  {
    id: "ytdSales",
    label: "YTD Sales",
    category: "time",
    dataType: "currency",
    aggregatable: false,
    source: "timeHorizons",
    description: "Year-to-date sales",
  },
];

export const dataSourceLabels: Record<DataSourceKey, string> = {
  dailySales: "Daily Sales",
  weeklySales: "Weekly Sales",
  storeMetrics: "Store Metrics",
  channelBreakdown: "Channel Breakdown",
  timeHorizons: "Time Horizons",
};

export function getFieldsBySource(source: DataSourceKey): DataField[] {
  return dataFields.filter((f) => f.source === source);
}

export function getFieldsByCategory(
  category: DataField["category"],
): DataField[] {
  return dataFields.filter((f) => f.category === category);
}

export function getFieldById(id: string): DataField | undefined {
  return dataFields.find((f) => f.id === id);
}
