// Placeholder data for Weekly Sales Dashboard
import type {
  Store,
  StoreGroup,
  WeeklyDataPoint,
  CustomFilter,
  WeeklySalesKPI,
  WeeklyStoreDataPoint,
} from "../types";

// US States with coordinates for map
const stateCoordinates: Record<string, { lat: number; lng: number }> = {
  CA: { lat: 36.7783, lng: -119.4179 },
  TX: { lat: 31.9686, lng: -99.9018 },
  FL: { lat: 27.6648, lng: -81.5158 },
  NY: { lat: 43.2994, lng: -74.2179 },
  IL: { lat: 40.6331, lng: -89.3985 },
  PA: { lat: 41.2033, lng: -77.1945 },
  OH: { lat: 40.4173, lng: -82.9071 },
  GA: { lat: 32.1656, lng: -83.5085 },
  NC: { lat: 35.7596, lng: -79.0193 },
  MI: { lat: 44.3148, lng: -85.6024 },
  NJ: { lat: 40.0583, lng: -74.4057 },
  VA: { lat: 37.4316, lng: -78.6569 },
  WA: { lat: 47.7511, lng: -120.7401 },
  AZ: { lat: 34.0489, lng: -111.0937 },
  MA: { lat: 42.4072, lng: -71.3824 },
  TN: { lat: 35.5175, lng: -86.5804 },
  IN: { lat: 40.2672, lng: -86.1349 },
  MO: { lat: 37.9643, lng: -91.8318 },
  MD: { lat: 39.0458, lng: -76.6413 },
  WI: { lat: 43.7844, lng: -88.7879 },
  CO: { lat: 39.5501, lng: -105.7821 },
  MN: { lat: 46.7296, lng: -94.6859 },
  SC: { lat: 33.8361, lng: -81.1637 },
  AL: { lat: 32.3182, lng: -86.9023 },
  NV: { lat: 38.8026, lng: -116.4194 },
};

const cities: Record<string, { city: string; state: string }[]> = {
  CA: [
    { city: "Los Angeles", state: "CA" },
    { city: "San Francisco", state: "CA" },
    { city: "San Diego", state: "CA" },
    { city: "Sacramento", state: "CA" },
    { city: "Fresno", state: "CA" },
  ],
  TX: [
    { city: "Houston", state: "TX" },
    { city: "Dallas", state: "TX" },
    { city: "Austin", state: "TX" },
    { city: "San Antonio", state: "TX" },
    { city: "Fort Worth", state: "TX" },
  ],
  FL: [
    { city: "Miami", state: "FL" },
    { city: "Orlando", state: "FL" },
    { city: "Tampa", state: "FL" },
    { city: "Jacksonville", state: "FL" },
  ],
  NY: [
    { city: "New York City", state: "NY" },
    { city: "Buffalo", state: "NY" },
    { city: "Rochester", state: "NY" },
  ],
  IL: [
    { city: "Chicago", state: "IL" },
    { city: "Springfield", state: "IL" },
  ],
  GA: [
    { city: "Atlanta", state: "GA" },
    { city: "Savannah", state: "GA" },
  ],
  WA: [
    { city: "Seattle", state: "WA" },
    { city: "Spokane", state: "WA" },
  ],
  CO: [
    { city: "Denver", state: "CO" },
    { city: "Aurora", state: "CO" },
  ],
  AZ: [
    { city: "Phoenix", state: "AZ" },
    { city: "Mesa", state: "AZ" },
  ],
  NV: [{ city: "Las Vegas", state: "NV" }],
};

const franchisees = [
  "ABC Holdings",
  "XYZ Restaurants",
  "Quick Serve Inc",
  "Metro Dining",
  "Coastal Foods",
  "Heartland Group",
  "Pacific Ventures",
  "Mountain View LLC",
];

const salesBands = [
  "Q1 - Top 25% LY Sales",
  "Q2 - 50-75% LY Sales",
  "Q3 - 25-50% LY Sales",
  "Q4 - Bottom 25% LY Sales",
];
const geographies = ["Urban", "Suburban", "Rural"];
const regions = ["West", "Southwest", "Midwest", "Southeast", "Northeast"];

