"use client";
import React, { useEffect } from "react";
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
import type { RestaurantInfo, HeatmapPoint } from "../types";

const restaurantIcon = L.divIcon({
  className: "",
  html: `<div style="
    background:#6366f1;
    width:18px;height:18px;
    border-radius:50%;
    border:3px solid #fff;
    box-shadow:0 0 8px rgba(99,102,241,0.8);
  "></div>`,
  iconSize: [18, 18],
  iconAnchor: [9, 9],
});

interface Props {
  restaurant: RestaurantInfo;
  heatmapPoints: HeatmapPoint[];
  showFoot: boolean;
  showVehicle: boolean;
}

function MapFitter({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView([lat, lng], 15);
  }, [lat, lng, map]);
  return null;
}

const TrafficMapInner: React.FC<Props> = ({
  restaurant,
  heatmapPoints,
  showFoot,
  showVehicle,
}) => (
  <MapContainer
    center={[restaurant.lat, restaurant.lng]}
    zoom={15}
    style={{ height: "100%", width: "100%", borderRadius: "0 0 8px 8px" }}
    zoomControl
  >
    <TileLayer
      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>'
      url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
    />
    <MapFitter lat={restaurant.lat} lng={restaurant.lng} />

    <Marker position={[restaurant.lat, restaurant.lng]} icon={restaurantIcon}>
      <Popup>
        <div style={{ minWidth: 180 }}>
          <strong>{restaurant.name}</strong>
          {restaurant.address && (
            <>
              <br />
              <small>{restaurant.address}</small>
            </>
          )}
        </div>
      </Popup>
    </Marker>

    {/* 0.5-mile trade area ring */}
    <Circle
      center={[restaurant.lat, restaurant.lng]}
      radius={800}
      pathOptions={{
        color: "#6366f1",
        fillColor: "transparent",
        weight: 1.5,
        dashArray: "6 4",
        opacity: 0.45,
      }}
    />

    {/* Foot traffic heatmap — only when data is available */}
    {showFoot &&
      heatmapPoints.map((pt, i) => (
        <Circle
          key={`foot-${i}`}
          center={[pt.lat, pt.lng]}
          radius={40 + pt.intensity * 60}
          pathOptions={{
            color: "transparent",
            fillColor: "#6366f1",
            fillOpacity: Math.min(0.55, pt.intensity * 0.45),
          }}
        />
      ))}

    {/* Vehicle traffic overlay */}
    {showVehicle &&
      heatmapPoints
        .filter((_, i) => i % 2 === 0)
        .map((pt, i) => (
          <Circle
            key={`veh-${i}`}
            center={[pt.lat, pt.lng]}
            radius={80 + pt.intensity * 120}
            pathOptions={{
              color: "transparent",
              fillColor: "#f59e0b",
              fillOpacity: Math.min(0.35, pt.intensity * 0.28),
            }}
          />
        ))}
  </MapContainer>
);

export default TrafficMapInner;
