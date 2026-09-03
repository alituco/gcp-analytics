import { randomUUID } from "node:crypto";

import { pool } from "../config/db";

export const RECIPROFITY_RECIPE_TAG_KEYS = [
  "current",
  "archive_historic",
  "lto_summer",
  "lto_fall",
  "lto_spring",
  "lto_winter",
] as const;

export type ReciprofityRecipeTagKey =
  (typeof RECIPROFITY_RECIPE_TAG_KEYS)[number];

export type ReciprofityRecipePriceHistoryRecord = {
  historyRowId: string;
  effectiveDate: string | null;
  description: string | null;
  sellsForAmount: string | null;
  yieldCostAmount: string | null;
  marginFoodCostPercent: string | null;
  servings: string | null;
  sourceOrdinal: number;
};

export type ReciprofityIngredientPriceHistoryRecord = {
  historyRowId: string;
  effectiveDate: string | null;
  description: string | null;
  sellsForAmount: string | null;
  marginFoodCostPercent: string | null;
  sellingUnit: string | null;
  servingCostAmount: string | null;
  sourceOrdinal: number;
};

export type ReciprofityProductPriceHistoryRecord = {
  historyRowId: string;
  productId: string | null;
  productResolution: "exact" | "ambiguous" | "unmatched";
  effectiveDate: string | null;
  description: string | null;
  itemCode: string | null;
  productName: string | null;
  vendorName: string | null;
  asPurchasedPriceAmount: string | null;
  asPurchasedPriceUnit: string | null;
  unitPriceAmount: string | null;
  unitPriceUnit: string | null;
  sourceOrdinal: number;
};

export type ReciprofityRecipeSummaryRecord = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  componentCount: number;
  sellsForAmount: string | null;
  yieldCostAmount: string | null;
  portionCostAmount: string | null;
  marginFraction: string | null;
  pluCode: string | null;
  allergensRaw: string | null;
  tags: ReciprofityRecipeTagKey[];
};

export type ReciprofityRecipeRecord = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  sellsForAmount: string | null;
  yieldCostAmount: string | null;
  portionCostAmount: string | null;
  marginFraction: string | null;
  pluCode: string | null;
  allergensRaw: string | null;
  description: string | null;
  tags: ReciprofityRecipeTagKey[];
  priceHistory: ReciprofityRecipePriceHistoryRecord[];
};

export type ReciprofityComponentRecord = {
  lineId: string;
  ownerRecipeId: string;
  position: number;
  amountRaw: string | null;
  prep: string | null;
  componentType: "ingredient" | "recipe";
  componentId: string;
};

export type ReciprofityIngredientRecord = {
  ingredientId: string;
  name: string;
  category: string | null;
  currentCostAmount: string | null;
  unitCostAmount: string | null;
  unitCostUnit: string | null;
  sellingUnit: string | null;
  vendorName: string | null;
  itemCode: string | null;
  primaryProductId: string | null;
};

export type ReciprofityProductRecord = {
  productId: string;
  ingredientId: string;
  name: string | null;
  vendorName: string | null;
  itemCode: string | null;
  packDescription: string | null;
  unitRaw: string | null;
  unitsPerPack: string | null;
  asPurchasedPriceAmount: string | null;
  preferred: boolean;
  usedInRecipe: boolean;
};

export type ReciprofityIngredientDetailRecord = ReciprofityIngredientRecord & {
  categories: string[];
  products: ReciprofityProductRecord[];
  priceHistory: ReciprofityIngredientPriceHistoryRecord[];
  productPriceHistory: ReciprofityProductPriceHistoryRecord[];
};

export type ReciprofityProductDetailRecord = ReciprofityProductRecord & {
  ingredient: {
    ingredientId: string;
    name: string;
  };
  priceHistory: ReciprofityProductPriceHistoryRecord[];
};

export type ReciprofityRecipeGraphRecords = {
  recipes: ReciprofityRecipeRecord[];
  components: ReciprofityComponentRecord[];
  ingredients: ReciprofityIngredientRecord[];
  products: ReciprofityProductRecord[];
};

