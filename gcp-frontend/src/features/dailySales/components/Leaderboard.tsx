import React from "react";
import {
  Card,
  ButtonGroup,
  Button,
  Row,
  Col,
  OverlayTrigger,
  Tooltip,
} from "react-bootstrap";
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
      <span
        style={{
          color: "#fbbf24",
          fontSize: "0.6875rem",
          marginLeft: "4px",
          fontWeight: 600,
        }}
      >
        —
      </span>
    );
  }

  const isUp = change > 0;
  const color = isUp ? "#00dc5a" : "#ef4444";

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "1px",
        color,
        fontWeight: 600,
        fontSize: "0.6875rem",
        marginLeft: "4px",
      }}
    >
      <span style={{ fontSize: "0.5rem", lineHeight: 1 }}>
        {isUp ? "▲" : "▼"}
      </span>
      <span>{Math.abs(change)}</span>
    </span>
  );
}

interface CustomerServiceRatingProps {
  rating: number | null;
  reviewCount?: number;
  reviewPeriodStart?: string;
  reviewPeriodEnd?: string;
}

function CustomerServiceRating({
  rating,
  reviewCount,
  reviewPeriodStart,
  reviewPeriodEnd,
}: CustomerServiceRatingProps) {
  if (rating === null)
    return (
      <span
        className="text-muted"
        title="Momos ratings are unavailable for date-limited ownership."
      >
        Unavailable
      </span>
    );
  const hasReviews = (reviewCount ?? 0) > 0;
  const period =
    reviewPeriodStart && reviewPeriodEnd
      ? `${reviewPeriodStart} → ${reviewPeriodEnd}`
      : "Last 30 days";
  const tooltipText = hasReviews
    ? `Rating: ${rating.toFixed(1)}\nReviews: ${reviewCount}\nPeriod: ${period}`
    : `No reviews in last 30 days\nPeriod: ${period}`;

  const content = (
    <div
      className="d-flex align-items-center text-muted"
      style={{
        gap: "4px",
        fontSize: "0.75rem",
        lineHeight: 1,
      }}
    >
      <i
        className="ri-star-fill"
        style={{
          color: "#ff9500",
          fontSize: "0.75rem",
          display: "flex",
          alignItems: "center",
        }}
      ></i>
      <span style={{ lineHeight: 1 }}>
        {hasReviews ? rating.toFixed(1) : "No reviews"}
      </span>
    </div>
  );

  return (
    <OverlayTrigger
      placement="top"
      overlay={
        <Tooltip
          id="momos-rating-tooltip"
          className="daily-sales-momos-tooltip"
          style={{ whiteSpace: "pre-line" }}
        >
          {tooltipText}
        </Tooltip>
      }
    >
      <span>{content}</span>
    </OverlayTrigger>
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
          {stores.map((store, index) => {
            const compSalesPercent = store.compSalesPercent;
            const hasComparison = compSalesPercent !== null;
            const isPositive =
              compSalesPercent !== null && compSalesPercent >= 0;
            return (
              <li
                key={store.storeId}
                className="list-group-item d-flex justify-content-between align-items-center py-2 px-3"
              >
                {/* Left side: Rank number, rank change indicator, store name */}
                <div className="d-flex align-items-center">
                  <span
                    style={{
                      color: "rgba(255,255,255,0.5)",
                      fontSize: "0.75rem",
                      fontWeight: 600,
                      minWidth: "18px",
                    }}
                  >
                    {index + 1}.
                  </span>
                  <RankChange change={store.rankChange} />
                  <div style={{ marginLeft: "10px" }}>
                    <div className="fw-medium fs-13">{store.storeName}</div>
                    <div className="text-muted fs-11">{store.location}</div>
                  </div>
                </div>

                {/* Right side: Customer rating and revenue */}
                <div
                  className="d-flex align-items-center"
                  style={{ gap: "16px" }}
                >
                  <CustomerServiceRating
                    rating={store.customerServiceRating}
                    reviewCount={store.reviewCount}
                    reviewPeriodStart={store.reviewPeriodStart}
                    reviewPeriodEnd={store.reviewPeriodEnd}
                  />
                  <div className="text-end" style={{ minWidth: "55px" }}>
                    <div className="fw-semibold fs-13">
                      {formatCurrency(store.sales)}
                    </div>
                    <div
                      className={`fs-11 fw-medium ${hasComparison ? (isPositive ? "text-success" : "text-danger") : "text-muted"}`}
                    >
                      {compSalesPercent !== null
                        ? `${isPositive ? "+" : ""}${compSalesPercent.toFixed(1)}%`
                        : "N/A"}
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
        <ButtonGroup size="sm" className="daily-sales-period-group">
          {TIME_RANGES.map((range) => (
            <Button
              key={range}
              variant={timeRange === range ? "primary" : "outline-secondary"}
              onClick={() => onTimeRangeChange(range)}
              className="daily-sales-period-btn"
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
