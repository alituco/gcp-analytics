// Types for the authorized SiteZeus API. Source records are server-only.
export type ZeusRecommendation =
  | "BelowModel"
  | "MeetsModel"
  | "AboveModel"
  | "SignificantlyAbove";

export interface ZeustimatePrediction {
  actual: number;
  predicted: number;
  lowerBound: number;
  upperBound: number;
  auvDifference: number;
  recommendation: ZeusRecommendation;
}

export interface TrafficRoad {
  road: string;
  aadt: number;
  centerLat: number;
  centerLng: number;
}

export interface TrafficSummary {
  topRoads: TrafficRoad[];
  maxAadt: number;
}

export interface HeatmapTile {
  lat: number;
  lng: number;
  weekdayTraffic: number;
  weekendTraffic: number;
  midDayTraffic: number;
  afternoonTraffic: number;
  totalPop: number;
  daytimePop: number;
  medianHHIncome: number;
  foodAwayFromHomeAvg: number;
  foodAwayFromHomeTotal: number;
  lunchSpend: number;
  dinnerSpend: number;
  restaurantCount: number;
  barCount: number;
  limitedServiceRestaurantSales: number;
  trendyEatsPercentile: number;
  coffeeConnoisseurPercentile: number;
}

export interface HeatmapSummary {
  tiles: HeatmapTile[];
  avg: Omit<HeatmapTile, "lat" | "lng">;
}

export interface SiteZeusLocation {
  id: number;
  name: string;
  storeKey: string | null;
  displayName: string;
  address: string;
  city: string;
  state: string;
  postal: string;
  country: string;
  lat: number;
  lng: number;
  isActive: boolean;
  annualRevenue: number;
  zeustimate?: ZeustimatePrediction;
  traffic?: TrafficSummary;
  heatmap?: HeatmapSummary;
}

export interface SiteZeusResponse {
  brandKey: "rusty_taco";
  locations: SiteZeusLocation[];
  revenueStats: {
    totalLocations: number;
    activeLocations: number;
    totalAUV: number;
    avgAUV: number;
    maxAUV: number;
    minAUV: number;
  };
}
