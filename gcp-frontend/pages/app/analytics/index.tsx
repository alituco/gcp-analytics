import Link from "next/link";
import { useRouter } from "next/router";
import React, {
  useEffect,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import Seo from "@/shared/layouts-components/seo/seo";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { getBrandName } from "@/src/lib/auth/brandSelection";
import { storeSelectedBrand } from "@/src/lib/access/client";
import {
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import {
  buildAnalyticsHomeModel,
  type AnalyticsHomeCard,
  type AnalyticsHomeFilter,
} from "@/src/features/analyticsHome/model";
import styles from "@/src/features/analyticsHome/AnalyticsHome.module.css";

const cardMetaById: Record<string, { icon: string; tone: string }> = {
  "ezcater-connection": { icon: "ri-links-line", tone: "pink" },
  "ezcater-overview": { icon: "ri-truck-line", tone: "pink" },
  "site-zeus": { icon: "ri-map-pin-line", tone: "blue" },
  "dbac-sales": { icon: "ri-shopping-bag-line", tone: "green" },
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

const brandPresentation: Record<
  AnalyticsBrand,
  { initials: string; color: string }
> = {
  mooyah: { initials: "MY", color: "#c13f43" },
  dunn_brothers: { initials: "DB", color: "#e0a15e" },
  rusty_taco: { initials: "RT", color: "#ff6a4d" },
};

function BrandMark({ brand }: { brand: AnalyticsBrand }) {
  return (
    <span
      aria-hidden="true"
      className={styles.brandMark}
      style={{ background: brandPresentation[brand].color }}
    >
      {brandPresentation[brand].initials}
    </span>
  );
}

function BrandLabel({
  brands,
  allBrands,
}: {
  brands: AnalyticsBrand[];
  allBrands: AnalyticsBrand[];
}) {
  if (brands.length === 0) return <span className={styles.chip}>DBAC</span>;
  if (brands.length === 1)
    return (
      <span className={styles.chip}>
        <BrandMark brand={brands[0]} />
        {getBrandName(brands[0])}
      </span>
    );
  const label =
    brands.length === allBrands.length
      ? brands.length === 2
        ? "Both brands"
        : "All your brands"
      : `${brands.length} of ${allBrands.length} brands`;
  return (
    <span className={styles.chip} title={brands.map(getBrandName).join(", ")}>
      <span className={styles.brandStack} aria-hidden="true">
        {brands.map((brand) => (
          <span
            key={brand}
            style={{ background: brandPresentation[brand].color }}
          />
        ))}
      </span>
      {label}
    </span>
  );
}

function openCard(card: AnalyticsHomeCard) {
  if (card.targetBrand) storeSelectedBrand(card.targetBrand);
}

function ToolCard({
  card,
  filter,
  allBrands,
  index,
}: {
  card: AnalyticsHomeCard;
  filter: AnalyticsHomeFilter;
  allBrands: AnalyticsBrand[];
  index: number;
}) {
  const meta = cardMetaById[card.entry.id] ?? {
    icon: "ri-layout-grid-line",
    tone: "slate",
  };
  const otherBrands = card.brands.filter((brand) => brand !== filter);
  return (
    <Link
      href={card.href}
      onClick={() => openCard(card)}
      onAuxClick={() => openCard(card)}
      className={`${styles.card} analytics-home-card`}
      data-module-id={card.entry.id}
      style={{ "--card-index": index } as CSSProperties}
    >
      <div className={styles.cardTop}>
        <span
          className={`${styles.icon} ${styles[meta.tone]}`}
          aria-hidden="true"
        >
          <i className={meta.icon} />
        </span>
        <span className={styles.badges}>
          {card.isBeta && (
            <span className={`${styles.badge} ${styles.beta}`}>Beta</span>
          )}
          {card.isAdminTool && (
            <span className={`${styles.badge} ${styles.admin}`}>Admin</span>
          )}
        </span>
      </div>
      <div className={styles.cardBody}>
        <strong>{card.entry.title}</strong>
        <span>{card.entry.description}</span>
      </div>
      {(allBrands.length > 1 || card.independent) && (
        <div className={styles.cardFooter}>
          {filter === "all" || card.independent ? (
            <BrandLabel brands={card.brands} allBrands={allBrands} />
          ) : otherBrands.length > 0 ? (
            <span className={styles.also}>
              Also in{" "}
              {otherBrands.map((brand) => (
                <span key={brand} className={styles.alsoBrand}>
                  <BrandMark brand={brand} />
                  {getBrandName(brand)}
                </span>
              ))}
            </span>
          ) : (
            <BrandLabel brands={card.brands} allBrands={allBrands} />
          )}
        </div>
      )}
    </Link>
  );
}

const homeCardOrder = [
  "daily-sales",
  "weekly-sales",
  "hourly-sales",
  "export-data",
  "daily-reports",
  "store-profiles",
  "ezcater-overview",
  "rusty-plum-labor-report",
  "franchisee-score-card",
  "leaderboard",
  "item-sales",
  "reciprofity-recipes",
  "dunn-historical-checks",
  "dunn-hot-cold-analysis",
  "dunn-lto-campaigns",
  "dbac-sales",
  "royalty",
  "site-zeus",
  "plum-ingestion-settings",
  "ezcater-connection",
  "franchisee-invoices",
  "cogs-items",
];

function cardOrder(card: AnalyticsHomeCard) {
  const index = homeCardOrder.indexOf(card.entry.id);
  return index < 0 ? homeCardOrder.length : index;
}

function Section({
  title,
  subtitle,
  cards,
  filter,
  brands,
}: {
  title: string;
  subtitle: string;
  cards: AnalyticsHomeCard[];
  filter: AnalyticsHomeFilter;
  brands: AnalyticsBrand[];
}) {
  if (!cards.length) return null;
  return (
    <section className={styles.section} aria-label={title}>
      <div className={styles.sectionHeader}>
        <div>
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <span>
          {cards.length} {cards.length === 1 ? "tool" : "tools"}
        </span>
      </div>
      <div className={styles.grid}>
        {[...cards]
          .sort((a, b) => cardOrder(a) - cardOrder(b))
          .map((card, index) => (
            <ToolCard
              key={card.entry.id}
              card={card}
              filter={filter}
              allBrands={brands}
              index={index}
            />
          ))}
      </div>
    </section>
  );
}

const AnalyticsHome = () => {
  const router = useRouter();
  const { checking, accessibleBrands, capabilities, selectedBrand, user } =
    useRequireAuth();
  const [filter, setFilter] = useState<AnalyticsHomeFilter>("all");
  const [showDevelopment, setShowDevelopment] = useState(false);
  const [preferredBrand, setPreferredBrand] = useState<AnalyticsBrand | null>(
    null,
  );
  useEffect(() => {
    if (!router.isReady) return;
    const brand = router.query.brand;
    setFilter(isAnalyticsBrand(brand) ? brand : "all");
    if (isAnalyticsBrand(brand)) setPreferredBrand(brand);
  }, [router.isReady, router.query.brand]);
  const model = buildAnalyticsHomeModel(
    {
      role: user?.role,
      accessProfile: user?.accessProfile,
      access: user?.access,
      accessibleBrands,
      capabilities,
      selectedBrand:
        filter === "all" ? (preferredBrand ?? selectedBrand) : filter,
    },
    filter,
  );

  function changeFilter(next: AnalyticsHomeFilter) {
    setFilter(next);
    if (next !== "all") {
      setPreferredBrand(next);
      storeSelectedBrand(next);
    }
    const query = { ...router.query };
    if (next === "all") delete query.brand;
    else query.brand = next;
    void router.replace({ pathname: router.pathname, query }, undefined, {
      shallow: true,
      scroll: false,
    });
  }

  const tabs: AnalyticsHomeFilter[] = ["all", ...model.brands];
  function moveTab(
    event: KeyboardEvent<HTMLButtonElement>,
    current: AnalyticsHomeFilter,
  ) {
    let index = tabs.indexOf(current);
    if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft")
      index = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = tabs.length - 1;
    else return;
    event.preventDefault();
    changeFilter(tabs[index]);
    document.getElementById(`analytics-brand-${tabs[index]}`)?.focus();
  }

  return (
    <>
      <Seo title="Analytics" />
      <main className={`${styles.root} analytics-home`}>
        <header className={styles.hero}>
          <div>
            <p className={styles.eyebrow}>Analytics</p>
            <h1>Everything you measure, in one place.</h1>
            <p className={styles.subtitle}>
              Dashboards and KPI reports across your stores.
            </p>
          </div>
          {!checking && model.brands.length > 1 && (
            <div
              className={styles.tabs}
              role="tablist"
              aria-label="Filter by brand"
            >
              {tabs.map((brand) => (
                <button
                  type="button"
                  role="tab"
                  id={`analytics-brand-${brand}`}
                  aria-controls="analytics-home-modules"
                  aria-selected={model.filter === brand}
                  tabIndex={model.filter === brand ? 0 : -1}
                  key={brand}
                  onClick={() => changeFilter(brand)}
                  onKeyDown={(event) => moveTab(event, brand)}
                >
                  {brand !== "all" && <BrandMark brand={brand} />}
                  {brand === "all"
                    ? model.brands.length === 2
                      ? "Both"
                      : "All brands"
                    : getBrandName(brand)}
                  <span className={styles.count}>
                    {brand === "all"
                      ? model.counts.all
                      : (model.counts.byBrand[brand] ?? 0)}
                  </span>
                </button>
              ))}
            </div>
          )}
          {!checking && model.brands.length === 1 && (
            <BrandLabel brands={model.brands} allBrands={model.brands} />
          )}
        </header>
        {checking ? (
          <div
            className={styles.grid}
            role="status"
            aria-label="Loading analytics"
          >
            <span className={styles.srOnly}>Loading analytics…</span>
            {[0, 1, 2, 3].map((index) => (
              <div
                key={index}
                className={`${styles.card} ${styles.skeleton}`}
                aria-hidden="true"
              >
                <span />
                <span />
                <span />
              </div>
            ))}
          </div>
        ) : (
          <div
            className={styles.modules}
            id="analytics-home-modules"
            role={model.brands.length > 1 ? "tabpanel" : undefined}
            aria-labelledby={
              model.brands.length > 1
                ? `analytics-brand-${model.filter}`
                : undefined
            }
          >
            <Section
              title="Reports"
              subtitle="Dashboards and KPI reporting."
              cards={model.reports}
              brands={model.brands}
              filter={model.filter}
            />
            <Section
              title="Admin tools"
              subtitle="POS, catering and data setup."
              cards={model.adminTools}
              brands={model.brands}
              filter={model.filter}
            />
            {model.development.length > 0 && (
              <section className={styles.section} aria-label="In development">
                <button
                  type="button"
                  className={styles.developmentToggle}
                  aria-expanded={showDevelopment}
                  aria-controls="analytics-development"
                  onClick={() => setShowDevelopment((value) => !value)}
                >
                  <span>
                    <span className={`${styles.badge} ${styles.development}`}>
                      In development
                    </span>
                    <span>
                      {model.development.length}{" "}
                      {model.development.length === 1 ? "module" : "modules"} in
                      preview
                    </span>
                  </span>
                  <span className={styles.toggleLabel}>
                    {showDevelopment ? "Hide" : "Show"}
                  </span>
                </button>
                {showDevelopment && (
                  <div
                    id="analytics-development"
                    className={styles.developmentList}
                  >
                    {model.development.map((card) => (
                      <Link
                        key={card.entry.id}
                        href={card.href}
                        onClick={() => openCard(card)}
                        onAuxClick={() => openCard(card)}
                        className={styles.developmentLink}
                      >
                        {card.entry.title}
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            )}
            {model.reports.length +
              model.adminTools.length +
              model.development.length ===
              0 && (
              <p className={styles.empty}>
                No analytics pages are available for your account
                {model.filter !== "all"
                  ? ` for ${getBrandName(model.filter)}`
                  : ""}
                .
              </p>
            )}
          </div>
        )}
      </main>
    </>
  );
};
AnalyticsHome.layout = "ContentLayout";
export default AnalyticsHome;
