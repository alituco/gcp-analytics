import { pool } from "../config/db";
import { loadScopedPattyPurchases } from "./recipeCatalogScopedPattyPurchases.repo";
import {
  approvedPackRecoverySql,
  approvedPurchaseConversion,
} from "../services/recipeCatalog/rules/purchases/approvedPurchaseConversions";
import { attachAcceptedRecipeAssumptions } from "../services/recipeCatalog/rules/recipes/acceptedRecipeAssumptions";
import {
  fountainDrinkDependencySourcePairs,
  runtimeFountainDrinkComponents,
} from "../services/recipeCatalog/rules/drinks/fountainDrinkContentLinks";
import { tractorPolicyDependencySourcePairs } from "../services/recipeCatalog/rules/drinks/tractorServingEstimate";
import {
  calculateRecipeCostHistory,
  type HistoryRecipe,
  type CatalogPriceYear,
  type MonthlyPurchase,
} from "../services/recipeCatalog/costing/recipeCostHistory";

async function loadRecipePriceContext(
  brandKey: string,
  recipeId: string | undefined,
  priceYear?: CatalogPriceYear,
) {
  const drinkDependencies = [
    ...fountainDrinkDependencySourcePairs(brandKey),
    ...tractorPolicyDependencySourcePairs(brandKey).map(
      (link) => [link.parentSourceId, link.childSourceId] as const,
    ),
  ];
  // Reviewed content links and named-flavor validation dependencies are graph
  // edges, not alternate roots. A validation dependency adds no charged input.
  const dependencyPairs = drinkDependencies.length
    ? drinkDependencies
        .map(([parent, child]) => `('${parent}','${child}')`)
        .join(",")
    : "(NULL::text,NULL::text)";
  // One active definition graph; UNION terminates cycles, which the calculator flags.
  const { rows: savedRows } = await pool.query<HistoryRecipe>(
    `WITH RECURSIVE runtime_drink_links(parent_source_id,child_source_id) AS (
       VALUES ${dependencyPairs}
     ), runtime_drink_dependencies AS (
       SELECT parent.id AS recipe_id,child.id AS sub_recipe_id
       FROM runtime_drink_links link
       JOIN recipe_catalog.source_mappings pm ON pm.brand_key=$1 AND pm.entity_kind='recipe' AND pm.external_id=link.parent_source_id
       JOIN recipe_catalog.recipes parent ON parent.brand_key=pm.brand_key AND parent.id=pm.recipe_id AND parent.kind='menu'
       JOIN recipe_catalog.imports pi ON pi.brand_key=parent.brand_key AND pi.id=parent.source_import_id AND pi.status='active' AND pi.source_system=pm.source_system
       JOIN recipe_catalog.source_mappings cm ON cm.brand_key=parent.brand_key AND cm.entity_kind='recipe' AND cm.external_id=link.child_source_id AND cm.source_system=pi.source_system
       JOIN recipe_catalog.recipes child ON child.brand_key=cm.brand_key AND child.id=cm.recipe_id AND child.kind='prep'
       JOIN recipe_catalog.imports ci ON ci.brand_key=child.brand_key AND ci.id=child.source_import_id AND ci.status='active' AND ci.source_system=cm.source_system
     ), graph(id) AS (
       SELECT r.id FROM recipe_catalog.recipes r
       JOIN recipe_catalog.imports i ON i.brand_key=r.brand_key AND i.id=r.source_import_id AND i.status='active'
       WHERE r.brand_key=$1${recipeId ? " AND r.id=$2" : ""}
       UNION
       SELECT edge.sub_recipe_id FROM graph g JOIN (
         SELECT c.recipe_id,c.sub_recipe_id FROM recipe_catalog.recipe_components c
         WHERE c.brand_key=$1 AND c.retired_at IS NULL AND c.sub_recipe_id IS NOT NULL
         UNION
         SELECT recipe_id,sub_recipe_id FROM runtime_drink_dependencies
       ) edge ON edge.recipe_id=g.id
     ), latest_run AS (
       SELECT run.id FROM recipe_catalog.cost_runs run JOIN recipe_catalog.imports i
       ON i.brand_key=run.brand_key AND i.id=run.definition_import_id AND i.status='active'
       WHERE run.brand_key=$1 ORDER BY run.created_at DESC,run.id DESC LIMIT 1
     )
     SELECT r.id,r.source_import_id AS "definitionImportId",m.external_id AS "sourceId",r.name,r.kind,
       COALESCE(cost.source_data->'evidence','{}'::jsonb) AS evidence,
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'id',c.id,'name',COALESCE(ing.name,child.name,'Unavailable input'),
         'quantity',COALESCE(line.quantity::text,c.quantity_raw),'unit',COALESCE(line.unit,c.unit_raw),
         'ingredientId',c.ingredient_id,'childId',c.sub_recipe_id,
         'ingredientSourceId',im.external_id,'sourceQuantity',c.quantity_raw,'sourceUnit',c.unit_raw,
         'evidence',COALESCE(line.source_data->'evidence','{}'::jsonb)) ORDER BY c.position,c.id)
       FROM recipe_catalog.recipe_components c
       LEFT JOIN recipe_catalog.ingredients ing ON ing.brand_key=c.brand_key AND ing.id=c.ingredient_id
       LEFT JOIN recipe_catalog.source_mappings im ON im.brand_key=c.brand_key AND im.ingredient_id=c.ingredient_id AND im.entity_kind='ingredient' AND im.source_system=i.source_system
       LEFT JOIN recipe_catalog.recipes child ON child.brand_key=c.brand_key AND child.id=c.sub_recipe_id
       LEFT JOIN recipe_catalog.recipe_cost_lines line ON line.brand_key=c.brand_key AND line.recipe_cost_id=cost.id AND line.component_id=c.id
       WHERE c.brand_key=$1 AND c.recipe_id=r.id AND c.retired_at IS NULL),'[]'::jsonb) AS components
     FROM graph g JOIN recipe_catalog.recipes r ON r.id=g.id AND r.brand_key=$1
     JOIN recipe_catalog.imports i ON i.id=r.source_import_id AND i.brand_key=r.brand_key AND i.status='active'
     JOIN recipe_catalog.source_mappings m ON m.recipe_id=r.id AND m.brand_key=r.brand_key AND m.entity_kind='recipe' AND m.source_system=i.source_system
     LEFT JOIN recipe_catalog.recipe_costs cost ON cost.recipe_id=r.id AND cost.brand_key=r.brand_key
       AND cost.run_id=(SELECT id FROM latest_run) AND cost.location_id='141'`,
    recipeId ? [brandKey, recipeId] : [brandKey],
  );
  const rows = attachAcceptedRecipeAssumptions(brandKey, savedRows);
  if (!rows.length || (recipeId && !rows.some((r) => r.id === recipeId)))
    return null;
  const ingredients = [
    ...new Set(
      rows.flatMap((r) =>
        r.components.flatMap((c) => (c.ingredientId ? [c.ingredientId] : [])),
      ),
    ),
  ];
  type PurchaseSource = {
    id: string;
    year: CatalogPriceYear;
    sourceFile: string | null;
    start: string;
    end: string;
  };
  let priceSource: {
    importId: string | null;
    importIds: string[];
    sourceFile: string | null;
    sourceFiles: string[];
    start: string;
    end: string;
    year: CatalogPriceYear | null;
    sources: PurchaseSource[];
  } | null = null;
  let purchases: MonthlyPurchase[] = [];
  try {
    const source = await pool.query<{
      id: string;
      year: CatalogPriceYear;
      source_file: string;
      source_start: string;
      source_end: string;
    }>(
      `SELECT id,year,source_file,to_char(source_start,'YYYY-MM-DD') AS source_start,to_char(source_end,'YYYY-MM-DD') AS source_end
       FROM recipe_catalog.purchase_imports WHERE brand_key=$1 AND status='active'${priceYear === undefined ? "" : " AND year=$2"} ORDER BY year,id`,
      priceYear === undefined ? [brandKey] : [brandKey, priceYear],
    );
    const sources: PurchaseSource[] = source.rows.map((imported) => {
      const year = imported.year ?? priceYear!;
      return {
        id: imported.id,
        year,
        sourceFile: imported.source_file ?? null,
        start:
          imported.source_start && imported.source_start > `${year}-01-01`
            ? imported.source_start
            : `${year}-01-01`,
        end:
          imported.source_end && imported.source_end < `${year}-12-31`
            ? imported.source_end
            : `${year}-12-31`,
      };
    });
    if (sources.length)
      priceSource = {
        importId: sources.length === 1 ? sources[0].id : null,
        importIds: sources.map((imported) => imported.id),
        sourceFile: sources.length === 1 ? sources[0].sourceFile : null,
        sourceFiles: [
          ...new Set(
            sources.flatMap((imported) =>
              imported.sourceFile ? [imported.sourceFile] : [],
            ),
          ),
        ],
        start: sources.map((imported) => imported.start).sort()[0],
        end: sources
          .map((imported) => imported.end)
          .sort()
          .at(-1)!,
        year: priceYear ?? null,
        sources,
      };
    if (priceSource && ingredients.length) {
      const result = await pool.query<
        MonthlyPurchase & {
          ingredient_source_id?: string;
          supplier?: string;
          sku?: string;
          mapping_status?: string;
          match_kind?: string | null;
          review_decision?: "good" | "bad" | "unsure" | null;
          purchase_gtin?: string;
          purchase_description?: string;
        }
      >(
        `SELECT link.ingredient_id,o.product_id,product.supplier,product.sku,link.mapping_status,
           COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC') AS purchase_gtin,
           o.raw_data->>'DC Product Desc' AS purchase_description,
           link.source_data->'links'->0->>'ingredientSourceId' AS ingredient_source_id,
           to_char(o.purchase_date,'YYYY-MM') AS month,to_char(o.purchase_date,'YYYY-MM-DD') AS date,o.store_id,o.pack,
           sum(o.spend)::text AS spend,sum(o.cases)::text AS cases,
           link.source_data->'links'->0->>'costingPack' AS costing_pack,
           link.source_data->'links'->0->>'conversionReason' AS conversion_reason,
           link.source_data->'links'->0->>'matchKind' AS match_kind,
           reviewed.decision AS review_decision
         FROM recipe_catalog.purchase_observations o
         JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'
         JOIN recipe_catalog.ingredient_products link ON link.brand_key=o.brand_key AND link.product_id=o.product_id
         JOIN recipe_catalog.products product ON product.brand_key=o.brand_key AND product.id=o.product_id
         LEFT JOIN recipe_catalog.product_match_reviews reviewed ON reviewed.brand_key=link.brand_key
           AND reviewed.ingredient_id=link.ingredient_id AND reviewed.product_id=link.product_id
         WHERE o.brand_key=$1 AND o.import_id=ANY($2::uuid[]) AND link.ingredient_id=ANY($3::uuid[])
           AND link.mapping_status IN ('accepted','source_match')
           AND NOT EXISTS (
             SELECT 1 FROM recipe_catalog.product_match_reviews review
             WHERE review.brand_key=link.brand_key AND review.ingredient_id=link.ingredient_id
               AND review.product_id=link.product_id AND review.decision='bad'
           )
           AND (o.status='eligible' OR ${approvedPackRecoverySql()}) AND o.order_uom='CS' AND o.spend>0 AND o.cases>0
           AND o.purchase_date >= GREATEST(imported.source_start,make_date(imported.year,1,1))
           AND o.purchase_date <= LEAST(imported.source_end,make_date(imported.year,12,31))
         GROUP BY link.ingredient_id,o.product_id,o.purchase_date,o.store_id,o.pack,link.source_data,product.supplier,product.sku,link.mapping_status,reviewed.decision,COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC'),o.raw_data->>'DC Product Desc'`,
        [brandKey, priceSource.importIds, ingredients],
      );
      purchases = result.rows.map((row) => {
        // A saved good match resolves only product equivalence. Keep its origin
        // and any separate portion, yield or density assumptions unchanged.
        const reviewedRow = {
          ...row,
          mapping_note:
            row.match_kind === "ingredient_equivalent" &&
            row.review_decision !== "good"
              ? "Ingredient equivalents used; Operations review pending"
              : null,
        };
        const conversion = approvedPurchaseConversion({
          brandKey,
          ingredientSourceId: row.ingredient_source_id,
          supplier: row.supplier,
          sku: row.sku,
          purchaseGtin: row.purchase_gtin,
          purchaseDescription: row.purchase_description,
          mappingStatus: row.mapping_status,
          pack: row.pack,
          costingPack: row.costing_pack,
        });
        return conversion
          ? {
              ...reviewedRow,
              costing_pack: conversion.costingPack,
              conversion_reason: conversion.conversionReason,
              ...(conversion.conversionReason.startsWith("Ops confirmed")
                ? { conversion_confirmation: conversion.conversionReason }
                : {}),
            }
          : reviewedRow;
      });
    }
    if (
      priceSource &&
      rows.some(
        (recipe) =>
          recipe.kind === "menu" && ["213", "593"].includes(recipe.sourceId),
      )
    ) {
      const beefIngredientId = rows
        .flatMap((recipe) => recipe.components)
        .find(
          (line) => line.ingredientSourceId === "1008" && line.ingredientId,
        )?.ingredientId;
      if (beefIngredientId)
        purchases.push(
          ...(await loadScopedPattyPurchases(
            brandKey,
            priceSource.importIds,
            beefIngredientId,
          )),
        );
    }
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;
  }
  return { rows, purchases, priceSource };
}