// Generate weekly history for a store
function generateStoreWeeklyHistory(baseSales: number): WeeklyStoreDataPoint[] {
  const data: WeeklyStoreDataPoint[] = [];
  const now = new Date();

  for (let i = 11; i >= 0; i--) {
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - i * 7);
    const weekNum = Math.ceil(
      (weekStart.getTime() -
        new Date(weekStart.getFullYear(), 0, 1).getTime()) /
        (7 * 24 * 60 * 60 * 1000),
    );

    const variation = 0.8 + Math.random() * 0.4; // 80% to 120% of base
    const sales = Math.round(baseSales * variation);
    const traffic = Math.round(sales / 35);

    // Growth vs previous week (random between -8% and +12%)
    const salesGrowthPercent = Math.round((Math.random() * 20 - 8) * 10) / 10;

    const grossSales = Math.round(sales * 1.08); // ~8% above net (discounts)
    const tax = Math.round(sales * 0.085); // ~8.5% tax on net sales
    data.push({
      week: weekStart.toISOString().split("T")[0],
      weekLabel: `W${weekNum}`,
      sales,
      grossSales,
      tax,
      traffic,
      salesGrowthPercent,
    });
  }

  return data;
}

// Generate 50 stores - 25 corporate, 25 franchise
function generateStores(): Store[] {
  const stores: Store[] = [];
  const states = Object.keys(stateCoordinates);
  let storeIndex = 0;

  // Generate 25 corporate stores
  for (let i = 0; i < 25; i++) {
    const state = states[storeIndex % states.length];
    const cityList = cities[state] || [{ city: state, state }];
    const cityInfo = cityList[i % cityList.length];
    const baseCoords = stateCoordinates[state];

    const sales = 40000 + Math.random() * 40000;
    const traffic = Math.round(sales / 35);

    stores.push({
      storeId: `C${String(i + 1).padStart(3, "0")}`,
      storeName: `${cityInfo.city} Main St`,
      type: "corporate",
      region: regions[Math.floor(i / 5) % regions.length],
      state: cityInfo.state,
      city: cityInfo.city,
      latitude: baseCoords.lat + (Math.random() - 0.5) * 2,
      longitude: baseCoords.lng + (Math.random() - 0.5) * 2,
      weeklySales: Math.round(sales),
      salesChangePercent: Math.round((Math.random() - 0.3) * 20 * 10) / 10,
      weeklyTraffic: traffic,
      trafficChangePercent: Math.round((Math.random() - 0.4) * 15 * 10) / 10,
      salesBand: salesBands[Math.floor(sales / 25000) % salesBands.length],
      geography: geographies[i % geographies.length],
      isComp: i < 20, // First 20 corporate stores are comp stores
      tags: [],
      weeklyHistory: generateStoreWeeklyHistory(sales),
    });
    storeIndex++;
  }

  // Generate 25 franchise stores
  for (let i = 0; i < 25; i++) {
    const state = states[(storeIndex + 5) % states.length];
    const cityList = cities[state] || [{ city: state, state }];
    const cityInfo = cityList[i % cityList.length];
    const baseCoords = stateCoordinates[state];

    const sales = 35000 + Math.random() * 50000;
    const traffic = Math.round(sales / 35);

    stores.push({
      storeId: `F${String(i + 1).padStart(3, "0")}`,
      storeName: `${cityInfo.city} Plaza`,
      type: "franchise",
      franchisee: franchisees[i % franchisees.length],
      region: regions[Math.floor(i / 5) % regions.length],
      state: cityInfo.state,
      city: cityInfo.city,
      latitude: baseCoords.lat + (Math.random() - 0.5) * 2,
      longitude: baseCoords.lng + (Math.random() - 0.5) * 2,
      weeklySales: Math.round(sales),
      salesChangePercent: Math.round((Math.random() - 0.4) * 18 * 10) / 10,
      weeklyTraffic: traffic,
      trafficChangePercent: Math.round((Math.random() - 0.5) * 14 * 10) / 10,
      salesBand: salesBands[Math.floor(sales / 25000) % salesBands.length],
      geography: geographies[i % geographies.length],
      isComp: i < 18, // First 18 franchise stores are comp stores
      tags: [],
      weeklyHistory: generateStoreWeeklyHistory(sales),
    });
    storeIndex++;
  }

  return stores;
}

export const allStores: Store[] = generateStores();

export function getStoreGroups(stores: Store[]): StoreGroup[] {
  const corporate = stores.filter((s) => s.type === "corporate");
  const franchise = stores.filter((s) => s.type === "franchise");

  const calcTotals = (storeList: Store[]) => ({
    totalSales: storeList.reduce((sum, s) => sum + s.weeklySales, 0),
    totalTraffic: storeList.reduce((sum, s) => sum + s.weeklyTraffic, 0),
    salesChangePercent:
      storeList.reduce((sum, s) => sum + s.salesChangePercent, 0) /
      (storeList.length || 1),
    trafficChangePercent:
      storeList.reduce((sum, s) => sum + s.trafficChangePercent, 0) /
      (storeList.length || 1),
  });

  return [
    {
      type: "corporate",
      label: "Corporate Stores",
      stores: corporate,
      ...calcTotals(corporate),
    },
    {
      type: "franchise",
      label: "Franchise Stores",
      stores: franchise,
      ...calcTotals(franchise),
    },
  ];
}

