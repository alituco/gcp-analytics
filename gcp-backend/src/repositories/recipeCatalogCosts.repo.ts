import { pool } from "../config/db";

type SummaryRow = {
  id: string;
  run_id: string;
  recipe_id: string;
  location_id: string;
  status: "supported" | "draft" | "incomplete";
  basis: "menu_definition" | "prep_batch";
  total_cost: string | null;
  known_subtotal: string | null;
  purchase_start: string | null;
  purchase_end: string | null;
  assumptions: string[];
  issues: string[];
  operations_approval: "Pending";
  assumption_based?: boolean;
  base_mix_only?: boolean;
  applied_assumption_ids?: unknown;
};
function costReviewMetadata(row: {
  assumption_based?: boolean;
  base_mix_only?: boolean;
  applied_assumption_ids?: unknown;
}) {
  return {
    assumptionBased: row.assumption_based === true,
    baseMixOnly: row.base_mix_only === true,
    appliedAssumptionIds: Array.isArray(row.applied_assumption_ids)
      ? row.applied_assumption_ids.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        )
      : [],
  };
}
export function catalogCostSummary(row: SummaryRow) {
  return {
    runId: row.run_id,
    status:
      row.status === "supported" && !row.assumption_based
        ? ("good_estimate" as const)
        : ("needs_information" as const),
    complete: row.status !== "incomplete",
    total: row.total_cost,
    knownSubtotal: row.known_subtotal,
    scope:
      row.basis === "prep_batch"
        ? ("prep_batch" as const)
        : ("menu_inputs" as const),
    purchaseStart: row.purchase_start,
    purchaseEnd: row.purchase_end,
    ...costReviewMetadata(row),
  };
}

