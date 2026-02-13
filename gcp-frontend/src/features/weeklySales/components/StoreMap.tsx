import React, { useEffect, useMemo } from "react";
import { Card } from "react-bootstrap";
import { MapContainer, TileLayer, Marker, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Store } from "../types";

// Override Leaflet's high z-index to prevent it from overlapping modals
const mapContainerStyle = `
  .leaflet-pane,
  .leaflet-top,
  .leaflet-bottom,
  .leaflet-control {
    z-index: 1 !important;
  }
  .leaflet-popup-pane {
    z-index: 2 !important;
  }
`;

// Fix for default marker icons in Next.js
const createCustomIcon = (type: "corporate" | "franchise") => {
  const color = type === "corporate" ? "#8b5cf6" : "#10b981";
  const svgIcon = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="28" height="28">
      <path fill="${color}" d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
    </svg>
  `;
  return L.divIcon({
    html: svgIcon,
    className: "custom-marker",
    iconSize: [28, 28],
    iconAnchor: [14, 28],
    popupAnchor: [0, -28],
  });
};

interface AutoZoomProps {
  stores: Store[];
}

function AutoZoom({ stores }: AutoZoomProps) {
  const map = useMap();

  useEffect(() => {
    if (stores.length === 0) return;

    const bounds = L.latLngBounds(
      stores.map((store) => [store.latitude, store.longitude]),
    );

    map.fitBounds(bounds, {
      padding: [50, 50],
      maxZoom: 10,
    });
  }, [map, stores]);

  return null;
}

interface StoreMapProps {
  stores: Store[];
  title?: string;
}

export default function StoreMap({
  stores,
  title = "Store Locations",
}: StoreMapProps) {
  const corporateIcon = useMemo(() => createCustomIcon("corporate"), []);
  const franchiseIcon = useMemo(() => createCustomIcon("franchise"), []);

  // Calculate center from stores or default to US center
  const center = useMemo(() => {
    if (stores.length === 0) {
      return [39.8283, -98.5795] as [number, number]; // US center
    }
    const avgLat =
      stores.reduce((sum, s) => sum + s.latitude, 0) / stores.length;
    const avgLng =
      stores.reduce((sum, s) => sum + s.longitude, 0) / stores.length;
    return [avgLat, avgLng] as [number, number];
  }, [stores]);

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(value);
  };

  return (
    <Card className="custom-card h-100">
      <style>{mapContainerStyle}</style>
      <Card.Header className="d-flex justify-content-between align-items-center">
        <Card.Title className="mb-0 fs-15">{title}</Card.Title>
        <div className="d-flex align-items-center gap-3">
          <div className="d-flex align-items-center gap-2">
            <span
              className="d-inline-block rounded-circle"
              style={{ width: 8, height: 8, backgroundColor: "#8b5cf6" }}
            ></span>
            <span className="text-muted fs-12">Corporate</span>
          </div>
          <div className="d-flex align-items-center gap-2">
            <span
              className="d-inline-block rounded-circle"
              style={{ width: 8, height: 8, backgroundColor: "#10b981" }}
            ></span>
            <span className="text-muted fs-12">Franchise</span>
          </div>
        </div>
      </Card.Header>
      <Card.Body
        className="p-0"
        style={{ height: "300px", position: "relative", zIndex: 0 }}
      >
        <MapContainer
          center={center}
          zoom={4}
          style={{
            height: "100%",
            width: "100%",
            borderRadius: "0 0 8px 8px",
            zIndex: 0,
          }}
          scrollWheelZoom={true}
        >
          {/* Dark mode tile layer using CartoDB Dark Matter */}
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
            url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
          />
          <AutoZoom stores={stores} />
          {stores.map((store) => (
            <Marker
              key={store.storeId}
              position={[store.latitude, store.longitude]}
              icon={store.type === "corporate" ? corporateIcon : franchiseIcon}
            >
              <Popup>
                <div style={{ minWidth: "180px" }}>
                  <div className="fw-semibold mb-1">{store.storeName}</div>
                  <div className="text-muted fs-12 mb-2">
                    {store.city}, {store.state}
                  </div>
                  <div className="d-flex justify-content-between mb-1">
                    <span className="fs-12">Sales:</span>
                    <span className="fs-12 fw-medium">
                      {formatCurrency(store.weeklySales)}
                    </span>
                  </div>
                  <div className="d-flex justify-content-between mb-1">
                    <span className="fs-12">Traffic:</span>
                    <span className="fs-12 fw-medium">
                      {store.weeklyTraffic.toLocaleString()}
                    </span>
                  </div>
                  <div className="d-flex justify-content-between">
                    <span className="fs-12">Type:</span>
                    <span
                      className={`fs-12 fw-medium ${
                        store.type === "corporate"
                          ? "text-primary"
                          : "text-success"
                      }`}
                    >
                      {store.type === "corporate" ? "Corporate" : "Franchise"}
                    </span>
                  </div>
                </div>
              </Popup>
            </Marker>
          ))}
        </MapContainer>
      </Card.Body>
    </Card>
  );
}
