import type {
  CateringKPI,
  CateringCustomer,
  DistanceBandData,
  CohortRow,
  EngagementOpportunity,
  CustomerTag,
  CustomerCategory,
  CateringTimeRange,
  CustomerType,
} from "../types";

// ─── Restaurant Origin (Dallas, TX) ─────────────────────────────────────────
export const restaurantOrigin = {
  lat: 32.8031,
  lng: -96.7974,
  name: "Rusty Taco #42 – Uptown Dallas",
  address: "2928 McKinney Ave, Dallas, TX 75204",
};

// ─── KPI Data ────────────────────────────────────────────────────────────────
const kpisByTimeRange: Record<CateringTimeRange, CateringKPI[]> = {
  "1M": [
    {
      label: "Total Catering Revenue",
      value: 84200,
      format: "currency",
      change: 12.4,
      changeLabel: "vs prev month",
      icon: "ri-money-dollar-circle-line",
    },
    {
      label: "Total Orders",
      value: 94,
      format: "number",
      change: 8.1,
      changeLabel: "vs prev month",
      icon: "ri-file-list-3-line",
    },
    {
      label: "Avg Order Value",
      value: 895,
      format: "currency",
      change: 3.9,
      changeLabel: "vs prev month",
      icon: "ri-shopping-basket-2-line",
    },
    {
      label: "Repeat Rate",
      value: 62.8,
      format: "percent",
      change: 4.2,
      changeLabel: "vs prev month",
      icon: "ri-refresh-line",
    },
    {
      label: "First-Time Customers",
      value: 18,
      format: "number",
      change: -5.3,
      changeLabel: "vs prev month",
      icon: "ri-user-add-line",
    },
    {
      label: "Churn Risk Count",
      value: 7,
      format: "number",
      change: 16.7,
      changeLabel: "vs prev month",
      icon: "ri-alert-line",
    },
    {
      label: "Rev by Dist. Band",
      value: 3.8,
      format: "number",
      subLabel: "avg miles",
      icon: "ri-route-line",
    },
  ],
  "3M": [
    {
      label: "Total Catering Revenue",
      value: 248600,
      format: "currency",
      change: 18.2,
      changeLabel: "vs prev 3M",
      icon: "ri-money-dollar-circle-line",
    },
    {
      label: "Total Orders",
      value: 281,
      format: "number",
      change: 14.3,
      changeLabel: "vs prev 3M",
      icon: "ri-file-list-3-line",
    },
    {
      label: "Avg Order Value",
      value: 885,
      format: "currency",
      change: 3.3,
      changeLabel: "vs prev 3M",
      icon: "ri-shopping-basket-2-line",
    },
    {
      label: "Repeat Rate",
      value: 64.1,
      format: "percent",
      change: 5.8,
      changeLabel: "vs prev 3M",
      icon: "ri-refresh-line",
    },
    {
      label: "First-Time Customers",
      value: 52,
      format: "number",
      change: 8.3,
      changeLabel: "vs prev 3M",
      icon: "ri-user-add-line",
    },
    {
      label: "Churn Risk Count",
      value: 14,
      format: "number",
      change: -6.7,
      changeLabel: "vs prev 3M",
      icon: "ri-alert-line",
    },
    {
      label: "Rev by Dist. Band",
      value: 4.1,
      format: "number",
      subLabel: "avg miles",
      icon: "ri-route-line",
    },
  ],
  "6M": [
    {
      label: "Total Catering Revenue",
      value: 489400,
      format: "currency",
      change: 22.8,
      changeLabel: "vs prev 6M",
      icon: "ri-money-dollar-circle-line",
    },
    {
      label: "Total Orders",
      value: 558,
      format: "number",
      change: 19.6,
      changeLabel: "vs prev 6M",
      icon: "ri-file-list-3-line",
    },
    {
      label: "Avg Order Value",
      value: 877,
      format: "currency",
      change: 2.6,
      changeLabel: "vs prev 6M",
      icon: "ri-shopping-basket-2-line",
    },
    {
      label: "Repeat Rate",
      value: 66.4,
      format: "percent",
      change: 7.1,
      changeLabel: "vs prev 6M",
      icon: "ri-refresh-line",
    },
    {
      label: "First-Time Customers",
      value: 98,
      format: "number",
      change: 12.6,
      changeLabel: "vs prev 6M",
      icon: "ri-user-add-line",
    },
    {
      label: "Churn Risk Count",
      value: 21,
      format: "number",
      change: -12.5,
      changeLabel: "vs prev 6M",
      icon: "ri-alert-line",
    },
    {
      label: "Rev by Dist. Band",
      value: 4.4,
      format: "number",
      subLabel: "avg miles",
      icon: "ri-route-line",
    },
  ],
  "1Y": [
    {
      label: "Total Catering Revenue",
      value: 1024800,
      format: "currency",
      change: 31.4,
      changeLabel: "vs prev year",
      icon: "ri-money-dollar-circle-line",
    },
    {
      label: "Total Orders",
      value: 1182,
      format: "number",
      change: 27.1,
      changeLabel: "vs prev year",
      icon: "ri-file-list-3-line",
    },
    {
      label: "Avg Order Value",
      value: 867,
      format: "currency",
      change: 3.4,
      changeLabel: "vs prev year",
      icon: "ri-shopping-basket-2-line",
    },
    {
      label: "Repeat Rate",
      value: 67.8,
      format: "percent",
      change: 9.4,
      changeLabel: "vs prev year",
      icon: "ri-refresh-line",
    },
    {
      label: "First-Time Customers",
      value: 214,
      format: "number",
      change: 18.9,
      changeLabel: "vs prev year",
      icon: "ri-user-add-line",
    },
    {
      label: "Churn Risk Count",
      value: 38,
      format: "number",
      change: -18.4,
      changeLabel: "vs prev year",
      icon: "ri-alert-line",
    },
    {
      label: "Rev by Dist. Band",
      value: 4.8,
      format: "number",
      subLabel: "avg miles",
      icon: "ri-route-line",
    },
  ],
};