type CalculatedHistory = ReturnType<typeof calculateRecipeCostHistory>;
type PriceSource = NonNullable<
  Awaited<ReturnType<typeof loadRecipePriceContext>>
>["priceSource"];

/** List, detail and graph share the selected import's latest available snapshot. */
export function latestCatalogCost(
  history: CalculatedHistory,
  priceSource: PriceSource,
  storeId: string | null = null,
) {
  const selected = history.histories.find((scope) => scope.storeId === storeId);
  if (!selected) return null;
  const summary = selected.summary;
  const assumptionBased = summary.assumptions.length > 0;
  return {
    runId:
      priceSource?.importId ??
      (history.year === null
        ? "purchase-history-all-active"
        : `purchase-history-${history.year}-unavailable`),
    year: history.year,
    purchaseImportIds: priceSource?.importIds ?? [],
    basis: history.basis,
    sourceStart: history.sourceStart,
    sourceEnd: history.sourceEnd,
    aggregation: "latest_product_store_quantity_weighted" as const,
    storeId,
    status:
      summary.complete && !assumptionBased
        ? ("good_estimate" as const)
        : ("needs_information" as const),
    complete: summary.complete,
    total: summary.total === null ? null : String(summary.total),
    knownSubtotal:
      summary.knownSubtotal === null ? null : String(summary.knownSubtotal),
    scope:
      history.scope === "prep_batch"
        ? ("prep_batch" as const)
        : ("menu_inputs" as const),
    purchaseStart: summary.priceStart,
    purchaseEnd: summary.priceEnd,
    asOf: summary.asOf,
    carriedForward: summary.carriedForward,
    assumptionBased,
    opsConfirmations: summary.opsConfirmations,
    baseMixOnly: history.baseMixOnly,
    appliedAssumptionIds: [],
    pricedInputs: summary.pricedInputs,
    requiredInputs: summary.requiredInputs,
  };
}

