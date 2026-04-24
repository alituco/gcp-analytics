"use client";
import React from "react";
import { MapContainer, TileLayer, Marker, Popup, Circle } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { BackendValidationRow } from "../api/cateringApi";
import type { CateringDeliveryPin } from "../api/cateringApi";

// ── All open Rusty Taco locations ────────────────────────────────────────────
const LOCATIONS = [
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

const stateColor: Record<string, string> = {
  AZ: "#f59e0b",
  ID: "#8b5cf6",
  MN: "#3b82f6",
  NE: "#10b981",
  IL: "#06b6d4",
  OH: "#ec4899",
  TX: "#ef4444",
};

const pinIcon = (color: string) =>
  L.divIcon({
    className: "",
    html: `<div style="
      width:14px;height:14px;
      border-radius:50%;
      background:${color};
      border:2.5px solid #fff;
      box-shadow:0 0 6px ${color}99;
    "></div>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
    popupAnchor: [0, -10],
  });

const deliveryPinIcon = (revenue: number) => {
  // Size delivery pins based on revenue: $0-5K small, $5K-20K medium, $20K+ large
  const size = revenue >= 20000 ? 10 : revenue >= 5000 ? 7 : 5;
  return L.divIcon({
    className: "",
    html: `<div style="
      width:${size}px;height:${size}px;
      border-radius:50%;
      background:#fbbf24;
      border:1.5px solid rgba(255,255,255,0.6);
      box-shadow:0 0 4px #fbbf2466;
    "></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -8],
  });
};

interface Props {
  validation: BackendValidationRow[];
  deliveries?: CateringDeliveryPin[];
}

const CateringMapInner: React.FC<Props> = ({ validation, deliveries = [] }) => {
  // Build a lookup from store name → EzCater orders for annotation
  const validationMap = new Map<string, BackendValidationRow>(
    validation.map((v) => [
      (v.store_name ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      v,
    ]),
  );

  const getValidation = (name: string) => {
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    return validationMap.get(key) ?? null;
  };

  return (
    <MapContainer
      center={[38.5, -95.0]}
      zoom={4}
      style={{ height: "345px", width: "100%", borderRadius: "8px" }}
      zoomControl={true}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
        url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
      />

      {/* Store location markers */}
      {LOCATIONS.map((loc) => {
        const color = stateColor[loc.state] ?? "#6e829f";
        const val = getValidation(loc.name);
        return (
          <React.Fragment key={loc.name}>
            {/* Soft glow ring */}
            <Circle
              center={[loc.lat, loc.lng]}
              radius={18000}
              pathOptions={{
                color,
                fillColor: color,
                fillOpacity: 0.06,
                weight: 0,
              }}
            />
            <Marker position={[loc.lat, loc.lng]} icon={pinIcon(color)}>
              <Popup>
                <div style={{ minWidth: 180, fontSize: "12px" }}>
                  <strong style={{ fontSize: "13px" }}>🌮 {loc.name}</strong>
                  <div style={{ color: "#666", marginBottom: 6 }}>
                    {loc.city}, {loc.state}
                  </div>
                  {val ? (
                    <>
                      <div>
                        EzCater orders: <strong>{val.ezcater_orders}</strong>
                      </div>
                      <div>
                        OLO matched: <strong>{val.olo_matched}</strong>
                      </div>
                      <div>
                        Match rate:{" "}
                        <strong>{(val.match_rate * 100).toFixed(0)}%</strong>
                      </div>
                      <div>
                        Revenue:{" "}
                        <strong>
                          $
                          {val.total_food_revenue.toLocaleString(undefined, {
                            maximumFractionDigits: 0,
                          })}
                        </strong>
                      </div>
                    </>
                  ) : (
                    <div style={{ color: "#999" }}>No catering data loaded</div>
                  )}
                </div>
              </Popup>
            </Marker>
          </React.Fragment>
        );
      })}

      {/* Delivery customer pins (geocoded via US Census API) */}
      {deliveries.map((d) => (
        <Marker
          key={`delivery-${d.id}`}
          position={[d.lat, d.lng]}
          icon={deliveryPinIcon(d.totalRevenue)}
        >
          <Popup>
            <div style={{ minWidth: 160, fontSize: "12px" }}>
              <strong style={{ fontSize: "12px", color: "#fbbf24" }}>
                📦 {d.name}
              </strong>
              <div style={{ color: "#666", marginBottom: 4, fontSize: "11px" }}>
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