export type ReciprofityRecipeAuditEventRecord = {
  auditEventId: string;
  eventKey: string;
  subjectType: string;
  subjectId: string | null;
  eventType: string;
  fieldName: string | null;
  oldValue: unknown;
  newValue: unknown;
  metadata: Record<string, unknown>;
  actor: {
    userId: string | null;
    email: string | null;
    displayName: string | null;
    type: string;
  };
  source: string;
  changeSetId: string;
  occurredAt: string;
};

type RecipeSummaryRow = {
  recipe_id: string;
  name: string;
  recipe_type: string | null;
  category: string | null;
  component_count: number;
  sells_for_amount: string | null;
  yield_cost_amount: string | null;
  portion_cost_amount: string | null;
  margin_fraction: string | null;
  plu_code: string | null;
  allergens_raw: string | null;
  tags: ReciprofityRecipeTagKey[];
};

type RecipeGraphRow = {
  recipes: ReciprofityRecipeRecord[];
  components: ReciprofityComponentRecord[];
  ingredients: ReciprofityIngredientRecord[];
  products: ReciprofityProductRecord[];
};

type RecipeAuditEventRow = {
  audit_event_id: string;
  event_key: string;
  subject_type: string;
  subject_id: string | null;
  event_type: string;
  field_name: string | null;
  old_value: unknown;
  new_value: unknown;
  metadata: Record<string, unknown>;
  actor_user_id: string | null;
  actor_email_snapshot: string | null;
  actor_display_name_snapshot: string | null;
  actor_type: string;
  source: string;
  change_set_id: string;
  occurred_at: string;
};

const TAG_SORT_SQL = `
  CASE assignment.tag_key
    WHEN 'current' THEN 1
    WHEN 'archive_historic' THEN 2
    WHEN 'lto_summer' THEN 3
    WHEN 'lto_fall' THEN 4
    WHEN 'lto_spring' THEN 5
    WHEN 'lto_winter' THEN 6
    ELSE 99
  END
`;

/**
 * Return the lightweight active recipe catalog for one brand. Component counts
 * describe the recipe's direct lines; nested recipe contents are returned by
 * the detail endpoint instead of being included in this list response.
 */
export async function listReciprofityRecipeRecords(
  brandKey: string,
): Promise<ReciprofityRecipeSummaryRecord[]> {
  const { rows } = await pool.query<RecipeSummaryRow>(
    `
      SELECT
        recipe.recipe_id::text AS recipe_id,
        recipe.name,
        recipe.recipe_type,
        recipe.category,
        COALESCE(component_count.component_count, 0)::integer AS component_count,
        recipe.sells_for_amount::text AS sells_for_amount,
        recipe.yield_cost_amount::text AS yield_cost_amount,
        recipe.portion_cost_amount::text AS portion_cost_amount,
        recipe.margin_fraction::text AS margin_fraction,
        recipe.plu_code,
        recipe.allergens_raw,
        COALESCE(tag_set.tags, '{}'::text[]) AS tags
      FROM reciprofity.recipes recipe
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::integer AS component_count
        FROM reciprofity.recipe_components component
        WHERE component.brand_key = recipe.brand_key
          AND component.recipe_id = recipe.recipe_id
      ) component_count ON true
      LEFT JOIN LATERAL (
        SELECT array_agg(assignment.tag_key ORDER BY ${TAG_SORT_SQL}) AS tags
        FROM reciprofity.recipe_tag_assignments assignment
        WHERE assignment.brand_key = recipe.brand_key
          AND assignment.recipe_id = recipe.recipe_id
      ) tag_set ON true
      WHERE recipe.brand_key = $1
        AND recipe.retired_at IS NULL
      ORDER BY lower(recipe.name), recipe.recipe_id
    `,
    [brandKey],
  );

  return rows.map((row) => ({
    recipeId: row.recipe_id,
    name: row.name,
    recipeType: row.recipe_type,
    category: row.category,
    componentCount: row.component_count,
    sellsForAmount: row.sells_for_amount,
    yieldCostAmount: row.yield_cost_amount,
    portionCostAmount: row.portion_cost_amount,
    marginFraction: row.margin_fraction,
    pluCode: row.plu_code,
    allergensRaw: row.allergens_raw,
    tags: row.tags,
  }));
}

