import React, { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/router";
import { Card, Col, Row, Form, Badge, Spinner } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import {
  fetchDunnWeeklyStores,
  type DunnWeeklyStore,
} from "@/src/lib/api/dunn";

const WeatherWidget = dynamic(
  () => import("@/src/features/weather/WeatherWidget"),
  { ssr: false },
);

function formatCurrency(value: number): string {
  if (value >= 1000000) return `$${(value / 1000000).toFixed(2)}M`;
  if (value >= 1000) return `$${(value / 1000).toFixed(0)}K`;
  return `$${value}`;
}

function ChangeChip({ value }: { value: number }) {
  const positive = value >= 0;
  return (
    <span
      className={`d-inline-flex align-items-center gap-1 ${positive ? "text-success" : "text-danger"}`}
      style={{ fontSize: "12px", fontWeight: 500 }}
    >
      <i className={`ri-arrow-${positive ? "up" : "down"}-s-line`}></i>
      {positive ? "+" : ""}
      {value.toFixed(1)}%
    </span>
  );
}

const StoreAnalysisPage = () => {
  const { checking } = useRequireAnalyticsModule("store-analysis", {
    brandOverride: "dunn_brothers",
  });
  const router = useRouter();

  const [stores, setStores] = useState<DunnWeeklyStore[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [hoveredStore, setHoveredStore] = useState<DunnWeeklyStore | null>(
    null,
  );

  useEffect(() => {
    fetchDunnWeeklyStores()
      .then((r) => {
        setStores(r.stores);
        if (r.stores.length > 0) setHoveredStore(r.stores[0]);
      })
      .catch((err) => console.error("[StoreAnalysis] load:", err))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return stores;
    return stores.filter(
      (s) =>
        s.storeName.toLowerCase().includes(q) ||
        s.storeId.toLowerCase().includes(q) ||
        s.state?.toLowerCase().includes(q) ||
        s.city?.toLowerCase().includes(q),
    );
  }, [stores, search]);

  if (checking) return null;

  return (
    <>
      <Seo title="Store Analysis" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-3">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Store Browser</h1>
          <p className="text-muted fs-13 mb-0">
            Browse all locations — hover a card to see current weather, click to
            open the store dashboard
          </p>
        </div>
      </div>

      {/* Two-column layout: store grid (left) + weather panel (right) */}
      <Row className="g-3">
        {/* Left: search + cards */}
        <Col xl={8} xs={12}>
          {/* Search bar */}
          <Card className="custom-card mb-3">
            <Card.Body className="py-3">
              <div className="input-group" style={{ maxWidth: 420 }}>
                <span className="input-group-text bg-transparent border-end-0">
                  <i className="ri-search-line text-muted"></i>
                </span>
                <Form.Control
                  type="text"
                  placeholder="Search by store name, city, or state…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="border-start-0 ps-0"
                />
              </div>
            </Card.Body>
          </Card>

          {loading ? (
            <div className="d-flex justify-content-center py-5">
              <Spinner animation="border" variant="primary" />
            </div>
          ) : (
            <Row className="g-2">
              {filtered.length === 0 ? (
                <Col xs={12}>
                  <Card className="custom-card">
                    <Card.Body className="text-center py-5">
                      <i className="ri-store-2-line fs-1 text-muted mb-3 d-block"></i>
                      <p className="text-muted">
                        No stores match &ldquo;{search}&rdquo;
                      </p>
                    </Card.Body>
                  </Card>
                </Col>
              ) : (
                filtered.map((store) => {
                  const isHovered = hoveredStore?.storeId === store.storeId;
                  return (
                    <Col key={store.storeId} xs={12} sm={6} lg={4}>
                      <Card
                        className="custom-card h-100"
                        style={{
                          cursor: "pointer",
                          transition:
                            "transform 0.15s, box-shadow 0.15s, border-color 0.15s",
                          borderColor: isHovered ? "rgba(139,92,246,0.5)" : "",
                        }}
                        onClick={() =>
                          router.push(`/app/analytics/store/${store.storeId}`)
                        }
                        onMouseEnter={() => {
                          setHoveredStore(store);
                        }}
                      >
                        <Card.Body className="p-3">
                          <div className="d-flex justify-content-between align-items-start mb-2">
                            <div
                              className="d-flex align-items-center justify-content-center rounded-2"
                              style={{
                                width: 32,
                                height: 32,
                                backgroundColor: isHovered
                                  ? "rgba(139,92,246,0.25)"
                                  : "rgba(139,92,246,0.12)",
                                flexShrink: 0,
                                transition: "background-color 0.15s",
                              }}
                            >
                              <i
                                className="ri-store-2-line fs-15"
                                style={{ color: "#8b5cf6" }}
                              ></i>
                            </div>
                            {store.isComp && (
                              <Badge
                                bg="info-transparent"
                                className="fs-10 py-1 px-2"
                              >
                                COMP
                              </Badge>
                            )}
                          </div>

                          <h6
                            className="fw-semibold mb-1 text-truncate"
                            style={{ fontSize: "13px" }}
                            title={store.storeName}
                          >
                            {store.storeName}
                          </h6>

                          {(store.city || store.state) && (
                            <p className="text-muted fs-11 mb-2">
                              <i className="ri-map-pin-line me-1"></i>
                              {[store.city, store.state]
                                .filter(Boolean)
                                .join(", ")}
                            </p>
                          )}

                          <div className="border-top pt-2 mt-2">
                            <div className="d-flex justify-content-between align-items-center mb-1">
                              <span className="text-muted fs-11">
                                Weekly Sales
                              </span>
                              <span className="fw-medium fs-12">
                                {formatCurrency(store.weeklySales)}
                              </span>
                            </div>
                            <div className="d-flex justify-content-between align-items-center">
                              <span className="text-muted fs-11">WoW</span>
                              <ChangeChip value={store.salesChangePercent} />
                            </div>
                          </div>

                          <div className="mt-2 text-end">
                            <span className="text-primary fs-11 fw-medium">
                              View details →
                            </span>
                          </div>
                        </Card.Body>
                      </Card>
                    </Col>
                  );
                })
              )}
            </Row>
          )}
        </Col>

        {/* Right: weather panel */}
        <Col xl={4} xs={12}>
          <div style={{ position: "sticky", top: 80 }}>
            {hoveredStore && hoveredStore.latitude !== 0 ? (
              <>
                <WeatherWidget
                  lat={hoveredStore.latitude}
                  lng={hoveredStore.longitude}
                  label={`${hoveredStore.storeName} — ${hoveredStore.city}, ${hoveredStore.state}`}
                />
                <div className="text-center mt-2">
                  <span className="text-muted fs-11">
                    <i className="ri-cursor-line me-1" />
                    Hover a store card to update weather
                  </span>
                </div>
              </>
            ) : (
              <Card className="custom-card">
                <Card.Body className="text-center p-4">
                  <i className="ri-sun-cloudy-line fs-2 text-muted mb-2 d-block" />
                  <p className="text-muted fs-12 mb-0">
                    Hover a store card to see local weather
                  </p>
                </Card.Body>
              </Card>
            )}
          </div>
        </Col>
      </Row>
    </>
  );
};

StoreAnalysisPage.layout = "ContentLayout";
export default StoreAnalysisPage;
