import { readCatalogPrices } from "./recipePriceSnapshots.repo";
import { loadViewerStoreRoster } from "./recipeViewerStoreRoster";
import {
  catalogBusinessDateSql,
  currentRecipesSql,
  currentRecipeLinesSql,
} from "./recipeCatalogCurrent";
import { pool } from "../config/db";
import { fountainDrinkDependencySourcePairs } from "../services/recipeCatalog/rules/drinks/fountainDrinkContentLinks";
import type { CatalogPriceYear } from "../services/recipeCatalog/costing/recipeCostHistory";
import {
  getCatalogPurchaseHistory,
  getLinkedIngredientPurchaseHistory,
} from "./recipeCatalogPurchaseHistory.repo";
import { getCatalogRecipeCost } from "./recipeCatalogCosts.repo";
import {
  latestCatalogCost,
  getCatalogRecipeCurrentCost,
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
  signal?: AbortSignal,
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
        { includeRejected: true, signal },
      )
    : await getCatalogPurchaseHistory(brandKey, productId, priceYear, signal);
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
  origin_recipe_id?: string | null;
  effective_from?: string | null;
  next_effective_date?: string | null;
  batch_yield_oz?: string | null;
  batch_yield_fl_oz?: string | null;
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

function nextEffectiveDateColumn(showSchedule: boolean, cutoffSql: string) {
  if (!showSchedule) return "";
  // Compare the winning definitions on either side of each future date. An
  // intervening save can supersede an edit on the same day, or be backdated.
  // Batch yields apply across matching definitions, so only compare recipe
  // identity and ingredient lines when looking for a scheduled change.
  return `(SELECT to_char(min(f.effective_date),'YYYY-MM-DD')
        FROM (
          SELECT DISTINCT ON (f.effective_date) f.*
          FROM recipe_catalog.recipe_versions f
          WHERE r.scheduled_date IS NULL AND f.brand_key = r.brand_key AND f.recipe_id = r.id
            AND f.effective_date > ${cutoffSql}
          ORDER BY f.effective_date, f.sequence DESC
        ) f
        LEFT JOIN LATERAL (
          SELECT v.id, v.name, v.kind FROM recipe_catalog.recipe_versions v
          WHERE v.brand_key=f.brand_key AND v.recipe_id=f.recipe_id AND v.effective_date < f.effective_date
          ORDER BY v.effective_date DESC, v.sequence DESC LIMIT 1
        ) prior ON true
        WHERE prior.id IS NULL OR (f.name,f.kind) IS DISTINCT FROM (prior.name,prior.kind)
          OR EXISTS (
            SELECT 1
            FROM (SELECT * FROM recipe_catalog.recipe_version_lines WHERE version_id=f.id) n
            FULL JOIN (SELECT * FROM recipe_catalog.recipe_version_lines WHERE version_id=prior.id) p USING (position)
            LEFT JOIN recipe_catalog.recipe_components s ON s.id=n.source_component_id AND s.recipe_id=f.recipe_id
            LEFT JOIN recipe_catalog.recipe_versions review ON review.id=n.portion_confirmed_version_id
            WHERE n.id IS NULL OR p.id IS NULL
              OR (n.source_component_id,n.ingredient_id,n.sub_recipe_id)
                IS DISTINCT FROM (p.source_component_id,p.ingredient_id,p.sub_recipe_id)
              OR ((n.quantity,n.unit,n.purchase_ingredient_id,n.purchase_quantity,n.purchase_unit,n.portion_confirmed_version_id)
                IS DISTINCT FROM (p.quantity,p.unit,p.purchase_ingredient_id,p.purchase_quantity,p.purchase_unit,p.portion_confirmed_version_id)
                AND NOT COALESCE((
                  -- A recorded workbook equivalent describes the existing row.
                  -- Editing a workbook "each" count changes the recipe itself.
                  s.id IS NOT NULL AND (review.effective_date=f.effective_date OR
                    (p.portion_confirmed_version_id IS NOT NULL AND (p.quantity,p.unit) IS NOT DISTINCT FROM (n.quantity,n.unit)))
                  AND n.portion_confirmed_version_id IS NOT NULL
                  AND (n.ingredient_id,n.sub_recipe_id) IS NOT DISTINCT FROM (s.ingredient_id,s.sub_recipe_id)
                  AND ((p.quantity,p.unit) IS NOT DISTINCT FROM (s.quantity,s.unit_raw) OR p.portion_confirmed_version_id IS NOT NULL)
                  AND NOT (s.unit_raw='ea' AND ((n.unit='ea' AND n.quantity IS DISTINCT FROM s.quantity)
                                             OR (p.unit='ea' AND p.quantity IS DISTINCT FROM s.quantity)))
                ),false))
          )) AS next_effective_date,`;
}

