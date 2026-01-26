import React from "react";
import { Card, ButtonGroup, Button, Row, Col } from "react-bootstrap";
import type { StorePerformance } from "../types";

interface LeaderboardProps {
  topPerformers: StorePerformance[];
  bottomPerformers: StorePerformance[];
  timeRange: string;
  onTimeRangeChange: (range: string) => void;
}

const TIME_RANGES = ["1D", "1W", "1M", "3M"];

const formatCurrency = (value: number): string => {
  if (value >= 1000) {
    return `$${(value / 1000).toFixed(0)}K`;
  }
  return `$${value.toLocaleString()}`;
};

interface RankChangeProps {
  change: number;
}

function RankChange({ change }: RankChangeProps) {
  if (change === 0) {
    return (
      <div style={{
        color: "rgba(255,255,255,0.4)",
        width: "32px",
        textAlign: "center",
        fontSize: "0.6875rem"
      }}>
        —
      </div>
    );
  }

  const isUp = change > 0;
  const color = isUp ? "#10b981" : "#ef4444";

  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "2px",
      color,
      fontWeight: 600,
      fontSize: "0.6875rem",
      width: "32px"
    }}>
      <span style={{ fontSize: "0.5rem", lineHeight: 1 }}>{isUp ? "▲" : "▼"}</span>
      <span>{Math.abs(change)}</span>
    </div>
  );
}

interface CustomerServiceRatingProps {
  rating: number;
}

function CustomerServiceRating({ rating }: CustomerServiceRatingProps) {
  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      gap: "3px",
      fontSize: "0.6875rem",
      color: "rgba(255, 255, 255, 0.7)",
      width: "36px",
      justifyContent: "center"
    }}>
      <i className="ri-star-fill" style={{ color: "#fbbf24", fontSize: "0.625rem" }}></i>
      <span>{rating.toFixed(1)}</span>
    </div>
  );
}

interface StoreListProps {
  title: string;
  stores: StorePerformance[];
  isTop: boolean;
}

function StoreList({ title, stores, isTop }: StoreListProps) {
  const iconClass = isTop ? "ri-arrow-up-line" : "ri-arrow-down-line";
  const headerColor = isTop ? "text-success" : "text-danger";

  return (
    <Card className="custom-card h-100">
      <Card.Header className="py-2">
        <div className="d-flex align-items-center gap-2">
          <i className={`${iconClass} ${headerColor} fs-16`}></i>
          <Card.Title className="mb-0 fs-14">{title}</Card.Title>
        </div>
      </Card.Header>
      <Card.Body className="p-0">
        <ul className="list-group list-group-flush">
          {stores.map((store) => {
            const isPositive = store.compSalesPercent >= 0;
            return (
              <li
                key={store.storeId}
                className="list-group-item d-flex justify-content-between align-items-center py-2 px-3"
              >
                <div>
                  <div className="fw-medium fs-13">{store.storeName}</div>
                  <div className="text-muted fs-11">{store.location}</div>
                </div>
                <div className="d-flex align-items-center" style={{ gap: "12px" }}>
                  <CustomerServiceRating rating={store.customerServiceRating} />
                  <RankChange change={store.rankChange} />
                  <div className="text-end" style={{ minWidth: "55px" }}>
                    <div className="fw-semibold fs-13">
                      {formatCurrency(store.sales)}
                    </div>
                    <div
                      className={`fs-11 fw-medium ${isPositive ? "text-success" : "text-danger"}`}
                    >
                      {isPositive ? "+" : ""}
                      {store.compSalesPercent.toFixed(1)}%
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </Card.Body>
    </Card>
  );
}

export default function Leaderboard({
  topPerformers,
  bottomPerformers,
  timeRange,
  onTimeRangeChange,
}: LeaderboardProps) {
  return (
    <div>
      {/* Shared time range selector */}
      <div className="d-flex justify-content-between align-items-center mb-3">
        <span className="fw-semibold fs-14">Store Performance</span>
        <ButtonGroup size="sm">
          {TIME_RANGES.map((range) => (
            <Button
              key={range}
              variant={timeRange === range ? "primary" : "outline-secondary"}
              onClick={() => onTimeRangeChange(range)}
              className="px-2 py-1"
              style={{ fontSize: "10px" }}
            >
              {range}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      <Row>
        {topPerformers.length > 0 && (
          <Col lg={6} className="mb-3 mb-lg-0">
            <StoreList
              title="Top Performers"
              stores={topPerformers}
              isTop={true}
            />
          </Col>
        )}
        {bottomPerformers.length > 0 && (
          <Col lg={6}>
            <StoreList
              title="Needs Attention"
              stores={bottomPerformers}
              isTop={false}
            />
          </Col>
        )}
      </Row>
    </div>
  );
}
