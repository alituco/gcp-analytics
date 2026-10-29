import type { CSSProperties, ReactNode } from "react";
import styles from "./DbacSalesDashboard.module.css";
import { salesLabel } from "./freightPresentation";

export function Skeleton({
  width = "100%",
  height = 14,
}: {
  width?: CSSProperties["width"];
  height?: CSSProperties["height"];
}) {
  return (
    <span
      aria-hidden="true"
      className={styles.skeleton}
      style={{ width, height }}
    />
  );
}

export function SkeletonRows({
  rows = 8,
  columns = 12,
}: {
  rows?: number;
  columns?: number;
}) {
  return Array.from({ length: rows }, (_, row) => (
    <tr key={row} aria-hidden="true">
      {Array.from({ length: columns }, (_, col) => (
        <td key={col}>
          <Skeleton width={col === 0 ? 72 : 54 + ((row + col) % 3) * 12} />
        </td>
      ))}
    </tr>
  ));
}

function ChartSkeleton() {
  return (
    <div className={styles.chartSkeleton} aria-hidden="true">
      <Skeleton height="100%" />
    </div>
  );
}

function SummarySkeleton({ labels }: { labels: string[] }) {
  return (
    <div className={labels.length === 4 ? styles.metrics : styles.itemMetrics}>
      {labels.map((label) => (
        <div
          key={label}
          className={labels.length === 4 ? styles.metric : undefined}
        >
          <span>{label}</span>
          <Skeleton width="70%" height={28} />
          <Skeleton width={56} height={11} />
        </div>
      ))}
    </div>
  );
}

export function SalesSkeleton({
  tab,
  dateControls,
  includeFreight = false,
  invoiceMode = false,
}: {
  tab: "overview" | "items";
  dateControls: ReactNode;
  includeFreight?: boolean;
  invoiceMode?: boolean;
}) {
  return (
    <>
      <span className={styles.srOnly} role="status">
        Loading {tab === "overview" ? "sales overview" : "item performance"}…
      </span>
      {tab === "overview" ? (
        <div className={styles.overviewGrid}>
          <section
            className={`${styles.section} ${styles.hero}`}
            aria-label={`Loading ${salesLabel(includeFreight, invoiceMode).toLowerCase()}`}
          >
            <div className={styles.heroHeading}>
              <h2 className={styles.eyebrow}>
                {salesLabel(includeFreight, invoiceMode)}
              </h2>
              <Skeleton width={240} height={32} />
            </div>
            <div className={styles.heroValue}>
              <Skeleton width={280} height={64} />
            </div>
            <div className={styles.heroChange}>
              <Skeleton width={240} height={21} />
            </div>
            <div className={styles.dateLabel}>
              <Skeleton width={210} height={18} />
            </div>
            <ChartSkeleton />
            <div className={styles.chartTableToggle}>
              {dateControls}
              <Skeleton width={90} />
            </div>
            <SummarySkeleton
              labels={[
                "Orders",
                "Average order value",
                "Discounts",
                "Sales reversals",
              ]}
            />
          </section>
          <aside
            className={`${styles.section} ${styles.sourceRail}`}
            aria-label="Loading channels"
          >
            <div className={styles.railHeading}>
              <h2>Channels</h2>
            </div>
            {[0, 1, 2, 3, 4].map((row) => (
              <div key={row} className={styles.sourceRow} aria-hidden="true">
                <div className={styles.skeletonStack}>
                  <Skeleton width="85%" />
                </div>
                <span className={styles.sourceSpark}>
                  <Skeleton height={28} />
                </span>
                <Skeleton />
                <Skeleton height={28} />
              </div>
            ))}
          </aside>
          <section
            className={`${styles.section} ${styles.sourceBreakdown}`}
            aria-label="Loading channel mix"
          >
            <div className={styles.sectionHeader}>
              <h2>Channel mix</h2>
              <Skeleton width={150} height={11} />
            </div>
            <div className={styles.mixBar}>
              <Skeleton height={8} />
            </div>
            <div className={styles.mixLegend}>
              {[0, 1, 2, 3, 4].map((row) => (
                <div key={row} className={styles.skeletonStack}>
                  <Skeleton width={100} />
                  <Skeleton width={120} />
                </div>
              ))}
            </div>
            <div
              className={`${styles.sectionHeader} ${styles.breakdownHeading}`}
            >
              <h2>By channel</h2>
              <Skeleton width={160} />
            </div>
            <div className={styles.tableScroll} aria-hidden="true">
              <table className={styles.sourceTable}>
                <thead>
                  <tr>
                    {[
                      "Channel",
                      "Orders",
                      "Gross",
                      "Discounts",
                      "Sales reversals",
                      "Net",
                      "Average order value",
                      "% of net",
                      "Change",
                    ].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <SkeletonRows rows={5} columns={9} />
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : (
        <div className={styles.itemsGrid}>
          <section className={styles.section} aria-label="Loading item summary">
            <h2>Item performance</h2>
            <p className={styles.note}>
              <Skeleton width={300} height={12} />
            </p>
            <SummarySkeleton labels={["Net sales", "Quantity", "Items sold"]} />
            <div className={styles.itemDateControls}>{dateControls}</div>
          </section>
          <section className={styles.section} aria-label="Loading item chart">
            <div className={styles.chartToolbar}>
              <div className={styles.skeletonStack}>
                <h2>Net sales by item</h2>
                <Skeleton width={280} height={12} />
              </div>
              <div
                className={`${styles.itemControls} ${styles.skeletonControls}`}
              >
                <Skeleton width={330} height={40} />
                <Skeleton width={150} height={32} />
              </div>
            </div>
            <div className={styles.legend}>
              <Skeleton width={100} height={11} />
              <Skeleton width={150} height={11} />
            </div>
            <div className={styles.itemBars} aria-hidden="true">
              <div className={styles.barHeader}>
                <span>Item</span>
                <span>Net sales</span>
                <span>Current / last year</span>
              </div>
              {[90, 80, 73, 65, 57, 48, 40, 32].map((width, index) => (
                <div className={styles.barRow} key={width}>
                  <div className={styles.skeletonStack}>
                    <Skeleton width={`${75 + (index % 3) * 10}%`} />
                    <Skeleton width="50%" height={10} />
                  </div>
                  <div className={styles.skeletonStack}>
                    <Skeleton width={`${width}%`} height={8} />
                    <Skeleton width={`${width - 8}%`} height={8} />
                  </div>
                  <div className={styles.skeletonStack}>
                    <Skeleton width="80%" />
                    <Skeleton width="60%" height={10} />
                  </div>
                </div>
              ))}
            </div>
            <div className={styles.tableToggle}>
              <Skeleton width={120} />
              <Skeleton width={70} />
            </div>
          </section>
        </div>
      )}
    </>
  );
}