export async function listCatalogRecipeIndex(
  brandKey: string,
  priceYear?: CatalogPriceYear,
  includeScheduled = false,
  asOf?: string,
  includeStoreChoices = false,
) {
  const showSchedule = includeScheduled && priceYear === undefined;
  const { rows } = await pool.query<RecipeRow>(
    `${currentRecipesSql(priceYear, asOf ? 2 : undefined)}
     SELECT r.id,r.source_id,r.name,r.kind,r.category,to_char(r.scheduled_date,'YYYY-MM-DD') AS effective_from,
       r.source_data->>'sourceRecipeId' AS origin_recipe_id,
       ${nextEffectiveDateColumn(showSchedule, asOf ? "$2::date" : catalogBusinessDateSql)}
       CASE WHEN r.version_id IS NULL THEN
         (SELECT count(*)::int FROM recipe_catalog.recipe_components c
          WHERE c.brand_key=r.brand_key AND c.recipe_id=r.id AND c.retired_at IS NULL)
       ELSE (SELECT count(*)::int FROM recipe_catalog.recipe_version_lines l WHERE l.version_id=r.version_id)
       END AS component_count
     FROM catalog_entries r
     WHERE r.brand_key = $1 ${showSchedule ? "" : "AND r.scheduled_date IS NULL"}
     ORDER BY lower(r.name),r.id`,
    asOf ? [brandKey, asOf] : [brandKey],
  );
  // A reviewed fountain drink can gain a second component when its source
  // definition is validated. Other counts are final before prices load.
  const drinkSources = new Set(
    fountainDrinkDependencySourcePairs(brandKey).map(([parent]) => parent),
  );
  const drinkIds = new Set(
    rows.filter((row) => drinkSources.has(row.source_id)).map((row) => row.id),
  );
  const roster = includeStoreChoices
    ? await loadViewerStoreRoster(brandKey)
    : null;
  return {
    ...(roster && { costLocations: roster.costLocations }),
    brandKey,
    total: rows.length,
    recipes: rows.map((row) => ({
      ...recipeSummary(row),
      ...(row.kind === "menu" &&
      !row.effective_from &&
      row.component_count === 1 &&
      (drinkSources.has(row.source_id) ||
        (row.origin_recipe_id && drinkIds.has(row.origin_recipe_id)))
        ? { componentCountPending: true }
        : {}),
      ...(showSchedule && row.effective_from
        ? { effectiveFrom: row.effective_from }
        : {}),
      ...(showSchedule && row.next_effective_date
        ? { nextEffectiveDate: row.next_effective_date }
        : {}),
    })),
  };
}

export async function listCatalogRecipes(
  brandKey: string,
  locationId?: string,
  priceYear?: CatalogPriceYear,
  includeScheduled = false,
  asOf?: string,
) {
  const [index, context] = await Promise.all([
    listCatalogRecipeIndex(brandKey, priceYear, includeScheduled, asOf),
    readCatalogPrices(brandKey, locationId, priceYear, asOf),
  ]);
  return {
    ...index,
    priceYear: priceYear ?? null,
    asOf: context.asOf ?? null,
    sourceStart: context.sourceStart ?? null,
    sourceEnd: context.sourceEnd ?? null,
    costLocations: context.costLocations,
    selectedLocationId: context.selectedLocationId,
    recipes: index.recipes.map((recipe) => {
      const result = {
        ...recipe,
        componentCount:
          context.componentCounts.get(recipe.recipeId) ?? recipe.componentCount,
        cost: context.costs.get(recipe.recipeId) ?? null,
      };
      delete result.componentCountPending;
      return result;
    }),
  };
}

