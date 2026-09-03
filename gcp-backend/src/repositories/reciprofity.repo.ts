import { pool } from "../config/db";

export type ReciprofityRecipeSummaryRecord = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
  componentCount: number;
};

export type ReciprofityRecipeRecord = {
  recipeId: string;
  name: string;
  recipeType: string | null;
  category: string | null;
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

export type ReciprofityRecipeGraphRecords = {
  recipes: ReciprofityRecipeRecord[];
  components: ReciprofityComponentRecord[];
  ingredients: ReciprofityIngredientRecord[];
  products: ReciprofityProductRecord[];
};

type RecipeSummaryRow = {
  recipe_id: string;
  name: string;
  recipe_type: string | null;
  category: string | null;
  component_count: number;
};

type RecipeGraphRow = {
  recipes: ReciprofityRecipeRecord[];
  components: ReciprofityComponentRecord[];
  ingredients: ReciprofityIngredientRecord[];
  products: ReciprofityProductRecord[];
};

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
        COUNT(component.component_row_id)::integer AS component_count
      FROM reciprofity.recipes recipe
      LEFT JOIN reciprofity.recipe_components component
        ON component.brand_key = recipe.brand_key
       AND component.recipe_id = recipe.recipe_id
      WHERE recipe.brand_key = $1
        AND recipe.retired_at IS NULL
      GROUP BY
        recipe.recipe_id,
        recipe.name,
        recipe.recipe_type,
        recipe.category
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
                'category', recipe.category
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
                'name', ingredient.name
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
