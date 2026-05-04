"use client";
import React, { useEffect, useRef } from "react";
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

/**
 * Canvas heatmap that lives inside Leaflet's overlay pane.
 *
 * Being inside the pane means the CSS transform Leaflet applies during
 * pan/zoom moves the canvas correctly — it never desyncs from the tiles.
 *
 * On viewreset / moveend we resize the canvas to the full visible bounds
 * and redraw: flat dull-yellow base everywhere, dark radial blobs at each
 * traffic point.  Coordinate conversion uses latLngToLayerPoint (pane space)
 * with the topLeft corner subtracted so (0,0) = canvas top-left.
 */
function HeatmapCanvas({ points }: { points: HeatmapPoint[] }) {
  const map = useMap();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Mount once into the overlay pane
  useEffect(() => {
    const pane = map.getPanes().overlayPane as HTMLElement;
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:absolute;pointer-events:none;";
    pane.appendChild(canvas);
    canvasRef.current = canvas;
    return () => {
      pane.removeChild(canvas);
      canvasRef.current = null;
    };
  }, [map]);

  // Redraw whenever the view settles or data changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    function draw() {
      if (!canvas) return;

      // Bounds of the current viewport in layer (pane) pixel coords
      const bounds = map.getBounds();
      const topLeft = map.latLngToLayerPoint(bounds.getNorthWest());
      const bottomRight = map.latLngToLayerPoint(bounds.getSouthEast());

      const w = Math.ceil(bottomRight.x - topLeft.x);
      const h = Math.ceil(bottomRight.y - topLeft.y);

      // Size + position the canvas inside the pane
      canvas.width = w;
      canvas.height = h;
      L.DomUtil.setPosition(canvas, topLeft);

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      // ── full-canvas dull yellow base ───────────────────────────────────────
      ctx.fillStyle = "rgba(200, 175, 10, 0.22)";
      ctx.fillRect(0, 0, w, h);

      // ── dark gradient blobs at traffic points ──────────────────────────────
      for (const pt of points) {
        // Layer point, then offset to canvas-local coords
        const lp = map.latLngToLayerPoint([pt.lat, pt.lng]);
        const x = lp.x - topLeft.x;
        const y = lp.y - topLeft.y;

        const r = 130 + pt.intensity * 100;
        const peak = 0.18 + pt.intensity * 0.52;

        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(130, 60, 0, ${peak})`);
        g.addColorStop(0.45, `rgba(160, 90, 0, ${peak * 0.55})`);
        g.addColorStop(1, "rgba(180, 120, 0, 0)");

        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    draw();
    // viewreset fires on zoom; moveend fires after pan; resize on container change
    map.on("viewreset moveend resize", draw);
    return () => {
      map.off("viewreset moveend resize", draw);
    };
  }, [map, points]);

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

    {/* Canvas heatmap — inside overlay pane so it tracks with the map */}
    {showVehicle && <HeatmapCanvas points={heatmapPoints} />}
    {showFoot && <HeatmapCanvas points={heatmapPoints} />}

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

    {/* Store pin — marker pane sits above overlay pane, always visible */}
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
  </MapContainer>
);

export default TrafficMapInner;
