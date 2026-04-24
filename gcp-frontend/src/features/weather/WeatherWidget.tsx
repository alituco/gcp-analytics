/**
 * WeatherWidget
 *
 * Compact weather card for a single store location.
 * Fetches from GET /api/weather?lat=X&lng=Y (NWS proxy, no auth required).
 * Shows current conditions + next 5 day/night periods.
 *
 * Usage:
 *   <WeatherWidget lat={32.8278} lng={-96.8289} label="Greenville" />
 */
import React, { useEffect, useState } from "react";
import { Card, Spinner } from "react-bootstrap";
import { apiGet } from "@/src/lib/api/client";

interface WeatherPeriod {
  name: string;
  temperature: number;
  temperatureUnit: string;
  windSpeed: string;
  windDirection: string;
  shortForecast: string;
  icon: string;
  isDaytime: boolean;
}

interface WeatherData {
  lat: number;
  lng: number;
  city: string;
  state: string;
  periods: WeatherPeriod[];
  fetchedAt: string;
}

interface Props {
  lat: number;
  lng: number;
  label?: string; // override display name
  compact?: boolean; // true = show only today's period
}

function weatherIcon(forecast: string, isDaytime: boolean): string {
  const f = forecast.toLowerCase();
  if (f.includes("thunder") || f.includes("storm"))
    return "ri-thunderstorms-line";
  if (f.includes("snow") || f.includes("blizzard")) return "ri-snowy-line";
  if (f.includes("rain") || f.includes("shower") || f.includes("drizzle"))
    return "ri-rainy-line";
  if (f.includes("fog") || f.includes("haze")) return "ri-mist-line";
  if (f.includes("windy") || f.includes("breezy")) return "ri-windy-line";
  if (f.includes("cloud") || f.includes("overcast")) return "ri-cloudy-line";
  if (f.includes("partly") || f.includes("mostly clear"))
    return isDaytime
      ? "ri-partly-cloudy-day-line"
      : "ri-partly-cloudy-night-line";
  if (f.includes("clear") || f.includes("sunny"))
    return isDaytime ? "ri-sun-line" : "ri-moon-line";
  return isDaytime ? "ri-sun-cloudy-line" : "ri-cloudy-2-line";
}

function iconColor(forecast: string): string {
  const f = forecast.toLowerCase();
  if (f.includes("thunder")) return "#f59e0b";
  if (f.includes("snow")) return "#93c5fd";
  if (f.includes("rain") || f.includes("shower")) return "#6366f1";
  if (f.includes("cloud") || f.includes("overcast")) return "#94a3b8";
  if (f.includes("clear") || f.includes("sunny")) return "#fbbf24";
  return "#6366f1";
}

const WeatherWidget: React.FC<Props> = ({
  lat,
  lng,
  label,
  compact = false,
}) => {
  const [data, setData] = useState<WeatherData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    apiGet<WeatherData>(`/api/weather?lat=${lat}&lng=${lng}`)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Weather unavailable");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [lat, lng]);

  const displayName = label ?? (data ? `${data.city}, ${data.state}` : "");

  if (loading) {
    return (
      <Card className="custom-card">
        <Card.Body
          className="d-flex align-items-center gap-2 p-3"
          style={{ fontSize: "0.8rem", color: "#6e829f" }}
        >
          <Spinner size="sm" variant="secondary" />
          <span>Loading weather…</span>
        </Card.Body>
      </Card>
    );
  }

  if (error || !data) {
    return (
      <Card className="custom-card">
        <Card.Body
          className="p-3"
          style={{ fontSize: "0.78rem", color: "#6e829f" }}
        >
          <i className="ri-cloud-off-line me-2" />
          Weather unavailable
          {error && (
            <div
              style={{ fontSize: "0.68rem", marginTop: 4, color: "#ef4444" }}
            >
              {error}
            </div>
          )}
        </Card.Body>
      </Card>
    );
  }

  const today = data.periods[0];
  const upcoming = data.periods.slice(1, compact ? 1 : 6);

  return (
    <Card className="custom-card">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <div>
          <Card.Title as="h6" className="mb-0 fw-semibold">
            <i className="ri-map-pin-line me-2 text-info" />
            {displayName}
          </Card.Title>
          <div style={{ fontSize: "0.7rem", color: "#6e829f", marginTop: 2 }}>
            NWS · updated {new Date(data.fetchedAt).toLocaleTimeString()}
          </div>
        </div>
        {today && (
          <div className="text-end">
            <i
              className={`${weatherIcon(today.shortForecast, today.isDaytime)} fs-4`}
              style={{ color: iconColor(today.shortForecast) }}
            />
          </div>
        )}
      </Card.Header>

      {today && (
        <Card.Body className="p-3">
          {/* Current period */}
          <div className="d-flex align-items-center justify-content-between mb-3">
            <div>
              <div
                className="fw-bold"
                style={{ fontSize: "2rem", color: "#cdd5e0", lineHeight: 1 }}
              >
                {today.temperature}°{today.temperatureUnit}
              </div>
              <div
                style={{ fontSize: "0.8rem", color: "#6e829f", marginTop: 4 }}
              >
                {today.shortForecast}
              </div>
              <div style={{ fontSize: "0.72rem", color: "#6e829f" }}>
                Wind {today.windSpeed} {today.windDirection}
              </div>
            </div>
            <div style={{ fontSize: "0.75rem", color: "#6e829f" }}>
              {today.name}
            </div>
          </div>

          {/* Upcoming periods */}
          {!compact && upcoming.length > 0 && (
            <div
              style={{
                borderTop: "1px solid rgba(255,255,255,0.06)",
                paddingTop: 10,
              }}
            >
              <div
                className="d-flex gap-3 overflow-auto"
                style={{ fontSize: "0.72rem" }}
              >
                {upcoming.map((p) => (
                  <div
                    key={p.name}
                    className="text-center flex-shrink-0"
                    style={{ minWidth: 54 }}
                  >
                    <div style={{ color: "#6e829f", marginBottom: 3 }}>
                      {p.name.replace("This ", "").slice(0, 9)}
                    </div>
                    <i
                      className={`${weatherIcon(p.shortForecast, p.isDaytime)} fs-5 d-block`}
                      style={{
                        color: iconColor(p.shortForecast),
                        marginBottom: 3,
                      }}
                    />
                    <div style={{ color: "#cdd5e0", fontWeight: 600 }}>
                      {p.temperature}°
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card.Body>
      )}
    </Card>
  );
};

export default WeatherWidget;
