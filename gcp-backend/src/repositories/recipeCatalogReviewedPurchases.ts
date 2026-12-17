// The importer's billing units and rounded case counts remain the evidence used
// to recognize repeat uploads. Only costing reads the approved case equivalents.
const snapshotScope = `AND o.brand_key=$1 AND o.import_id=ANY($2::uuid[])
    AND EXISTS (
      SELECT 1 FROM recipe_catalog.ingredient_products scoped_link
      WHERE scoped_link.brand_key=$1 AND scoped_link.product_id=o.product_id
        AND scoped_link.ingredient_id=ANY($3::uuid[])
        AND scoped_link.mapping_status IN ('accepted','source_match')
    )`;

// Apply the same rules as the itrade_format_prices view, with product and
// import predicates on the observations before evaluating the format key.
function scopedFormatPrices(scope: string) {
  return `(
  SELECT o.id,o.brand_key,f.cost_pack AS pack,
    recipe_catalog.itrade_case_quantity(f.basis,f.units_per_case,o.cases,o.spend,
      o.reported_case_price,o.raw_data->>'Total Weight',f.weight_per_unit) AS cases
  FROM (SELECT DISTINCT brand_key,product_id FROM recipe_catalog.itrade_formats) managed
  JOIN recipe_catalog.purchase_observations o USING (brand_key,product_id)
  LEFT JOIN recipe_catalog.itrade_formats f ON f.brand_key=o.brand_key
    AND f.product_id=o.product_id
    AND f.format_key=recipe_catalog.itrade_format_key(
      coalesce(o.supplier,o.dc),o.sku,coalesce(o.pack_key,o.pack),o.order_uom,o.raw_data)
  WHERE o.cases>0 AND o.spend>0 AND (f.basis IS DISTINCT FROM 'native')
    AND (f.basis IS NOT NULL OR o.status='eligible')
    ${scope}
)`;
}

function purchaseReviewCtes(scope: string, rawScope = "") {
  const formatPrices = scope
    ? scopedFormatPrices(scope)
    : "recipe_catalog.itrade_format_prices";
  return `
  row_reviews AS MATERIALIZED (
    SELECT o.id, r.pack, r.pack_key, r.units / NULLIF(r.units_per_case, 0) AS cases
    FROM recipe_catalog.products p
    CROSS JOIN LATERAL jsonb_to_recordset(p.source_data->'reviewedCasePurchases')
      r(id uuid, source_hash text, source_status text, pack text, pack_key text, units numeric, units_per_case numeric)
    JOIN recipe_catalog.purchase_observations o ON o.id=r.id AND o.product_id=p.id AND o.brand_key=p.brand_key
    WHERE p.brand_key=$1 AND p.source_data ? 'reviewedCasePurchases'
      ${scope}
      AND o.status=r.source_status AND o.status IN ('unsupported_billing_unit','pack_mismatch','identity_conflict')
      AND o.spend>0 AND o.cases>0 AND r.units>0 AND r.units_per_case>0
      AND md5(o.raw_data::text)=r.source_hash
  ), reviewed_cases AS MATERIALIZED (
    SELECT id,pack,pack_key,cases,false AS reusable FROM row_reviews
    UNION ALL
    SELECT f.id,f.pack,replace(upper(f.pack),' X ','x'),f.cases,true
    FROM ${formatPrices} f WHERE f.brand_key=$1
      AND NOT EXISTS (SELECT 1 FROM row_reviews r WHERE r.id=f.id)
  ), cost_observations AS (
    SELECT o.id,o.brand_key,o.import_id,o.product_id,o.purchase_date,o.store_id,o.supplier,o.dc,o.sku,
           o.pack,o.pack_key,o.order_uom,o.spend,o.cases,o.reported_case_price,o.status,o.raw_data,false AS reusable_format
    FROM recipe_catalog.purchase_observations o
    WHERE NOT EXISTS (SELECT 1 FROM reviewed_cases r WHERE r.id=o.id) ${rawScope}
    UNION ALL
    SELECT o.id,o.brand_key,o.import_id,o.product_id,o.purchase_date,o.store_id,coalesce(o.supplier,o.dc),o.dc,o.sku,
           coalesce(r.pack,o.pack),coalesce(r.pack_key,o.pack_key),'CS',o.spend,coalesce(r.cases,o.cases),o.reported_case_price,
           CASE WHEN r.cases IS NOT NULL THEN 'eligible' ELSE 'price_not_reconciled' END,o.raw_data,r.reusable
    FROM reviewed_cases r JOIN recipe_catalog.purchase_observations o ON o.id=r.id
  )`;
}

export const reviewedPurchaseCtes = purchaseReviewCtes("");
export const scopedReviewedPurchaseCtes = purchaseReviewCtes(snapshotScope);

// History needs all dates but only for the ingredients and imports in this
// recipe. Apply the same filter to ordinary, individually reviewed and reusable
// format purchases. The final link check still excludes rejected matches.
export const historyReviewedPurchaseCtes = purchaseReviewCtes(
  snapshotScope,
  snapshotScope,
);

// Product history is also available for unlinked products. Its parameter
// order differs from the recipe queries above.
export const productReviewedPurchaseCtes = purchaseReviewCtes(
  "AND o.brand_key=$1 AND o.product_id=$2 AND o.import_id=ANY($3::uuid[])",
);

export function viewerPurchaseCtes(storeFilter: string) {
  return purchaseReviewCtes(`${snapshotScope} ${storeFilter}`, storeFilter);
}

export const changedReviewedPack = `o.reusable_format AND upper(regexp_replace(o.pack,'[[:space:]]','','g')) IS DISTINCT FROM upper(regexp_replace(product.pack,'[[:space:]]','','g'))`;
