# Frontend-Backend Integration Guide

This document describes the data structures and API contracts needed to integrate the Main Dashboard frontend with the AWS backend.

## Overview

The Main Dashboard (`/app/analytics/daily-sales`) displays sales analytics with the following features:

- **View Filter**: Dropdown to filter all data by segment (System-Wide, Corporate-Only, Franchise-Only, Comp-Only)
- **KPI Cards**: 4 metric cards with time range selector (1D, 1W, 1M, 3M)
- **Sales Trend Chart**: Line chart showing daily sales/traffic over time
- **Store Rankings**: Top and bottom performing stores with time range selector
- **Segment Table**: Breakdown by segment type
- **Time Horizon Grid**: PTD, QTD, YTD metrics
- **Quartile Table**: Store performance by quartile

---

## TypeScript Interfaces

All types are defined in `src/features/dailySales/types.ts`:

### ViewFilter

```typescript
type ViewFilter = "system" | "corporate" | "franchise" | "comp";
```

### KPIMetric

```typescript
interface KPIMetric {
  label: string; // Display label (e.g., "Total System Sales")
  value: number; // Current value
  previousValue: number; // Previous period value (for calculating change)
  changePercent: number; // % change vs. last year
  changePercentIndustry?: number; // % change vs. industry benchmark (optional)
  budgetPercent?: number; // % of budget achieved (optional, shows circular progress)
  format: "currency" | "number" | "percent";
}
```

### DailyDataPoint

```typescript
interface DailyDataPoint {
  date: string; // ISO date string "YYYY-MM-DD"
  sales: number; // Sales amount in dollars
  traffic: number; // Guest traffic count
}
```

### TimeHorizonData

```typescript
type TimeHorizon = "PTD" | "QTD" | "YTD";

interface TimeHorizonData {
  horizon: TimeHorizon;
  sales: number; // Total sales for period
  trafficCount: number; // Total traffic for period
  varianceToLY: number; // % variance to last year
  varianceToIndustry: number; // % variance to industry
}
```

### SegmentRow

```typescript
interface SegmentRow {
  segment: string; // Segment name (e.g., "Corporate", "Franchise")
  sales: number; // Total sales
  traffic: number; // Traffic count
  avgCheck: number; // Average check amount
  compSales: number; // Comp sales % (null for non-comp)
}
```

### StorePerformance

```typescript
interface StorePerformance {
  storeId: string;
  storeName: string;
  location: string; // City, State format
  compSalesPercent: number; // Comp sales % change
  sales: number; // Total sales
  customerServiceRating: number; // 1-5 scale
  rankChange: number; // Positive = moved up, negative = moved down
}
```

### QuartileData

```typescript
interface QuartileData {
  quartile: string; // "#1", "#2", "#3", "#4", or "Total"
  auv: number; // Average unit volume
  delta: number; // Change from previous period
}
```

---

## Required API Endpoints

### 1. KPI Metrics

```
GET /api/analytics/kpi
```

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| viewFilter | ViewFilter | Yes | "system", "corporate", "franchise", or "comp" |
| timeRange | string | Yes | "1D", "1W", "1M", or "3M" |

**Response:**

```json
{
  "metrics": [
    {
      "label": "Total System Sales",
      "value": 847250,
      "previousValue": 812400,
      "changePercent": 4.3,
      "changePercentIndustry": 2.1,
      "budgetPercent": 102.5,
      "format": "currency"
    },
    {
      "label": "Total Guest Traffic",
      "value": 24680,
      "previousValue": 25120,
      "changePercent": -1.8,
      "changePercentIndustry": -0.5,
      "budgetPercent": 98.7,
      "format": "number"
    },
    {
      "label": "Average Check",
      "value": 34.32,
      "previousValue": 32.34,
      "changePercent": 6.1,
      "changePercentIndustry": 3.2,
      "format": "currency"
    },
    {
      "label": "Comp Sales %",
      "value": 3.2,
      "previousValue": 2.8,
      "changePercent": 0.4,
      "changePercentIndustry": 1.5,
      "format": "percent"
    }
  ]
}
```

**Notes:**