/**
 * Read the requested recipe and every nested recipe needed to build its tree.
 * The recursive CTE carries a visited path to avoid runaway recursion if a
 * future source snapshot contains a cycle. Tree construction performs a
 * second fail-closed cycle/depth check in the service.
 */
export async function getReciprofityRecipeGraphRecords(input: {
  brandKey: string;
  recipeId: string;
  maxDepth: number;
}): Promise<ReciprofityRecipeGraphRecords | null> {
  const { rows } = await pool.query<RecipeGraphRow>(
    `
      WITH RECURSIVE recipe_walk (recipe_id, recipe_path, depth) AS (
        SELECT
          root.recipe_id,
          ARRAY[root.recipe_id]::bigint[],
          0
        FROM reciprofity.recipes root
        WHERE root.brand_key = $1
          AND root.recipe_id = $2::bigint
          AND root.retired_at IS NULL

        UNION ALL

        SELECT
          child.recipe_id,
          walk.recipe_path || child.recipe_id,
          walk.depth + 1
        FROM recipe_walk walk
        INNER JOIN reciprofity.recipe_components component
          ON component.brand_key = $1
         AND component.recipe_id = walk.recipe_id
         AND component.component_recipe_id IS NOT NULL
        INNER JOIN reciprofity.recipes child
          ON child.brand_key = component.brand_key
         AND child.recipe_id = component.component_recipe_id
         AND child.retired_at IS NULL
        WHERE walk.depth < $3::integer
          AND NOT child.recipe_id = ANY(walk.recipe_path)
      ),
      recipe_ids AS MATERIALIZED (
        SELECT DISTINCT recipe_id
        FROM recipe_walk
      ),
      graph_components AS MATERIALIZED (
        SELECT component.*
        FROM reciprofity.recipe_components component
        INNER JOIN recipe_ids included
          ON included.recipe_id = component.recipe_id
        WHERE component.brand_key = $1
      ),
      ingredient_ids AS MATERIALIZED (
        SELECT DISTINCT component_ingredient_id AS ingredient_id
        FROM graph_components
        WHERE component_ingredient_id IS NOT NULL
      )
      SELECT
        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'recipeId', recipe.recipe_id::text,
                'name', recipe.name,
                'recipeType', recipe.recipe_type,
                'category', recipe.category,
                'sellsForAmount', recipe.sells_for_amount::text,
                'yieldCostAmount', recipe.yield_cost_amount::text,
                'portionCostAmount', recipe.portion_cost_amount::text,
                'marginFraction', recipe.margin_fraction::text,
                'pluCode', recipe.plu_code,
                'allergensRaw', recipe.allergens_raw,
                'description', recipe.description,
                'tags', COALESCE(
                  (
                    SELECT jsonb_agg(
                      assignment.tag_key
                      ORDER BY ${TAG_SORT_SQL}
                    )
                    FROM reciprofity.recipe_tag_assignments assignment
                    WHERE assignment.brand_key = recipe.brand_key
                      AND assignment.recipe_id = recipe.recipe_id
                  ),
                  '[]'::jsonb
                ),
                'priceHistory', COALESCE(
                  (
                    SELECT jsonb_agg(
                      jsonb_build_object(
                        'historyRowId', history.history_row_id,
                        'effectiveDate', history.effective_date,
                        'description', history.description,
                        'sellsForAmount', history.sells_for_amount::text,
                        'yieldCostAmount', history.yield_cost_amount::text,
                        'marginFoodCostPercent',
                          history.margin_food_cost_percent::text,
                        'servings', history.servings::text,
                        'sourceOrdinal', history.source_ordinal
                      )
                      ORDER BY
                        history.effective_date ASC NULLS LAST,
                        history.source_ordinal,
                        history.history_row_id
                    )
                    FROM (
                      SELECT ranked.*
                      FROM (
                        SELECT
                          source_history.*,
                          row_number() OVER (
                            PARTITION BY source_history.effective_date
                            ORDER BY
                              source_history.source_ordinal,
                              source_history.history_row_id
                          ) AS revision_rank
                        FROM reciprofity.recipe_price_history source_history
                        WHERE source_history.brand_key = recipe.brand_key
                          AND source_history.recipe_id = recipe.recipe_id
                      ) ranked
                      WHERE ranked.effective_date IS NULL
                         OR ranked.revision_rank = 1
                    ) history
                  ),
                  '[]'::jsonb
                )
              )
              ORDER BY lower(recipe.name), recipe.recipe_id
            )
            FROM reciprofity.recipes recipe
            INNER JOIN recipe_ids included
              ON included.recipe_id = recipe.recipe_id
            WHERE recipe.brand_key = $1
              AND recipe.retired_at IS NULL
          ),
          '[]'::jsonb
        ) AS recipes,
        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'lineId', COALESCE(
                  component.line_id::text,
                  component.component_row_id
                ),
                'ownerRecipeId', component.recipe_id::text,
                'position', component.position,
                'amountRaw', component.amount_raw,
                'prep', component.prep,
                'componentType', CASE
                  WHEN component.component_recipe_id IS NOT NULL THEN 'recipe'
                  ELSE 'ingredient'
                END,
                'componentId', COALESCE(
                  component.component_recipe_id,
                  component.component_ingredient_id
                )::text
              )
              ORDER BY
                component.recipe_id,
                component.position,
                component.component_row_id
            )
            FROM graph_components component
          ),
          '[]'::jsonb
        ) AS components,
        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'ingredientId', ingredient.ingredient_id::text,
                'name', ingredient.name,
                'category', ingredient.category,
                'currentCostAmount', ingredient.current_cost_amount::text,
                'unitCostAmount', ingredient.unit_cost_amount::text,
                'unitCostUnit', ingredient.unit_cost_unit,
                'sellingUnit', ingredient.selling_unit,
                'vendorName', ingredient.vendor_name,
                'itemCode', ingredient.item_code,
                'primaryProductId', ingredient.primary_product_id::text
              )
              ORDER BY lower(ingredient.name), ingredient.ingredient_id
            )
            FROM reciprofity.ingredients ingredient
            INNER JOIN ingredient_ids included
              ON included.ingredient_id = ingredient.ingredient_id
            WHERE ingredient.brand_key = $1
              AND ingredient.retired_at IS NULL
          ),
          '[]'::jsonb
        ) AS ingredients,
        COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'productId', product.product_id::text,
                'ingredientId', product.ingredient_id::text,
                'name', product.name,
                'vendorName', product.vendor_name,
                'itemCode', product.item_code,
                'packDescription', product.pack_description,
                'unitRaw', product.unit_raw,
                'unitsPerPack', product.units_per_pack::text,
                'asPurchasedPriceAmount',
                  product.as_purchased_price_amount::text,
                'preferred', product.preferred,
                'usedInRecipe', product.used_in_recipe
              )
              ORDER BY
                product.ingredient_id,
                product.used_in_recipe DESC,
                product.preferred DESC,
                lower(COALESCE(product.name, '')),
                product.product_id
            )
            FROM reciprofity.products product
            INNER JOIN ingredient_ids included
              ON included.ingredient_id = product.ingredient_id
            WHERE product.brand_key = $1
              AND product.retired_at IS NULL
          ),
          '[]'::jsonb
        ) AS products
    `,
    [input.brandKey, input.recipeId, input.maxDepth],
  );

  const graph = rows[0];
  if (!graph || graph.recipes.length === 0) return null;
  return graph;
}