async function getCatalogRecipeInputs(
  brandKey: string,
  recipeId: string,
  priceYear?: CatalogPriceYear,
  asOf?: string,
) {
  const { rows: components } = await pool.query<{
    id: string;
    position: number;
    quantity_raw: string | null;
    unit_raw: string | null;
    ingredient_id: string | null;
    sub_recipe_id: string | null;
    weight_changed?: boolean;
    target_source_id: string;
    target_name: string;
    target_kind: string | null;
    target_category: string | null;
    base_unit: string | null;
  }>(
    `${currentRecipesSql(priceYear, asOf ? 3 : undefined)}${currentRecipeLinesSql}
     SELECT c.id, c.position, c.quantity_raw, c.unit_raw, c.ingredient_id, c.sub_recipe_id,c.weight_changed,
       COALESCE(target.external_id,child.source_id) AS target_source_id,
       COALESCE(ingredient.name,child.name) AS target_name,child.kind AS target_kind,
       ingredient.category AS target_category,ingredient.base_unit
     FROM catalog_lines c
     LEFT JOIN recipe_catalog.ingredients ingredient ON ingredient.brand_key = $1 AND ingredient.id = c.ingredient_id
     LEFT JOIN recipe_catalog.imports source ON source.id = ingredient.source_import_id
     LEFT JOIN recipe_catalog.source_mappings target ON target.brand_key = ingredient.brand_key
       AND target.ingredient_id = ingredient.id AND target.entity_kind = 'ingredient' AND target.source_system = source.source_system
     LEFT JOIN catalog_entries child ON child.id = c.sub_recipe_id AND child.scheduled_date IS NULL
     WHERE c.recipe_id = $2 ORDER BY c.position, c.source_ordinal, c.id`,
    asOf ? [brandKey, recipeId, asOf] : [brandKey, recipeId],
  );
  const products = await getCatalogProducts(
    brandKey,
    components.flatMap((row) => (row.ingredient_id ? [row.ingredient_id] : [])),
  );
  return { components, products };
}

