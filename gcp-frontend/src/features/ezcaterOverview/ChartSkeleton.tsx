import styles from "./CateringOverview.module.css";
export function ChartSkeleton() {
  return (
    <div
      className={styles.chartSkeleton}
      role="status"
      aria-label="Fetching catering data"
      aria-busy="true"
    >
      <div className={styles.skeletonHeading} />
      <div className={styles.skeletonBars} aria-hidden="true">
        {[62, 74, 68, 81, 70, 76, 66, 78].map((height, i) => (
          <div key={i} style={{ height: `${height}%` }} />
        ))}
      </div>
    </div>
  );
}
