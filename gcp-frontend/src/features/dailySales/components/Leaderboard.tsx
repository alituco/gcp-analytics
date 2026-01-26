import React from "react";
import { Card } from "react-bootstrap";
import type { StorePerformance } from "../types";

interface LeaderboardProps {
  topPerformers: StorePerformance[];
  bottomPerformers: StorePerformance[];
}

const formatCurrency = (value: number): string => {
  if (value >= 1000) {
    return `$${(value / 1000).toFixed(0)}K`;
  }
  return `$${value.toLocaleString()}`;
};

interface StoreListProps {
  title: string;
  stores: StorePerformance[];
  isTop: boolean;
}

function StoreList({ title, stores, isTop }: StoreListProps) {
  const iconClass = isTop ? "ri-arrow-up-line" : "ri-arrow-down-line";
  const headerColor = isTop ? "text-success" : "text-danger";

  return (
    <Card className="custom-card mb-3">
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
                <div className="text-end">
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
}: LeaderboardProps) {
  return (
    <div>
      {topPerformers.length > 0 && (
        <StoreList title="Top Performers" stores={topPerformers} isTop={true} />
      )}
      {bottomPerformers.length > 0 && (
        <StoreList
          title="Needs Attention"
          stores={bottomPerformers}
          isTop={false}
        />
      )}
    </div>
  );
}
