import React from "react";
import { hasPurchaseHistorySource } from "./costBasis";

import { ProductDetailPage } from "../recipes/components/ProductDetailPage";
import { CatalogPurchaseHistory } from "./CatalogPurchaseHistory";
import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import type { CatalogProductDetail as Product } from "./types";
import { productMatchStatus } from "./productMatchStatus";

export function CatalogProductDetail({
  product,
  onBack,
  backLabel,
  onOpenIngredient,
}: {
  product: Product;
  onBack: () => void;
  backLabel: string;
  onOpenIngredient: (id: string) => void;
}) {
  const history = product.priceHistoryMetadata;
  return (
    <ProductDetailPage
      eyebrow={`Product · SKU ${product.sku}`}
      name={product.name}
      meta={[product.supplier]}
      backLabel={backLabel}
      onBack={onBack}
      rows={[
        {
          label: "Package",
          value: product.pack,
          available: Boolean(product.pack),
        },
        { label: "Vendor", value: product.supplier, available: true },
        { label: "Item code", value: product.sku, available: true },
      ]}
      content={
        <CatalogPurchaseHistory
          series={product.priceHistory}
          asOf={history?.sourceEnd}
          loaded={hasPurchaseHistorySource(history)}
        />
      }
      footer={
        <>
          <section
            className={`${shared.dataCard} ${shared.productLinks}`}
            aria-label="Linked ingredients"
          >
            <div className={shared.cardHeading}>
              <div>
                <h2>Linked ingredients</h2>
                <p>
                  Click an ingredient for its recipes and purchasing products.
                </p>
              </div>
              <span>
                {product.ingredients.length} ingredient
                {product.ingredients.length === 1 ? "" : "s"}
              </span>
            </div>
            {product.ingredients.length ? (
              <div className={shared.tableScroll}>
                <table className={shared.componentTable}>
                  <thead>
                    <tr>
                      <th>Ingredient</th>
                      <th>Product match</th>
                    </tr>
                  </thead>
                  <tbody>
                    {product.ingredients.map((ingredient) => (
                      <tr key={ingredient.ingredientId}>
                        <td>
                          <button
                            type="button"
                            className={shared.componentLink}
                            onClick={() =>
                              onOpenIngredient(ingredient.ingredientId)
                            }
                          >
                            <strong>{ingredient.name}</strong>
                            <small>Ingredient #{ingredient.sourceId}</small>
                          </button>
                        </td>
                        <td>
                          {productMatchStatus(ingredient)?.label ??
                            "Needs review"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={shared.compactEmpty}>
                No active ingredient links recorded.
              </p>
            )}
          </section>
        </>
      }
    />
  );
}