export function getCateringKPIs(timeRange: CateringTimeRange): CateringKPI[] {
  return kpisByTimeRange[timeRange];
}

// ─── Customer Dataset ────────────────────────────────────────────────────────
// Delivery addresses scattered around Dallas metro (within ~10mi of restaurant)
const rawCustomers: Omit<
  CateringCustomer,
  "tags" | "category" | "churnScore"
>[] = [
  {
    id: "C001",
    name: "Apex Solutions LLC",
    type: "corporate",
    firstOrderDate: "2023-01-12",
    lastOrderDate: "2025-02-10",
    totalOrders: 38,
    ltv: 34200,
    avgOrderValue: 900,
    daysSinceLastOrder: 16,
    orderFrequencyDays: 14,
    deliveryAddress: "500 N Akard St, Dallas, TX 75201",
    lat: 32.7812,
    lng: -96.8012,
    distanceMiles: 1.6,
    email: "events@apexsol.com",
    phone: "214-555-0192",
  },
  {
    id: "C002",
    name: "Sarah Mitchell",
    type: "individual",
    firstOrderDate: "2024-08-20",
    lastOrderDate: "2025-01-14",
    totalOrders: 3,
    ltv: 2640,
    avgOrderValue: 880,
    daysSinceLastOrder: 43,
    orderFrequencyDays: 52,
    deliveryAddress: "3201 Oak Lawn Ave, Dallas, TX 75219",
    lat: 32.8194,
    lng: -96.8143,
    distanceMiles: 1.8,
    email: "sarahmitchell@gmail.com",
  },
  {
    id: "C003",
    name: "Pinnacle Realty Group",
    type: "corporate",
    firstOrderDate: "2022-06-08",
    lastOrderDate: "2025-02-18",
    totalOrders: 61,
    ltv: 58480,
    avgOrderValue: 959,
    daysSinceLastOrder: 8,
    orderFrequencyDays: 11,
    deliveryAddress: "2777 N Stemmons Fwy, Dallas, TX 75207",
    lat: 32.8022,
    lng: -96.8382,
    distanceMiles: 2.4,
    email: "catering@pinnacle.com",
    phone: "214-555-0234",
  },
  {
    id: "C004",
    name: "Datalink Technologies",
    type: "corporate",
    firstOrderDate: "2023-04-22",
    lastOrderDate: "2024-10-05",
    totalOrders: 14,
    ltv: 13720,
    avgOrderValue: 980,
    daysSinceLastOrder: 143,
    orderFrequencyDays: 28,
    deliveryAddress: "1700 Pacific Ave, Dallas, TX 75201",
    lat: 32.7834,
    lng: -96.7932,
    distanceMiles: 1.4,
    email: "admin@datalink.io",
  },
  {
    id: "C005",
    name: "James Okafor",
    type: "individual",
    firstOrderDate: "2025-01-03",
    lastOrderDate: "2025-02-20",
    totalOrders: 2,
    ltv: 1760,
    avgOrderValue: 880,
    daysSinceLastOrder: 6,
    orderFrequencyDays: 48,
    deliveryAddress: "4215 Oak Grove Ave, Dallas, TX 75204",
    lat: 32.8158,
    lng: -96.7891,
    distanceMiles: 0.9,
    email: "j.okafor@gmail.com",
  },
  {
    id: "C006",
    name: "DFW Medical Partners",
    type: "corporate",
    firstOrderDate: "2022-02-14",
    lastOrderDate: "2025-02-12",
    totalOrders: 78,
    ltv: 82680,
    avgOrderValue: 1060,
    daysSinceLastOrder: 14,
    orderFrequencyDays: 9,
    deliveryAddress: "7777 Forest Ln, Dallas, TX 75230",
    lat: 32.9064,
    lng: -96.7832,
    distanceMiles: 7.1,
    email: "events@dfwmedical.com",
    phone: "214-555-0178",
  },
  {
    id: "C007",
    name: "Northgate Schools",
    type: "corporate",
    firstOrderDate: "2023-08-10",
    lastOrderDate: "2024-12-20",
    totalOrders: 22,
    ltv: 20460,
    avgOrderValue: 930,
    daysSinceLastOrder: 67,
    orderFrequencyDays: 21,
    deliveryAddress: "9800 Walnut Hill Ln, Dallas, TX 75238",
    lat: 32.8744,
    lng: -96.7414,
    distanceMiles: 5.4,
    email: "admin@northgate.edu",
  },
  {
    id: "C008",
    name: "Carla Nguyen",
    type: "individual",
    firstOrderDate: "2024-05-18",
    lastOrderDate: "2025-01-28",
    totalOrders: 6,
    ltv: 5280,
    avgOrderValue: 880,
    daysSinceLastOrder: 29,
    orderFrequencyDays: 38,
    deliveryAddress: "2500 Maple Ave, Dallas, TX 75201",
    lat: 32.8002,
    lng: -96.8102,
    distanceMiles: 1.2,
    email: "carla.nguyen@outlook.com",
  },
  {
    id: "C009",
    name: "Westfield Capital",
    type: "corporate",
    firstOrderDate: "2023-11-02",
    lastOrderDate: "2025-02-05",
    totalOrders: 19,
    ltv: 18430,
    avgOrderValue: 970,
    daysSinceLastOrder: 21,
    orderFrequencyDays: 22,
    deliveryAddress: "700 N Pearl St, Dallas, TX 75201",
    lat: 32.7845,
    lng: -96.7958,
    distanceMiles: 1.5,
    email: "office@westfieldcap.com",
    phone: "214-555-0301",
  },
  {
    id: "C010",
    name: "Marcus Thompson",
    type: "individual",
    firstOrderDate: "2023-03-08",
    lastOrderDate: "2024-07-22",
    totalOrders: 8,
    ltv: 7040,
    avgOrderValue: 880,
    daysSinceLastOrder: 214,
    orderFrequencyDays: 45,
    deliveryAddress: "1900 Commerce St, Dallas, TX 75201",
    lat: 32.7801,
    lng: -96.7882,
    distanceMiles: 1.8,
    email: "m.thompson@gmail.com",
  },
  {
    id: "C011",
    name: "TalentFirst HR",
    type: "corporate",
    firstOrderDate: "2024-01-15",
    lastOrderDate: "2025-02-14",
    totalOrders: 12,
    ltv: 11160,
    avgOrderValue: 930,
    daysSinceLastOrder: 12,
    orderFrequencyDays: 30,
    deliveryAddress: "8350 N Central Expy, Dallas, TX 75206",
    lat: 32.8622,
    lng: -96.7742,
    distanceMiles: 4.2,
    email: "hr@talentfirst.com",
  },
  {
    id: "C012",
    name: "Lisa Hernandez",
    type: "individual",
    firstOrderDate: "2024-11-10",
    lastOrderDate: "2025-02-19",
    totalOrders: 4,
    ltv: 3520,
    avgOrderValue: 880,
    daysSinceLastOrder: 7,
    orderFrequencyDays: 35,
    deliveryAddress: "3600 Lemmon Ave, Dallas, TX 75219",
    lat: 32.824,
    lng: -96.8224,
    distanceMiles: 2.1,
    email: "lisa.h@icloud.com",
  },
  {
    id: "C013",
    name: "Grand Hyatt Events",
    type: "corporate",
    firstOrderDate: "2022-09-20",
    lastOrderDate: "2025-01-30",
    totalOrders: 44,
    ltv: 48400,
    avgOrderValue: 1100,
    daysSinceLastOrder: 27,
    orderFrequencyDays: 13,
    deliveryAddress: "300 Reunion Blvd, Dallas, TX 75207",
    lat: 32.7758,
    lng: -96.8094,
    distanceMiles: 1.6,
    email: "events@grandhyatt-dallas.com",
    phone: "214-555-0420",
  },
  {
    id: "C014",
    name: "Robert Patel",
    type: "individual",
    firstOrderDate: "2023-07-14",
    lastOrderDate: "2024-09-01",
    totalOrders: 5,
    ltv: 4400,
    avgOrderValue: 880,
    daysSinceLastOrder: 173,
    orderFrequencyDays: 55,
    deliveryAddress: "4820 Ross Ave, Dallas, TX 75204",
    lat: 32.8082,
    lng: -96.7724,
    distanceMiles: 1.1,
    email: "rpatel@hotmail.com",
  },
  {
    id: "C015",
    name: "ClearPath Logistics",
    type: "corporate",
    firstOrderDate: "2023-02-28",
    lastOrderDate: "2025-02-17",
    totalOrders: 29,
    ltv: 27260,
    avgOrderValue: 940,
    daysSinceLastOrder: 9,
    orderFrequencyDays: 18,
    deliveryAddress: "2650 Manana Dr, Dallas, TX 75220",
    lat: 32.8502,
    lng: -96.8704,
    distanceMiles: 6.8,
    email: "ops@clearpath.com",
    phone: "214-555-0512",
  },
];

