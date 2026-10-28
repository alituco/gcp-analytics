import { pool } from "../config/db";
import type { CatalogPriceYear } from "../services/recipeCatalog/costing/recipeCostHistory";
import {
  getCatalogPurchaseHistory,
  getLinkedIngredientPurchaseHistory,
} from "./recipeCatalogPurchaseHistory.repo";
import { getCatalogRecipeCost } from "./recipeCatalogCosts.repo";
import {
  latestCatalogCost,
  getCatalogLatestRecipeCosts,
  getCatalogRecipeCostHistory,
} from "./recipeCatalogCostHistory.repo";

export type CatalogPurchasingProduct = {
  productId: string;
  supplier: string;
  sku: string;
  name: string;
  pack: string | null;
  mappingStatus: "accepted" | "source_match" | "needs_review";
  reviewDecision?: "good" | "bad" | "unsure";
  matchKind?: string | null;
  costingPack?: string | null;
  conversionReason?: string | null;
  ingredientSourceId?: string;
};

export async function getCatalogProducts(
  brandKey: string,
  ingredientIds: string[],
) {
  const products = new Map<string, CatalogPurchasingProduct[]>();
  if (!ingredientIds.length) return products;
  const { rows } = await pool.query<{
    ingredient_id: string;
    id: string;
    supplier: string;
    sku: string;
    name: string;
    pack: string | null;
    mapping_status: CatalogPurchasingProduct["mappingStatus"];
    review_decision?: CatalogPurchasingProduct["reviewDecision"] | null;
    match_kind?: string | null;
    costing_pack?: string | null;
    conversion_reason?: string | null;
    ingredient_source_id?: string | null;
  }>(
    `SELECT link.ingredient_id, product.id, product.supplier, product.sku,
            product.name, product.pack, link.mapping_status, reviewed.decision AS review_decision,
            link.source_data->'links'->0->>'matchKind' AS match_kind,
            link.source_data->'links'->0->>'costingPack' AS costing_pack,
            link.source_data->'links'->0->>'conversionReason' AS conversion_reason,
            link.source_data->'links'->0->>'ingredientSourceId' AS ingredient_source_id
     FROM recipe_catalog.ingredient_products link
     JOIN recipe_catalog.products product ON product.brand_key = link.brand_key AND product.id = link.product_id
     LEFT JOIN recipe_catalog.product_match_reviews reviewed
       ON reviewed.brand_key = link.brand_key AND reviewed.ingredient_id = link.ingredient_id
       AND reviewed.product_id = link.product_id
     WHERE link.brand_key = $1 AND link.ingredient_id = ANY($2::uuid[])
     ORDER BY product.supplier, product.sku, product.id`,
    [brandKey, [...new Set(ingredientIds)]],
  );
  for (const row of rows) {
    const list = products.get(row.ingredient_id) ?? [];
    list.push({
      productId: row.id,
      supplier: row.supplier,
      sku: row.sku,
      name: row.name,
      pack: row.pack,
      mappingStatus: row.mapping_status,
      ...(row.review_decision ? { reviewDecision: row.review_decision } : {}),
      ...(row.ingredient_source_id
        ? { ingredientSourceId: row.ingredient_source_id }
        : {}),
      ...(row.match_kind ? { matchKind: row.match_kind } : {}),
      ...(row.costing_pack ? { costingPack: row.costing_pack } : {}),
      ...(row.conversion_reason
        ? { conversionReason: row.conversion_reason }
        : {}),
    });
    products.set(row.ingredient_id, list);
  }
  return products;
}