type IngredientRow = {
  ingredient_id: string;
  name: string;
  category: string | null;
  categories: string[];
  current_cost_amount: string | null;
  unit_cost_amount: string | null;
  unit_cost_unit: string | null;
  selling_unit: string | null;
  vendor_name: string | null;
  item_code: string | null;
  primary_product_id: string | null;
};

type ProductRow = {
  product_id: string;
  ingredient_id: string;
  name: string | null;
  vendor_name: string | null;
  item_code: string | null;
  pack_description: string | null;
  unit_raw: string | null;
  units_per_pack: string | null;
  as_purchased_price_amount: string | null;
  preferred: boolean;
  used_in_recipe: boolean;
};

type IngredientHistoryRow = {
  history_row_id: string;
  effective_date: string | null;
  description: string | null;
  sells_for_amount: string | null;
  margin_food_cost_percent: string | null;
  selling_unit: string | null;
  serving_cost_amount: string | null;
  source_ordinal: number;
};

type ProductHistoryRow = {
  history_row_id: string;
  product_id: string | null;
  product_resolution: "exact" | "ambiguous" | "unmatched";
  effective_date: string | null;
  description: string | null;
  item_code: string | null;
  product_name: string | null;
  vendor_name: string | null;
  as_purchased_price_amount: string | null;
  as_purchased_price_unit: string | null;
  unit_price_amount: string | null;
  unit_price_unit: string | null;
  source_ordinal: number;
};

