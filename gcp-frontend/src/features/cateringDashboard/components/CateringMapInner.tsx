"use client";
import React, { useMemo, useState, useEffect } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Circle,
  useMap,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { BackendValidationRow } from "../api/cateringApi";
import type { CateringDeliveryPin } from "../api/cateringApi";

// ── All open Rusty Taco locations ─────────────────────────────────────────────
const LOCATIONS = [
  { name: "Tempe", city: "Tempe", state: "AZ", lat: 33.4139, lng: -111.9281 },
  { name: "Scottsdale", city: "Scottsdale", state: "AZ", lat: 33.5607, lng: -111.9012 },
  { name: "Gilbert", city: "Gilbert", state: "AZ", lat: 33.3369, lng: -111.8129 },
  { name: "Ammon", city: "Idaho Falls", state: "ID", lat: 43.4939, lng: -111.9516 },
  { name: "Rexburg", city: "Rexburg", state: "ID", lat: 43.8128, lng: -111.8427 },
  { name: "Minneapolis", city: "Minneapolis", state: "MN", lat: 44.9859, lng: -93.2441 },
  { name: "Maple Grove", city: "Maple Grove", state: "MN", lat: 45.1154, lng: -93.4742 },
  { name: "Lincoln", city: "Lincoln", state: "NE", lat: 40.7536, lng: -96.6354 },
  { name: "Elkhorn", city: "Elkhorn", state: "NE", lat: 41.2545, lng: -96.1947 },
  { name: "Omaha (W Center)", city: "Omaha", state: "NE", lat: 41.2509, lng: -96.1394 },
  { name: "Omaha (Maple Rd)", city: "Omaha", state: "NE", lat: 41.321, lng: -96.1785 },
  { name: "Rockford", city: "Rockford", state: "IL", lat: 42.2418, lng: -88.9473 },
  { name: "Maumee", city: "Maumee", state: "OH", lat: 41.5572, lng: -83.663 },
  { name: "Beavercreek", city: "Beavercreek", state: "OH", lat: 39.7217, lng: -84.0523 },
  { name: "Dayton", city: "Dayton", state: "OH", lat: 39.732, lng: -84.1869 },
  { name: "Beaumont", city: "Beaumont", state: "TX", lat: 30.0771, lng: -94.1466 },
  { name: "Greenville Ave", city: "Dallas", state: "TX", lat: 32.8278, lng: -96.8289 },
  { name: "Inwood", city: "Dallas", state: "TX", lat: 32.91, lng: -96.8277 },
  { name: "Denton", city: "Denton", state: "TX", lat: 33.2148, lng: -97.1331 },
  { name: "Ridglea", city: "Fort Worth", state: "TX", lat: 32.7219, lng: -97.4015 },
  { name: "Hurst", city: "Hurst", state: "TX", lat: 32.8234, lng: -97.1759 },
  { name: "Midland", city: "Midland", state: "TX", lat: 31.9975, lng: -102.0831 },
  { name: "Plano", city: "Plano", state: "TX", lat: 33.082, lng: -96.7392 },
];

const STATE_COLOR: Record<string, string> = {
  AZ: "#f59e0b",
  ID: "#8b5cf6",
  MN: "#3b82f6",
  NE: "#10b981",
  IL: "#06b6d4",
  OH: "#ec4899",
  TX: "#ef4444",
};

// ── Haversine distance in metres ──────────────────────────────────────────────
function distanceM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Compute per-store delivery radius percentiles (50 / 80 / max)
function computeStoreRadii(
  locations: typeof LOCATIONS,
  deliveries: CateringDeliveryPin[],
): Map<string, { r50: number; r80: number; rMax: number }> {
  // Assign each delivery pin to its nearest store, weighted by order count
  const storeDistances = new Map<string, number[]>();
  locations.forEach((l) => storeDistances.set(l.name, []));

  deliveries.forEach((d) => {
    let minD = Infinity;
    let nearest = "";
    locations.forEach((l) => {
      const dist = distanceM(l.lat, l.lng, d.lat, d.lng);
      if (dist < minD) {
        minD = dist;
        nearest = l.name;
      }
    });
    if (nearest) {
      const arr = storeDistances.get(nearest)!;
      for (let i = 0; i < Math.max(1, d.totalOrders); i++) {
        arr.push(minD);
      }
    }
  });

  const result = new Map<string, { r50: number; r80: number; rMax: number }>();
  storeDistances.forEach((dists, name) => {
    if (dists.length < 4) {
      result.set(name, { r50: 6_000, r80: 16_000, rMax: 32_000 });
      return;
    }
    dists.sort((a, b) => a - b);
    const r50 = dists[Math.floor(dists.length * 0.5)];
    const r80 = dists[Math.floor(dists.length * 0.8)];
    const rMax = dists[dists.length - 1] * 1.1;
    result.set(name, { r50, r80, rMax: Math.max(rMax, r80 * 1.2) });
  });
  return result;
}