function assignTagsAndCategory(
  c: (typeof rawCustomers)[0],
): Pick<CateringCustomer, "tags" | "category" | "churnScore"> {
  const tags: CustomerTag[] = [];
  let category: CustomerCategory;
  let churnScore: number;

  // Category
  if (c.totalOrders === 1) category = "first_time";
  else if (c.totalOrders <= 4) category = "occasional";
  else if (c.totalOrders >= 5 && c.ltv < 20000) category = "repeat";
  else if (c.ltv >= 40000) category = "vip";
  else if (c.daysSinceLastOrder >= 180) category = "dormant";
  else if (c.daysSinceLastOrder >= 90) category = "churn_risk";
  else category = "repeat";

  // Tags
  if (c.daysSinceLastOrder >= 45) tags.push("at_risk");
  if (c.ltv >= 40000) tags.push("high_value");
  if (c.totalOrders <= 2) tags.push("new_customer");
  if (c.orderFrequencyDays <= 14 && c.totalOrders > 5) tags.push("high_growth");
  if (
    c.daysSinceLastOrder >= 30 &&
    c.daysSinceLastOrder < 45 &&
    c.totalOrders > 3
  )
    tags.push("slowing_down");

  // Churn score (0-100)
  const recencyScore = Math.min(c.daysSinceLastOrder / 200, 1) * 50;
  const frequencyScore =
    c.orderFrequencyDays > 60 ? 30 : c.orderFrequencyDays > 30 ? 15 : 5;
  const valueScore = c.ltv < 5000 ? 20 : c.ltv < 20000 ? 10 : 0;
  churnScore = Math.min(
    Math.round(recencyScore + frequencyScore + valueScore),
    100,
  );

  return { tags, category, churnScore };
}