function mapProduct(row: ProductRow): ReciprofityProductRecord {
  return {
    productId: row.product_id,
    ingredientId: row.ingredient_id,
    name: row.name,
    vendorName: row.vendor_name,
    itemCode: row.item_code,
    packDescription: row.pack_description,
    unitRaw: row.unit_raw,
    unitsPerPack: row.units_per_pack,
    asPurchasedPriceAmount: row.as_purchased_price_amount,
    preferred: row.preferred,
    usedInRecipe: row.used_in_recipe,
  };
}

function mapIngredientHistory(
  row: IngredientHistoryRow,
): ReciprofityIngredientPriceHistoryRecord {
  return {
    historyRowId: row.history_row_id,
    effectiveDate: row.effective_date,
    description: row.description,
    sellsForAmount: row.sells_for_amount,
    marginFoodCostPercent: row.margin_food_cost_percent,
    sellingUnit: row.selling_unit,
    servingCostAmount: row.serving_cost_amount,
    sourceOrdinal: row.source_ordinal,
  };
}

function mapProductHistory(
  row: ProductHistoryRow,
): ReciprofityProductPriceHistoryRecord {
  return {
    historyRowId: row.history_row_id,
    productId: row.product_id,
    productResolution: row.product_resolution,
    effectiveDate: row.effective_date,
    description: row.description,
    itemCode: row.item_code,
    productName: row.product_name,
    vendorName: row.vendor_name,
    asPurchasedPriceAmount: row.as_purchased_price_amount,
    asPurchasedPriceUnit: row.as_purchased_price_unit,
    unitPriceAmount: row.unit_price_amount,
    unitPriceUnit: row.unit_price_unit,
    sourceOrdinal: row.source_ordinal,
  };
}

const PRODUCT_COLUMNS = `
  product.product_id::text AS product_id,
  product.ingredient_id::text AS ingredient_id,
  product.name,
  product.vendor_name,
  product.item_code,
  product.pack_description,
  product.unit_raw,
  product.units_per_pack::text AS units_per_pack,
  product.as_purchased_price_amount::text AS as_purchased_price_amount,
  product.preferred,
  product.used_in_recipe
`;

const PRODUCT_HISTORY_COLUMNS = `
  history.history_row_id,
  history.product_id::text AS product_id,
  history.product_resolution,
  to_char(history.effective_date, 'YYYY-MM-DD') AS effective_date,
  history.description,
  history.item_code,
  history.product_name,
  history.vendor_name,
  history.as_purchased_price_amount::text AS as_purchased_price_amount,
  history.as_purchased_price_unit,
  history.unit_price_amount::text AS unit_price_amount,
  history.unit_price_unit,
  history.source_ordinal
`;

