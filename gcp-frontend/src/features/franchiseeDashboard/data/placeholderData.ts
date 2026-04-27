import type {
  FranchiseeKPI,
  TrafficDataPoint,
  DemographicSegment,
  SKUPerformance,
  AlertItem,
  RestaurantInfo,
  HeatmapPoint,
  AOVBucket,
  RollingAveragePoint,
  BasketItem,
  ForecastPoint,
} from "../types";
import type {
  DaypartFilter,
  SalesChannel,
  FranchiseeTimeRange,
} from "../types";

// ─── Restaurant Info ────────────────────────────────────────────────────────
export const restaurantInfo: RestaurantInfo = {
  id: "RTX-0042",
  name: "Rusty Taco #42 – Uptown Dallas",
  address: "2928 McKinney Ave, Dallas, TX 75204",
  lat: 32.8031,
  lng: -96.7974,
  openDate: "2019-03-15",
  owner: "J. Morales",
};

// ─── KPI base data per time range ───────────────────────────────────────────
const kpiBase: Record<
  FranchiseeTimeRange,
  {
    revenue: number;
    avgCheck: number;
    transactions: number;
    salesPerHour: number;
    convRate: number;
    revPerTraffic: number;
    yoy: number[];
    wow: number[];
  }
> = {
  "1D": {
    revenue: 4820,
    avgCheck: 12.4,
    transactions: 389,
    salesPerHour: 602,
    convRate: 18.4,
    revPerTraffic: 2.28,
    yoy: [6.2, -1.1, 4.8, 3.3, 8.1, 5.5],
    wow: [2.1, -0.5, 1.8, 1.2, 3.4, 2.2],
  },
  "1W": {
    revenue: 33740,
    avgCheck: 12.8,
    transactions: 2636,
    salesPerHour: 598,
    convRate: 19.1,
    revPerTraffic: 2.34,
    yoy: [7.4, 0.8, 5.1, 3.9, 9.2, 6.1],
    wow: [3.2, 1.1, 2.9, 2.1, 4.8, 3.5],
  },
  "1M": {
    revenue: 144600,
    avgCheck: 12.6,
    transactions: 11476,
    salesPerHour: 601,
    convRate: 18.8,
    revPerTraffic: 2.31,
    yoy: [8.1, 1.4, 6.2, 4.7, 10.5, 7.3],
    wow: [4.1, 1.9, 3.8, 2.8, 5.6, 4.2],
  },
  "3M": {
    revenue: 432800,
    avgCheck: 12.5,
    transactions: 34624,
    salesPerHour: 597,
    convRate: 18.2,
    revPerTraffic: 2.26,
    yoy: [9.3, 2.2, 7.4, 5.8, 11.8, 8.6],
    wow: [5.2, 2.6, 4.9, 3.7, 6.9, 5.1],
  },
  YTD: {
    revenue: 576400,
    avgCheck: 12.4,
    transactions: 46484,
    salesPerHour: 595,
    convRate: 17.9,
    revPerTraffic: 2.23,
    yoy: [10.1, 2.8, 8.3, 6.4, 12.9, 9.4],
    wow: [5.8, 3.1, 5.6, 4.3, 7.8, 5.9],
  },
  "1Y": {
    revenue: 1728000,
    avgCheck: 12.3,
    transactions: 140488,
    salesPerHour: 592,
    convRate: 17.6,
    revPerTraffic: 2.19,
    yoy: [11.4, 3.5, 9.5, 7.2, 14.3, 10.8],
    wow: [6.4, 3.8, 6.3, 5.0, 8.9, 6.7],
  },
};

// daypart multipliers for revenue
const daypartMultiplier: Record<DaypartFilter, number> = {
  all: 1.0,
  breakfast: 0.22,
  lunch: 0.38,
  dinner: 0.31,
  late_night: 0.09,
};

const channelMultiplier: Record<SalesChannel, number> = {
  all: 1.0,
  dine_in: 0.55,
  pickup: 0.3,
  delivery: 0.15,
};

