import Link from "next/link";
import React, { Fragment } from "react";

import Seo from "@/shared/layouts-components/seo/seo";
import {
  ANALYTICS_REGISTRY,
  type AnalyticsEntry,
} from "@/src/config/analyticsRegistry";
import { getAnalyticsModuleAccess } from "@/src/lib/auth/moduleAccess";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const IN_PROGRESS_IDS = [
  "ai-copilot",
  "annual-sales",
  "franchisee",
  "catering",
  "dashboard-builder",
  "net-sales",
  "olo",
  "store-analysis",
  "leaderboard",
  "momos",
];

type MenuCard = {
  id: string;
  title: string;
  description: string;
  href: string;
  icon: string;
  tone: "green" | "blue" | "orange" | "purple" | "pink" | "cyan" | "slate";
  pathLabel?: string;
  statusLabel?: string;
};

const cardMetaById: Record<string, Pick<MenuCard, "icon" | "tone">> = {
  "ezcater-connection": { icon: "ri-plug-line", tone: "green" },
  "daily-sales": { icon: "ri-line-chart-line", tone: "blue" },
  "weekly-sales": { icon: "ri-calendar-line", tone: "green" },
  "net-sales": { icon: "ri-funds-line", tone: "cyan" },
  "hourly-sales": { icon: "ri-time-line", tone: "orange" },
  "annual-sales": { icon: "ri-bar-chart-box-line", tone: "purple" },
  "export-data": { icon: "ri-export-line", tone: "green" },
  "item-sales": { icon: "ri-list-check-3", tone: "green" },
  "reciprofity-recipes": { icon: "ri-book-open-line", tone: "orange" },
  "dunn-historical-checks": { icon: "ri-receipt-line", tone: "cyan" },
  "dunn-hot-cold-analysis": { icon: "ri-cup-line", tone: "cyan" },
  "rusty-plum-labor-report": { icon: "ri-pulse-line", tone: "pink" },
  "store-profiles": { icon: "ri-store-2-line", tone: "slate" },
  "franchisee-score-card": {
    icon: "ri-bar-chart-grouped-line",
    tone: "green",
  },
  "cogs-items": { icon: "ri-money-dollar-box-line", tone: "purple" },
  "ai-copilot": { icon: "ri-sparkling-2-line", tone: "cyan" },
  franchisee: { icon: "ri-team-line", tone: "green" },
  catering: { icon: "ri-restaurant-line", tone: "orange" },
  "dashboard-builder": { icon: "ri-layout-grid-line", tone: "purple" },
  royalty: { icon: "ri-bank-line", tone: "orange" },
  "daily-reports": { icon: "ri-file-chart-line", tone: "cyan" },
  "dunn-lto-campaigns": { icon: "ri-list-check-3", tone: "orange" },
  "plum-ingestion-settings": { icon: "ri-database-2-line", tone: "green" },
  "franchisee-invoices": { icon: "ri-bill-line", tone: "orange" },
  "cogs-model": { icon: "ri-node-tree", tone: "blue" },
  olo: { icon: "ri-pie-chart-line", tone: "slate" },
  "store-analysis": { icon: "ri-store-2-line", tone: "slate" },
  leaderboard: { icon: "ri-trophy-line", tone: "slate" },
  momos: { icon: "ri-stack-line", tone: "slate" },
};

const inProgressStatusById: Record<string, string> = {
  "ai-copilot": "In progress",
  "annual-sales": "In progress",
  franchisee: "In progress",
  catering: "In progress",
  "dashboard-builder": "In progress",
  "net-sales": "In progress",
  olo: "Coming soon",
  "store-analysis": "In review",
  leaderboard: "Beta",
  momos: "Drafting",
};

function toMenuCard(
  entry: AnalyticsEntry,
  options: { href?: string; pathLabel?: string; statusLabel?: string } = {},
): MenuCard {
  const meta = cardMetaById[entry.id] ?? {
    icon: "ri-layout-grid-line",
    tone: "slate",
  };

  return {
    id: entry.id,
    title: entry.title,
    description: entry.description ?? "Open analytics dashboard.",
    href: options.href ?? entry.href,
    icon: meta.icon,
    tone: meta.tone,
    pathLabel: options.pathLabel,
    statusLabel: options.statusLabel,
  };
}

function SectionHeader({
  title,
  subtitle,
  count,
}: {
  title: string;
  subtitle: string;
  count: number;
}) {
  return (
    <div className="analytics-home__section-header">
      <div>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <span>
        {count} {count === 1 ? "tool" : "tools"}
      </span>
    </div>
  );
}

