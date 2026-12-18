export interface RustyLocation {
  displayName: string;
  city: string;
  state: string;
  region: string;
  lat: number;
  lng: number;
  showOnMap: boolean;
  // Set only for locations that opened on Toast with no prior Plum history.
  toastOpeningDate?: string;
}

/** Keyed by stores.store_key (the numeric string e.g. "3896", "536") */
export const RUSTY_LOCATIONS: Record<string, RustyLocation> = {
  "3896": {
    displayName: "Tempe",
    city: "Tempe",
    state: "AZ",
    region: "Southwest",
    lat: 33.4139,
    lng: -111.9281,
    showOnMap: true,
  },
  "3876": {
    displayName: "Scottsdale",
    city: "Scottsdale",
    state: "AZ",
    region: "Southwest",
    lat: 33.5607,
    lng: -111.9012,
    showOnMap: true,
  },
  "3858": {
    displayName: "Gilbert",
    city: "Gilbert",
    state: "AZ",
    region: "Southwest",
    lat: 33.3369,
    lng: -111.8129,
    showOnMap: true,
  },
  "3958": {
    displayName: "Ammon",
    city: "Idaho Falls",
    state: "ID",
    region: "Northwest",
    lat: 43.4939,
    lng: -111.9516,
    showOnMap: true,
  },
  "3971": {
    displayName: "Rexburg",
    city: "Rexburg",
    state: "ID",
    region: "Northwest",
    lat: 43.8128,
    lng: -111.8427,
    showOnMap: true,
  },
  "3773": {
    displayName: "Minneapolis",
    city: "Minneapolis",
    state: "MN",
    region: "Midwest",
    lat: 44.9859,
    lng: -93.2441,
    showOnMap: true,
  },
  "3775": {
    displayName: "Maple Grove",
    city: "Maple Grove",
    state: "MN",
    region: "Midwest",
    lat: 45.1154,
    lng: -93.4742,
    showOnMap: true,
  },
  "3877": {
    displayName: "Lincoln",
    city: "Lincoln",
    state: "NE",
    region: "Midwest",
    lat: 40.7536,
    lng: -96.6354,
    showOnMap: true,
  },
  "3893": {
    displayName: "Elkhorn",
    city: "Elkhorn",
    state: "NE",
    region: "Midwest",
    lat: 41.2545,
    lng: -96.1947,
    showOnMap: true,
  },
  "3838": {
    displayName: "Omaha (W Center)",
    city: "Omaha",
    state: "NE",
    region: "Midwest",
    lat: 41.2509,
    lng: -96.1394,
    showOnMap: true,
  },
  "3809": {
    displayName: "Omaha (Maple Rd)",
    city: "Omaha",
    state: "NE",
    region: "Midwest",
    lat: 41.321,
    lng: -96.1785,
    showOnMap: true,
  },
  "3972": {
    displayName: "Rockford",
    city: "Rockford",
    state: "IL",
    region: "Midwest",
    lat: 42.2418,
    lng: -88.9473,
    showOnMap: true,
  },
  "3852": {
    displayName: "Maumee",
    city: "Maumee",
    state: "OH",
    region: "Midwest",
    lat: 41.5572,
    lng: -83.663,
    showOnMap: true,
  },
  "3856": {
    displayName: "Beavercreek",
    city: "Beavercreek",
    state: "OH",
    region: "Midwest",
    lat: 39.7217,
    lng: -84.0523,
    showOnMap: true,
  },
  "3825": {
    displayName: "Dayton",
    city: "Dayton",
    state: "OH",
    region: "Midwest",
    lat: 39.732,
    lng: -84.1869,
    showOnMap: true,
  },
  "3848": {
    displayName: "Beaumont",
    city: "Beaumont",
    state: "TX",
    region: "South",
    lat: 30.0771,
    lng: -94.1466,
    showOnMap: true,
  },
  "536": {
    displayName: "Greenville Ave (Dallas)",
    city: "Dallas",
    state: "TX",
    region: "South",
    lat: 32.8278,
    lng: -96.8289,
    showOnMap: true,
  },
  "3769": {
    displayName: "Inwood (Dallas)",
    city: "Dallas",
    state: "TX",
    region: "South",
    lat: 32.91,
    lng: -96.8277,
    showOnMap: true,
  },
  "3770": {
    displayName: "Denton",
    city: "Denton",
    state: "TX",
    region: "South",
    lat: 33.2148,
    lng: -97.1331,
    showOnMap: true,
  },
  "3830": {
    displayName: "Ridglea (Fort Worth)",
    city: "Fort Worth",
    state: "TX",
    region: "South",
    lat: 32.7219,
    lng: -97.4015,
    showOnMap: true,
  },
  "3826": {
    displayName: "Hurst",
    city: "Hurst",
    state: "TX",
    region: "South",
    lat: 32.8234,
    lng: -97.1759,
    showOnMap: true,
  },
  "3898": {
    displayName: "Midland",
    city: "Midland",
    state: "TX",
    region: "South",
    lat: 31.9975,
    lng: -102.0831,
    showOnMap: true,
  },
  "3771": {
    displayName: "Plano",
    city: "Plano",
    state: "TX",
    region: "South",
    lat: 33.082,
    lng: -96.7392,
    showOnMap: true,
  },
  "3973": {
    displayName: "Dulles 2",
    city: "Dulles",
    state: "VA",
    region: "Mid-Atlantic",
    lat: 38.9531,
    lng: -77.4565,
    showOnMap: false,
    toastOpeningDate: "2026-11-10",
  },
  "3959": {
    displayName: "Dulles IAD",
    city: "Dulles",
    state: "VA",
    region: "Mid-Atlantic",
    lat: 38.9531,
    lng: -77.4565,
    showOnMap: false,
  },
};

/** Resolve stores.store_key → location data or null */
export function resolveByStoreKey(storeKey: string): RustyLocation | null {
  // Normalize: strip leading zeros
  const norm = storeKey.replace(/^0+/, "") || "0";
  return RUSTY_LOCATIONS[norm] ?? RUSTY_LOCATIONS[storeKey] ?? null;
}

/** All open store locations suitable for display on a map */
export const MAP_LOCATIONS = Object.values(RUSTY_LOCATIONS).filter(
  (l) => l.showOnMap,
);