// Generate aggregated weekly trend data from stores
export function generateWeeklyTrendDataFromStores(
  stores: Store[],
): WeeklyDataPoint[] {
  if (stores.length === 0) {
    return generateWeeklyTrendData();
  }

  // Use the first store's history structure as a template
  const template = stores[0].weeklyHistory;

  return template.map((_, weekIndex) => {
    let totalSales = 0;
    let totalGross = 0;
    let totalTax = 0;
    let totalTraffic = 0;
    let totalSalesGrowth = 0;

    stores.forEach((store) => {
      const weekData = store.weeklyHistory[weekIndex];
      if (weekData) {
        totalSales += weekData.sales;
        totalGross += weekData.grossSales ?? weekData.sales;
        totalTax += weekData.tax ?? 0;
        totalTraffic += weekData.traffic;
        totalSalesGrowth += weekData.salesGrowthPercent;
      }
    });

    const storeCount = stores.length;
    return {
      week: template[weekIndex].week,
      weekLabel: template[weekIndex].weekLabel,
      sales: totalSales,
      grossSales: totalGross,
      tax: totalTax,
      traffic: totalTraffic,
      salesGrowthPercent: Math.round((totalSalesGrowth / storeCount) * 10) / 10,
    };
  });
}

// Generate weekly trend data (12 weeks) - fallback
export function generateWeeklyTrendData(): WeeklyDataPoint[] {
  const data: WeeklyDataPoint[] = [];
  const now = new Date();

  for (let i = 11; i >= 0; i--) {
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - i * 7);
    const weekNum = Math.ceil(
      (weekStart.getTime() -
        new Date(weekStart.getFullYear(), 0, 1).getTime()) /
        (7 * 24 * 60 * 60 * 1000),
    );

    const baseSales = 2500000 + Math.random() * 500000;
    const seasonalMultiplier = 1 + Math.sin((weekNum / 52) * Math.PI * 2) * 0.1;

    const netSales = Math.round(baseSales * seasonalMultiplier);
    data.push({
      week: weekStart.toISOString().split("T")[0],
      weekLabel: `W${weekNum}`,
      sales: netSales,
      grossSales: Math.round(netSales * 1.08),
      tax: Math.round(netSales * 0.085),
      traffic: Math.round(netSales / 38),
      salesGrowthPercent: Math.round((Math.random() * 20 - 8) * 10) / 10,
    });
  }

  return data;
}

export const weeklyTrendData: WeeklyDataPoint[] = generateWeeklyTrendData();

export function calculateKPIs(stores: Store[]): WeeklySalesKPI {
  const hasSalesYesterday = (store: Store) =>
    typeof store.yesterdaySales === "number"
      ? store.yesterdaySales > 0
      : store.weeklySales > 0;
  const activeStoresList = stores.filter(hasSalesYesterday);
  const corporate = activeStoresList.filter((s) => s.type === "corporate");
  const franchise = activeStoresList.filter((s) => s.type === "franchise");

  const totalSales = stores.reduce((sum, s) => sum + s.weeklySales, 0);
  const totalTraffic = stores.reduce((sum, s) => sum + s.weeklyTraffic, 0);
  const avgSalesChange =
    stores.length > 0
      ? stores.reduce((sum, s) => sum + s.salesChangePercent, 0) / stores.length
      : 0;
  const avgTrafficChange =
    stores.length > 0
      ? stores.reduce((sum, s) => sum + s.trafficChangePercent, 0) /
        stores.length
      : 0;

  return {
    totalWeeklySales: totalSales,
    salesChangePercent: Math.round(avgSalesChange * 10) / 10,
    totalTraffic: totalTraffic,
    trafficChangePercent: Math.round(avgTrafficChange * 10) / 10,
    activeStores: activeStoresList.length,
    corporateCount: corporate.length,
    franchiseCount: franchise.length,
  };
}

// Sample custom filters
export const sampleCustomFilters: CustomFilter[] = [
  {
    id: "cf1",
    name: "Top Performers",
    storeIds: ["C001", "C005", "F003", "F010"],
    createdAt: "2024-01-15",
  },
  {
    id: "cf2",
    name: "West Coast Focus",
    storeIds: ["C001", "C002", "C003", "F001", "F002"],
    createdAt: "2024-01-20",
  },
];

// Filter options
export const filterOptions = {
  regions: ["All Regions", ...regions],
  franchisees: ["All Franchisees", ...franchisees],
  salesBands: ["All Sales Quartiles", ...salesBands],
};
