import React from "react";

import shared from "../reciprofityRecipes/components/ReciprofityRecipeViewer.module.css";
import styles from "./RecipeCatalog.module.css";
import type { CatalogLinkedProduct, CatalogProduct } from "./types";
import { productMatchStatus } from "./productMatchStatus";

export function PurchasingProducts({
  products = [],
  showPack = false,
  onOpenProduct,
}: {
  products?: (CatalogLinkedProduct & {
    mappingStatus?: CatalogProduct["mappingStatus"];
  })[];
  showPack?: boolean;
  onOpenProduct?: (productId: string) => void;
}) {
  if (products.length === 0)
    return <span className={styles.type}>Not linked</span>;
  return (
    <ul className={styles.products}>
      {products.map((product) => {
        const status = productMatchStatus(product);
        return (
          <li key={product.productId}>
            {onOpenProduct ? (
              <button
                type="button"
                className={shared.productLink}
                onClick={() => onOpenProduct(product.productId)}
              >
                <span>{product.name}</span>
                <small>
                  {[product.supplier, `SKU ${product.sku}`]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </button>
            ) : (
              <>
                <span className={styles.productName}>{product.name}</span>
                <span className={styles.productMeta}>
                  {[product.supplier, `SKU ${product.sku}`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </>
            )}
            {showPack && product.pack ? (
              <span className={styles.productMeta}>{product.pack}</span>
            ) : null}
            {status ? (
              <span
                className={
                  status.state === "excluded"
                    ? styles.rejectedProduct
                    : status.state === "pending"
                      ? styles.needsReview
                      : styles.productMeta
                }
              >
                {status.label}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