/** Product identity is independent of a location's recipe-cost estimate. */
export async function getCatalogProduct(
  brandKey: string,
  productId: string,
  priceYear?: CatalogPriceYear,
) {
  const { rows } = await pool.query<{
    id: string;
    supplier: string;
    sku: string;
    name: string;
    pack: string | null;
  }>(
    `SELECT product.id, product.supplier, product.sku, product.name, product.pack
     FROM recipe_catalog.products product
     WHERE product.brand_key = $1 AND product.id = $2`,
    [brandKey, productId],
  );
  const product = rows[0];
  if (!product) return null;
  const { rows: ingredients } = await pool.query<{
    ingredient_id: string;
    source_id: string;
    name: string;
    mapping_status: CatalogPurchasingProduct["mappingStatus"];
    review_decision?: CatalogPurchasingProduct["reviewDecision"] | null;
  }>(
    `SELECT link.ingredient_id, mapping.external_id AS source_id,
            ingredient.name, link.mapping_status, reviewed.decision AS review_decision
     FROM recipe_catalog.ingredient_products link
     JOIN recipe_catalog.ingredients ingredient
       ON ingredient.brand_key = link.brand_key AND ingredient.id = link.ingredient_id
     LEFT JOIN recipe_catalog.product_match_reviews reviewed
       ON reviewed.brand_key = link.brand_key AND reviewed.ingredient_id = link.ingredient_id
       AND reviewed.product_id = link.product_id
     JOIN recipe_catalog.imports imported
       ON imported.brand_key = ingredient.brand_key AND imported.id = ingredient.source_import_id
     JOIN recipe_catalog.source_mappings mapping
       ON mapping.brand_key = ingredient.brand_key AND mapping.ingredient_id = ingredient.id
       AND mapping.entity_kind = 'ingredient' AND mapping.source_system = imported.source_system
     WHERE link.brand_key = $1 AND link.product_id = $2 AND imported.status = 'active'
     ORDER BY ingredient.name, ingredient.id`,
    [brandKey, productId],
  );
  const linkedHistory = ingredients.length
    ? await getLinkedIngredientPurchaseHistory(
        brandKey,
        ingredients.map((i) => ({
          ingredientId: i.ingredient_id,
          name: i.name,
          mappingStatus: i.mapping_status,
        })),
        await getCatalogProducts(
          brandKey,
          ingredients.map((i) => i.ingredient_id),
        ),
        priceYear,
        { includeRejected: true },
      )
    : await getCatalogPurchaseHistory(brandKey, productId, priceYear);
  return {
    brandKey,
    product: {
      productId: product.id,
      supplier: product.supplier,
      sku: product.sku,
      name: product.name,
      pack: product.pack,
      ingredients: ingredients.map((ingredient) => ({
        ingredientId: ingredient.ingredient_id,
        sourceId: ingredient.source_id,
        name: ingredient.name,
        mappingStatus: ingredient.mapping_status,
        ...(ingredient.review_decision
          ? { reviewDecision: ingredient.review_decision }
          : {}),
      })),
      ...linkedHistory,
    },
  };
}

type RecipeRow = {
  id: string;
  source_id: string;
  name: string;
  kind: "menu" | "prep" | "recipe";
  category: string | null;
  component_count: number;
  source_system?: string;
  source_files?: unknown;
  source_file_name?: string | null;
  completed_at?: Date | string | null;
};

function recipeSummary(row: RecipeRow) {
  return {
    recipeId: row.id,
    sourceId: row.source_id,
    name: row.name,
    recipeType: row.kind,
    category: row.category,
    componentCount: Number(row.component_count),
  };
}

function sourceInfo(row: {
  source_system?: string;
  source_files?: unknown;
  source_file_name?: string | null;
  completed_at?: Date | string | null;
}) {
  const files = Array.isArray(row.source_files) ? row.source_files : [];
  const first = files[0] as Record<string, unknown> | string | undefined;
  const fileName =
    row.source_file_name ??
    (typeof first === "string"
      ? first
      : first
        ? String(
            first.fileName ?? first.filename ?? first.name ?? first.path ?? "",
          ) || null
        : null);
  return {
    system: row.source_system ?? "",
    fileName: fileName ? (fileName.split(/[\\/]/).pop() ?? fileName) : null,
    importedAt:
      row.completed_at instanceof Date
        ? row.completed_at.toISOString()
        : (row.completed_at ?? null),
  };
}

export async function listCatalogRecipes(
  brandKey: string,
  locationId?: string,
  priceYear?: CatalogPriceYear,
) {
  const { rows } = await pool.query<RecipeRow>(
    `SELECT r.id, mapping.external_id AS source_id, r.name, r.kind, r.category,
            (SELECT count(*)::integer FROM recipe_catalog.recipe_components c
             WHERE c.brand_key = r.brand_key AND c.recipe_id = r.id AND c.retired_at IS NULL) AS component_count
     FROM recipe_catalog.recipes r
     JOIN recipe_catalog.imports imported ON imported.id = r.source_import_id AND imported.brand_key = r.brand_key
     JOIN recipe_catalog.source_mappings mapping ON mapping.brand_key = r.brand_key
       AND mapping.recipe_id = r.id AND mapping.entity_kind = 'recipe'
       AND mapping.source_system = imported.source_system
     WHERE r.brand_key = $1 AND imported.status = 'active'
     ORDER BY lower(r.name), r.id`,
    [brandKey],
  );
  const context = await getCatalogLatestRecipeCosts(
    brandKey,
    locationId,
    priceYear,
  );
  const costs = context.costs;
  return {
    brandKey,
    priceYear: priceYear ?? null,
    asOf: context.asOf ?? null,
    sourceStart: context.sourceStart ?? null,
    sourceEnd: context.sourceEnd ?? null,
    total: rows.length,
    costLocations: context.costLocations,
    selectedLocationId: context.selectedLocationId,
    recipes: rows.map((row) => ({
      ...recipeSummary(row),
      componentCount:
        context.componentCounts.get(row.id) ?? Number(row.component_count),
      cost: costs.get(row.id) ?? null,
    })),
  };
}