export function getKPIs(
  timeRange: FranchiseeTimeRange,
  daypart: DaypartFilter,
  channel: SalesChannel,
): FranchiseeKPI[] {
  const b = kpiBase[timeRange];
  const dm = daypartMultiplier[daypart];
  const cm = channelMultiplier[channel];
  const m = dm * cm;

  const labels = [
    "Total Revenue",
    "Avg Check Size",
    "Total Transactions",
    "Sales per Hour",
    "Conv. Rate",
    "Rev / Traffic Unit",
  ];
  const values = [
    b.revenue * m,
    b.avgCheck * (daypart === "all" ? 1 : daypart === "dinner" ? 1.12 : 0.96),
    Math.round(b.transactions * m),
    b.salesPerHour * m,
    b.convRate *
      (channel === "dine_in" ? 1.1 : channel === "delivery" ? 0.7 : 1.0),
    b.revPerTraffic * m,
  ];
  const formats: FranchiseeKPI["format"][] = [
    "currency",
    "currency",
    "number",
    "currency",
    "percent",
    "currency",
  ];

  return labels.map((label, i) => ({
    label,
    value: values[i],
    format: formats[i],
    yoyChange: b.yoy[i],
    wowChange: b.wow[i],
  }));
}

// ─── Traffic Data (hourly) ───────────────────────────────────────────────────
const daypartHourRanges: Record<DaypartFilter, [number, number]> = {
  all: [6, 24],
  breakfast: [6, 11],
  lunch: [11, 15],
  dinner: [17, 22],
  late_night: [22, 26],
};

export function getTrafficData(daypart: DaypartFilter): TrafficDataPoint[] {
  const fullData: TrafficDataPoint[] = [
    {
      hour: 6,
      label: "6 AM",
      footTraffic: 120,
      vehicleTraffic: 210,
      transactions: 18,
      conversionRate: 8.2,
    },
    {
      hour: 7,
      label: "7 AM",
      footTraffic: 280,
      vehicleTraffic: 490,
      transactions: 44,
      conversionRate: 10.1,
    },
    {
      hour: 8,
      label: "8 AM",
      footTraffic: 420,
      vehicleTraffic: 710,
      transactions: 72,
      conversionRate: 12.4,
    },
    {
      hour: 9,
      label: "9 AM",
      footTraffic: 360,
      vehicleTraffic: 640,
      transactions: 61,
      conversionRate: 11.8,
    },
    {
      hour: 10,
      label: "10 AM",
      footTraffic: 310,
      vehicleTraffic: 570,
      transactions: 52,
      conversionRate: 11.2,
    },
    {
      hour: 11,
      label: "11 AM",
      footTraffic: 580,
      vehicleTraffic: 890,
      transactions: 112,
      conversionRate: 16.3,
    },
    {
      hour: 12,
      label: "12 PM",
      footTraffic: 940,
      vehicleTraffic: 1240,
      transactions: 198,
      conversionRate: 20.4,
    },
    {
      hour: 13,
      label: "1 PM",
      footTraffic: 880,
      vehicleTraffic: 1180,
      transactions: 184,
      conversionRate: 19.8,
    },
    {
      hour: 14,
      label: "2 PM",
      footTraffic: 620,
      vehicleTraffic: 980,
      transactions: 118,
      conversionRate: 17.1,
    },
    {
      hour: 15,
      label: "3 PM",
      footTraffic: 480,
      vehicleTraffic: 820,
      transactions: 84,
      conversionRate: 14.6,
    },
    {
      hour: 16,
      label: "4 PM",
      footTraffic: 520,
      vehicleTraffic: 870,
      transactions: 92,
      conversionRate: 15.2,
    },
    {
      hour: 17,
      label: "5 PM",
      footTraffic: 740,
      vehicleTraffic: 1060,
      transactions: 148,
      conversionRate: 18.7,
    },
    {
      hour: 18,
      label: "6 PM",
      footTraffic: 920,
      vehicleTraffic: 1280,
      transactions: 192,
      conversionRate: 21.3,
    },
    {
      hour: 19,
      label: "7 PM",
      footTraffic: 860,
      vehicleTraffic: 1190,
      transactions: 178,
      conversionRate: 20.6,
    },
    {
      hour: 20,
      label: "8 PM",
      footTraffic: 680,
      vehicleTraffic: 1010,
      transactions: 132,
      conversionRate: 18.2,
    },
    {
      hour: 21,
      label: "9 PM",
      footTraffic: 540,
      vehicleTraffic: 860,
      transactions: 102,
      conversionRate: 16.9,
    },
    {
      hour: 22,
      label: "10 PM",
      footTraffic: 420,
      vehicleTraffic: 730,
      transactions: 78,
      conversionRate: 14.8,
    },
    {
      hour: 23,
      label: "11 PM",
      footTraffic: 310,
      vehicleTraffic: 580,
      transactions: 54,
      conversionRate: 12.1,
    },
  ];

  if (daypart === "all") return fullData;

  const [start, end] = daypartHourRanges[daypart];
  return fullData.filter((d) => d.hour >= start && d.hour < end);
}

