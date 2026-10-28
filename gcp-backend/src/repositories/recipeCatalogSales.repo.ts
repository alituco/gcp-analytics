import { pool } from "../config/db";
import type {
  RecipeReceipt,
  ReceiptChoice,
} from "../services/recipeCatalog/costing/recipeSales";

export type RecipeSalesSource = {
  id: string;
  storeId: string;
  name: string;
  startDate: string;
  endDate: string;
  partialDates: string[];
  sourceSystem: string;
  sourceVersion: string;
  catalogImportId: string;
};
export async function getRecipeSalesSources(
  brandKey: string,
): Promise<RecipeSalesSource[]> {
  try {
    const result = await pool.query<RecipeSalesSource>(
      `SELECT imported.id,imported.store_id AS "storeId",imported.store_name AS name,
        to_char(imported.date_start,'YYYY-MM-DD') AS "startDate",to_char(imported.date_end,'YYYY-MM-DD') AS "endDate",
        ARRAY(SELECT to_char(day,'YYYY-MM-DD') FROM unnest(imported.partial_dates) day) AS "partialDates",
        imported.source_system AS "sourceSystem",imported.source_version AS "sourceVersion",imported.pos_catalog_import_id AS "catalogImportId"
       FROM recipe_catalog.pos_receipt_imports imported
       JOIN recipe_catalog.pos_catalog_imports catalog ON catalog.brand_key=imported.brand_key AND catalog.id=imported.pos_catalog_import_id
         AND catalog.source_system=imported.source_system AND catalog.store_id=imported.store_id AND catalog.source_version=imported.source_version AND catalog.status='active'
       WHERE imported.brand_key=$1 AND imported.status='active' ORDER BY imported.store_name,imported.store_id`,
      [brandKey],
    );
    return result.rows;
  } catch (error) {
    if ((error as { code?: string }).code === "42P01") return [];
    throw error;
  }
}

export async function getRecipeSalesHeader(brandKey: string, recipeId: string) {
  const result = await pool.query<{
    recipeId: string;
    sourceId: string;
    name: string;
    kind: string;
  }>(
    `SELECT recipe.id AS "recipeId",source.external_id AS "sourceId",recipe.name,recipe.kind
     FROM recipe_catalog.recipes recipe JOIN recipe_catalog.imports imported ON imported.brand_key=recipe.brand_key AND imported.id=recipe.source_import_id AND imported.status='active'
     JOIN recipe_catalog.source_mappings source ON source.brand_key=recipe.brand_key AND source.recipe_id=recipe.id AND source.entity_kind='recipe' AND source.source_system=imported.source_system
     WHERE recipe.brand_key=$1 AND recipe.id=$2`,
    [brandKey, recipeId],
  );
  return result.rows[0] ?? null;
}

/** Only top-level groups whose saved target is this exact recipe UUID.
 * Side/drink children are fetched afterwards and never become standalone ASP. */
export async function getRecipeSalesReceipts(
  brandKey: string,
  recipeId: string,
  source: RecipeSalesSource,
  startDate: string,
  endDate: string,
): Promise<RecipeReceipt[]> {
  const groups = await pool.query<RecipeReceipt>(
    `SELECT receipt.id,$1::text AS "brandKey",imported.source_system AS "sourceSystem",imported.store_id AS "storeId",
       to_char(receipt.business_date,'YYYY-MM-DD') AS "businessDate",receipt.root_pos_id AS "posId",receipt.root_name AS name,
       receipt.root_role AS role,receipt.root_context_key AS "contextKey",receipt.signed_quantity::text AS "signedQuantity",receipt.net_sales_cents::text AS "netSalesCents"
     FROM recipe_catalog.pos_receipt_groups receipt
     JOIN recipe_catalog.pos_receipt_imports imported ON imported.brand_key=receipt.brand_key AND imported.id=receipt.import_id AND imported.status='active'
     JOIN recipe_catalog.pos_recipe_mappings mapping ON mapping.brand_key=receipt.brand_key AND mapping.item_id=receipt.catalog_item_id
     WHERE receipt.brand_key=$1 AND receipt.import_id=$2 AND receipt.pos_catalog_import_id=$3
       AND imported.source_system=$4 AND imported.store_id=$5 AND imported.source_version=$6
       AND receipt.business_date BETWEEN $7::date AND $8::date AND mapping.recipe_id=$9
     ORDER BY receipt.business_date,receipt.check_id,receipt.root_journal`,
    [
      brandKey,
      source.id,
      source.catalogImportId,
      source.sourceSystem,
      source.storeId,
      source.sourceVersion,
      startDate,
      endDate,
      recipeId,
    ],
  );
  if (!groups.rows.length) return [];
  const choices = await pool.query<ReceiptChoice & { groupId: string }>(
    `SELECT choice.group_id AS "groupId",choice.pos_id AS "posId",choice.name,choice.role,choice.context_key AS "contextKey",
      choice.signed_quantity::text AS "signedQuantity",choice.journal
     FROM recipe_catalog.pos_receipt_choices choice
     WHERE choice.brand_key=$1 AND choice.import_id=$2 AND choice.pos_catalog_import_id=$3 AND choice.group_id=ANY($4::uuid[])
     ORDER BY choice.group_id,choice.journal`,
    [
      brandKey,
      source.id,
      source.catalogImportId,
      groups.rows.map((row) => row.id),
    ],
  );
  const byGroup = new Map<string, ReceiptChoice[]>();
  for (const row of choices.rows) {
    const existing = byGroup.get(row.groupId) ?? [];
    existing.push({ ...row, signedQuantity: Number(row.signedQuantity) });
    byGroup.set(row.groupId, existing);
  }
  return groups.rows.map((row) => ({
    ...row,
    signedQuantity: Number(row.signedQuantity),
    netSalesCents: Number(row.netSalesCents),
    choices: byGroup.get(row.id) ?? [],
  }));
}
