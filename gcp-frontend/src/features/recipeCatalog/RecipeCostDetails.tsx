import React from "react";

import { costStatusLabel, costTier } from "./catalogDisplay";
import { PurchasingProducts } from "./CatalogProducts";
import styles from "./RecipeCatalog.module.css";
import type {
  CatalogCostLine,
  CatalogCostSummary,
  CatalogRecipeCost,
} from "./types";

export function CostStatus({ cost }: { cost?: CatalogCostSummary | null }) {
  return (
    <>
      <span
        className={
          costTier(cost) === 0 ? styles.goodEstimate : styles.costWarning
        }
      >
        {costStatusLabel(cost)}
      </span>
      {cost?.assumptionBased && (!cost.complete || cost.total === null) ? (
        <AssumptionBadge />
      ) : null}
    </>
  );
}

function AssumptionBadge() {
  return <span className={styles.costWarning}>Assumption — Ops pending</span>;
}

export function BaseMixScope() {
  return <span className={styles.baseMixScope}>Base mix only</span>;
}

export function CostLineAssumptions({
  line,
}: {
  line: Pick<CatalogCostLine, "assumptionBased" | "assumptions">;
}) {
  if (!line.assumptionBased) return null;
  return (
    <div className={styles.lineAssumptions}>
      <AssumptionBadge />
    </div>
  );
}

export function CostLineOpsConfirmations({
  confirmations,
}: {
  confirmations?: string[];
}) {
  const notes = [...new Set(confirmations?.filter(Boolean) ?? [])];
  if (!notes.length) return null;
  return (
    <div className={styles.lineAssumptions}>
      <span className={styles.goodEstimate}>Ops confirmed</span>
      <details>
        <summary>View confirmation</summary>
        <ul>
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function CostLineProduct({
  line,
  onOpenProduct,
}: {
  line: CatalogCostLine;
  onOpenProduct?: (id: string) => void;
}) {
  const names = line.productNames?.length
    ? line.productNames
    : line.productName
      ? [line.productName]
      : [];
  const skus = line.productSkus?.length
    ? line.productSkus
    : line.sku
      ? [line.sku]
      : [];
  if (line.products?.length) {
    const unresolvedSkus = skus.filter(
      (sku) => !line.products!.some((product) => product.sku === sku),
    );
    return (
      <>
        <PurchasingProducts
          products={line.products}
          onOpenProduct={onOpenProduct}
        />
        {unresolvedSkus.length ? (
          <span className={styles.productMeta}>
            {line.supplier} · SKU {unresolvedSkus.join(", ")} · Product details
            unavailable
          </span>
        ) : null}
      </>
    );
  }
  if (!names.length && !skus.length) return null;
  return (
    <div className={styles.costProduct}>
      {names.length ? <span>{names.join(" · ")}</span> : null}
      <span>
        {[line.supplier, skus.length ? `SKU ${skus.join(", ")}` : null]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </div>
  );
}

function dateLabel(value: string | null) {
  if (!value) return null;
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
}

export function CostEvidence({
  cost,
  priceSource,
}: {
  cost: CatalogRecipeCost;
  priceSource?: string;
}) {
  const dates = [dateLabel(cost.purchaseStart), dateLabel(cost.purchaseEnd)]
    .filter(Boolean)
    .filter((value, index, values) => values.indexOf(value) === index)
    .join(" – ");
  const assumptions = cost.assumptionBased ? cost.assumptions : [];
  if (!dates && !assumptions.length && !priceSource && !cost.issues.length)
    return null;
  return (
    <details className={styles.costEvidence}>
      <summary>How calculated</summary>
      {priceSource ? (
        <p>
          Reference purchase prices: {priceSource}. These are not a brand-wide
          average.
        </p>
      ) : null}
      {dates ? <p>Purchase prices: {dates}</p> : null}
      {assumptions.length ? (
        <>
          <p>Working assumptions — Operations confirmation pending:</p>
          <ul>
            {assumptions.map((assumption, index) => (
              <li key={index}>{assumption}</li>
            ))}
          </ul>
        </>
      ) : null}
      {cost.issues.length ? (
        <>
          <p>Unresolved cost information:</p>
          <ul>
            {cost.issues.map((issue, index) => (
              <li key={index}>{issue}</li>
            ))}
          </ul>
        </>
      ) : null}
    </details>
  );
}