export async function getCatalogRecipe(
  brandKey: string,
  recipeId: string,
  locationId?: string,
  priceYear?: CatalogPriceYear,
  asOf?: string,
  includeScheduled = false,
) {
  const showSchedule = includeScheduled && priceYear === undefined;
  const { rows } = await pool.query<RecipeRow>(
    `${currentRecipesSql(priceYear, asOf ? 3 : undefined)}${currentRecipeLinesSql}
     SELECT r.id,r.source_id,r.name,r.kind,r.category,r.batch_yield_oz,r.batch_yield_fl_oz,
       r.source_system,r.source_files,r.completed_at,r.source_data->>'filename' AS source_file_name,
       ${nextEffectiveDateColumn(showSchedule, asOf ? "$3::date" : catalogBusinessDateSql)}
       (SELECT count(*)::int FROM catalog_lines c WHERE c.recipe_id = r.id) AS component_count
     FROM catalog_entries r WHERE r.brand_key = $1 AND r.id = $2 AND r.scheduled_date IS NULL`,
    asOf ? [brandKey, recipeId, asOf] : [brandKey, recipeId],
  );
  const recipe = rows[0];
  if (!recipe) return null;
  // Once the root is known to be visible, its inputs, saved evidence and
  // current prices are independent reads.
  const [{ components, products }, evidenceCost, snapshot, otherHistory] =
    await Promise.all([
      getCatalogRecipeInputs(brandKey, recipeId, priceYear, asOf),
      getCatalogRecipeCost(brandKey, recipeId, "141"),
      brandKey === "mooyah"
        ? getCatalogRecipeCurrentCost(
            brandKey,
            recipeId,
            priceYear,
            locationId,
            asOf,
          )
        : null,
      brandKey !== "mooyah"
        ? getCatalogRecipeCostHistory(brandKey, recipeId, priceYear, asOf)
        : null,
    ]);
  const history = snapshot ?? otherHistory;
  const childCosts = new Map(
    snapshot?.childPrepCosts.map((child) => [child.recipeId, child.cost]),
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
  const selectedLocationId = snapshot
    ? snapshot.selectedLocationId
    : (locationId ?? null);
  const latestCost =
    history &&
    latestCatalogCost(history, history.priceSource, selectedLocationId);
  const latestScope = history?.histories.find(
    (scope) => scope.storeId === selectedLocationId,
  );
  const cost =
    latestCost && latestScope
      ? {
          ...latestCost,
          operationsApproval: "Pending" as const,
          assumptions: history?.assumptions ?? [],
          issues: latestScope.summary.missing,
          lines: components.map((component) => {
            const line = evidenceCost?.lines.find(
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
            };
            const current = latestScope.summary.componentCosts.find(
              (component) => component.componentId === line.componentId,
            );
            return {
              ...line,
              ...(component.weight_changed ||
              (current?.portionReview?.recipeId === recipeId &&
                current.portionReview.componentId === component.id)
                ? { quantity: component.quantity_raw, unit: component.unit_raw }
                : {}),
              ...(current?.portionReview && {
                portionReview: current.portionReview,
              }),
              ...(current?.portionReviews && {
                portionReviews: current.portionReviews,
              }),
              missingReason: current?.missingReason ?? null,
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
      ...(showSchedule && recipe.next_effective_date
        ? { nextEffectiveDate: recipe.next_effective_date }
        : {}),
      ...(snapshot?.batchYield ?? {
        batchYieldOz:
          recipe.batch_yield_oz == null ? null : Number(recipe.batch_yield_oz),
        batchYieldFlOz:
          recipe.batch_yield_fl_oz == null
            ? null
            : Number(recipe.batch_yield_fl_oz),
      }),
      ...(brandKey === "mooyah" && {
        currentCosts: snapshot && {
          definitionDate: snapshot.definitionDate,
          year: snapshot.year,
          basis: snapshot.basis,
          asOf: snapshot.asOf,
          sourceStart: snapshot.sourceStart,
          sourceEnd: snapshot.sourceEnd,
          scope: snapshot.scope,
          sourceLoaded: snapshot.sourceLoaded,
          servingEstimate: snapshot.servingEstimate,
          assumptions: snapshot.assumptions,
          opsConfirmations: snapshot.opsConfirmations,
          costLocations: snapshot.costLocations,
          selectedLocationId: snapshot.selectedLocationId,
          stores: snapshot.stores,
          histories: snapshot.histories,
        },
      }),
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
                ...(brandKey === "mooyah" &&
                  row.target_kind === "prep" && {
                    cost: childCosts.get(row.sub_recipe_id!) ?? null,
                  }),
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
  signal?: AbortSignal,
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
    `${currentRecipesSql(priceYear)}${currentRecipeLinesSql}
     SELECT DISTINCT r.id,r.source_id,r.name,r.kind,r.category
     FROM catalog_lines c JOIN catalog_entries r ON r.id = c.recipe_id
     WHERE r.brand_key = $1 AND c.ingredient_id = $2 AND r.scheduled_date IS NULL
     ORDER BY r.name,r.id`,
    [brandKey, ingredientId],
  );
  const products = await getCatalogProducts(brandKey, [ingredientId]);
  const history = await getLinkedIngredientPurchaseHistory(
    brandKey,
    [{ ingredientId, name: ingredient.name }],
    products,
    priceYear,
    { signal },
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
