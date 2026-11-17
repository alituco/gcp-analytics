import React, { Fragment, useMemo, useState } from "react";

import type {
  ReciprofityIngredientDetail,
  ReciprofityMoney,
  ReciprofityProduct,
  ReciprofityProductDetail,
  ReciprofityProductPriceHistoryPoint,
  ReciprofityRecipeComponent,
  ReciprofityRecipeDetail,
  ReciprofityRecipeTag,
} from "../api/types";
import {
  PriceHistoryChart,
  type PriceHistoryMetric,
} from "./PriceHistoryChart";
import { RecipeAllergenPills } from "./RecipeAllergens";
import { RecipeTagEditor, RecipeTagPills } from "./RecipeTags";
import styles from "./ReciprofityRecipeViewer.module.css";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function present(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function formatMoney(value: ReciprofityMoney): string {
  if (!present(value)) return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? USD.format(parsed) : String(value);
}

function formatFoodCostFraction(value: ReciprofityMoney): string {
  if (!present(value)) return "—";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return String(value);
  return `${(parsed * 100).toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  })}%`;
}

function formatRecipeType(value: string | null): string | null {
  return value?.replace(/ Recipe$/i, "") ?? null;
}

function formatPackage(product: ReciprofityProduct): string {
  const quantityAndUnit =
    product.unitsPerPack && product.unitRaw
      ? `${product.unitsPerPack} × ${product.unitRaw}`
      : product.unitsPerPack || product.unitRaw;
  return [quantityAndUnit, product.packDescription].filter(Boolean).join(" · ");
}

function productDisplayName(product: ReciprofityProduct): string {
  return product.name || `Product #${product.productId}`;
}

function DetailBackButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className={styles.backButton} onClick={onClick}>
      <i className="ri-arrow-left-line" aria-hidden="true" />
      {label}
    </button>
  );
}

function DetailHeader({
  eyebrow,
  title,
  meta,
  tags,
  action,
}: {
  eyebrow: string;
  title: string;
  meta: Array<string | null | undefined>;
  tags?: ReciprofityRecipeTag[];
  action?: React.ReactNode;
}) {
  const visibleMeta = meta.filter((item): item is string => Boolean(item));
  return (
    <header className={styles.entityHeader}>
      <div className={styles.entityHeading}>
        <p>{eyebrow}</p>
        <div className={styles.entityTitleRow}>
          <h1>{title}</h1>
          {tags ? <RecipeTagPills tags={tags} /> : null}
        </div>
        {visibleMeta.length > 0 ? (
          <div className={styles.entityMeta}>
            {visibleMeta.map((item, index) => (
              <Fragment key={`${item}-${index}`}>
                {index > 0 ? <span aria-hidden="true">·</span> : null}
                <span>{item}</span>
              </Fragment>
            ))}
          </div>
        ) : null}
      </div>
      {action}
    </header>
  );
}

