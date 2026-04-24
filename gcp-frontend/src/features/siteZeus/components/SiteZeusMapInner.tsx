import React, { useMemo } from "react";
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
import type { SiteZeusLocation } from "../data/siteZeusData";

delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)
  ._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

function makeStoreIcon(revenue: number, maxRevenue: number, isActive: boolean) {
  if (!isActive) {
    return L.divIcon({
      html: `<div style="width:10px;height:10px;background:#374151;border:1px solid #4b5563;border-radius:50%;"></div>`,
      iconSize: [10, 10],
      iconAnchor: [5, 5],
      className: "",
    });
  }
  const pct = maxRevenue > 0 ? revenue / maxRevenue : 0;
  const size = Math.max(16, Math.min(34, 16 + pct * 18));
  const color = pct > 0.7 ? "#22c55e" : pct > 0.35 ? "#eab308" : "#ef4444";
  return L.divIcon({
    html: `<div style="width:${size}px;height:${size}px;background:${color};border:2px solid rgba(255,255,255,0.8);border-radius:50%;box-shadow:0 2px 6px rgba(0,0,0,0.5);"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    className: "",
  });
}

interface Props {
  locations: SiteZeusLocation[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  showHeatmap: boolean;
}

export default function SiteZeusMapInner({
  locations,
  selectedId,
  onSelect,
  showHeatmap,
}: Props) {
  const activeWithRevenue = useMemo(
    () => locations.filter((l) => l.isActive && l.annualRevenue > 0),
    [locations],
  );
  const maxRevenue = useMemo(
    () => Math.max(...activeWithRevenue.map((l) => l.annualRevenue), 1),
    [activeWithRevenue],
  );

  // Build heatmap circles from per-store heatmap tiles (active stores only)
  const heatmapCircles = useMemo(() => {
    if (!showHeatmap) return [];
    const circles: { lat: number; lng: number; intensity: number }[] = [];
    const allTiles = activeWithRevenue.flatMap((l) => l.heatmap?.tiles ?? []);
    const maxTraffic = Math.max(...allTiles.map((t) => t.weekdayTraffic), 1);
    for (const loc of activeWithRevenue) {
      for (const tile of loc.heatmap?.tiles ?? []) {
        circles.push({
          lat: tile.lat,
          lng: tile.lng,
          intensity: tile.weekdayTraffic / maxTraffic,
        });
      }
    }
    return circles;
  }, [activeWithRevenue, showHeatmap]);

  const center: [number, number] = [37.5, -96.5]; // geographic center of all stores

  return (
    <MapContainer
      center={center}
      zoom={5}
      style={{
        height: "480px",
        width: "100%",
        borderRadius: 8,
        background: "#111",
      }}
      zoomControl={false}
    >
      <ZoomControl position="bottomright" />
      <TileLayer
        url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
        attribution='&copy; <a href="https://carto.com/">CARTO</a>'
      />

      {heatmapCircles.map((c, i) => (
        <Circle
          key={i}
          center={[c.lat, c.lng]}
          radius={800}
          pathOptions={{
            fillColor: "#a855f7",
            fillOpacity: Math.max(0.05, c.intensity * 0.5),
            stroke: false,
          }}
        />
      ))}

      {locations.map((loc) => (
        <Marker
          key={loc.id}
          position={[loc.lat, loc.lng]}
          icon={makeStoreIcon(loc.annualRevenue, maxRevenue, loc.isActive)}
          eventHandlers={{ click: () => onSelect(loc.id) }}
        >
          <Popup>
            <div style={{ minWidth: 180 }}>
              <strong>{loc.displayName}</strong>
              <br />
              <span style={{ fontSize: "0.8em", color: "#888" }}>
                {loc.address}, {loc.city}, {loc.state}
              </span>
              <br />
              {loc.isActive ? (
                loc.annualRevenue > 0 ? (
                  <span style={{ color: "#22c55e" }}>
                    AUV: ${loc.annualRevenue.toLocaleString()}
                  </span>
                ) : (
                  <span style={{ color: "#6b7280" }}>No revenue data</span>
                )
              ) : (
                <span style={{ color: "#ef4444" }}>Closed</span>
              )}
              {loc.traffic && (
                <div
                  style={{ marginTop: 4, fontSize: "0.78em", color: "#a78bfa" }}
                >
                  Top road: {loc.traffic.topRoads[0]?.road} (
                  {loc.traffic.maxAadt.toLocaleString()} AADT)
                </div>
              )}
              {loc.zeustimate && (
                <div
                  style={{ marginTop: 2, fontSize: "0.78em", color: "#60a5fa" }}
                >
                  Model: ${loc.zeustimate.predicted.toLocaleString()} (
                  {loc.zeustimate.recommendation})
                </div>
              )}
            </div>
          </Popup>
        </Marker>
      ))}
    </MapContainer>
  );
}