// ─── Heatmap Points (foot traffic around restaurant) ────────────────────────
export function getHeatmapPoints(): HeatmapPoint[] {
  const center = { lat: restaurantInfo.lat, lng: restaurantInfo.lng };
  const points: HeatmapPoint[] = [];
  const clusters = [
    {
      lat: center.lat,
      lng: center.lng,
      radius: 0.002,
      count: 30,
      baseIntensity: 0.9,
    },
    {
      lat: center.lat + 0.004,
      lng: center.lng - 0.003,
      radius: 0.003,
      count: 20,
      baseIntensity: 0.6,
    },
    {
      lat: center.lat - 0.005,
      lng: center.lng + 0.002,
      radius: 0.002,
      count: 15,
      baseIntensity: 0.5,
    },
    {
      lat: center.lat + 0.006,
      lng: center.lng + 0.005,
      radius: 0.004,
      count: 25,
      baseIntensity: 0.7,
    },
    {
      lat: center.lat - 0.003,
      lng: center.lng - 0.006,
      radius: 0.003,
      count: 18,
      baseIntensity: 0.55,
    },
  ];

  clusters.forEach((cluster) => {
    for (let i = 0; i < cluster.count; i++) {
      const angle = Math.random() * 2 * Math.PI;
      const dist = Math.random() * cluster.radius;
      points.push({
        lat: cluster.lat + dist * Math.cos(angle),
        lng: cluster.lng + dist * Math.sin(angle),
        intensity: cluster.baseIntensity * (0.7 + Math.random() * 0.3),
      });
    }
  });
  return points;
}

// ─── Demographics ────────────────────────────────────────────────────────────
export const demographicData: DemographicSegment[] = [
  {
    type: "Young Professional",
    percentage: 31,
    avgOrderValue: 14.2,
    visitFrequencyDays: 8,
    color: "#6366f1",
  },
  {
    type: "Family",
    percentage: 24,
    avgOrderValue: 38.6,
    visitFrequencyDays: 14,
    color: "#10b981",
  },
  {
    type: "Student",
    percentage: 19,
    avgOrderValue: 9.8,
    visitFrequencyDays: 6,
    color: "#f59e0b",
  },
  {
    type: "Corporate Lunch",
    percentage: 16,
    avgOrderValue: 16.4,
    visitFrequencyDays: 5,
    color: "#3b82f6",
  },
  {
    type: "Tourist / Casual",
    percentage: 10,
    avgOrderValue: 13.1,
    visitFrequencyDays: 60,
    color: "#8b5cf6",
  },
];

// ─── SKU Performance ─────────────────────────────────────────────────────────
export function getTopSKUs(timeRange: FranchiseeTimeRange): SKUPerformance[] {
  const multiplier = {
    "1D": 1,
    "1W": 7,
    "1M": 30,
    "3M": 90,
    YTD: 120,
    "1Y": 365,
  }[timeRange];
  const base: Omit<SKUPerformance, "revenue" | "units">[] = [
    {
      rank: 1,
      name: "OG Taco",
      attachRate: 68.2,
      revenueShare: 18.4,
      trend: "up",
    },
    {
      rank: 2,
      name: "Brisket Taco",
      attachRate: 52.1,
      revenueShare: 14.2,
      trend: "up",
    },
    {
      rank: 3,
      name: "Chips & Queso",
      attachRate: 61.4,
      revenueShare: 11.8,
      trend: "flat",
    },
    {
      rank: 4,
      name: "Margarita (16oz)",
      attachRate: 34.8,
      revenueShare: 10.3,
      trend: "up",
    },
    {
      rank: 5,
      name: "Loaded Nachos",
      attachRate: 28.9,
      revenueShare: 8.7,
      trend: "down",
    },
    {
      rank: 6,
      name: "Fish Taco",
      attachRate: 24.3,
      revenueShare: 7.1,
      trend: "up",
    },
    {
      rank: 7,
      name: "Bean & Cheese",
      attachRate: 22.1,
      revenueShare: 6.4,
      trend: "flat",
    },
    {
      rank: 8,
      name: "Taco Plate (3)",
      attachRate: 19.8,
      revenueShare: 6.2,
      trend: "down",
    },
    {
      rank: 9,
      name: "Spicy Chicken",
      attachRate: 18.4,
      revenueShare: 5.8,
      trend: "up",
    },
    {
      rank: 10,
      name: "Mexican Rice",
      attachRate: 44.2,
      revenueShare: 5.4,
      trend: "flat",
    },
  ];
  const baseRevPerItem = [887, 685, 569, 496, 419, 342, 308, 299, 279, 260];
  return base.map((item, i) => ({
    ...item,
    revenue: Math.round(baseRevPerItem[i] * multiplier * 0.1),
    units: Math.round((baseRevPerItem[i] * multiplier * 0.1) / (8.9 + i * 0.4)),
  }));
}