/** Return one active ingredient, its products, and both source history kinds. */
export async function getReciprofityIngredientDetailRecord(input: {
  brandKey: string;
  ingredientId: string;
}): Promise<ReciprofityIngredientDetailRecord | null> {
  const ingredientResult = await pool.query<IngredientRow>(
    `
      SELECT
        ingredient.ingredient_id::text AS ingredient_id,
        ingredient.name,
        ingredient.category,
        ingredient.categories,
        ingredient.current_cost_amount::text AS current_cost_amount,
        ingredient.unit_cost_amount::text AS unit_cost_amount,
        ingredient.unit_cost_unit,
        ingredient.selling_unit,
        ingredient.vendor_name,
        ingredient.item_code,
        ingredient.primary_product_id::text AS primary_product_id
      FROM reciprofity.ingredients ingredient
      WHERE ingredient.brand_key = $1
        AND ingredient.ingredient_id = $2::bigint
        AND ingredient.retired_at IS NULL
      LIMIT 1
    `,
    [input.brandKey, input.ingredientId],
  );
  const ingredient = ingredientResult.rows[0];
  if (!ingredient) return null;

  const [productsResult, historyResult, productHistoryResult] =
    await Promise.all([
      pool.query<ProductRow>(
        `
          SELECT ${PRODUCT_COLUMNS}
          FROM reciprofity.products product
          WHERE product.brand_key = $1
            AND product.ingredient_id = $2::bigint
            AND product.retired_at IS NULL
          ORDER BY
            product.used_in_recipe DESC,
            product.preferred DESC,
            lower(COALESCE(product.name, '')),
            product.product_id
        `,
        [input.brandKey, input.ingredientId],
      ),
      pool.query<IngredientHistoryRow>(
        `
          WITH ranked_history AS (
            SELECT
              source_history.*,
              row_number() OVER (
                PARTITION BY source_history.effective_date
                ORDER BY
                  source_history.source_ordinal,
                  source_history.history_row_id
              ) AS revision_rank
            FROM reciprofity.ingredient_price_history source_history
            WHERE source_history.brand_key = $1
              AND source_history.ingredient_id = $2::bigint
          )
          SELECT
            history.history_row_id,
            to_char(history.effective_date, 'YYYY-MM-DD') AS effective_date,
            history.description,
            history.sells_for_amount::text AS sells_for_amount,
            history.margin_food_cost_percent::text AS margin_food_cost_percent,
            history.selling_unit,
            history.serving_cost_amount::text AS serving_cost_amount,
            history.source_ordinal
          FROM ranked_history history
          WHERE history.effective_date IS NULL
             OR history.revision_rank = 1
          ORDER BY
            history.effective_date ASC NULLS LAST,
            history.source_ordinal,
            history.history_row_id
        `,
        [input.brandKey, input.ingredientId],
      ),
      pool.query<ProductHistoryRow>(
        `
          WITH ranked_history AS (
            SELECT
              source_history.*,
              row_number() OVER (
                PARTITION BY
                  COALESCE(
                    source_history.product_id::text,
                    source_history.history_row_id
                  ),
                  source_history.effective_date
                ORDER BY
                  source_history.source_ordinal,
                  source_history.history_row_id
              ) AS revision_rank
            FROM reciprofity.product_price_history source_history
            WHERE source_history.brand_key = $1
              AND source_history.ingredient_id = $2::bigint
          )
          SELECT ${PRODUCT_HISTORY_COLUMNS}
          FROM ranked_history history
          WHERE history.effective_date IS NULL
             OR history.revision_rank = 1
          ORDER BY
            history.effective_date ASC NULLS LAST,
            history.source_ordinal,
            history.history_row_id
        `,
        [input.brandKey, input.ingredientId],
      ),
    ]);

  return {
    ingredientId: ingredient.ingredient_id,
    name: ingredient.name,
    category: ingredient.category,
    categories: ingredient.categories,
    currentCostAmount: ingredient.current_cost_amount,
    unitCostAmount: ingredient.unit_cost_amount,
    unitCostUnit: ingredient.unit_cost_unit,
    sellingUnit: ingredient.selling_unit,
    vendorName: ingredient.vendor_name,
    itemCode: ingredient.item_code,
    primaryProductId: ingredient.primary_product_id,
    products: productsResult.rows.map(mapProduct),
    priceHistory: historyResult.rows.map(mapIngredientHistory),
    productPriceHistory: productHistoryResult.rows.map(mapProductHistory),
  };
}

