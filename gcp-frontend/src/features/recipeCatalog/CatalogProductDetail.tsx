import React, { useMemo, useState } from "react";
import { hasPurchaseHistorySource, purchaseCutoffLabel } from "./costBasis";
import { CatalogPurchaseHistory } from "./CatalogPurchaseHistory";
import { PurchasingProducts } from "./CatalogProducts";
import { costAmount, costingNote } from "./catalogDisplay";
import { productMatchStatus } from "./productMatchStatus";
import type {
  CatalogProductDetail as Product,
  CatalogIngredientDetail as Ingredient,
  CatalogPurchasePriceSeries as Series,
  CatalogPriceHistoryMetadata as Metadata,
} from "./types";
import css from "./CatalogDetail.module.css";

type PurchaseContext = {
  asOf?: string;
  storeId?: string | null;
  storeName?: string;
};
function Purchases({
  series: allSeries,
  metadata,
  asOf,
  storeId,
  storeName,
}: { series: Series[]; metadata?: Metadata } & PurchaseContext) {
  const [showChart, setShowChart] = useState(false);
  const series = useMemo(
    () =>
      allSeries
        .filter((s) => s.reviewDecision !== "bad")
        .map((s) => ({
          ...s,
          points: s.points.flatMap((p) => {
            if (asOf && p.date > asOf) return [];
            if (!storeId) return [p];
            const store = p.stores?.find((entry) => entry.storeId === storeId);
            return store
              ? [
                  {
                    ...p,
                    stores: [store],
                    storeCount: 1,
                    totalCases: store.totalCases,
                    totalSpend: store.totalSpend,
                    observationCount: store.observationCount,
                    price: String(
                      Number(store.totalSpend) / Number(store.totalCases),
                    ),
                  },
                ]
              : [];
          }),
        })),
    [allSeries, asOf, storeId],
  );
  const [limit, setLimit] = useState(8);
  const rows = useMemo(
    () =>
      series
        .flatMap((s) =>
          s.points.flatMap((point) =>
            (point.stores?.length
              ? point.stores
              : [
                  {
                    storeId: "All stores",
                    totalCases: point.totalCases,
                    totalSpend: point.totalSpend,
                  },
                ]
            ).map((store) => ({
              date: point.date,
              store: store.storeId,
              cases: Number(store.totalCases),
              spend: Number(store.totalSpend),
              sku: s.sku ?? s.label,
              supplier: s.supplier,
              pack: s.pack,
              needsReview: productMatchStatus(s)?.state === "pending",
            })),
          ),
        )
        .sort(
          (a, b) =>
            b.date.localeCompare(a.date) || a.store.localeCompare(b.store),
        ),
    [series],
  );
  return (
    <section className={css.drawerSection}>
      <h3>Purchase history</h3>
      <p className={css.meta}>
        {storeName || storeId || "All purchasing stores"}
        {asOf && <> · Through {purchaseCutoffLabel(asOf)}</>}
      </p>
      {rows.length > 0 && (
        <>
          <div className={css.card}>
            <table className={css.simple}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Store</th>
                  <th>Cases</th>
                  <th>Case price</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((r, i) => (
                  <tr key={i}>
                    <td>
                      {purchaseCutoffLabel(r.date)}
                      <small>
                        {r.supplier} · {r.sku} · {r.pack}
                        {r.needsReview && " · Match needs review"}
                      </small>
                    </td>
                    <td>{r.store}</td>
                    <td>{r.cases.toLocaleString()}</td>
                    <td>
                      {costAmount(
                        r.cases > 0 ? String(r.spend / r.cases) : null,
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > limit && (
            <button
              type="button"
              className={css.link}
              onClick={() => setLimit((n) => n + 20)}
            >
              Show more purchases
            </button>
          )}
        </>
      )}
      {rows.length > 0 && (
        <details onToggle={(e) => setShowChart(e.currentTarget.open)}>
          <summary>Price chart</summary>
          {showChart && (
            <CatalogPurchaseHistory
              series={series}
              loaded={hasPurchaseHistorySource(metadata)}
              asOf={asOf ?? metadata?.sourceEnd}
            />
          )}
        </details>
      )}
      {!rows.length && (
        <p className={css.meta}>
          {hasPurchaseHistorySource(metadata)
            ? "No matching purchase records."
            : "Purchase history is unavailable."}
        </p>
      )}
    </section>
  );
}

export function CatalogIngredientDetailView({
  ingredient,
  onBack,
  backLabel,
  onOpenRecipe,
  onOpenProduct,
  ...context
}: {
  ingredient: Ingredient;
  onBack: () => void;
  backLabel: string;
  onOpenRecipe: (id: string) => void;
  onOpenProduct: (id: string) => void;
} & PurchaseContext) {
  return (
    <>
      <button type="button" className={css.back} onClick={onBack}>
        ← {backLabel}
      </button>
      <p className={css.meta}>
        Ingredient #{ingredient.sourceId}
        {ingredient.baseUnit && <> · Recipe unit {ingredient.baseUnit}</>}
      </p>
      <section className={css.drawerSection}>
        <h3>Supplier packs</h3>
        <PurchasingProducts
          products={ingredient.products}
          showPack
          onOpenProduct={onOpenProduct}
        />
      </section>
      <Purchases
        {...context}
        series={ingredient.priceHistory ?? []}
        metadata={ingredient.priceHistoryMetadata}
      />
      <section className={css.drawerSection}>
        <h3>Used in</h3>
        <div className={css.chips}>
          {ingredient.usedIn.map((r) => (
            <button
              key={r.recipeId}
              type="button"
              onClick={() => onOpenRecipe(r.recipeId)}
            >
              {r.name}
            </button>
          ))}
        </div>
        {!ingredient.usedIn.length && (
          <p className={css.meta}>No linked recipes.</p>
        )}
      </section>
      {ingredient.source.fileName && (
        <p className={css.meta}>Workbook · {ingredient.source.fileName}</p>
      )}
    </>
  );
}

export function CatalogProductDetail({
  product,
  onBack,
  backLabel,
  onOpenIngredient,
  ...context
}: {
  product: Product;
  onBack: () => void;
  backLabel: string;
  onOpenIngredient: (id: string) => void;
} & PurchaseContext) {
  const conversionReason = costingNote(product.conversionReason);
  return (
    <>
      <button type="button" className={css.back} onClick={onBack}>
        ← {backLabel}
      </button>
      <p className={css.meta}>Product · SKU {product.sku}</p>
      <section className={css.drawerSection}>
        <h3>Supplier pack</h3>
        <table className={css.simple}>
          <tbody>
            <tr>
              <th>Supplier</th>
              <td>{product.supplier}</td>
            </tr>
            <tr>
              <th>Pack</th>
              <td>{product.pack || "Unavailable"}</td>
            </tr>
            {product.costingPack && product.costingPack !== product.pack && (
              <tr>
                <th>Costing pack</th>
                <td>
                  {product.costingPack}
                  {conversionReason && <small>{conversionReason}</small>}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <Purchases
        {...context}
        series={product.priceHistory}
        metadata={product.priceHistoryMetadata}
      />
      <section className={css.drawerSection}>
        <h3>Linked ingredients</h3>
        <ul className={css.productList}>
          {product.ingredients.map((i) => (
            <li key={i.ingredientId}>
              <button
                type="button"
                className={css.name}
                onClick={() => onOpenIngredient(i.ingredientId)}
              >
                {i.name}
                <small>Ingredient #{i.sourceId}</small>
              </button>
              <small>{productMatchStatus(i)?.label ?? "Needs review"}</small>
            </li>
          ))}
        </ul>
        {!product.ingredients.length && (
          <p className={css.meta}>No linked ingredients.</p>
        )}
      </section>
    </>
  );
}