function ToolCard({ card }: { card: MenuCard }) {
  return (
    <Link href={card.href} className="analytics-home-card">
      <span
        className={`analytics-home-card__icon analytics-home-card__icon--${card.tone}`}
      >
        <i className={card.icon} />
      </span>
      <span className="analytics-home-card__body">
        <strong>{card.title}</strong>
        <span>{card.description}</span>
      </span>
    </Link>
  );
}

function ProgressCard({ card }: { card: MenuCard }) {
  return (
    <Link
      href={card.href}
      className="analytics-home-card analytics-home-card--progress"
    >
      <div className="analytics-home-card__topline">
        <span
          className={`analytics-home-card__icon analytics-home-card__icon--${card.tone}`}
        >
          <i className={card.icon} />
        </span>
        {card.statusLabel ? (
          <span className="analytics-home-card__status">
            <i className="ri-time-line" />
            {card.statusLabel}
          </span>
        ) : null}
      </div>
      <div className="analytics-home-card__body">
        <strong>{card.title}</strong>
        <span>{card.description}</span>
      </div>
      {card.pathLabel ? (
        <code className="analytics-home-card__path">{card.pathLabel}</code>
      ) : null}
    </Link>
  );
}

function LoadingSkeleton() {
  return (
    <div className="analytics-home__skeleton" aria-hidden="true">
      <div className="analytics-home__skeleton-line analytics-home__skeleton-line--short" />
      <div className="analytics-home__skeleton-line analytics-home__skeleton-line--title" />
      <div className="analytics-home__skeleton-line analytics-home__skeleton-line--medium" />
      <div className="analytics-home__grid">
        {Array.from({ length: 6 }).map((_, index) => (
          <div className="analytics-home-card" key={index}>
            <span className="analytics-home-card__icon analytics-home-card__icon--slate" />
            <div className="analytics-home-card__body">
              <div className="analytics-home__skeleton-line" />
              <div className="analytics-home__skeleton-line analytics-home__skeleton-line--medium" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const AnalyticsHome = () => {
  const { checking, accessibleBrands, capabilities, selectedBrand, user } =
    useRequireAuth();
  const accessContext = {
    role: user?.role,
    accessProfile: user?.accessProfile,
    access: user?.access,
    accessibleBrands,
    capabilities,
    selectedBrand,
  };
  const analyticsRegistry: readonly AnalyticsEntry[] = ANALYTICS_REGISTRY;

  const visibleAnalyticsEntries = analyticsRegistry.filter(
    (entry) =>
      entry.showOnHome !== false &&
      getAnalyticsModuleAccess(entry, accessContext).allowed,
  );
  const visibleAnalyticsCards = visibleAnalyticsEntries
    .filter(
      (entry) =>
        (entry.category ?? "analytics") === "analytics" &&
        !entry.beta &&
        !IN_PROGRESS_IDS.includes(entry.id),
    )
    .map((entry) =>
      toMenuCard(entry, {
        href: getAnalyticsModuleAccess(entry, accessContext).href,
      }),
    );
  const visiblePlumCards = visibleAnalyticsEntries
    .filter((entry) => entry.category === "plum_admin" && !entry.beta)
    .map((entry) =>
      toMenuCard(entry, {
        href: getAnalyticsModuleAccess(entry, accessContext).href,
      }),
    );
  const visibleProgressCards = IN_PROGRESS_IDS.map((id) =>
    visibleAnalyticsEntries.find((entry) => entry.id === id && !entry.beta),
  )
    .filter((entry): entry is AnalyticsEntry => Boolean(entry))
    .map((entry) =>
      toMenuCard(entry, {
        href: getAnalyticsModuleAccess(entry, accessContext).href,
        pathLabel: entry.href,
        statusLabel: inProgressStatusById[entry.id],
      }),
    );
  const betaCards = visibleAnalyticsEntries
    .filter((entry) => entry.beta)
    .map((entry) => toMenuCard(entry, { statusLabel: "Beta" }));
  const visibleCount =
    betaCards.length +
    visibleAnalyticsCards.length +
    visiblePlumCards.length +
    visibleProgressCards.length;

  return (
    <Fragment>
      <Seo title="Analytics" />

      <main className="analytics-home">
        <header className="analytics-home__hero">
          <p>Analytics</p>
          <h1>Everything you measure, in one place.</h1>
          <span>Dashboards and KPI reports across your stores.</span>
        </header>

        {checking ? <LoadingSkeleton /> : null}

        {!checking && visibleAnalyticsCards.length > 0 ? (
          <section className="analytics-home__section">
            <SectionHeader
              title="Analytics"
              subtitle="Dashboards and KPI reporting."
              count={visibleAnalyticsCards.length}
            />
            <div className="analytics-home__grid">
              {visibleAnalyticsCards.map((card) => (
                <ToolCard card={card} key={card.id} />
              ))}
            </div>
          </section>
        ) : null}

        {!checking && visiblePlumCards.length > 0 ? (
          <section className="analytics-home__section">
            <SectionHeader
              title="POS Admin Tools"
              subtitle="Brand reporting and POS ingestion controls."
              count={visiblePlumCards.length}
            />
            <div className="analytics-home__grid analytics-home__grid--compact">
              {visiblePlumCards.map((card) => (
                <ToolCard card={card} key={card.id} />
              ))}
            </div>
          </section>
        ) : null}

        {!checking && betaCards.length > 0 && (
          <section className="analytics-home__section">
            <SectionHeader
              title="Beta Features"
              subtitle="Try features in beta using live data."
              count={betaCards.length}
            />
            <div className="analytics-home__grid">
              {betaCards.map((card) => (
                <ToolCard card={card} key={card.id} />
              ))}
            </div>
          </section>
        )}
        {!checking && visibleProgressCards.length > 0 ? (
          <section className="analytics-home__section">
            <SectionHeader
              title="In Progress"
              subtitle="Pages still being finalized. Listed here for visibility."
              count={visibleProgressCards.length}
            />
            <div className="analytics-home__grid">
              {visibleProgressCards.map((card) => (
                <ProgressCard card={card} key={card.id} />
              ))}
            </div>
          </section>
        ) : null}

        {!checking && visibleCount === 0 ? (
          <section className="analytics-home__empty">
            No analytics pages are available for your account.
          </section>
        ) : null}
      </main>

      <style jsx global>{`
        .analytics-home {
          box-sizing: border-box;
          color: #ffffff;
          display: flex;
          flex-direction: column;
          font-family: Inter, "Segoe UI", "Helvetica Neue", Arial, sans-serif;
          gap: 32px;
          max-width: none;
          min-width: 0;
          padding: 24px 0 44px;
          width: 100%;
        }

        .analytics-home__hero {
          min-height: 96px;
        }

        .analytics-home__hero p {
          color: #6b7b8d;
          font-size: 14px;
          font-weight: 400;
          line-height: 20px;
          margin: 0 0 7px;
        }

        .analytics-home__hero h1 {
          color: #ffffff;
          font-size: 24px;
          font-weight: 500;
          letter-spacing: 0;
          line-height: 36px;
          margin: 0;
          overflow-wrap: anywhere;
        }

        .analytics-home__hero span {
          color: #6b7b8d;
          display: block;
          font-size: 16px;
          font-weight: 400;
          line-height: 24px;
          margin-top: 8px;
          overflow-wrap: anywhere;
        }

        .analytics-home__section {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }

        .analytics-home__section-header {
          align-items: flex-end;
          display: flex;
          gap: 16px;
          justify-content: space-between;
        }

        .analytics-home__section-header h2 {
          color: #ffffff;
          font-size: 18px;
          font-weight: 500;
          letter-spacing: 0;
          line-height: 27px;
          margin: 0;
        }

        .analytics-home__section-header p {
          color: #6b7b8d;
          font-size: 14px;
          font-weight: 400;
          line-height: 20px;
          margin: 4px 0 0;
        }

        .analytics-home__section-header > span {
          color: #6b7b8d;
          flex: 0 0 auto;
          font-size: 12px;
          font-weight: 400;
          line-height: 16px;
          margin-bottom: 1px;
        }

        .analytics-home__grid {
          display: grid;
          gap: 12px;
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }

        .analytics-home__grid--compact {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }

        .analytics-home-card {
          background: rgba(255, 255, 255, 0.02);
          border: 1px solid rgba(255, 255, 255, 0.06);
          border-radius: 16px;
          box-sizing: border-box;
          color: #ffffff;
          display: flex;
          flex-direction: column;
          gap: 16px;
          min-height: 161px;
          min-width: 0;
          overflow: hidden;
          padding: 21px;
          text-decoration: none;
          transition:
            background-color 0.16s ease,
            border-color 0.16s ease,
            transform 0.16s ease;
        }

        .analytics-home-card:hover,
        .analytics-home-card:focus-visible {
          background: rgba(255, 255, 255, 0.035);
          border-color: rgba(255, 255, 255, 0.12);
          color: #ffffff;
          outline: none;
          transform: translateY(-1px);
        }

        .analytics-home-card--progress {
          min-height: 189.5px;
          padding: 20px;
        }

        .analytics-home-card--progress:hover {
          transform: none;
        }

        .analytics-home-card__topline {
          align-items: flex-start;
          display: flex;
          justify-content: space-between;
          min-height: 40px;
        }

        .analytics-home-card__icon {
          align-items: center;
          border-radius: 16px;
          display: inline-flex;
          flex: 0 0 auto;
          height: 40px;
          justify-content: center;
          width: 40px;
        }

        .analytics-home-card__icon i {
          font-size: 20px;
          line-height: 20px;
        }

        .analytics-home-card__icon--green {
          background: rgba(0, 220, 90, 0.1);
          color: #00dc5a;
        }

        .analytics-home-card__icon--blue {
          background: rgba(90, 200, 250, 0.1);
          color: #5ac8fa;
        }

        .analytics-home-card__icon--orange {
          background: rgba(255, 149, 0, 0.1);
          color: #ff9500;
        }

        .analytics-home-card__icon--purple {
          background: rgba(191, 90, 242, 0.1);
          color: #bf5af2;
        }

        .analytics-home-card__icon--pink {
          background: rgba(255, 55, 95, 0.1);
          color: #ff375f;
        }

        .analytics-home-card__icon--cyan {
          background: rgba(100, 210, 255, 0.1);
          color: #64d2ff;
        }

        .analytics-home-card__icon--slate {
          background: rgba(255, 255, 255, 0.04);
          color: #6b7b8d;
        }

        .analytics-home-card__body {
          display: flex;
          flex-direction: column;
          gap: 4px;
          min-width: 0;
        }

        .analytics-home-card__body strong {
          color: #ffffff;
          font-size: 14px;
          font-weight: 600;
          letter-spacing: 0;
          line-height: 20px;
          overflow-wrap: anywhere;
        }

        .analytics-home-card__body span {
          color: #6b7b8d;
          font-size: 12px;
          font-weight: 500;
          line-height: 19.5px;
          overflow-wrap: anywhere;
        }

        .analytics-home-card__status {
          align-items: center;
          background: rgba(255, 255, 255, 0.04);
          border: 1px solid rgba(255, 255, 255, 0.06);
          border-radius: 999px;
          color: #6b7b8d;
          display: inline-flex;
          font-size: 10px;
          font-weight: 500;
          gap: 4px;
          height: 25px;
          letter-spacing: 0.5px;
          line-height: 15px;
          padding: 0 9px;
          text-transform: uppercase;
          white-space: nowrap;
        }

        .analytics-home-card__status i {
          font-size: 12px;
          line-height: 12px;
        }

        .analytics-home-card__path {
          color: rgba(107, 123, 141, 0.7);
          display: block;
          font-family: Menlo, Monaco, Consolas, "Liberation Mono", monospace;
          font-size: 11px;
          font-weight: 500;
          line-height: 16.5px;
          margin-top: auto;
        }

        .analytics-home__empty {
          background: rgba(255, 255, 255, 0.02);
          border: 1px solid rgba(255, 255, 255, 0.06);
          border-radius: 16px;
          color: #6b7b8d;
          font-size: 14px;
          padding: 21px;
        }

        .analytics-home__skeleton {
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        .analytics-home__skeleton-line {
          animation: analytics-home-pulse 1.35s ease-in-out infinite;
          background: rgba(255, 255, 255, 0.08);
          border-radius: 999px;
          display: block;
          height: 12px;
          width: 58%;
        }

        .analytics-home__skeleton-line--short {
          width: 80px;
        }

        .analytics-home__skeleton-line--medium {
          width: 68%;
        }

        .analytics-home__skeleton-line--title {
          height: 24px;
          width: 360px;
        }

        @keyframes analytics-home-pulse {
          0%,
          100% {
            opacity: 0.52;
          }
          50% {
            opacity: 1;
          }
        }

        @media (max-width: 991.98px) {
          .analytics-home {
            padding-top: 8px;
          }

          .analytics-home__grid,
          .analytics-home__grid--compact {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }

        @media (max-width: 575.98px) {
          .analytics-home {
            gap: 28px;
            padding-bottom: 88px;
          }

          .analytics-home__hero {
            min-height: 0;
          }

          .analytics-home__hero h1 {
            font-size: 24px;
            line-height: 32px;
            white-space: normal;
          }

          .analytics-home__hero span {
            font-size: 14px;
            line-height: 21px;
          }

          .analytics-home__section-header {
            align-items: flex-start;
            flex-direction: column;
            gap: 6px;
          }

          .analytics-home__grid,
          .analytics-home__grid--compact {
            grid-template-columns: 1fr;
          }

          .analytics-home-card,
          .analytics-home-card--progress {
            min-height: 156px;
          }
        }
      `}</style>
    </Fragment>
  );
};

AnalyticsHome.layout = "ContentLayout";
export default AnalyticsHome;