/** Return one active product and only history rows exactly resolved to it. */
export async function getReciprofityProductDetailRecord(input: {
  brandKey: string;
  productId: string;
}): Promise<ReciprofityProductDetailRecord | null> {
  const productResult = await pool.query<
    ProductRow & { ingredient_name: string }
  >(
    `
      SELECT
        ${PRODUCT_COLUMNS},
        ingredient.name AS ingredient_name
      FROM reciprofity.products product
      INNER JOIN reciprofity.ingredients ingredient
        ON ingredient.brand_key = product.brand_key
       AND ingredient.ingredient_id = product.ingredient_id
       AND ingredient.retired_at IS NULL
      WHERE product.brand_key = $1
        AND product.product_id = $2::bigint
        AND product.retired_at IS NULL
      LIMIT 1
    `,
    [input.brandKey, input.productId],
  );
  const product = productResult.rows[0];
  if (!product) return null;

  const historyResult = await pool.query<ProductHistoryRow>(
    `
      WITH ranked_history AS (
        SELECT
          source_history.*,
          row_number() OVER (
            PARTITION BY source_history.effective_date
            ORDER BY
              source_history.source_ordinal,
              source_history.history_row_id
          ) AS revision_rank
        FROM reciprofity.product_price_history source_history
        WHERE source_history.brand_key = $1
          AND source_history.product_id = $2::bigint
          AND source_history.product_resolution = 'exact'
      )
      SELECT ${PRODUCT_HISTORY_COLUMNS}
      FROM ranked_history history
      WHERE history.effective_date IS NULL
         OR history.revision_rank = 1
      ORDER BY
        history.effective_date ASC NULLS LAST,
        history.source_ordinal,
        history.history_row_id
    `,
    [input.brandKey, input.productId],
  );

  return {
    ...mapProduct(product),
    ingredient: {
      ingredientId: product.ingredient_id,
      name: product.ingredient_name,
    },
    priceHistory: historyResult.rows.map(mapProductHistory),
  };
}

function mapRecipeAuditEvent(
  row: RecipeAuditEventRow,
): ReciprofityRecipeAuditEventRecord {
  return {
    auditEventId: row.audit_event_id,
    eventKey: row.event_key,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    eventType: row.event_type,
    fieldName: row.field_name,
    oldValue: row.old_value,
    newValue: row.new_value,
    metadata: row.metadata,
    actor: {
      userId: row.actor_user_id,
      email: row.actor_email_snapshot,
      displayName: row.actor_display_name_snapshot,
      type: row.actor_type,
    },
    source: row.source,
    changeSetId: row.change_set_id,
    occurredAt: row.occurred_at,
  };
}

/** Return newest-first audit events for any known recipe, including retired recipes. */
export async function listReciprofityRecipeAuditRecords(input: {
  brandKey: string;
  recipeId: string;
  limit: number;
}): Promise<ReciprofityRecipeAuditEventRecord[] | null> {
  const recipeResult = await pool.query(
    `
      SELECT 1
      FROM reciprofity.recipes
      WHERE brand_key = $1
        AND recipe_id = $2::bigint
      LIMIT 1
    `,
    [input.brandKey, input.recipeId],
  );
  if (!recipeResult.rows[0]) return null;

  const auditResult = await pool.query<RecipeAuditEventRow>(
    `
      SELECT
        audit_event_id::text,
        event_key,
        subject_type,
        subject_id,
        event_type,
        field_name,
        old_value,
        new_value,
        metadata,
        actor_user_id::text,
        actor_email_snapshot,
        actor_display_name_snapshot,
        actor_type,
        source,
        change_set_id,
        occurred_at::text
      FROM reciprofity.recipe_audit_events
      WHERE brand_key = $1
        AND recipe_id = $2::bigint
      ORDER BY occurred_at DESC, audit_event_id DESC
      LIMIT $3::integer
    `,
    [input.brandKey, input.recipeId, input.limit],
  );
  return auditResult.rows.map(mapRecipeAuditEvent);
}