// ─── Underperforming SKUs ────────────────────────────────────────────────────
export const underperformingSKUs = [
  { name: "Veggie Taco", revenue: 1240, trend: -18.4, units: 148 },
  { name: "Side Salad", revenue: 880, trend: -24.1, units: 110 },
  { name: "Kids Plate", revenue: 640, trend: -11.8, units: 80 },
];

// ─── AOV Distribution ─────────────────────────────────────────────────────--
export const aovDistribution: AOVBucket[] = [
  { bucket: "$0–8", count: 312, revenue: 1872 },
  { bucket: "$8–12", count: 1480, revenue: 14800 },
  { bucket: "$12–16", count: 2140, revenue: 29960 },
  { bucket: "$16–22", count: 1820, revenue: 34580 },
  { bucket: "$22–30", count: 890, revenue: 22250 },
  { bucket: "$30–45", count: 420, revenue: 15750 },
  { bucket: "$45+", count: 180, revenue: 9900 },
];

// ─── Basket Composition ──────────────────────────────────────────────────────
export const basketComposition: BasketItem[] = [
  { category: "Tacos", revenue: 62840, percentage: 43.5, color: "#6366f1" },
  { category: "Beverages", revenue: 36420, percentage: 25.2, color: "#3b82f6" },
  {
    category: "Sides & Extras",
    revenue: 25680,
    percentage: 17.8,
    color: "#10b981",
  },
  { category: "Platters", revenue: 14420, percentage: 9.98, color: "#f59e0b" },
  { category: "Desserts", revenue: 5240, percentage: 3.62, color: "#8b5cf6" },
];

// ─── Rolling Averages / Forecast ─────────────────────────────────────────────
function genForecastData(): ForecastPoint[] {
  const today = new Date();
  const points: ForecastPoint[] = [];
  let base = 4820;

  for (let i = -29; i <= 30; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    const dateStr = d.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
    const noise = (Math.random() - 0.5) * 600;
    const trend = i * 18;

    if (i <= 0) {
      points.push({
        date: dateStr,
        actual: Math.round(base + trend + noise),
        forecast: Math.round(base + trend),
        lower: Math.round(base + trend - 400),
        upper: Math.round(base + trend + 400),
      });
    } else {
      points.push({
        date: dateStr,
        actual: null,
        forecast: Math.round(base + trend),
        lower: Math.round(base + trend - 400 - i * 20),
        upper: Math.round(base + trend + 400 + i * 20),
      });
    }
  }
  return points;
}

export const forecastData: ForecastPoint[] = genForecastData();

// ─── Alerts ───────────────────────────────────────────────────────────────────
export const alertItems: AlertItem[] = [
  {
    id: "a1",
    severity: "warning",
    title: "Conv. Rate Dip – Lunch",
    message:
      "Conversion rate dropped to 16.2% during lunch (threshold: 18%). Traffic is up 12% but transactions are flat.",
    timestamp: "Today, 2:15 PM",
    metric: "Conversion Rate",
    threshold: 18,
    current: 16.2,
  },
  {
    id: "a2",
    severity: "danger",
    title: "AOV Drop – Dinner",
    message:
      "Average order value fell to $10.80 during dinner, down 13% vs. last week. Review upsell execution.",
    timestamp: "Yesterday, 9:00 PM",
    metric: "Dinner AOV",
    threshold: 12.4,
    current: 10.8,
  },
  {
    id: "a3",
    severity: "info",
    title: "Strong Saturday Traffic",
    message:
      "Last Saturday saw the highest foot traffic of the quarter (1,840 passers). Conversion held at 21.3%.",
    timestamp: "Sat, 11:58 PM",
  },
  {
    id: "a4",
    severity: "success",
    title: "Brisket Taco Attach Rate ↑",
    message:
      "Brisket Taco attach rate hit 54.8% this week, up 2.7pp. Upsell training appears to be working.",
    timestamp: "This week",
  },
];
