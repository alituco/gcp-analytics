import React from "react";
import { Card, ButtonGroup, Button } from "react-bootstrap";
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
    return <span className="rank-change" style={{ color: "rgba(255,255,255,0.4)" }}>—</span>;
  }

  const isUp = change > 0;
  return (
    <span className={`rank-change ${isUp ? "up" : "down"}`}>
      <span className="triangle">{isUp ? "▲" : "▼"}</span>
      {Math.abs(change)}
    </span>
  );
}

interface CustomerServiceRatingProps {
  rating: number;
}

function CustomerServiceRating({ rating }: CustomerServiceRatingProps) {
  return (
    <span className="cs-rating">
      <i className="ri-star-fill"></i>
      {rating.toFixed(1)}
    </span>
  );
}

interface StoreListProps {
  title: string;
  stores: StorePerformance[];
  isTop: boolean;
  timeRange: string;
  onTimeRangeChange: (range: string) => void;
}

function StoreList({ title, stores, isTop, timeRange, onTimeRangeChange }: StoreListProps) {
  const iconClass = isTop ? "ri-arrow-up-line" : "ri-arrow-down-line";
  const headerColor = isTop ? "text-success" : "text-danger";

  return (
    <Card className="custom-card mb-3">
      <Card.Header className="py-2">
        <div className="d-flex align-items-center justify-content-between">
          <div className="d-flex align-items-center gap-2">
            <i className={`${iconClass} ${headerColor} fs-16`}></i>
            <Card.Title className="mb-0 fs-14">{title}</Card.Title>
          </div>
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
                <div className="d-flex align-items-center gap-3">
                  <CustomerServiceRating rating={store.customerServiceRating} />
                  <RankChange change={store.rankChange} />
                  <div className="text-end" style={{ minWidth: "60px" }}>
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
      {topPerformers.length > 0 && (
        <StoreList
          title="Top Performers"
          stores={topPerformers}
          isTop={true}
          timeRange={timeRange}
          onTimeRangeChange={onTimeRangeChange}
        />
      )}
      {bottomPerformers.length > 0 && (
        <StoreList
          title="Needs Attention"
          stores={bottomPerformers}
          isTop={false}
          timeRange={timeRange}
          onTimeRangeChange={onTimeRangeChange}
        />
      )}
    </div>
  );
}
