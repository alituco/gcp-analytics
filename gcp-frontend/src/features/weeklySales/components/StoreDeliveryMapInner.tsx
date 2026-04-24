"use client";
/**
 * StoreDeliveryMapInner
 *
 * Leaflet map showing a store location (center) surrounded by delivery customer
 * pins (geocoded catering orders). Shown on the store detail page.
 *
 * Must be dynamically imported (SSR = false) because Leaflet requires the browser.
 */
import React from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Circle,
  ZoomControl,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { CateringDeliveryPin } from "@/src/features/cateringDashboard/api/cateringApi";

// ── Icons ─────────────────────────────────────────────────────────────────────
const storeIcon = L.divIcon({
  className: "",
  html: `<div style="
    width:16px;height:16px;
    border-radius:50%;
    background:#ef4444;
    border:3px solid #fff;
    box-shadow:0 0 8px #ef444499;
  "></div>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8],
  popupAnchor: [0, -12],
});

const deliveryIcon = (revenue: number) => {
  const size = revenue >= 20000 ? 10 : revenue >= 5000 ? 7 : 5;
  return L.divIcon({
    className: "",
    html: `<div style="
      width:${size}px;height:${size}px;
      border-radius:50%;
      background:#fbbf24;
      border:1.5px solid rgba(255,255,255,0.6);
      box-shadow:0 0 4px #fbbf2455;
    "></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -6],
  });
};

// ── Haversine distance in miles ───────────────────────────────────────────────
function distanceMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

interface Props {
  storeLat: number;
  storeLng: number;
  storeName: string;
  /** All geocoded catering deliveries — map filters to those within radiusMiles */
  deliveries: CateringDeliveryPin[];
  /** Radius to filter & display as a ring. Default 30 miles. */
  radiusMiles?: number;
}

const StoreDeliveryMapInner: React.FC<Props> = ({
  storeLat,
  storeLng,
  storeName,
  deliveries,
  radiusMiles = 30,
}) => {
  // Filter deliveries to those within the radius
  const nearby = deliveries.filter(
    (d) => distanceMiles(storeLat, storeLng, d.lat, d.lng) <= radiusMiles,
  );

  const radiusMeters = radiusMiles * 1609.34;

  return (
    <MapContainer
      center={[storeLat, storeLng]}
      zoom={10}
      style={{ height: "320px", width: "100%", borderRadius: "8px" }}
      zoomControl={false}
    >
      <ZoomControl position="bottomright" />
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
        url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
      />

      {/* Trade area ring */}
      <Circle
        center={[storeLat, storeLng]}
        radius={radiusMeters}
        pathOptions={{
          color: "#ef4444",
          fillColor: "#ef4444",
          fillOpacity: 0.04,
          weight: 1,
          dashArray: "6 4",
        }}
      />

      {/* Store marker */}
      <Marker position={[storeLat, storeLng]} icon={storeIcon}>
        <Popup>
          <div style={{ fontSize: "12px" }}>
            <strong>🌮 {storeName}</strong>
            <div style={{ color: "#999", fontSize: "11px" }}>
              {nearby.length} delivery customer{nearby.length !== 1 ? "s" : ""}{" "}
              within {radiusMiles}mi
            </div>
          </div>
        </Popup>
      </Marker>

      {/* Delivery customer pins */}
      {nearby.map((d) => (
        <Marker
          key={`del-${d.id}`}
          position={[d.lat, d.lng]}
          icon={deliveryIcon(d.totalRevenue)}
        >
          <Popup>
            <div style={{ minWidth: 150, fontSize: "12px" }}>
              <strong style={{ color: "#fbbf24" }}>📦 {d.name}</strong>
              <div style={{ color: "#888", fontSize: "11px", marginTop: 2 }}>
                {d.address}
              </div>
              <div style={{ marginTop: 4 }}>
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

export default StoreDeliveryMapInner;