export const allCustomers: CateringCustomer[] = rawCustomers.map((c) => ({
  ...c,
  ...assignTagsAndCategory(c),
}));

export function getFilteredCustomers(
  timeRange: CateringTimeRange,
  customerType: CustomerType,
  tagFilter: string,
): CateringCustomer[] {
  let customers = [...allCustomers];

  // Filter by type
  if (customerType !== "all") {
    customers = customers.filter((c) => c.type === customerType);
  }

  // Filter by tag
  if (tagFilter !== "all") {
    customers = customers.filter((c) =>
      c.tags.includes(tagFilter as CustomerTag),
    );
  }

  return customers;
}

// ─── Distance Band Breakdown ─────────────────────────────────────────────────
export const distanceBands: DistanceBandData[] = [
  {
    band: "1mi",
    label: "0–1 Mile",
    orderCount: 48,
    revenue: 43200,
    avgOrderValue: 900,
    customerCount: 4,
  },
  {
    band: "3mi",
    label: "1–3 Miles",
    orderCount: 114,
    revenue: 106320,
    avgOrderValue: 933,
    customerCount: 6,
  },
  {
    band: "5mi",
    label: "3–5 Miles",
    orderCount: 72,
    revenue: 69120,
    avgOrderValue: 960,
    customerCount: 3,
  },
  {
    band: "10mi",
    label: "5–10 Miles",
    orderCount: 47,
    revenue: 46060,
    avgOrderValue: 980,
    customerCount: 2,
  },
];