export async function getCatalogRecipe(
  brandKey: string,
  recipeId: string,
  locationId?: string,
  priceYear?: CatalogPriceYear,
) {
  const { rows } = await pool.query<RecipeRow>(
    `SELECT r.id, mapping.external_id AS source_id, r.name, r.kind, r.category,
            imported.source_system, imported.source_files, imported.completed_at,
            r.source_data->>'filename' AS source_file_name,
            (SELECT count(*)::integer FROM recipe_catalog.recipe_components c
             WHERE c.brand_key = r.brand_key AND c.recipe_id = r.id AND c.retired_at IS NULL) AS component_count
     FROM recipe_catalog.recipes r
     JOIN recipe_catalog.imports imported ON imported.id = r.source_import_id AND imported.brand_key = r.brand_key
     JOIN recipe_catalog.source_mappings mapping ON mapping.brand_key = r.brand_key
       AND mapping.recipe_id = r.id AND mapping.entity_kind = 'recipe'
       AND mapping.source_system = imported.source_system
     WHERE r.brand_key = $1 AND r.id = $2 AND imported.status = 'active'`,
    [brandKey, recipeId],
  );
  const recipe = rows[0];
  if (!recipe) return null;
  const { rows: components } = await pool.query<{
    id: string;
    position: number;
    quantity_raw: string | null;
    unit_raw: string | null;
    ingredient_id: string | null;
    sub_recipe_id: string | null;
    target_source_id: string;
    target_name: string;
    target_kind: string | null;
    target_category: string | null;
    base_unit: string | null;
  }>(
    `SELECT c.id, c.position, c.quantity_raw, c.unit_raw, c.ingredient_id, c.sub_recipe_id,
            target.external_id AS target_source_id,
            COALESCE(ingredient.name, child.name) AS target_name,
            child.kind AS target_kind, ingredient.category AS target_category, ingredient.base_unit
     FROM recipe_catalog.recipe_components c
     JOIN recipe_catalog.imports imported ON imported.id = c.source_import_id AND imported.brand_key = c.brand_key
     LEFT JOIN recipe_catalog.ingredients ingredient ON ingredient.brand_key = c.brand_key AND ingredient.id = c.ingredient_id
     LEFT JOIN recipe_catalog.recipes child ON child.brand_key = c.brand_key AND child.id = c.sub_recipe_id
     JOIN recipe_catalog.source_mappings target ON target.brand_key = c.brand_key
       AND target.source_system = imported.source_system
       AND ((target.entity_kind = 'ingredient' AND target.ingredient_id = c.ingredient_id)
         OR (target.entity_kind = 'recipe' AND target.recipe_id = c.sub_recipe_id))
     WHERE c.brand_key = $1 AND c.recipe_id = $2 AND c.retired_at IS NULL
     ORDER BY c.position, c.source_ordinal, c.id`,
    [brandKey, recipeId],
  );
  const products = await getCatalogProducts(
    brandKey,
    components.flatMap((row) => (row.ingredient_id ? [row.ingredient_id] : [])),
  );
  // Saved snapshots provide accepted quantities/assumptions only. Every exposed
  // monetary amount is replaced with the selected year's purchasing calculation.
  const evidenceCost = await getCatalogRecipeCost(brandKey, recipeId, "141");
  const history = await getCatalogRecipeCostHistory(
    brandKey,
    recipeId,
    priceYear,
  );
  // The history calculator adds the reviewed drink contents to an unchanged
  // cup-only definition. Display those exact component IDs and child recipes.
  for (const runtime of history?.runtimeComponents ?? []) {
    if (components.some((component) => component.id === runtime.componentId))
      continue;
    components.push({
      id: runtime.componentId,
      position: runtime.position,
      quantity_raw: runtime.quantity,
      unit_raw: runtime.unit,
      ingredient_id: null,
      sub_recipe_id: runtime.recipe.recipeId,
      target_source_id: runtime.recipe.sourceId,
      target_name: runtime.recipe.name,
      target_kind: runtime.recipe.recipeType,
      target_category: null,
      base_unit: null,
    });
  }
  const latestCost =
    history &&
    latestCatalogCost(history, history.priceSource, locationId ?? null);
  const latestScope = history?.histories.find(
    (scope) => scope.storeId === (locationId ?? null),
  );
  const cost =
    latestCost && latestScope
      ? {
          ...latestCost,
          operationsApproval: "Pending" as const,
          assumptions: history?.assumptions ?? [],
          issues: latestScope.summary.missing,
          lines: components
            .map(
              (component) =>
                evidenceCost?.lines.find(
                  (line) => line.componentId === component.id,
                ) ?? {
                  componentId: component.id,
                  sourcePosition: component.position,
                  sourceId: component.target_source_id,
                  inputName: component.target_name,
                  quantity: component.quantity_raw,
                  unit: component.unit_raw,
                  supplier: null,
                  sku: null,
                  productName: null,
                  productSkus: [],
                  productNames: [],
                  products: [],
                  assumptions: [],
                  issues: [],
                  assumptionBased: false,
                  baseMixOnly: false,
                  appliedAssumptionIds: [],
                },
            )
            .map((line) => {
              const current = latestScope.summary.componentCosts.find(
                (component) => component.componentId === line.componentId,
              );
              return {
                ...line,
                cost: current?.cost == null ? null : String(current.cost),
                knownSubtotal:
                  current?.knownSubtotal == null
                    ? null
                    : String(current.knownSubtotal),
                assumptions: current?.assumptions ?? line.assumptions,
                assumptionBased: current
                  ? current.assumptions.length > 0
                  : line.assumptionBased,
              };
            }),
        }
      : null;
  return {
    brandKey,
    recipe: {
      ...recipeSummary(recipe),
      componentCount: components.length,
      cost,
      source: sourceInfo(recipe),
      components: components.map((row) => ({
        componentId: row.id,
        position: row.position,
        quantity: row.quantity_raw,
        unit: row.unit_raw,
        componentType: row.ingredient_id
          ? ("ingredient" as const)
          : ("recipe" as const),
        ...(row.ingredient_id
          ? {
              ingredient: {
                ingredientId: row.ingredient_id,
                sourceId: row.target_source_id,
                name: row.target_name,
                category: row.target_category,
                baseUnit: row.base_unit,
                products: products.get(row.ingredient_id) ?? [],
              },
            }
          : {
              recipe: {
                recipeId: row.sub_recipe_id!,
                sourceId: row.target_source_id,
                name: row.target_name,
                recipeType: row.target_kind!,
              },
            }),
      })),
    },
  };
}