/** Replace the complete fixed tag set while holding the source recipe row. */
export async function replaceReciprofityRecipeTags(input: {
  brandKey: string;
  recipeId: string;
  tagKeys: ReciprofityRecipeTagKey[];
  assignedByUserId: number;
}): Promise<ReciprofityRecipeTagKey[] | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const recipeResult = await client.query<{ recipe_id: string }>(
      `
        SELECT recipe_id::text AS recipe_id
        FROM reciprofity.recipes
        WHERE brand_key = $1
          AND recipe_id = $2::bigint
          AND retired_at IS NULL
        FOR UPDATE
      `,
      [input.brandKey, input.recipeId],
    );
    if (!recipeResult.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }

    const existingTagResult = await client.query<{
      tag_key: ReciprofityRecipeTagKey;
    }>(
      `
        SELECT assignment.tag_key
        FROM reciprofity.recipe_tag_assignments assignment
        WHERE assignment.brand_key = $1
          AND assignment.recipe_id = $2::bigint
        ORDER BY ${TAG_SORT_SQL}
      `,
      [input.brandKey, input.recipeId],
    );
    const existingTags = existingTagResult.rows.map((row) => row.tag_key);
    const existingTagSet = new Set(existingTags);
    const desiredTagSet = new Set(input.tagKeys);
    const addedTags = input.tagKeys.filter((tag) => !existingTagSet.has(tag));
    const removedTags = existingTags.filter((tag) => !desiredTagSet.has(tag));

    if (removedTags.length > 0) {
      await client.query(
        `
          DELETE FROM reciprofity.recipe_tag_assignments
          WHERE brand_key = $1
            AND recipe_id = $2::bigint
            AND tag_key = ANY($3::text[])
        `,
        [input.brandKey, input.recipeId, removedTags],
      );
    }

    if (addedTags.length > 0) {
      await client.query(
        `
          INSERT INTO reciprofity.recipe_tag_assignments (
            brand_key,
            recipe_id,
            tag_key,
            assigned_by_user_id
          )
          SELECT $1, $2::bigint, tag_key, $4
          FROM unnest($3::text[]) AS tag_key
        `,
        [input.brandKey, input.recipeId, addedTags, input.assignedByUserId],
      );
    }

    const changedTags = [
      ...addedTags.map((tag) => ({ eventType: "recipe.tag_added", tag })),
      ...removedTags.map((tag) => ({ eventType: "recipe.tag_removed", tag })),
    ];
    if (changedTags.length > 0) {
      const changeSetId = randomUUID();
      await client.query(
        `
          INSERT INTO reciprofity.recipe_audit_events (
            event_key,
            brand_key,
            recipe_id,
            subject_type,
            subject_id,
            event_type,
            field_name,
            old_value,
            new_value,
            metadata,
            actor_user_id,
            actor_email_snapshot,
            actor_display_name_snapshot,
            actor_type,
            source,
            change_set_id
          )
          SELECT
            event.event_key,
            $1,
            $2::bigint,
            'recipe_tag_assignment',
            event.tag_key,
            event.event_type,
            'tags',
            CASE
              WHEN event.event_type = 'recipe.tag_removed'
                THEN to_jsonb(event.tag_key)
              ELSE NULL
            END,
            CASE
              WHEN event.event_type = 'recipe.tag_added'
                THEN to_jsonb(event.tag_key)
              ELSE NULL
            END,
            jsonb_build_object(
              'tagSetBefore', to_jsonb($6::text[]),
              'tagSetAfter', to_jsonb($7::text[])
            ),
            $8::bigint,
            actor.email,
            NULL,
            'user',
            'web_app',
            $9
          FROM unnest($3::text[], $4::text[], $5::text[])
            AS event(event_key, event_type, tag_key)
          LEFT JOIN public.users actor
            ON actor.id = $8::bigint
        `,
        [
          input.brandKey,
          input.recipeId,
          changedTags.map(() => randomUUID()),
          changedTags.map((event) => event.eventType),
          changedTags.map((event) => event.tag),
          existingTags,
          input.tagKeys,
          input.assignedByUserId,
          changeSetId,
        ],
      );
    }

    await client.query("COMMIT");
    return input.tagKeys;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