- The first KPI label should change based on viewFilter:
  - system: "Total System Sales"
  - corporate: "Corporate Sales"
  - franchise: "Franchise Sales"
  - comp: "Comp Store Sales"
- `budgetPercent` is only needed for Sales and Traffic KPIs (shows circular progress indicator)
- `changePercentIndustry` is optional but recommended for all KPIs

---

### 2. Daily Trend Data

```
GET /api/analytics/daily-trend
```

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| viewFilter | ViewFilter | Yes | Filter by segment |
| days | number | No | Number of days (default: 30, max: 365) |

**Response:**

```json
{
  "data": [
    { "date": "2025-01-15", "sales": 28500, "traffic": 890 },
    { "date": "2025-01-16", "sales": 31200, "traffic": 975 },
    ...
  ]
}
```

**Notes:**

- Frontend will filter this data based on chart time range (1D, 1W, 1M, 3M, YTD, 1Y)
- Always return at least 30 days of data for chart smoothness

---

### 3. Time Horizon Data

```
GET /api/analytics/time-horizon
```

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| viewFilter | ViewFilter | Yes | Filter by segment |

**Response:**

```json
{
  "data": [
    {
      "horizon": "PTD",
      "sales": 423500,
      "trafficCount": 12340,
      "varianceToLY": 3.8,
      "varianceToIndustry": 1.5
    },
    {
      "horizon": "QTD",
      "sales": 2847250,
      "trafficCount": 82450,
      "varianceToLY": 2.1,
      "varianceToIndustry": -0.3
    },
    {
      "horizon": "YTD",
      "sales": 10234500,
      "trafficCount": 298750,
      "varianceToLY": 4.5,
      "varianceToIndustry": 2.2
    }
  ]
}
```

---

### 4. Segment Data

```
GET /api/analytics/segments
```

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| viewFilter | ViewFilter | Yes | Filter by segment |

**Response:**

```json
{
  "data": [
    {
      "segment": "Corporate",
      "sales": 423500,
      "traffic": 12340,
      "avgCheck": 34.32,
      "compSales": 4.2
    },
    {
      "segment": "Franchise",
      "sales": 423750,
      "traffic": 12340,
      "avgCheck": 34.35,
      "compSales": 2.8
    },
    {
      "segment": "Comp Stores",
      "sales": 782500,
      "traffic": 22800,
      "avgCheck": 34.32,
      "compSales": 3.5
    },
    {
      "segment": "Non-Comp/New",
      "sales": 64750,
      "traffic": 1880,
      "avgCheck": 34.44,
      "compSales": null
    }
  ]
}
```

**Notes:**

- Segments change based on viewFilter:
  - system: Corporate, Franchise, Comp Stores, Non-Comp/New
  - corporate: Region West, Region Central, Region East
  - franchise: Region West, Region Central, Region East
  - comp: Corporate Comp, Franchise Comp
- `compSales` is `null` for non-comp stores

---

### 5. Store Performance (Leaderboard)

```
GET /api/analytics/store-performance
```

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| viewFilter | ViewFilter | Yes | Filter by segment |
| timeRange | string | Yes | "1D", "1W", "1M", or "3M" |
| type | string | Yes | "top" or "bottom" |
| limit | number | No | Number of stores (default: 5) |

**Response:**

```json
{
  "stores": [
    {
      "storeId": "15",
      "storeName": "Store 15",
      "location": "San Francisco, CA",
      "compSalesPercent": 12.4,
      "sales": 19907,
      "customerServiceRating": 4.8,
      "rankChange": 3
    },
    ...
  ]
}
```

**Notes:**

- `rankChange`: positive = moved up in rankings, negative = moved down, 0 = no change
- `customerServiceRating`: 1-5 scale with 1 decimal place
- Top performers sorted by highest compSalesPercent
- Bottom performers sorted by lowest compSalesPercent

---

### 6. Quartile Data

```
GET /api/analytics/quartiles
```

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| viewFilter | ViewFilter | Yes | Filter by segment |

**Response:**

