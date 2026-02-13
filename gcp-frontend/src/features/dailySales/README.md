# Daily Sales Dashboard

A professional, SaaS-style daily sales dashboard for a 40-unit restaurant franchisor. Built with Next.js, React, TypeScript, and ApexCharts.

## Features

### UI Components

- **KPI Cards**: 4 large metric cards displaying Total System Sales, Guest Traffic, Average Check, and Comp Sales % with YoY variance
- **Purchase Activity Chart**: Dual-axis bar/line chart showing Sales and Guest Traffic over the last 30 days
- **Time Horizon Grid**: PTD, QTD, YTD comparison table with sales, traffic, and variance to LY
- **Segment Breakdown Table**: Corporate vs Franchise and Comp vs Non-Comp stores comparison
- **Leaderboard Widgets**: Top 5 and Bottom 5 performing units by Comp Sales
- **Sales Channel Chart**: Donut chart showing Dine-In, Togo, and Catering breakdown
- **Quartile AUV Table**: Store performance by quartile with AUV and delta values

### Interactive Controls

- **Date Picker**: Select any historical date (defaults to yesterday)
- **View Filter Toggle**: System-Wide, Corporate-Only, or Franchise-Only views
- **Time Range Selector**: 1D, 1W, 1M, 3M, YTD, 1Y for the trend chart

### Design

- Dark-mode optimized theme (works with theme switcher)
- High-contrast data visualizations
- Emerald Green (#10b981) for positive variance
- Crimson Red (#ef4444) for negative variance
- Clean SaaS-style aesthetic (Stripe/Datadog inspired)
- Responsive 12-column grid layout

## File Structure

```
src/features/dailySales/
├── components/
│   ├── DailySalesDashboard.tsx  # Main dashboard component
│   ├── KPICard.tsx              # Individual KPI metric card
│   ├── SalesTrendChart.tsx      # Bar/line combo chart
│   ├── TimeHorizonGrid.tsx      # PTD/QTD/YTD table
│   ├── SegmentTable.tsx         # Segment breakdown table
│   ├── Leaderboard.tsx          # Top/Bottom performers
│   ├── QuartileTable.tsx        # AUV by quartile
│   ├── SalesChannelChart.tsx    # Donut chart
│   └── index.ts                 # Component exports
├── data/
│   └── placeholderData.ts       # Mock data for development
├── types.ts                     # TypeScript interfaces
├── index.ts                     # Feature exports
└── README.md                    # This file
```

## Page Route

```
pages/app/analytics/daily-sales.tsx
```

Accessible at: `/app/analytics/daily-sales`

## Styling

Custom SCSS located at:

```
public/assets/scss/pages/_daily-sales.scss
```

## Data Types

```typescript
// View filter for System-Wide, Corporate, Franchise
type ViewFilter = "system" | "corporate" | "franchise";

// Time horizons for comparison
type TimeHorizon = "PTD" | "QTD" | "YTD";

// KPI metric structure
interface KPIMetric {
  label: string;
  value: number;
  previousValue: number;
  changePercent: number;
  format: "currency" | "number" | "percent";
}

// Daily data point for charts
interface DailyDataPoint {
  date: string;
  sales: number;
  traffic: number;
}

// Store performance for leaderboard
interface StorePerformance {
  storeId: string;
  storeName: string;
  location: string;
  compSalesPercent: number;
  sales: number;
}
```

## Integration Notes

### Placeholder Data

All data is currently placeholder/mock data in `data/placeholderData.ts`. To integrate with a real backend:

1. Create API functions in `src/features/dailySales/api/`
2. Create custom hooks in `src/features/dailySales/hooks/`
3. Replace placeholder imports in `DailySalesDashboard.tsx`

### Expected API Endpoints

```
GET /api/daily-sales/kpis?date=YYYY-MM-DD&view=system|corporate|franchise
GET /api/daily-sales/trend?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&view=...
GET /api/daily-sales/time-horizons?date=YYYY-MM-DD&view=...
GET /api/daily-sales/segments?date=YYYY-MM-DD
GET /api/daily-sales/leaderboard?date=YYYY-MM-DD&type=top|bottom&limit=5
```

## Dependencies

- React 18+
- Next.js 15+
- react-bootstrap
- apexcharts / react-apexcharts
- flatpickr / react-flatpickr

All dependencies are already included in the project's package.json.
