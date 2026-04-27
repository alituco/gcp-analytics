/**
 * Rusty Taco store locations with lat/lng for weather widget and map rendering.
 * Store numbers match PlumPOS `Ext. Ref.` values.
 * Coordinates sourced from Google Maps / store address records.
 */

export interface RustyTacoStore {
  storeNumber: number;
  name: string;
  city: string;
  state: string;
  address: string;
  lat: number;
  lng: number;
}

export const RUSTY_TACO_STORES: RustyTacoStore[] = [
  {
    storeNumber: 536,
    name: "536 - Addison, TX",
    city: "Addison",
    state: "TX",
    address: "5290 Belt Line Rd, Addison, TX 75001",
    lat: 32.961,
    lng: -96.832,
  },
  {
    storeNumber: 3769,
    name: "3769 - Greenville, TX",
    city: "Greenville",
    state: "TX",
    address: "2908 Washington St, Greenville, TX 75401",
    lat: 33.143,
    lng: -96.107,
  },
  {
    storeNumber: 3770,
    name: "3770 - Denton, TX",
    city: "Denton",
    state: "TX",
    address: "2809 W University Dr, Denton, TX 76201",
    lat: 33.214,
    lng: -97.163,
  },
  {
    storeNumber: 3826,
    name: "3826 - Hurst, TX",
    city: "Hurst",
    state: "TX",
    address: "830 W Pipeline Rd, Hurst, TX 76053",
    lat: 32.824,
    lng: -97.17,
  },
  {
    storeNumber: 3827,
    name: "3827 - Frisco, TX",
    city: "Frisco",
    state: "TX",
    address: "2655 Preston Rd, Frisco, TX 75034",
    lat: 33.141,
    lng: -96.822,
  },
  {
    storeNumber: 3828,
    name: "3828 - Allen, TX",
    city: "Allen",
    state: "TX",
    address: "190 E Stacy Rd, Allen, TX 75002",
    lat: 33.1,
    lng: -96.655,
  },
  {
    storeNumber: 3893,
    name: "3893 - Flower Mound, TX",
    city: "Flower Mound",
    state: "TX",
    address: "4801 Long Prairie Rd, Flower Mound, TX 75028",
    lat: 33.01,
    lng: -97.1,
  },
  {
    storeNumber: 3896,
    name: "3896 - Tempe, AZ",
    city: "Tempe",
    state: "AZ",
    address: "1900 E Apache Blvd, Tempe, AZ 85281",
    lat: 33.415,
    lng: -111.911,
  },
  {
    storeNumber: 4010,
    name: "4010 - McKinney, TX",
    city: "McKinney",
    state: "TX",
    address: "8951 Stacy Rd, McKinney, TX 75070",
    lat: 33.165,
    lng: -96.692,
  },
];

/**
 * Look up a store by its PlumPOS store number.
 */
export function getStoreByNumber(num: number): RustyTacoStore | undefined {
  return RUSTY_TACO_STORES.find((s) => s.storeNumber === num);
}