/** Select exactly one purchasing location. A missing location never borrows another store's costs. */
export async function getCatalogCostContext(
  brandKey: string,
  locationId?: string,
) {
  if (brandKey !== "mooyah")
    return { costLocations: [], selectedLocationId: null, runId: null };
  const { rows } = await pool.query<{
    run_id: string;
    location_id: string;
    location_name: string;
  }>(
    `WITH latest_run AS (
       SELECT run.id FROM recipe_catalog.cost_runs run
       JOIN recipe_catalog.imports definition ON definition.brand_key = run.brand_key AND definition.id = run.definition_import_id
       WHERE run.brand_key = $1 AND definition.status = 'active'
       ORDER BY run.created_at DESC, run.id DESC LIMIT 1
     )
     SELECT DISTINCT run.id AS run_id, cost.location_id, cost.location_name
     FROM latest_run run JOIN recipe_catalog.recipe_costs cost ON cost.run_id = run.id AND cost.brand_key = $1
     ORDER BY cost.location_name, cost.location_id`,
    [brandKey],
  );
  const costLocations = rows
    .map((row) => ({ locationId: row.location_id, name: row.location_name }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return {
    costLocations,
    selectedLocationId: locationId ?? costLocations[0]?.locationId ?? null,
    runId: rows[0]?.run_id ?? null,
  };
}

export async function getCatalogRecipeCostSummaries(
  brandKey: string,
  runId: string | null,
  locationId: string | null,
  recipeIds: string[],
) {
  const costs = new Map<string, ReturnType<typeof catalogCostSummary>>();
  if (!runId || !locationId || !recipeIds.length) return costs;
  const { rows } = await pool.query<SummaryRow>(
    `SELECT cost.id,cost.run_id,cost.recipe_id,cost.location_id,cost.status,cost.basis,cost.total_cost,cost.known_subtotal,
            to_char(cost.purchase_start,'YYYY-MM-DD') AS purchase_start,to_char(cost.purchase_end,'YYYY-MM-DD') AS purchase_end,
            COALESCE(cost.source_data #> '{evidence,assumptionBased}' = 'true'::jsonb,false) AS assumption_based,
            COALESCE(cost.source_data #> '{evidence,baseMixOnly}' = 'true'::jsonb,false) AS base_mix_only,
            cost.source_data #> '{evidence,appliedAssumptionIds}' AS applied_assumption_ids
     FROM recipe_catalog.recipe_costs cost
     JOIN recipe_catalog.cost_runs run ON run.brand_key = cost.brand_key AND run.id = cost.run_id
     JOIN recipe_catalog.recipes recipe ON recipe.brand_key = cost.brand_key AND recipe.id = cost.recipe_id AND recipe.source_import_id = run.definition_import_id
     WHERE cost.brand_key = $1 AND cost.run_id = $2 AND cost.location_id = $3 AND cost.recipe_id = ANY($4::uuid[])`,
    [brandKey, runId, locationId, recipeIds],
  );
  for (const row of rows) costs.set(row.recipe_id, catalogCostSummary(row));
  return costs;
}

export async function getCatalogRecipeCost(
  brandKey: string,
  recipeId: string,
  locationId?: string,
) {
  const context = await getCatalogCostContext(brandKey, locationId);
  if (!context.runId || !context.selectedLocationId) return null;
  const { rows } = await pool.query<SummaryRow>(
    `SELECT cost.id,cost.run_id,cost.recipe_id,cost.location_id,cost.status,cost.basis,cost.total_cost,cost.known_subtotal,
            to_char(cost.purchase_start,'YYYY-MM-DD') AS purchase_start,to_char(cost.purchase_end,'YYYY-MM-DD') AS purchase_end,
            cost.assumptions,cost.issues,cost.operations_approval,
            COALESCE(cost.source_data #> '{evidence,assumptionBased}' = 'true'::jsonb,false) AS assumption_based,
            COALESCE(cost.source_data #> '{evidence,baseMixOnly}' = 'true'::jsonb,false) AS base_mix_only,
            cost.source_data #> '{evidence,appliedAssumptionIds}' AS applied_assumption_ids
     FROM recipe_catalog.recipe_costs cost
     JOIN recipe_catalog.cost_runs run ON run.brand_key = cost.brand_key AND run.id = cost.run_id
     JOIN recipe_catalog.recipes recipe ON recipe.brand_key = cost.brand_key AND recipe.id = cost.recipe_id AND recipe.source_import_id = run.definition_import_id
     WHERE cost.brand_key = $1 AND cost.run_id = $2 AND cost.location_id = $3 AND cost.recipe_id = $4`,
    [brandKey, context.runId, context.selectedLocationId, recipeId],
  );
  const cost = rows[0];
  if (!cost) return null;
  const { rows: lines } = await pool.query<{
    component_id: string | null;
    source_position: number | null;
    description: string;
    quantity: string | null;
    unit: string | null;
    cost: string | null;
    known_subtotal: string | null;
    supplier: string | null;
    product_skus: string[];
    product_name: string | null;
    source_id: string | null;
    product_names: string[] | null;
    assumptions: string[] | null;
    issues: string[] | null;
    assumption_based: boolean;
    base_mix_only: boolean;
    applied_assumption_ids: unknown;
    products:
      | {
          productId: string;
          supplier: string;
          sku: string;
          name: string;
          pack: string | null;
        }[]
      | null;
  }>(
    `SELECT line.component_id,line.source_position,line.description,line.quantity,line.unit,line.cost,line.known_subtotal,line.supplier,line.product_skus,
            product.name AS product_name,
            COALESCE(line.source_data->>'ingredientSourceId',line.source_data->>'componentRecipeSourceId') AS source_id,
            line.source_data->'productNames' AS product_names,line.source_data->'assumptions' AS assumptions,line.source_data->'issues' AS issues,
            COALESCE(line.source_data #> '{evidence,assumptionBased}' = 'true'::jsonb,false) AS assumption_based,
            COALESCE(line.source_data #> '{evidence,baseMixOnly}' = 'true'::jsonb,false) AS base_mix_only,
            line.source_data #> '{evidence,appliedAssumptionIds}' AS applied_assumption_ids,
            (SELECT jsonb_agg(jsonb_build_object(
               'productId', matched.id, 'supplier', matched.supplier, 'sku', matched.sku,
               'name', matched.name, 'pack', matched.pack)
               ORDER BY CASE WHEN matched.id = line.product_id THEN 0 ELSE 1 END, matched.sku, matched.id)
             FROM recipe_catalog.products matched
             WHERE matched.brand_key = line.brand_key
               AND (matched.id = line.product_id OR
                 (matched.supplier = line.supplier AND line.product_skus ? matched.sku))) AS products
     FROM recipe_catalog.recipe_cost_lines line
     LEFT JOIN recipe_catalog.products product ON product.brand_key = line.brand_key AND product.id = line.product_id
     WHERE line.brand_key = $1 AND line.recipe_cost_id = $2 ORDER BY line.position`,
    [brandKey, cost.id],
  );
  return {
    ...catalogCostSummary(cost),
    assumptions: cost.assumptions,
    issues: cost.issues,
    operationsApproval: cost.operations_approval,
    lines: lines.map((line) => ({
      componentId: line.component_id,
      sourcePosition: line.source_position,
      sourceId: line.source_id,
      inputName: line.description,
      quantity: line.quantity,
      unit: line.unit,
      cost: line.cost,
      knownSubtotal: line.known_subtotal,
      supplier: line.supplier,
      sku: line.product_skus.length === 1 ? line.product_skus[0]! : null,
      productName: line.product_name,
      productSkus: line.product_skus,
      productNames: line.product_names ?? [],
      products: line.products ?? [],
      assumptions: line.assumptions ?? [],
      issues: line.issues ?? [],
      ...costReviewMetadata(line),
    })),
  };
}