export async function getCatalogIngredient(
  brandKey: string,
  ingredientId: string,
  priceYear?: CatalogPriceYear,
) {
  const { rows } = await pool.query<{
    id: string;
    source_id: string;
    name: string;
    category: string | null;
    base_unit: string | null;
    source_system: string;
    source_files: unknown;
    completed_at: Date | string | null;
    source_file_name: string | null;
  }>(
    `SELECT i.id, mapping.external_id AS source_id, i.name, i.category, i.base_unit,
            imported.source_system, imported.source_files, imported.completed_at,
            i.source_data->>'_source_file' AS source_file_name
     FROM recipe_catalog.ingredients i
     JOIN recipe_catalog.imports imported ON imported.id = i.source_import_id AND imported.brand_key = i.brand_key
     JOIN recipe_catalog.source_mappings mapping ON mapping.brand_key = i.brand_key
       AND mapping.ingredient_id = i.id AND mapping.entity_kind = 'ingredient'
       AND mapping.source_system = imported.source_system
     WHERE i.brand_key = $1 AND i.id = $2 AND imported.status = 'active'`,
    [brandKey, ingredientId],
  );
  const ingredient = rows[0];
  if (!ingredient) return null;
  const { rows: usedIn } = await pool.query<RecipeRow>(
    `SELECT DISTINCT r.id, mapping.external_id AS source_id, r.name, r.kind, r.category
     FROM recipe_catalog.recipe_components c
     JOIN recipe_catalog.recipes r ON r.brand_key = c.brand_key AND r.id = c.recipe_id
     JOIN recipe_catalog.imports imported ON imported.id = r.source_import_id AND imported.brand_key = r.brand_key
     JOIN recipe_catalog.source_mappings mapping ON mapping.brand_key = r.brand_key
       AND mapping.recipe_id = r.id AND mapping.entity_kind = 'recipe'
       AND mapping.source_system = imported.source_system
     WHERE c.brand_key = $1 AND c.ingredient_id = $2 AND c.retired_at IS NULL
       AND imported.status = 'active'
     ORDER BY r.name, r.id`,
    [brandKey, ingredientId],
  );
  const products = await getCatalogProducts(brandKey, [ingredientId]);
  const history = await getLinkedIngredientPurchaseHistory(
    brandKey,
    [{ ingredientId, name: ingredient.name }],
    products,
    priceYear,
  );
  return {
    brandKey,
    ingredient: {
      ingredientId: ingredient.id,
      sourceId: ingredient.source_id,
      name: ingredient.name,
      category: ingredient.category,
      baseUnit: ingredient.base_unit,
      products: products.get(ingredientId) ?? [],
      ...history,
      source: sourceInfo(ingredient),
      usedIn: usedIn.map((row) => ({
        recipeId: row.id,
        sourceId: row.source_id,
        name: row.name,
        recipeType: row.kind,
      })),
    },
  };
}
