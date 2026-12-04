import type { PoolClient } from "pg";
import { pool } from "../../config/db";
import { RecipeVersionError } from "./recipeVersions";

export type IngredientMeasurement = {
  ingredientId: string;
  productId: string;
  purchaseUnit: "fl_oz" | "each";
  weightOz: number;
  effectiveDate: string;
};

/** Keep the final correction on each effective date, including earlier dates for historical costing. */
export async function listIngredientMeasurements(
  db: Pick<PoolClient, "query">,
  brandKey: string,
  ingredientIds?: readonly string[],
): Promise<IngredientMeasurement[]> {
  if (ingredientIds?.length === 0) return [];
  const { rows } = await db.query<IngredientMeasurement>(
    `SELECT DISTINCT ON (ingredient_id,product_id,purchase_unit,effective_date)
       ingredient_id AS "ingredientId", product_id AS "productId", purchase_unit AS "purchaseUnit",
       weight_oz::float8 AS "weightOz", to_char(effective_date,'YYYY-MM-DD') AS "effectiveDate"
     FROM recipe_catalog.ingredient_measurements
     WHERE brand_key=$1${ingredientIds ? " AND ingredient_id=ANY($2::uuid[])" : ""}
     ORDER BY ingredient_id,product_id,purchase_unit,effective_date DESC,sequence DESC`,
    ingredientIds ? [brandKey, ingredientIds] : [brandKey],
  );
  return rows;
}

export async function saveIngredientMeasurement(
  brandKey: string,
  input: IngredientMeasurement,
  expectedWeightOz: number | null,
  actorId: number,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const scope = [brandKey, input.ingredientId, input.productId];
    // Serialize corrections, including simultaneous first measurements of the same product.
    const { rowCount } = await db.query(
      `SELECT 1 FROM recipe_catalog.ingredient_products link
       JOIN recipe_catalog.ingredients i ON i.brand_key=link.brand_key AND i.id=link.ingredient_id
       JOIN recipe_catalog.imports source ON source.id=i.source_import_id AND source.status='active'
       WHERE link.brand_key=$1 AND link.ingredient_id=$2 AND link.product_id=$3
         AND link.mapping_status IN ('accepted','source_match')
         AND NOT EXISTS (SELECT 1 FROM recipe_catalog.product_match_reviews review
           WHERE review.brand_key=link.brand_key AND review.ingredient_id=link.ingredient_id
             AND review.product_id=link.product_id AND review.decision='bad')
       FOR UPDATE OF link`,
      scope,
    );
    if (!rowCount)
      throw new RecipeVersionError(
        404,
        "This supplier product is no longer linked to this ingredient.",
      );
    const params = [...scope, input.purchaseUnit, input.effectiveDate];
    const { rows } = await db.query<{ weight: number; exact_date: boolean }>(
      `SELECT weight_oz::float8 AS weight, effective_date=$5::date AS exact_date
       FROM recipe_catalog.ingredient_measurements
       WHERE brand_key=$1 AND ingredient_id=$2 AND product_id=$3 AND purchase_unit=$4 AND effective_date <= $5::date
       ORDER BY effective_date DESC, sequence DESC LIMIT 1`,
      params,
    );
    const current = rows[0];
    if (!(current?.exact_date && current.weight === input.weightOz)) {
      if ((current?.weight ?? null) !== expectedWeightOz) {
        throw new RecipeVersionError(
          409,
          "This measurement changed. Refresh the cost preview before saving.",
        );
      }
      await db.query(
        `INSERT INTO recipe_catalog.ingredient_measurements
           (brand_key,ingredient_id,product_id,purchase_unit,effective_date,weight_oz,recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [...params, input.weightOz, actorId],
      );
    }
    await db.query("COMMIT");
    return { saved: true };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
