import React from "react";

import {
  PriceHistoryChart,
  type PriceHistoryMetric,
} from "../../reciprofityRecipes/components/PriceHistoryChart";
import styles from "../../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import {
  EntityDetailHeader,
  RecipeInfoCard,
  type RecipeInfoRow,
} from "./RecipeDetailPage";

export function ProductDetailPage({
  eyebrow,
  name,
  meta,
  backLabel,
  onBack,
  rows,
  metrics = [],
  historySubtitle,
  historyOptions,
  content,
  footer,
}: {
  eyebrow: string;
  name: string;
  meta: Array<string | null | undefined>;
  backLabel: string;
  onBack: () => void;
  rows: RecipeInfoRow[];
  metrics?: PriceHistoryMetric[];
  historySubtitle?: string;
  historyOptions?: Pick<
    React.ComponentProps<typeof PriceHistoryChart>,
    "title" | "dateLabel" | "metricLabel" | "emptyMessage"
  >;
  content?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <main className={styles.detailView}>
      <button type="button" className={styles.backButton} onClick={onBack}>
        <i className="ri-arrow-left-line" aria-hidden="true" />
        {backLabel}
      </button>
      <EntityDetailHeader eyebrow={eyebrow} name={name} meta={meta} />
      <div className={styles.productDetailGrid}>
        {content ?? (
          <PriceHistoryChart
            {...historyOptions}
            subtitle={historySubtitle}
            metrics={metrics}
          />
        )}
        <aside className={styles.infoColumn}>
          <RecipeInfoCard title="Product details" rows={rows} />
        </aside>
      </div>
      {footer}
    </main>
  );
}
