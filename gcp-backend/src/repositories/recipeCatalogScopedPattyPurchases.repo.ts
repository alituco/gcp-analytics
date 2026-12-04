import { pool } from "../config/db";
import { legacyPurchaseRecoverySourceSql } from "../services/recipeCatalog/rules/purchases/approvedPurchaseConversions";
import {
  scopedPattyPurchase,
  scopedPattySkus,
  scopedPattyStores,
  type ScopedPattySourceRow,
} from "../services/recipeCatalog/rules/purchases/scopedPattyCountEstimates";

/** Read scoped count evidence without changing product matches or held source statuses. */
export async function loadScopedPattyPurchases(
  brandKey: string,
  importIds: string[],
  beefIngredientId: string,
  db: Pick<typeof pool, "query"> = pool,
) {
  if (brandKey !== "mooyah" || !importIds.length) return [];
  const result = await db.query<ScopedPattySourceRow>(
    `SELECT to_char(o.purchase_date,'YYYY-MM-DD') AS date,o.store_id,o.sku,o.supplier,o.dc,o.pack,o.status,
       o.spend::text AS spend,o.cases::text AS cases,o.reported_case_price::text AS reported_case_price,
       COALESCE(o.raw_data->>'DC Prod Desc',o.raw_data->>'DC Product Desc') AS description,
       o.raw_data->>'DC Product UPC' AS upc
     FROM recipe_catalog.purchase_observations o
     JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'
     WHERE o.brand_key=$1 AND o.import_id=ANY($2::uuid[]) AND o.store_id=ANY($3::text[]) AND o.sku=ANY($4::text[])
       AND o.supplier='Sysco' AND o.order_uom='CS' AND o.spend>0 AND o.cases>0
       AND (o.status='eligible' OR (${legacyPurchaseRecoverySourceSql} AND o.status IN ('unmatched_product','pack_unverified')))
       AND NOT EXISTS (
         SELECT 1 FROM recipe_catalog.product_match_reviews review
         JOIN recipe_catalog.products reviewed_product
           ON reviewed_product.brand_key=review.brand_key AND reviewed_product.id=review.product_id
         WHERE review.brand_key=o.brand_key AND review.ingredient_id=$5::uuid AND review.decision='bad'
           AND reviewed_product.supplier=o.supplier AND reviewed_product.sku=o.sku
       )
       AND o.purchase_date >= GREATEST(imported.source_start,make_date(imported.year,1,1))
       AND o.purchase_date <= LEAST(imported.source_end,make_date(imported.year,12,31))`,
    [brandKey, importIds, scopedPattyStores, scopedPattySkus, beefIngredientId],
  );
  return result.rows.flatMap((row) => {
    const purchase = scopedPattyPurchase(row, beefIngredientId);
    return purchase ? [purchase] : [];
  });
}
