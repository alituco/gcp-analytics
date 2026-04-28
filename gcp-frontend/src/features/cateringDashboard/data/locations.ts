export interface RustyLocation {
  name: string;
  city: string;
  state: string;
  lat: number;
  lng: number;
}

export const RUSTY_LOCATIONS: RustyLocation[] = [
  { name: "Tempe", city: "Tempe", state: "AZ", lat: 33.4139, lng: -111.9281 },
  {
    name: "Scottsdale",
    city: "Scottsdale",
    state: "AZ",
    lat: 33.5607,
    lng: -111.9012,
  },
  {
    name: "Gilbert",
    city: "Gilbert",
    state: "AZ",
    lat: 33.3369,
    lng: -111.8129,
  },
  {
    name: "Ammon",
    city: "Idaho Falls",
    state: "ID",
    lat: 43.4939,
    lng: -111.9516,
  },
  {
    name: "Rexburg",
    city: "Rexburg",
    state: "ID",
    lat: 43.8128,
    lng: -111.8427,
  },
  {
    name: "Minneapolis",
    city: "Minneapolis",
    state: "MN",
    lat: 44.9859,
    lng: -93.2441,
  },
  {
    name: "Maple Grove",
    city: "Maple Grove",
    state: "MN",
    lat: 45.1154,
    lng: -93.4742,
  },
  {
    name: "Lincoln",
    city: "Lincoln",
    state: "NE",
    lat: 40.7536,
    lng: -96.6354,
  },
  {
    name: "Elkhorn",
    city: "Elkhorn",
    state: "NE",
    lat: 41.2545,
    lng: -96.1947,
  },
  {
    name: "Omaha (W Center)",
    city: "Omaha",
    state: "NE",
    lat: 41.2509,
    lng: -96.1394,
  },
  {
    name: "Omaha (Maple Rd)",
    city: "Omaha",
    state: "NE",
    lat: 41.321,
    lng: -96.1785,
  },
  {
    name: "Rockford",
    city: "Rockford",
    state: "IL",
    lat: 42.2418,
    lng: -88.9473,
  },
  { name: "Maumee", city: "Maumee", state: "OH", lat: 41.5572, lng: -83.663 },
  {
    name: "Beavercreek",
    city: "Beavercreek",
    state: "OH",
    lat: 39.7217,
    lng: -84.0523,
  },
  { name: "Dayton", city: "Dayton", state: "OH", lat: 39.732, lng: -84.1869 },
  {
    name: "Beaumont",
    city: "Beaumont",
    state: "TX",
    lat: 30.0771,
    lng: -94.1466,
  },
  {
    name: "Greenville Ave",
    city: "Dallas",
    state: "TX",
    lat: 32.8278,
    lng: -96.8289,
  },
  { name: "Inwood", city: "Dallas", state: "TX", lat: 32.91, lng: -96.8277 },
  { name: "Denton", city: "Denton", state: "TX", lat: 33.2148, lng: -97.1331 },
  {
    name: "Ridglea",
    city: "Fort Worth",
    state: "TX",
    lat: 32.7219,
    lng: -97.4015,
  },
  { name: "Hurst", city: "Hurst", state: "TX", lat: 32.8234, lng: -97.1759 },
  {
    name: "Midland",
    city: "Midland",
    state: "TX",
    lat: 31.9975,
    lng: -102.0831,
  },
  { name: "Plano", city: "Plano", state: "TX", lat: 33.082, lng: -96.7392 },
];

export const STATE_COLORS: Record<string, string> = {
  AZ: "#f59e0b",
  ID: "#8b5cf6",
  MN: "#3b82f6",
  NE: "#10b981",
  IL: "#06b6d4",
  OH: "#ec4899",
  TX: "#ef4444",
};