```json
{
  "data": [
    { "quartile": "#1", "auv": 1700, "delta": 10 },
    { "quartile": "#2", "auv": 1300, "delta": 30 },
    { "quartile": "#3", "auv": 1100, "delta": -50 },
    { "quartile": "#4", "auv": 900, "delta": -35 },
    { "quartile": "Total", "auv": 1100, "delta": -25 }
  ]
}
```

---

## Current Placeholder Data Location

All placeholder data is in `src/features/dailySales/data/placeholderData.ts`. This file exports:

```typescript
// Functions that accept viewFilter and return filtered data
export const getKpiMetrics = (viewFilter: ViewFilter, timeRange: string): KPIMetric[]
export const getDailyTrendData = (viewFilter: ViewFilter): DailyDataPoint[]
export const getTimeHorizonData = (viewFilter: ViewFilter): TimeHorizonData[]
export const getSegmentData = (viewFilter: ViewFilter): SegmentRow[]
export const getTopPerformers = (viewFilter: ViewFilter): StorePerformance[]
export const getBottomPerformers = (viewFilter: ViewFilter): StorePerformance[]
export const getQuartileData = (viewFilter: ViewFilter): QuartileData[]
```

To integrate with the backend:

1. Create API client functions that call your endpoints
2. Replace the placeholder function calls in `src/features/dailySales/components/DailySalesDashboard.tsx`
3. Use React Query, SWR, or similar for data fetching with caching

---

## Dashboard Component Structure

```
DailySalesDashboard.tsx (main component)
├── KPICard.tsx (4 metric cards with CircularProgress)
├── SalesTrendChart.tsx (ApexCharts line chart)
├── Leaderboard.tsx (top/bottom store lists)
├── SegmentTable.tsx (segment breakdown table)
├── TimeHorizonGrid.tsx (PTD/QTD/YTD grid)
├── SalesChannelChart.tsx (pie chart - static for now)
└── QuartileTable.tsx (quartile performance table)
```

---

## UI Behavior

### View Filter Dropdown

- Located in page header
- Changes ALL data on the page when selected
- Options: System-Wide, Corporate-Only, Franchise-Only, Comp-Only

### KPI Time Range Selector

- Located above KPI cards
- Only affects the 4 KPI cards
- Options: 1D, 1W, 1M, 3M

### Chart Time Range Selector

- Located in chart header
- Only affects the sales trend chart
- Options: 1D, 1W, 1M, 3M, YTD, 1Y

### Leaderboard Time Range Selector

- Located above store lists
- Only affects store performance data
- Options: 1D, 1W, 1M, 3M

---

## Notes for Backend Implementation

1. **All endpoints should support the viewFilter parameter** - this is the primary filter for the entire dashboard

2. **Time ranges are separate per component** - the KPI cards, chart, and leaderboard each have independent time range selectors

3. **Industry comparison data** - If industry benchmark data is not available, you can omit `changePercentIndustry` and `varianceToIndustry` fields

4. **Budget data** - If budget tracking is not available, omit `budgetPercent` field (circular progress won't show)

5. **Comp vs Non-Comp** - The "comp" filter should only include stores that have been open for at least 1 year (comparable stores)

6. **Date format** - Use ISO 8601 date strings (YYYY-MM-DD) for all date fields

7. **Number formatting** - Return raw numbers; the frontend handles formatting (currency symbols, K/M suffixes, etc.)

---

## Example Integration Code

Replace placeholder calls with API calls in `DailySalesDashboard.tsx`:

```typescript
// Before (placeholder)
const currentKpiMetrics = useMemo(
  () => getKpiMetrics(viewFilter, kpiTimeRange),
  [viewFilter, kpiTimeRange],
);

// After (API integration with React Query)
const { data: currentKpiMetrics } = useQuery(
  ["kpi", viewFilter, kpiTimeRange],
  () => fetchKpiMetrics(viewFilter, kpiTimeRange),
  { staleTime: 60000 },
);
```

---

## Contact

For questions about the frontend implementation, check:

- Component code: `src/features/dailySales/components/`
- Types: `src/features/dailySales/types.ts`
- Placeholder data: `src/features/dailySales/data/placeholderData.ts`