export async function getCatalogRecipeCostHistory(
  brandKey: string,
  recipeId: string,
  priceYear?: CatalogPriceYear,
) {
  const context = await loadRecipePriceContext(brandKey, recipeId, priceYear);
  if (!context) return null;
  return {
    ...calculateRecipeCostHistory(
      recipeId,
      context.rows,
      context.purchases,
      context.priceSource !== null,
      {
        year: priceYear,
        sourceStart: context.priceSource?.start,
        sourceEnd: context.priceSource?.end,
      },
    ),
    priceSource: context.priceSource,
    runtimeComponents: runtimeFountainDrinkComponents(
      context.rows.find((recipe) => recipe.id === recipeId),
      context.rows,
    ),
  };
}

/** Batch load definitions and the selected year's purchases once per list. */
export async function getCatalogLatestRecipeCosts(
  brandKey: string,
  locationId?: string,
  priceYear?: CatalogPriceYear,
) {
  const context = await loadRecipePriceContext(brandKey, undefined, priceYear);
  const costs = new Map<
    string,
    NonNullable<ReturnType<typeof latestCatalogCost>>
  >();
  const componentCounts = new Map<string, number>();
  const selectedLocationId = locationId ?? null;
  if (!context)
    return {
      costs,
      componentCounts,
      costLocations: [],
      selectedLocationId,
      priceYear: priceYear ?? null,
      asOf: null,
      sourceStart: null,
      sourceEnd: null,
    };
  for (const recipe of context.rows) {
    componentCounts.set(recipe.id, recipe.components.length);
    const history = calculateRecipeCostHistory(
      recipe.id,
      context.rows,
      context.purchases,
      context.priceSource !== null,
      {
        summaryOnly: true,
        storeId: selectedLocationId,
        year: priceYear,
        sourceStart: context.priceSource?.start,
        sourceEnd: context.priceSource?.end,
      },
    );
    const cost = latestCatalogCost(
      history,
      context.priceSource,
      selectedLocationId,
    );
    if (cost) costs.set(recipe.id, cost);
  }
  const stores = [
    ...new Set(context.purchases.map((row) => row.store_id)),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return {
    costs,
    componentCounts,
    selectedLocationId,
    priceYear: priceYear ?? null,
    asOf: context.priceSource?.end ?? null,
    sourceStart: context.priceSource?.start ?? null,
    sourceEnd: context.priceSource?.end ?? null,
    costLocations: stores.map((locationId) => ({
      locationId,
      name: `Store ${locationId}`,
    })),
  };
}

/** Reuse the live all-year price calculation once for a sold-meal cohort.
 * No receipt financial values or static analysis snapshots enter this path. */
export async function getCatalogMealRecipePrices(
  brandKey: string,
  recipeIds: string[],
  purchasingLocationId?: string,
) {
  const context = await loadRecipePriceContext(brandKey, undefined);
  const prices = new Map<
    string,
    {
      complete: boolean;
      total: number | null;
      knownSubtotal: number | null;
      componentCosts: {
        componentId: string;
        complete: boolean;
        cost: number | null;
      }[];
      assumptions: string[];
      opsConfirmations: string[];
    }
  >();
  if (context)
    for (const recipeId of new Set(recipeIds)) {
      if (!context.rows.some((recipe) => recipe.id === recipeId)) continue;
      const history = calculateRecipeCostHistory(
        recipeId,
        context.rows,
        context.purchases,
        context.priceSource !== null,
        {
          summaryOnly: true,
          storeId: purchasingLocationId ?? null,
          sourceStart: context.priceSource?.start,
          sourceEnd: context.priceSource?.end,
        },
      );
      const summary = history.histories[0]?.summary;
      if (summary)
        prices.set(recipeId, {
          complete: summary.complete,
          total: summary.total,
          knownSubtotal: summary.knownSubtotal,
          componentCosts: summary.componentCosts,
          assumptions: history.assumptions,
          opsConfirmations: history.opsConfirmations,
        });
    }
  return {
    recipes: context?.rows ?? [],
    prices,
    asOf: context?.priceSource?.end ?? null,
    purchaseStart: context?.priceSource?.start ?? null,
    purchaseEnd: context?.priceSource?.end ?? null,
  };
}