// ─── Cohort Retention ────────────────────────────────────────────────────────
export const cohortData: CohortRow[] = [
  {
    month: "Sep '24",
    cohortSize: 8,
    retention: [
      100,
      75,
      62.5,
      50,
      50,
      37.5,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  },
  {
    month: "Oct '24",
    cohortSize: 11,
    retention: [
      100,
      72.7,
      54.5,
      45.5,
      36.4,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  },
  {
    month: "Nov '24",
    cohortSize: 14,
    retention: [
      100,
      78.6,
      64.3,
      50.0,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  },
  {
    month: "Dec '24",
    cohortSize: 9,
    retention: [
      100,
      66.7,
      55.6,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  },
  {
    month: "Jan '25",
    cohortSize: 13,
    retention: [
      100,
      76.9,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  },
  {
    month: "Feb '25",
    cohortSize: 7,
    retention: [
      100,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
    ],
  },
];

// ─── Engagement Opportunities ────────────────────────────────────────────────
export function getEngagementOpportunities(): EngagementOpportunity[] {
  return allCustomers
    .filter((c) => c.daysSinceLastOrder >= 28 || c.churnScore >= 50)
    .sort((a, b) => b.churnScore - a.churnScore)
    .slice(0, 10)
    .map((c) => ({
      customerId: c.id,
      customerName: c.name,
      reason:
        c.daysSinceLastOrder >= 90
          ? "No order in 90+ days"
          : c.daysSinceLastOrder >= 45
            ? "No order in 45+ days"
            : c.tags.includes("slowing_down")
              ? "Order frequency declining"
              : "High churn risk score",
      daysSinceOrder: c.daysSinceLastOrder,
      ltv: c.ltv,
      churnScore: c.churnScore,
      suggestedAction:
        c.type === "corporate"
          ? "Send account manager check-in + offer loyalty pricing"
          : "Send personalized re-engagement email with discount",
      priority:
        c.churnScore >= 70 ? "high" : c.churnScore >= 45 ? "medium" : "low",
      email: c.email,
      phone: c.phone,
    }));
}

// ─── Top 10 Customers ────────────────────────────────────────────────────────
export function getTopCustomers(): CateringCustomer[] {
  return [...allCustomers].sort((a, b) => b.ltv - a.ltv).slice(0, 10);
}