function InfoCard({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ label: string; value: React.ReactNode; available: boolean }>;
}) {
  const visibleRows = rows.filter((row) => row.available);
  if (visibleRows.length === 0) return null;

  return (
    <section className={styles.infoCard}>
      <h2>{title}</h2>
      <dl>
        {visibleRows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ProductLinks({
  ingredientId,
  products,
  onOpenProduct,
}: {
  ingredientId: string;
  products: ReciprofityProduct[];
  onOpenProduct: (ingredientId: string, productId: string) => void;
}) {
  if (products.length === 0) return <span className={styles.muted}>—</span>;
  return (
    <div className={styles.componentProducts}>
      {products.map((product) => (
        <button
          type="button"
          className={styles.productLink}
          onClick={() => onOpenProduct(ingredientId, product.productId)}
          key={product.productId}
        >
          <span>{productDisplayName(product)}</span>
          <small>
            {[product.vendorName, formatMoney(product.asPurchasedPriceAmount)]
              .filter((value) => value && value !== "—")
              .join(" · ") || `#${product.productId}`}
          </small>
        </button>
      ))}
    </div>
  );
}

function RecipeComponentsTable({
  components,
  onOpenRecipe,
  onOpenIngredient,
  onOpenProduct,
}: {
  components: ReciprofityRecipeComponent[];
  onOpenRecipe: (recipeId: string) => void;
  onOpenIngredient: (ingredientId: string) => void;
  onOpenProduct: (ingredientId: string, productId: string) => void;
}) {
  return (
    <section className={styles.dataCard} aria-labelledby="components-title">
      <div className={styles.cardHeading}>
        <div>
          <h2 id="components-title">Ingredients</h2>
          <p>Click an ingredient, sub-recipe, or product for details.</p>
        </div>
        <span>
          {components.length.toLocaleString()} direct component
          {components.length === 1 ? "" : "s"}
        </span>
      </div>

      {components.length === 0 ? (
        <div className={styles.compactEmpty}>No components recorded.</div>
      ) : (
        <div className={styles.tableScroll}>
          <table className={styles.componentTable}>
            <thead>
              <tr>
                <th scope="col">Component</th>
                <th scope="col">Quantity</th>
                <th scope="col">Purchasing products</th>
              </tr>
            </thead>
            <tbody>
              {components.map((component) => {
                if (component.componentType === "recipe") {
                  return (
                    <tr key={component.lineId}>
                      <td data-label="Component">
                        <button
                          type="button"
                          className={styles.componentLink}
                          onClick={() =>
                            onOpenRecipe(component.recipe.recipeId)
                          }
                        >
                          <span className={styles.subRecipeBadge}>
                            <i className="ri-stack-line" aria-hidden="true" />
                            Sub-recipe
                          </span>
                          <strong>{component.recipe.name}</strong>
                          <small>Recipe #{component.recipe.recipeId}</small>
                        </button>
                      </td>
                      <td data-label="Quantity">
                        <strong>{component.amountRaw || "—"}</strong>
                        {component.prep ? (
                          <small>{component.prep}</small>
                        ) : null}
                      </td>
                      <td data-label="Purchasing products">
                        <button
                          type="button"
                          className={styles.openRecipeLink}
                          onClick={() =>
                            onOpenRecipe(component.recipe.recipeId)
                          }
                        >
                          View recipe
                          <i
                            className="ri-arrow-right-line"
                            aria-hidden="true"
                          />
                        </button>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr key={component.lineId}>
                    <td data-label="Component">
                      <button
                        type="button"
                        className={styles.componentLink}
                        onClick={() =>
                          onOpenIngredient(component.ingredient.ingredientId)
                        }
                      >
                        <strong>{component.ingredient.name}</strong>
                        <small>
                          Ingredient #{component.ingredient.ingredientId}
                        </small>
                      </button>
                    </td>
                    <td data-label="Quantity">
                      <strong>{component.amountRaw || "—"}</strong>
                      {component.prep ? <small>{component.prep}</small> : null}
                    </td>
                    <td data-label="Purchasing products">
                      <ProductLinks
                        ingredientId={component.ingredient.ingredientId}
                        products={component.ingredient.products}
                        onOpenProduct={onOpenProduct}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function recipeHistoryMetrics(
  recipe: ReciprofityRecipeDetail,
): PriceHistoryMetric[] {
  return [
    {
      key: "yield-cost",
      label: "Yield cost",
      points: (recipe.priceHistory ?? []).map((point) => ({
        id: `yield-${point.historyRowId}`,
        date: point.effectiveDate,
        value: point.yieldCostAmount,
        description: point.description,
        sourceOrdinal: point.sourceOrdinal,
      })),
    },
    {
      key: "selling-price",
      label: "Selling price",
      points: (recipe.priceHistory ?? []).map((point) => ({
        id: `sell-${point.historyRowId}`,
        date: point.effectiveDate,
        value: point.sellsForAmount,
        description: point.description,
        sourceOrdinal: point.sourceOrdinal,
      })),
    },
  ];
}

function groupProductPriceMetrics(
  history: ReciprofityProductPriceHistoryPoint[],
): PriceHistoryMetric[] {
  const groups = new Map<
    string,
    {
      key: string;
      label: string;
      unit: string | null;
      field: "unitPriceAmount" | "asPurchasedPriceAmount";
      rows: ReciprofityProductPriceHistoryPoint[];
    }
  >();

  const addRows = (
    field: "unitPriceAmount" | "asPurchasedPriceAmount",
    label: string,
    unitField: "unitPriceUnit" | "asPurchasedPriceUnit",
  ) => {
    for (const row of history) {
      if (!present(row[field])) continue;
      const unit = row[unitField] || null;
      const key = `${field}:${unit ?? "unspecified"}`;
      const group = groups.get(key) ?? {
        key,
        label,
        unit,
        field,
        rows: [],
      };
      group.rows.push(row);
      groups.set(key, group);
    }
  };

  addRows("unitPriceAmount", "Unit price", "unitPriceUnit");
  addRows(
    "asPurchasedPriceAmount",
    "As-purchased price",
    "asPurchasedPriceUnit",
  );

  return [...groups.values()].map((group) => ({
    key: group.key,
    label: group.label,
    unit: group.unit,
    points: group.rows.map((row) => ({
      id: `${group.key}-${row.historyRowId}`,
      date: row.effectiveDate,
      value: row[group.field],
      description: row.description,
      sourceOrdinal: row.sourceOrdinal,
    })),
  }));
}

function ProductTable({
  products,
  onOpenProduct,
}: {
  products: ReciprofityProduct[];
  onOpenProduct: (productId: string) => void;
}) {
  if (products.length === 0) {
    return <div className={styles.compactEmpty}>No products recorded.</div>;
  }
  return (
    <div className={styles.tableScroll}>
      <table className={styles.productTable}>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Vendor</th>
            <th scope="col">Item code</th>
            <th scope="col">Package</th>
            <th scope="col">Current price</th>
          </tr>
        </thead>
        <tbody>
          {products.map((product) => (
            <tr key={product.productId}>
              <td data-label="Product">
                <button
                  type="button"
                  className={styles.tableLink}
                  onClick={() => onOpenProduct(product.productId)}
                >
                  <strong>{productDisplayName(product)}</strong>
                  <small>
                    Product #{product.productId}
                    {product.preferred ? " · Preferred" : ""}
                    {product.usedInRecipe ? " · Used in recipe" : ""}
                  </small>
                </button>
              </td>
              <td data-label="Vendor">{product.vendorName || "—"}</td>
              <td data-label="Item code">{product.itemCode || "—"}</td>
              <td data-label="Package">{formatPackage(product) || "—"}</td>
              <td data-label="Current price" className={styles.numericCell}>
                {formatMoney(product.asPurchasedPriceAmount)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RecipeDetailView({
  recipe,
  onBack,
  onOpenRecipe,
  onOpenIngredient,
  onOpenProduct,
  onSaveTags,
}: {
  recipe: ReciprofityRecipeDetail;
  onBack: () => void;
  onOpenRecipe: (recipeId: string) => void;
  onOpenIngredient: (ingredientId: string) => void;
  onOpenProduct: (ingredientId: string, productId: string) => void;
  onSaveTags?: (tags: ReciprofityRecipeTag[]) => Promise<void>;
}) {
  const [editingTags, setEditingTags] = useState(false);
  const tags = recipe.tags ?? [];

  return (
    <main className={styles.detailView}>
      <DetailBackButton label="Recipe list" onClick={onBack} />
      <DetailHeader
        eyebrow={`Recipe #${recipe.recipeId}`}
        title={recipe.name}
        tags={tags}
        meta={[
          formatRecipeType(recipe.recipeType),
          recipe.category,
          recipe.pluCode ? `PLU ${recipe.pluCode}` : null,
        ]}
        action={
          onSaveTags ? (
            <button
              type="button"
              className={styles.editTagsButton}
              onClick={() => setEditingTags((open) => !open)}
            >
              <i className="ri-price-tag-3-line" aria-hidden="true" />
              Edit tags
            </button>
          ) : undefined
        }
      />

      {editingTags && onSaveTags ? (
        <RecipeTagEditor
          tags={tags}
          onSave={onSaveTags}
          onClose={() => setEditingTags(false)}
        />
      ) : null}

      <div className={styles.detailGrid}>
        <RecipeComponentsTable
          components={recipe.components}
          onOpenRecipe={onOpenRecipe}
          onOpenIngredient={onOpenIngredient}
          onOpenProduct={onOpenProduct}
        />
        <aside className={styles.infoColumn}>
          <InfoCard
            title="Recipe pricing"
            rows={[
              {
                label: "Selling price",
                value: formatMoney(recipe.sellsForAmount),
                available: present(recipe.sellsForAmount),
              },
              {
                label: "Yield cost",
                value: formatMoney(recipe.yieldCostAmount),
                available: present(recipe.yieldCostAmount),
              },
              {
                label: "Portion cost",
                value: formatMoney(recipe.portionCostAmount),
                available: present(recipe.portionCostAmount),
              },
              {
                label: "Food cost",
                value: formatFoodCostFraction(recipe.marginFraction),
                available: present(recipe.marginFraction),
              },
            ]}
          />
          <InfoCard
            title="Recipe details"
            rows={[
              {
                label: "Type",
                value: formatRecipeType(recipe.recipeType),
                available: present(recipe.recipeType),
              },
              {
                label: "Category",
                value: recipe.category,
                available: present(recipe.category),
              },
              {
                label: "Recipe ID",
                value: `#${recipe.recipeId}`,
                available: true,
              },
              {
                label: "PLU",
                value: recipe.pluCode,
                available: present(recipe.pluCode),
              },
              {
                label: "Allergens",
                value: <RecipeAllergenPills value={recipe.allergensRaw} />,
                available: present(recipe.allergensRaw),
              },
            ]}
          />
        </aside>
      </div>

      <PriceHistoryChart
        metrics={recipeHistoryMetrics(recipe)}
        subtitle="Source pricing recorded in Reciprofity."
      />
    </main>
  );
}

export function IngredientDetailView({
  ingredient,
  recipeName,
  onBack,
  onOpenProduct,
}: {
  ingredient: ReciprofityIngredientDetail;
  recipeName: string;
  onBack: () => void;
  onOpenProduct: (productId: string) => void;
}) {
  const primaryProduct =
    ingredient.products.find(
      (product) => product.productId === ingredient.primaryProductId,
    ) ??
    ingredient.products.find((product) => product.usedInRecipe) ??
    ingredient.products.find((product) => product.preferred) ??
    ingredient.products[0];

  const primaryHistory = primaryProduct
    ? ingredient.productPriceHistory.filter(
        (point) =>
          point.productResolution === "exact" &&
          point.productId === primaryProduct.productId,
      )
    : [];
  const primaryMetrics = groupProductPriceMetrics(primaryHistory);
  const hasMeaningfulIngredientHistory = ingredient.priceHistory.some(
    (point) => {
      if (!present(point.servingCostAmount)) return false;
      const value = Number(point.servingCostAmount);
      return Number.isFinite(value) && value !== 0;
    },
  );
  const ingredientMetrics: PriceHistoryMetric[] = hasMeaningfulIngredientHistory
    ? [
        {
          key: "serving-cost",
          label: "Serving cost",
          unit: ingredient.sellingUnit,
          points: ingredient.priceHistory.map((point) => ({
            id: `serving-${point.historyRowId}`,
            date: point.effectiveDate,
            value: point.servingCostAmount,
            description: point.description,
            sourceOrdinal: point.sourceOrdinal,
          })),
        },
      ]
    : [];
  const chartUsesProduct = primaryMetrics.length > 0;
  const ambiguousHistoryCount = ingredient.productPriceHistory.filter(
    (point) => point.productResolution !== "exact",
  ).length;

  return (
    <main className={styles.detailView}>
      <DetailBackButton label={recipeName} onClick={onBack} />
      <DetailHeader
        eyebrow={`Ingredient #${ingredient.ingredientId}`}
        title={ingredient.name}
        meta={[ingredient.category, ingredient.vendorName, ingredient.itemCode]}
      />

      <div className={styles.detailGrid}>
        <section className={styles.dataCard} aria-labelledby="products-title">
          <div className={styles.cardHeading}>
            <div>
              <h2 id="products-title">Products</h2>
              <p>Purchasing products connected to this ingredient.</p>
            </div>
            <span>
              {ingredient.products.length.toLocaleString()} product
              {ingredient.products.length === 1 ? "" : "s"}
            </span>
          </div>
          <ProductTable
            products={ingredient.products}
            onOpenProduct={onOpenProduct}
          />
        </section>
        <aside className={styles.infoColumn}>
          <InfoCard
            title="Ingredient details"
            rows={[
              {
                label: "Current cost",
                value: formatMoney(ingredient.currentCostAmount),
                available: present(ingredient.currentCostAmount),
              },
              {
                label: "Unit cost",
                value: `${formatMoney(ingredient.unitCostAmount)}${ingredient.unitCostUnit ? ` / ${ingredient.unitCostUnit}` : ""}`,
                available: present(ingredient.unitCostAmount),
              },
              {
                label: "Selling unit",
                value: ingredient.sellingUnit,
                available: present(ingredient.sellingUnit),
              },
              {
                label: "Vendor",
                value: ingredient.vendorName,
                available: present(ingredient.vendorName),
              },
              {
                label: "Item code",
                value: ingredient.itemCode,
                available: present(ingredient.itemCode),
              },
              {
                label: "Category",
                value: ingredient.category,
                available: present(ingredient.category),
              },
            ]}
          />
        </aside>
      </div>

      <PriceHistoryChart
        title={
          chartUsesProduct
            ? "Primary product pricing history"
            : "Ingredient pricing history"
        }
        subtitle={
          chartUsesProduct && primaryProduct
            ? [productDisplayName(primaryProduct), primaryProduct.vendorName]
                .filter(Boolean)
                .join(" · ")
            : hasMeaningfulIngredientHistory
              ? "Serving cost recorded in Reciprofity."
              : "No meaningful source cost history is available."
        }
        metrics={chartUsesProduct ? primaryMetrics : ingredientMetrics}
      />
      {ambiguousHistoryCount > 0 ? (
        <p className={styles.sourceNote}>
          {ambiguousHistoryCount.toLocaleString()} source price record
          {ambiguousHistoryCount === 1 ? " could" : "s could"} not be matched
          safely to a specific product and{" "}
          {ambiguousHistoryCount === 1 ? "is" : "are"} not plotted.
        </p>
      ) : null}
    </main>
  );
}

export function ProductDetailView({
  product,
  onBack,
}: {
  product: ReciprofityProductDetail;
  onBack: () => void;
}) {
  const metrics = useMemo(
    () => groupProductPriceMetrics(product.priceHistory),
    [product.priceHistory],
  );

  return (
    <main className={styles.detailView}>
      <DetailBackButton label={product.ingredient.name} onClick={onBack} />
      <DetailHeader
        eyebrow={`Product #${product.productId}`}
        title={productDisplayName(product)}
        meta={[product.vendorName, product.itemCode]}
      />

      <div className={styles.productDetailGrid}>
        <PriceHistoryChart
          subtitle="Exact product-linked pricing recorded in Reciprofity."
          metrics={metrics}
        />
        <aside className={styles.infoColumn}>
          <InfoCard
            title="Product details"
            rows={[
              {
                label: "Current price",
                value: formatMoney(product.asPurchasedPriceAmount),
                available: present(product.asPurchasedPriceAmount),
              },
              {
                label: "Package",
                value: formatPackage(product),
                available: present(formatPackage(product)),
              },
              {
                label: "Vendor",
                value: product.vendorName,
                available: present(product.vendorName),
              },
              {
                label: "Item code",
                value: product.itemCode,
                available: present(product.itemCode),
              },
              {
                label: "Ingredient",
                value: product.ingredient.name,
                available: true,
              },
              {
                label: "Preferred",
                value: product.preferred ? "Yes" : "No",
                available: true,
              },
              {
                label: "Used in recipe",
                value: product.usedInRecipe ? "Yes" : "No",
                available: true,
              },
            ]}
          />
        </aside>
      </div>
    </main>
  );
}