// ── Icon factories ────────────────────────────────────────────────────────────
const pinIcon = (color: string, selected: boolean) =>
  L.divIcon({
    className: "",
    html: `<div style="
      width:${selected ? 18 : 13}px;
      height:${selected ? 18 : 13}px;
      border-radius:50%;
      background:${color};
      border:${selected ? "3px" : "2px"} solid #fff;
      box-shadow:0 0 ${selected ? 10 : 5}px ${color}cc;
      transition:all 0.2s;
    "></div>`,
    iconSize: [selected ? 18 : 13, selected ? 18 : 13],
    iconAnchor: [selected ? 9 : 6.5, selected ? 9 : 6.5],
    popupAnchor: [0, -12],
  });

const deliveryPinIcon = (revenue: number) => {
  const size = revenue >= 20_000 ? 10 : revenue >= 5_000 ? 7 : 5;
  return L.divIcon({
    className: "",
    html: `<div style="
      width:${size}px;height:${size}px;
      border-radius:50%;
      background:#fbbf24;
      border:1px solid rgba(255,255,255,0.55);
      box-shadow:0 0 4px #fbbf2455;
    "></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -8],
  });
};

// ── FlyController: lives inside MapContainer, reacts to flyTarget changes ─────
const FlyController: React.FC<{
  target: [number, number] | null;
  zoom: number;
}> = ({ target, zoom }) => {
  const map = useMap();
  useEffect(() => {
    if (target) {
      map.flyTo(target, zoom, { duration: 1.4, easeLinearity: 0.2 });
    }
  }, [target, zoom, map]);
  return null;
};

// ── Props ─────────────────────────────────────────────────────────────────────
interface Props {
  validation: BackendValidationRow[];
  deliveries?: CateringDeliveryPin[];
  selectedStore?: string | null;
  onStoreSelect?: (name: string | null) => void;
}

const CateringMapInner: React.FC<Props> = ({
  validation,
  deliveries = [],
  selectedStore,
  onStoreSelect,
}) => {
  const [flyTarget, setFlyTarget] = useState<[number, number] | null>(null);

  // When parent changes selectedStore, fly to it
  useEffect(() => {
    if (selectedStore) {
      const loc = LOCATIONS.find((l) => l.name === selectedStore);
      if (loc) setFlyTarget([loc.lat, loc.lng]);
    } else {
      setFlyTarget(null);
    }
  }, [selectedStore]);

  // Validation lookup
  const validationMap = useMemo(
    () =>
      new Map<string, BackendValidationRow>(
        validation.map((v) => [
          (v.store_name ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""),
          v,
        ]),
      ),
    [validation],
  );
  const getVal = (name: string) =>
    validationMap.get(name.toLowerCase().replace(/[^a-z0-9]/g, "")) ?? null;

  // Per-store delivery radius rings
  const storeRadii = useMemo(
    () => computeStoreRadii(LOCATIONS, deliveries),
    [deliveries],
  );

  const handleMarkerClick = (locName: string, lat: number, lng: number) => {
    setFlyTarget([lat, lng]);
    onStoreSelect?.(locName);
  };

  return (
    <MapContainer
      center={[38.5, -95.0]}
      zoom={4}
      style={{ height: "355px", width: "100%", borderRadius: "8px" }}
      zoomControl={true}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
        url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
      />

      <FlyController
        target={flyTarget}
        zoom={selectedStore ? 12 : 4}
      />

      {/* Store markers with 3-ring delivery radius visualisation */}
      {LOCATIONS.map((loc) => {
        const color = STATE_COLOR[loc.state] ?? "#6b7280";
        const val = getVal(loc.name);
        const isSelected = selectedStore === loc.name;
        const radii = storeRadii.get(loc.name) ?? {
          r50: 6_000,
          r80: 16_000,
          rMax: 32_000,
        };

        return (
          <React.Fragment key={loc.name}>
            {/* Outermost ring: outermost 20% band (r80 → rMax) — red */}
            <Circle
              center={[loc.lat, loc.lng]}
              radius={radii.rMax}
              pathOptions={{
                color: "#ef4444",
                fillColor: "#ef4444",
                fillOpacity: 0.025,
                weight: 1,
                opacity: 0.3,
                dashArray: "4 5",
              }}
            />
            {/* Middle ring: 30% band (r50 → r80) — amber */}
            <Circle
              center={[loc.lat, loc.lng]}
              radius={radii.r80}
              pathOptions={{
                color: "#f59e0b",
                fillColor: "#f59e0b",
                fillOpacity: 0.035,
                weight: 1.2,
                opacity: 0.4,
                dashArray: "6 4",
              }}
            />
            {/* Inner ring: closest 50% of orders — green */}
            <Circle
              center={[loc.lat, loc.lng]}
              radius={radii.r50}
              pathOptions={{
                color: "#10b981",
                fillColor: "#10b981",
                fillOpacity: 0.06,
                weight: 1.5,
                opacity: 0.55,
              }}
            />

            <Marker
              position={[loc.lat, loc.lng]}
              icon={pinIcon(color, isSelected)}
              eventHandlers={{
                click: () => handleMarkerClick(loc.name, loc.lat, loc.lng),
              }}
            >
              <Popup>
                <div
                  style={{
                    minWidth: 190,
                    fontSize: "12px",
                    background: "#16161c",
                    color: "#e8eaf0",
                    borderRadius: 6,
                    padding: "4px 0",
                  }}
                >
                  <strong style={{ fontSize: "13px" }}>
                    🌮 {loc.name}
                  </strong>
                  <div
                    style={{
                      color: "#6b7280",
                      marginBottom: 6,
                      fontSize: "11px",
                    }}
                  >
                    {loc.city}, {loc.state}
                  </div>
                  {val ? (
                    <>
                      <div>
                        EzCater orders:{" "}
                        <strong style={{ color: "#e8eaf0" }}>
                          {val.ezcater_orders}
                        </strong>
                      </div>
                      <div>
                        OLO synced:{" "}
                        <strong style={{ color: "#34d399" }}>
                          {val.olo_matched}
                        </strong>
                      </div>
                      <div>
                        Revenue:{" "}
                        <strong style={{ color: "#e8eaf0" }}>
                          $
                          {val.total_food_revenue.toLocaleString(undefined, {
                            maximumFractionDigits: 0,
                          })}
                        </strong>
                      </div>
                      <div style={{ marginTop: 4, color: "#6b7280", fontSize: "10px" }}>
                        🟢 inner ring = 50% of orders · 🟡 mid = 30% · 🔴 outer = 20%
                      </div>
                    </>
                  ) : (
                    <div style={{ color: "#6b7280" }}>
                      No catering data loaded
                    </div>
                  )}
                </div>
              </Popup>
            </Marker>
          </React.Fragment>
        );
      })}

      {/* Delivery pins (geocoded) */}
      {deliveries.map((d) => (
        <Marker
          key={`delivery-${d.id}`}
          position={[d.lat, d.lng]}
          icon={deliveryPinIcon(d.totalRevenue)}
        >
          <Popup>
            <div
              style={{
                minWidth: 160,
                fontSize: "12px",
                background: "#16161c",
                color: "#e8eaf0",
                borderRadius: 6,
                padding: "4px 0",
              }}
            >
              <strong style={{ fontSize: "12px", color: "#fbbf24" }}>
                📦 {d.name}
              </strong>
              <div
                style={{
                  color: "#6b7280",
                  marginBottom: 4,
                  fontSize: "11px",
                }}
              >
                {d.address}
              </div>
              <div>
                Orders: <strong>{d.totalOrders}</strong>
              </div>
              <div>
                LTV:{" "}
                <strong>
                  $
                  {d.totalRevenue.toLocaleString(undefined, {
                    maximumFractionDigits: 0,
                  })}
                </strong>
              </div>
            </div>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
};

export default CateringMapInner;
