import {
  changedReviewedPack,
  historyReviewedPurchaseCtes,
  viewerPurchaseCtes,
  scopedReviewedPurchaseCtes,
} from "./recipeCatalogReviewedPurchases";
import { currentRecipesSql } from "./recipeCatalogCurrent";
import { loadViewerStoreRoster } from "./recipeViewerStoreRoster";
import { pool } from "../config/db";
import { centralToday } from "../services/dunn/itemSales/validation";
import { loadScopedPattyPurchases } from "./recipeCatalogScopedPattyPurchases.repo";
import {
  approvedPackRecoverySql,
  approvedPurchaseConversion,
} from "../services/recipeCatalog/rules/purchases/approvedPurchaseConversions";
import type {
  RecipeDefinition,
  RecipeLine,
} from "../services/recipeCatalog/recipeVersions";
import {
  listIngredientMeasurements,
  type IngredientMeasurement,
} from "../services/recipeCatalog/ingredientMeasurements";
import {
  listRecipeUnitConversions,
  type RecipeUnitConversion,
} from "../services/recipeCatalog/recipeUnitConversions";
import {
  listPrepBatchMeasurements,
  type PrepBatchMeasurement,
} from "../services/recipeCatalog/prepBatchMeasurements";
import {
  applyCostMeasurements,
  costGraphAt,
  costHistoryThroughDate,
  datedCostHistory,
  type CostRecipeRow,
  type CostVersion,
} from "../services/recipeCatalog/costing/recipeDefinitionTimeline";
import {
  fountainDrinkDependencySourcePairs,
  runtimeFountainDrinkComponents,
} from "../services/recipeCatalog/rules/drinks/fountainDrinkContentLinks";
import { tractorPolicyDependencySourcePairs } from "../services/recipeCatalog/rules/drinks/tractorServingEstimate";
import {
  calculateRecipeCostHistory,
  type HistoryComponent,
  type CatalogPriceYear,
  type MonthlyPurchase,
} from "../services/recipeCatalog/costing/recipeCostHistory";

type ViewerRoster = NonNullable<
  Awaited<ReturnType<typeof loadViewerStoreRoster>>
>;

type PurchaseSnapshot =
  | { kind: "current"; date?: string; viewerRoster?: ViewerRoster }
  | { kind: "measurements"; date: string };

async function loadLinkedPurchases(
  brandKey: string,
  importIds: string[],
  ingredients: string[],
  snapshot: PurchaseSnapshot | undefined,
  cutoff: string | null,
  db: Pick<typeof pool, "query">,
): Promise<MonthlyPurchase[]> {
  if (!ingredients.length) return [];
  const measurementsOnly = snapshot?.kind === "measurements";
  const productJoin = `JOIN recipe_catalog.products product ON product.brand_key=o.brand_key AND product.id=o.product_id`;
  const purchaseLinks = `JOIN recipe_catalog.ingredient_products link ON link.brand_key=o.brand_key AND link.product_id=o.product_id
         ${productJoin}`;
  const purchaseSource = `FROM cost_observations o
         JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'`;
  const validLinks = `link.ingredient_id=ANY($3::uuid[]) AND link.mapping_status IN ('accepted','source_match')
           AND NOT EXISTS (
             SELECT 1 FROM recipe_catalog.product_match_reviews review
             WHERE review.brand_key=link.brand_key AND review.ingredient_id=link.ingredient_id
               AND review.product_id=link.product_id AND review.decision='bad'
           )`;
  const importWindow = `o.brand_key=$1 AND o.import_id=ANY($2::uuid[])
           AND o.purchase_date >= GREATEST(imported.source_start,make_date(imported.year,1,1))
           AND o.purchase_date <= LEAST(imported.source_end,make_date(imported.year,12,31))`;
  const casePurchase = "o.order_uom='CS' AND o.spend>0 AND o.cases>0";
  const purchaseFilters = `WHERE ${importWindow} AND ${validLinks}
           AND (o.status='eligible' OR ${approvedPackRecoverySql()}) AND ${casePurchase}`;
  const purchaseParams: (string | string[])[] = [
    brandKey,
    importIds,
    ingredients,
  ];
  if (cutoff) purchaseParams.push(cutoff);
  let storeFilter = "";
  let omittedStores = false;
  let purchaseCtes = snapshot
    ? scopedReviewedPurchaseCtes
    : historyReviewedPurchaseCtes;
  if (snapshot?.kind === "current" && snapshot.viewerRoster) {
    // Keep raw invoice store IDs through ranking. Several keys can resolve to
    // one Plum store, and the resolver honors confirmed aliases before prefixes.
    const roster = snapshot.viewerRoster;
    const { rows } = await db.query<{ store_id: string }>(
      `SELECT DISTINCT o.store_id FROM recipe_catalog.purchase_observations o
       WHERE o.brand_key=$1 AND o.import_id=ANY($2::uuid[])`,
      [brandKey, importIds],
    );
    const ids = rows
      .filter((row) => roster.resolve(row.store_id) !== null)
      .map((row) => row.store_id);
    omittedStores = ids.length < rows.length;
    purchaseParams.push(ids);
    storeFilter = `AND o.store_id=ANY($${purchaseParams.length}::text[])`;
    purchaseCtes = viewerPurchaseCtes(storeFilter);
  }
  // Rank eligible observation IDs before fetching workbook metadata or grouping packs.
  // For a current summary, keep a future-only store in the location picker: the
  // calculator already ignores its future price. Reviews need only prices to date.
  const preferPast =
    cutoff && !measurementsOnly ? "(o.purchase_date <= $4::date) DESC, " : "";
  // Match products to ingredients once before filtering the eligible and held
  // purchase branches. Carry the ingredient through ranking and price lookup.
  const snapshotColumns =
    "o.id AS observation_id,o.ingredient_id,o.product_id,o.store_id,o.purchase_date";
  const snapshotSource = `FROM scoped_cost_observations o
         JOIN recipe_catalog.purchase_imports imported ON imported.brand_key=o.brand_key AND imported.id=o.import_id AND imported.status='active'`;
  const snapshotWindow = `${importWindow}${cutoff && measurementsOnly ? " AND o.purchase_date <= $4::date" : ""}`;
  const latestRows = snapshot
    ? `, links AS MATERIALIZED (
             SELECT link.ingredient_id,link.product_id FROM recipe_catalog.ingredient_products link
             WHERE link.brand_key=$1 AND ${validLinks}
           ), scoped_cost_observations AS MATERIALIZED (
             SELECT o.*,links.ingredient_id FROM cost_observations o
             JOIN links ON links.product_id=o.product_id
             WHERE o.brand_key=$1 AND o.import_id=ANY($2::uuid[]) ${storeFilter}
           ), observations AS (
             SELECT ${snapshotColumns} ${snapshotSource}
             WHERE ${snapshotWindow} AND o.status='eligible' AND ${casePurchase}
             UNION ALL
             SELECT ${snapshotColumns} ${snapshotSource} ${productJoin}
             WHERE ${snapshotWindow} AND o.status<>'eligible' AND ${approvedPackRecoverySql()}
           ), latest_rows AS MATERIALIZED (
             SELECT observation_id,ingredient_id FROM (
               SELECT o.observation_id,o.ingredient_id,
                 dense_rank() OVER (PARTITION BY o.ingredient_id,o.product_id,o.store_id
                   ORDER BY ${preferPast}o.purchase_date DESC) AS latest_date
               FROM observations o
             ) ranked WHERE latest_date=1
           ) `
    : "";
  const pricedRows = snapshot
    ? `FROM latest_rows latest
           JOIN scoped_cost_observations o ON o.id=latest.observation_id AND o.ingredient_id=latest.ingredient_id
           ${purchaseLinks}`
    : `${purchaseSource} ${purchaseLinks}`;
  const result = await db.query<
    MonthlyPurchase & {
      changed_pack?: boolean;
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
    `WITH ${purchaseCtes} ${latestRows} SELECT link.ingredient_id,o.product_id,product.supplier,product.sku,link.mapping_status,
           concat(product.name,' (',product.supplier,' ',product.sku,')') AS product_name,
           COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC') AS purchase_gtin,
           o.raw_data->>'DC Product Desc' AS purchase_description,
           link.source_data->'links'->0->>'ingredientSourceId' AS ingredient_source_id,
           to_char(o.purchase_date,'YYYY-MM') AS month,to_char(o.purchase_date,'YYYY-MM-DD') AS date,o.store_id,o.pack,
           bool_or(${changedReviewedPack}) AS changed_pack, sum(o.spend)::text AS spend,sum(o.cases)::text AS cases,
           link.source_data->'links'->0->>'costingPack' AS costing_pack,
           link.source_data->'links'->0->>'conversionReason' AS conversion_reason,
           -- This reviewed import estimates drained yield for a case of four one-gallon jars.
           CASE WHEN link.brand_key='mooyah'
                     AND link.source_data->'links'->0->>'operationsApproval'='Pending'
                     AND link.source_data->'links'->0->>'pack'=o.pack
                     AND o.pack='4 x 1 GA'
                     AND (link.source_data->'links'->0->'sourceRefs')
                         ? 'gcp-backend/src/scripts/export_mooyah_purchase_conversions.py#jalapeno-gielow-z733-serving-yield-20261023'
                THEN 1 END AS drained_pack_gallons,
           link.source_data->'links'->0->>'matchKind' AS match_kind,
           reviewed.decision AS review_decision
         ${pricedRows}
         LEFT JOIN recipe_catalog.product_match_reviews reviewed ON reviewed.brand_key=link.brand_key
           AND reviewed.ingredient_id=link.ingredient_id AND reviewed.product_id=link.product_id
         ${snapshot ? "WHERE link.ingredient_id=latest.ingredient_id" : purchaseFilters}
         GROUP BY link.ingredient_id,o.product_id,o.purchase_date,o.store_id,o.pack,link.brand_key,link.product_id,product.id,reviewed.decision,COALESCE(NULLIF(o.raw_data->>'UPC',''),NULLIF(o.raw_data->>'Master UPC',''),o.raw_data->>'DC Product UPC'),o.raw_data->>'DC Product Desc'`,
    purchaseParams,
  );
  // The legacy path checks for measurements before dropping excluded stores.
  // If only those stores have usable rows, keep that check (and its effective
  // date) without ever showing their prices. This retry has no roster filter.
  if (!result.rows.length && omittedStores && snapshot?.kind === "current")
    return loadLinkedPurchases(
      brandKey,
      importIds,
      ingredients,
      { kind: "current", date: snapshot.date },
      cutoff,
      db,
    );
  return result.rows.map((row) => {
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
    if (row.changed_pack)
      return {
        ...reviewedRow,
        costing_pack: null,
        conversion_reason: null,
        drained_pack_gallons: undefined,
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
          drained_pack_gallons: conversion.drainedPackGallons,
          ...(conversion.conversionReason.startsWith("Ops confirmed")
            ? { conversion_confirmation: conversion.conversionReason }
            : {}),
        }
      : reviewedRow;
  });
}

async function loadPurchaseSource(
  brandKey: string,
  priceYear: CatalogPriceYear | undefined,
  db: Pick<typeof pool, "query">,
) {
  try {
    const source = await db.query<{
      id: string;
      year: CatalogPriceYear;
      source_file: string | null;
      source_start: string;
      source_end: string;
    }>(
      `SELECT id,year,source_file,to_char(source_start,'YYYY-MM-DD') AS source_start,to_char(source_end,'YYYY-MM-DD') AS source_end
       FROM recipe_catalog.purchase_imports WHERE brand_key=$1 AND status='active'${priceYear === undefined ? "" : " AND year=$2"} ORDER BY year,id`,
      priceYear === undefined ? [brandKey] : [brandKey, priceYear],
    );
    const sources = source.rows.map((imported) => {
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
    if (!sources.length) return null;
    return {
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
  } catch (error) {
    if ((error as { code?: string }).code === "42P01") return null;
    throw error;
  }
}

function pattyIngredient(rows: CostRecipeRow[]) {
  const containsPattyRecipe = rows.some(
    (recipe) =>
      recipe.kind === "menu" && ["213", "593"].includes(recipe.sourceId),
  );
  if (!containsPattyRecipe) return;
  return rows
    .flatMap((recipe) => recipe.components)
    .find((line) => line.ingredientSourceId === "1008" && line.ingredientId)
    ?.ingredientId;
}

async function loadCostPurchases(
  brandKey: string,
  priceSource: PriceSource,
  rows: CostRecipeRow[],
  ingredients: string[],
  snapshot: PurchaseSnapshot | undefined,
  definitionDate: string,
  db: Pick<typeof pool, "query">,
) {
  if (!priceSource) return [];
  try {
    const { importIds } = priceSource;
    const cutoff =
      snapshot && definitionDate < priceSource.end ? definitionDate : null;
    const beef = pattyIngredient(rows);
    const [linked, patties] = await Promise.all([
      loadLinkedPurchases(
        brandKey,
        importIds,
        ingredients,
        snapshot,
        cutoff,
        db,
      ),
      beef
        ? loadScopedPattyPurchases(brandKey, importIds, beef, db).catch(
            (error) => {
              // During a partial schema rollout the ordinary linked purchases still apply.
              if ((error as { code?: string }).code === "42P01") return [];
              throw error;
            },
          )
        : [],
    ]);
    return [...linked, ...patties];
  } catch (error) {
    if ((error as { code?: string }).code === "42P01") return [];
    throw error;
  }
}

type PricePreview = {
  sourceId?: string;
  childIds: string[];
  ingredientIds: string[];
};

function loadPriceGraph(
  brandKey: string,
  db: Pick<typeof pool, "query">,
  {
    recipeId,
    preview,
    measurementSnapshotOn,
    historyDate,
  }: {
    recipeId?: string;
    preview?: PricePreview;
    measurementSnapshotOn?: string;
    historyDate?: string;
  },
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
  const params: (string | string[])[] = [brandKey];
  let rootFilter = "";
  if (historyDate) {
    // Only visible recipes start a history. The recursive edges still include
    // prior formulas, copied recipes and validation-only drink dependencies.
    rootFilter = ` AND r.id IN (${currentRecipesSql(undefined, 2)}
      SELECT id FROM catalog_entries WHERE scheduled_date IS NULL)`;
    params.push(historyDate);
  } else if (preview) {
    rootFilter = " AND r.id=ANY($2::uuid[])";
    params.push([
      ...new Set([
        ...preview.childIds,
        ...(preview.sourceId ? [preview.sourceId] : []),
      ]),
    ]);
  } else if (recipeId) {
    rootFilter = " AND r.id=$2";
    params.push(recipeId);
  }
  // In batch mode keep the originating root through the UNION (including
  // cycle detection), then fetch each shared recipe's definition only once.
  const graphSource = historyDate
    ? "(SELECT id, array_agg(root_id) AS roots FROM graph GROUP BY id)"
    : "graph";
  return db.query<CostRecipeRow & { historyRoots?: string[] }>(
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
     ), graph(${historyDate ? "root_id," : ""}id) AS (
       SELECT ${historyDate ? "r.id," : ""}r.id FROM recipe_catalog.recipes r
       JOIN recipe_catalog.imports i ON i.brand_key=r.brand_key AND i.id=r.source_import_id
       WHERE r.brand_key=$1${rootFilter}
         AND (i.status='active' OR EXISTS (SELECT 1 FROM recipe_catalog.recipe_versions v WHERE v.recipe_id=r.id))
       UNION
       SELECT ${historyDate ? "g.root_id," : ""}edge.sub_recipe_id FROM graph g JOIN (
         SELECT c.recipe_id,c.sub_recipe_id FROM recipe_catalog.recipe_components c
         WHERE c.brand_key=$1 AND c.retired_at IS NULL AND c.sub_recipe_id IS NOT NULL
         UNION
         SELECT recipe_id,sub_recipe_id FROM runtime_drink_dependencies
         UNION
         SELECT v.recipe_id,l.sub_recipe_id FROM recipe_catalog.recipe_versions v
         JOIN recipe_catalog.recipe_version_lines l ON l.version_id=v.id
         WHERE v.brand_key=$1 AND l.sub_recipe_id IS NOT NULL
         UNION
         SELECT copied.id,original.id FROM recipe_catalog.recipes copied
         JOIN recipe_catalog.recipes original ON original.brand_key=copied.brand_key
           AND original.id::text=copied.source_data->>'sourceRecipeId'
         WHERE copied.brand_key=$1
       ) edge ON edge.recipe_id=g.id
     ), latest_run AS (
       SELECT run.id FROM recipe_catalog.cost_runs run JOIN recipe_catalog.imports i
       ON i.brand_key=run.brand_key AND i.id=run.definition_import_id AND i.status='active'
       WHERE run.brand_key=$1 ORDER BY run.created_at DESC,run.id DESC LIMIT 1
     )
     SELECT ${historyDate ? 'g.roots AS "historyRoots",' : ""}r.id,r.brand_key AS "brandKey",r.source_import_id AS "definitionImportId",m.external_id AS "sourceId",r.name,r.kind,
       i.source_system AS "sourceSystem",(i.source_system='dashboard_editor') AS "editorCreated",
       r.source_data->>'sourceRecipeId' AS "originRecipeId",
       ${
         measurementSnapshotOn
           ? `
         r.source_data->>'filename' AS "workbookFile",r.source_data->>'sheet' AS "workbookSheet",
         (SELECT file->>'sha256' FROM jsonb_array_elements(i.source_files) AS file
          WHERE file->>'filename'=r.source_data->>'filename' AND file->>'sheet'=r.source_data->>'sheet'
          LIMIT 1) AS "workbookSha256",`
           : ""
       }
       COALESCE((SELECT v.id FROM recipe_catalog.recipe_versions v WHERE v.brand_key=r.brand_key
         AND v.recipe_id=r.id ORDER BY v.sequence DESC LIMIT 1),r.source_import_id) AS "latestRevision",
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'effectiveDate',v.effective_date::text,'sequence',v.sequence,'baseline',v.is_baseline,'name',v.name,'kind',v.kind,'batchYieldOz',v.batch_yield_oz,'batchYieldFlOz',v.batch_yield_fl_oz,'alternativeIngredientId',v.alternative_ingredient_id, 'alternativeIngredientName',(SELECT a.name FROM recipe_catalog.ingredients a WHERE a.id=v.alternative_ingredient_id AND a.brand_key=v.brand_key),
         'components',COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'id',COALESCE(vl.source_component_id,vl.id),'name',COALESCE(vi.name,vc.name),
           'quantity',COALESCE(vl.quantity::text,vl.quantity_raw),'unit',vl.unit,
           'sourceQuantity',COALESCE(vl.quantity::text,vl.quantity_raw),'sourceUnit',vl.unit,
           'portionConfirmed',vl.portion_confirmed_version_id IS NOT NULL,
           'portionRecordedHere',vl.portion_confirmed_version_id=v.id,
           'purchasePortion', CASE WHEN vl.purchase_ingredient_id IS NOT NULL THEN
             jsonb_build_object('ingredientId',vl.purchase_ingredient_id,'unit',vl.purchase_unit,'quantity',vl.purchase_quantity) END,
           'ingredientId',vl.ingredient_id,'childId',vl.sub_recipe_id,'ingredientSourceId',vm.external_id)
           ORDER BY vl.position) FROM recipe_catalog.recipe_version_lines vl
           LEFT JOIN recipe_catalog.ingredients vi ON vi.brand_key=v.brand_key AND vi.id=vl.ingredient_id
           LEFT JOIN recipe_catalog.imports vis ON vis.brand_key=v.brand_key AND vis.id=vi.source_import_id
           LEFT JOIN recipe_catalog.source_mappings vm ON vm.brand_key=v.brand_key AND vm.ingredient_id=vi.id
             AND vm.source_system=vis.source_system AND vm.entity_kind='ingredient'
           LEFT JOIN recipe_catalog.recipes vc ON vc.brand_key=v.brand_key AND vc.id=vl.sub_recipe_id
           WHERE vl.version_id=v.id),'[]'::jsonb)
       ) ORDER BY v.effective_date DESC,v.sequence DESC)
       FROM recipe_catalog.recipe_versions v WHERE v.brand_key=r.brand_key AND v.recipe_id=r.id),'[]'::jsonb) AS versions,
       COALESCE(cost.source_data->'evidence','{}'::jsonb) AS evidence,
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'id',c.id,'name',COALESCE(ing.name,child.name,'Unavailable input'),
         'quantity',COALESCE(line.quantity::text,c.quantity_raw),'unit',COALESCE(line.unit,c.unit_raw),
         'ingredientId',c.ingredient_id,'childId',c.sub_recipe_id,
         'ingredientSourceId',im.external_id,'sourceQuantity',c.quantity_raw,'sourceUnit',c.unit_raw,
         ${measurementSnapshotOn ? "'workbookRecord',c.source_data," : ""}
         'evidence',COALESCE(line.source_data->'evidence','{}'::jsonb)) ORDER BY c.position,c.id)
       FROM recipe_catalog.recipe_components c
       LEFT JOIN recipe_catalog.ingredients ing ON ing.brand_key=c.brand_key AND ing.id=c.ingredient_id
       LEFT JOIN recipe_catalog.source_mappings im ON im.brand_key=c.brand_key AND im.ingredient_id=c.ingredient_id AND im.entity_kind='ingredient' AND im.source_system=i.source_system
       LEFT JOIN recipe_catalog.recipes child ON child.brand_key=c.brand_key AND child.id=c.sub_recipe_id
       LEFT JOIN recipe_catalog.recipe_cost_lines line ON line.brand_key=c.brand_key AND line.recipe_cost_id=cost.id AND line.component_id=c.id
       WHERE c.brand_key=$1 AND c.recipe_id=r.id AND c.retired_at IS NULL),'[]'::jsonb) AS components
     FROM ${graphSource} g JOIN recipe_catalog.recipes r ON r.id=g.id AND r.brand_key=$1
     JOIN recipe_catalog.imports i ON i.id=r.source_import_id AND i.brand_key=r.brand_key
     JOIN recipe_catalog.source_mappings m ON m.recipe_id=r.id AND m.brand_key=r.brand_key AND m.entity_kind='recipe' AND m.source_system=i.source_system
     LEFT JOIN recipe_catalog.recipe_costs cost ON cost.recipe_id=r.id AND cost.brand_key=r.brand_key
       AND cost.run_id=(SELECT id FROM latest_run) AND cost.location_id='141'`,
    params,
  );
}

function priceInputs(
  savedRows: CostRecipeRow[],
  previewIngredients: string[] = [],
  measurementRows?: ReturnType<typeof costGraphAt>,
) {
  // Review the physical purchase packs for every current ingredient, including
  // count, volume, and workbook-specific portion units.
  const ingredientIds = new Set(previewIngredients);
  const definitions =
    measurementRows ??
    savedRows.flatMap((row) => [row, ...(row.versions ?? [])]);
  for (const definition of definitions) {
    if (definition.alternativeIngredientId)
      ingredientIds.add(definition.alternativeIngredientId);
    for (const line of definition.components) {
      if (line.ingredientId) ingredientIds.add(line.ingredientId);
    }
  }
  const ingredients = [...ingredientIds];
  const batchPrepIds = [
    ...new Set(
      savedRows.flatMap((recipe) =>
        recipe.components.flatMap((line) =>
          line.childId && line.sourceUnit?.trim().toLowerCase() === "batch"
            ? [line.childId]
            : [],
        ),
      ),
    ),
  ];
  return { ingredients, batchPrepIds };
}

function pricedGraph(
  brandKey: string,
  input: {
    savedRows: CostRecipeRow[];
    rows: ReturnType<typeof costGraphAt>;
    purchases: MonthlyPurchase[];
    priceSource: PriceSource;
    definitionDate: string;
    measurements: IngredientMeasurement[];
    conversions: RecipeUnitConversion[];
    prepBatchMeasurements: PrepBatchMeasurement[];
  },
) {
  const {
    savedRows,
    rows,
    priceSource,
    definitionDate,
    measurements,
    conversions,
    prepBatchMeasurements,
  } = input;
  const throughDate = costHistoryThroughDate(
    savedRows,
    measurements,
    definitionDate,
    priceSource?.end,
    conversions,
    prepBatchMeasurements,
  );
  return {
    ...input,
    rows:
      conversions.length || prepBatchMeasurements.length
        ? applyCostMeasurements(
            brandKey,
            rows,
            definitionDate,
            conversions,
            prepBatchMeasurements,
          )
        : rows,
    throughDate,
  };
}

export async function loadRecipePriceContext(
  brandKey: string,
  recipeId: string | undefined,
  priceYear?: CatalogPriceYear,
  preview?: PricePreview,
  snapshot?: PurchaseSnapshot,
  db: Pick<typeof pool, "query"> = pool,
  historyAsOf?: string,
) {
  const measurementSnapshotOn =
    snapshot?.kind === "measurements" ? snapshot.date : undefined;
  const graphQuery = loadPriceGraph(brandKey, db, {
    recipeId,
    preview,
    measurementSnapshotOn,
  });
  // The catalog list can load the graph and active price source together.
  // A single-recipe lookup first checks that the recipe exists.
  const prefetchSource =
    !recipeId && !preview && snapshot?.kind === "current" && db === pool;
  const [{ rows: savedRows }, prefetchedSource] = await Promise.all([
    graphQuery,
    prefetchSource ? loadPurchaseSource(brandKey, priceYear, db) : null,
  ]);
  // A price import may end before an edit takes effect. The current definition
  // uses today's date independently of the last available purchase.
  const today = centralToday();
  const definitionDate =
    snapshot?.date ??
    historyAsOf ??
    (priceYear && `${priceYear}-12-31` < today ? `${priceYear}-12-31` : today);
  const rows = costGraphAt(brandKey, savedRows, definitionDate);
  if (
    !preview &&
    (!rows.length || (recipeId && !rows.some((r) => r.id === recipeId)))
  )
    return null;
  const { ingredients, batchPrepIds } = priceInputs(
    savedRows,
    preview?.ingredientIds,
    measurementSnapshotOn ? rows : undefined,
  );
  const priceSource = prefetchSource
    ? prefetchedSource
    : await loadPurchaseSource(brandKey, priceYear, db);
  const [purchases, conversions, prepBatchMeasurements] = await Promise.all([
    loadCostPurchases(
      brandKey,
      priceSource,
      rows,
      ingredients,
      snapshot,
      definitionDate,
      db,
    ),
    brandKey === "mooyah" && ingredients.length
      ? listRecipeUnitConversions(db, brandKey, ingredients)
      : [],
    listPrepBatchMeasurements(db, brandKey, batchPrepIds),
  ]);
  const measurements = purchases.length
    ? await listIngredientMeasurements(db, brandKey, ingredients)
    : [];
  return pricedGraph(brandKey, {
    savedRows,
    rows,
    purchases,
    priceSource,
    definitionDate,
    measurements,
    conversions,
    prepBatchMeasurements,
  });
}

/** Price the unsaved definition against dated prices without touching the catalog. */
export async function previewCatalogRecipeCost(
  brandKey: string,
  definition: RecipeDefinition,
  effectiveDate: string,
  sourceRecipeId?: string,
  inheritedLines: (RecipeLine | undefined)[] = [],
  sourceMode: "existing" | "duplicate" = "existing",
) {
  const ingredientIds = [
    ...new Set([
      ...definition.lines.flatMap((line) =>
        line.ingredientId ? [line.ingredientId] : [],
      ),
      ...(definition.alternativeIngredientId
        ? [definition.alternativeIngredientId]
        : []),
    ]),
  ];
  const childIds = [
    ...new Set(
      definition.lines.flatMap((line) =>
        line.subRecipeId ? [line.subRecipeId] : [],
      ),
    ),
  ];
  const [{ context }, ingredients] = await Promise.all([
    loadViewerContext(
      brandKey,
      undefined,
      undefined,
      { sourceId: sourceRecipeId, childIds, ingredientIds },
      { kind: "current", date: effectiveDate },
    ),
    ingredientIds.length
      ? pool.query<{ id: string; name: string; sourceId: string | null }>(
          `SELECT i.id,i.name,m.external_id AS "sourceId" FROM recipe_catalog.ingredients i
       JOIN recipe_catalog.imports imported ON imported.brand_key=i.brand_key AND imported.id=i.source_import_id
       LEFT JOIN recipe_catalog.source_mappings m ON m.brand_key=i.brand_key AND m.ingredient_id=i.id
         AND m.entity_kind='ingredient' AND m.source_system=imported.source_system
       WHERE i.brand_key=$1 AND i.id=ANY($2::uuid[])`,
          [brandKey, ingredientIds],
        )
      : Promise.resolve({ rows: [] }),
  ]);
  if (!context) throw new Error("Recipe preview context unavailable");
  const ingredientMap = new Map(ingredients.rows.map((i) => [i.id, i]));
  const graph = new Map(context.savedRows.map((r) => [r.id, r]));
  const rootId = sourceRecipeId ?? "recipe-preview";
  const original = graph.get(rootId);
  const components: HistoryComponent[] = definition.lines.map((line, index) => {
    const ingredient = line.ingredientId
      ? ingredientMap.get(line.ingredientId)
      : null;
    const child = line.subRecipeId ? graph.get(line.subRecipeId) : null;
    return {
      id: line.sourceComponentId ?? `preview-line-${index + 1}`,
      name: ingredient?.name ?? child?.name ?? "Unavailable input",
      ingredientId: line.ingredientId,
      ingredientSourceId: ingredient?.sourceId,
      childId: line.subRecipeId,
      quantity: line.quantity === null ? null : String(line.quantity),
      unit: line.unit,
      sourceQuantity: line.quantity === null ? null : String(line.quantity),
      sourceUnit: line.unit,
      portionConfirmed: Boolean(
        inheritedLines[index]?.portionConfirmationRevision,
      ),
      purchasePortion: inheritedLines[index]?.purchasePortion,
    };
  });
  const previewVersion: CostVersion = {
    sequence: Infinity,
    effectiveDate,
    baseline: false,
    name: definition.name,
    kind: definition.kind,
    batchYieldOz: definition.batchYieldOz,
    alternativeIngredientId: definition.alternativeIngredientId,
    alternativeIngredientName: ingredientMap.get(
      definition.alternativeIngredientId ?? "",
    )?.name,
    batchYieldFlOz: definition.batchYieldFlOz ?? null,
    components,
  };
  graph.set(rootId, {
    ...(original ?? {
      id: rootId,
      sourceId: rootId,
      name: definition.name,
      kind: definition.kind,
      components: [],
    }),
    // A historical draft can use a later measurement of the same workbook
    // line. A duplicate starts its own history with the copied definition.
    versions: [
      ...(sourceMode === "existing"
        ? (original?.versions ?? []).filter(
            (version) =>
              !version.baseline && version.effectiveDate > effectiveDate,
          )
        : []),
      previewVersion,
    ],
  });
  const rows = costGraphAt(
    brandKey,
    [...graph.values()],
    effectiveDate,
    context.conversions,
    context.prepBatchMeasurements,
  );
  const summary = calculateRecipeCostHistory(
    rootId,
    rows,
    context.purchases,
    context.priceSource !== null,
    {
      summaryOnly: true,
      measurements: context.measurements,
      includeMeasurementOptions: true,
      throughDate: effectiveDate,
      sourceStart: context.priceSource?.start,
      sourceEnd:
        context.priceSource?.end && context.priceSource.end < effectiveDate
          ? context.priceSource.end
          : effectiveDate,
    },
  ).histories[0].summary;
  const names = new Map(
    rows.find((r) => r.id === rootId)!.components.map((c) => [c.id, c.name]),
  );
  return {
    knownSubtotal: summary.knownSubtotal,
    total: summary.total,
    pendingCount: Math.max(0, summary.requiredInputs - summary.pricedInputs),
    lines: summary.componentCosts.map((line) => ({
      componentId: line.componentId,
      name: names.get(line.componentId) ?? "Ingredient",
      cost: line.cost,
      knownSubtotal: line.knownSubtotal,
      priceStart: line.priceStart,
      priceEnd: line.priceEnd,
      missingReason: line.missingReason,
      ...(line.portionReview && { portionReview: line.portionReview }),
      ...(line.portionReviews && { portionReviews: line.portionReviews }),
      measurementOptions: line.measurementOptions ?? [],
      ingredientPrices: summary.lines
        .filter((part) => part.componentId === line.componentId)
        .map(({ ingredientId, name, priceStart, priceEnd }) => ({
          ingredientId,
          name,
          priceStart,
          priceEnd,
        })),
    })),
  };
}

type CalculatedHistory = ReturnType<typeof calculateRecipeCostHistory>;
type PriceSource = Awaited<ReturnType<typeof loadPurchaseSource>>;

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

type PriceContext = NonNullable<
  Awaited<ReturnType<typeof loadRecipePriceContext>>
>;

export async function loadViewerContext(
  ...args: Parameters<typeof loadRecipePriceContext>
) {
  const [brand, recipeId, , preview, snapshot, db = pool] = args;
  // Only narrow the current viewer list. Admin flag checks and previews must
  // retain the original purchase scope, as must individual recipe histories.
  let roster = null;
  if (
    brand === "mooyah" &&
    !recipeId &&
    !preview &&
    snapshot?.kind === "current"
  ) {
    roster = await loadViewerStoreRoster(brand, db);
    if (roster) args[4] = { ...snapshot, viewerRoster: roster };
  }
  const context = await loadRecipePriceContext(...args);
  if (!roster && (context || !recipeId))
    roster = await loadViewerStoreRoster(brand, db);
  if (context && roster)
    context.purchases = roster.purchases(context.purchases);
  return { context, roster };
}

function recipeCostDetails(
  brand: string,
  recipeId: string,
  context: PriceContext,
  priceYear: CatalogPriceYear | undefined,
  skipMonths: boolean,
  roster: Awaited<ReturnType<typeof loadViewerStoreRoster>>,
) {
  return {
    ...datedCostHistory(
      brand,
      recipeId,
      context.savedRows,
      context.rows,
      context.purchases,
      context.priceSource !== null,
      context.definitionDate,
      {
        year: priceYear,
        measurements: context.measurements,
        conversions: context.conversions,
        prepBatchMeasurements: context.prepBatchMeasurements,
        throughDate: context.throughDate,
        sourceStart: context.priceSource?.start,
        sourceEnd: context.priceSource?.end,
        skipMonths,
        storeIds: roster?.costLocations.map((s) => s.locationId),
      },
    ),
    priceSource: context.priceSource,
    definitionDate: context.definitionDate,
    costLocations: roster?.costLocations,
    runtimeComponents: runtimeFountainDrinkComponents(
      context.rows.find((recipe) => recipe.id === recipeId),
      context.rows,
    ),
  };
}

/** The caller supplies one consistent read transaction for the entire build.
 * Keep only visible purchases and yield one recipe at a time so the caller
 * can project and store the chart without retaining the full catalog history. */
export async function* catalogCostHistories(
  brand: string,
  definitionDate: string,
  db: Pick<typeof pool, "query">,
): AsyncGenerator<{
  recipeId: string;
  history: ReturnType<typeof recipeCostDetails>;
}> {
  const priceSource = await loadPurchaseSource(brand, undefined, db);
  if (!priceSource) throw new Error("No active recipe purchase source");
  const roster = await loadViewerStoreRoster(brand, db);
  if (!roster?.costLocations.length)
    throw new Error("No recipe pricing stores");
  const graph = await loadPriceGraph(brand, db, {
    historyDate: definitionDate,
  });
  const dependencies = new Map<string, CostRecipeRow[]>();
  for (const { historyRoots, ...row } of graph.rows) {
    if (!historyRoots?.length) throw new Error("Missing recipe history roots");
    for (const root of historyRoots) {
      const members = dependencies.get(root) ?? [];
      members.push(row);
      dependencies.set(root, members);
    }
  }
  if (!dependencies.size) throw new Error("No visible recipes");

  const all = priceInputs(graph.rows);
  const conversions = await listRecipeUnitConversions(
    db,
    brand,
    all.ingredients,
  );
  const batches = await listPrepBatchMeasurements(db, brand, all.batchPrepIds);
  const measurements = await listIngredientMeasurements(
    db,
    brand,
    all.ingredients,
  );
  const byIngredient = new Map<string, MonthlyPurchase[]>();
  // Bound peak memory for invoice evidence while keeping the number of
  // history queries independent of the number of recipes sharing an input.
  const batchSize = Math.max(40, Math.ceil(all.ingredients.length / 5));
  for (let i = 0; i < all.ingredients.length; i += batchSize) {
    const linked = await loadLinkedPurchases(
      brand,
      priceSource.importIds,
      all.ingredients.slice(i, i + batchSize),
      undefined,
      null,
      db,
    );
    for (const row of linked) {
      // An empty bucket still counts as evidence for measurements. The live
      // path makes this decision before filtering out nonparticipating stores.
      const bucket = byIngredient.get(row.ingredient_id) ?? [];
      byIngredient.set(row.ingredient_id, bucket);
      const store = roster.resolve(row.store_id);
      if (store) bucket.push({ ...row, store_id: store });
    }
  }
  const pattyRows = new Map<string, MonthlyPurchase[]>();
  for (const [recipeId, savedRows] of dependencies) {
    // Unrelated recipe edits or measurements must never advance this
    // recipe's cutoff or introduce additional monthly formula boundaries.
    const rows = costGraphAt(brand, savedRows, definitionDate);
    if (!rows.some((row) => row.id === recipeId))
      throw new Error("Missing current recipe definition");
    const { ingredients, batchPrepIds } = priceInputs(savedRows);
    const purchases = ingredients.flatMap((id) => byIngredient.get(id) ?? []);
    const beef = pattyIngredient(rows);
    let hasPurchases = ingredients.some((id) => byIngredient.has(id));
    if (beef) {
      if (!pattyRows.has(beef))
        pattyRows.set(
          beef,
          await loadScopedPattyPurchases(
            brand,
            priceSource.importIds,
            beef,
            db,
          ),
        );
      const extra = pattyRows.get(beef)!;
      if (extra.length) {
        hasPurchases = true;
        purchases.push(...roster.purchases(extra));
      }
    }
    const context = pricedGraph(brand, {
      savedRows,
      rows,
      purchases,
      priceSource,
      definitionDate,
      measurements: hasPurchases
        ? measurements.filter((m) => ingredients.includes(m.ingredientId))
        : [],
      conversions: conversions.filter((c) =>
        ingredients.includes(c.ingredientId),
      ),
      prepBatchMeasurements: batches.filter((m) =>
        batchPrepIds.includes(m.prepId),
      ),
    });
    yield {
      recipeId,
      history: recipeCostDetails(
        brand,
        recipeId,
        context,
        undefined,
        false,
        roster,
      ),
    };
  }
}

export async function getCatalogRecipeCostHistory(
  brand: string,
  recipeId: string,
  priceYear?: CatalogPriceYear,
  asOf?: string,
) {
  const { context, roster } = await loadViewerContext(
    brand,
    recipeId,
    priceYear,
    undefined,
    undefined,
    pool,
    asOf,
  );
  return (
    context &&
    recipeCostDetails(brand, recipeId, context, priceYear, false, roster)
  );
}

/** Opening one recipe needs a current price for each store and its directly referenced prep batches. */
export async function getCatalogRecipeCurrentCost(
  brand: string,
  recipeId: string,
  priceYear?: CatalogPriceYear,
  locationId?: string,
  asOf?: string,
) {
  const { context, roster } = await loadViewerContext(
    brand,
    recipeId,
    priceYear,
    undefined,
    { kind: "current", date: asOf },
  );
  if (!context) return null;
  const details = recipeCostDetails(
    brand,
    recipeId,
    context,
    priceYear,
    true,
    roster,
  );
  const root = context.rows.find((recipe) => recipe.id === recipeId)!;
  const childIds = new Set(
    root.components.flatMap((line) => (line.childId ? [line.childId] : [])),
  );
  const childPrepCosts = context.rows
    .filter(
      (child) => childIds.has(child.id) && child.kind === "prep" && !locationId,
    )
    .map((child) => ({
      recipeId: child.id,
      recipeType: "prep" as const,
      cost: latestCatalogCost(
        currentRecipeSummary(context, child.id, null, priceYear),
        context.priceSource,
      ),
    }));
  return {
    ...details,
    selectedLocationId: roster
      ? roster.resolve(locationId)
      : (locationId ?? null),
    childPrepCosts,
    batchYield: {
      batchYieldOz: root.batchYieldOz ?? null,
      batchYieldFlOz: root.batchYieldFlOz ?? null,
    },
  };
}

export function currentRecipeSummary(
  context: PriceContext,
  recipeId: string,
  storeId: string | null,
  priceYear?: CatalogPriceYear,
) {
  return calculateRecipeCostHistory(
    recipeId,
    context.rows,
    context.purchases,
    context.priceSource !== null,
    {
      summaryOnly: true,
      measurements: context.measurements,
      throughDate: context.throughDate,
      storeId,
      year: priceYear,
      sourceStart: context.priceSource?.start,
      sourceEnd: context.priceSource?.end,
    },
  );
}

/** Batch load definitions and the selected year's purchases once per list. */
export async function getCatalogLatestRecipeCosts(
  brandKey: string,
  locationId?: string,
  priceYear?: CatalogPriceYear,
  asOf?: string,
) {
  const { context, roster } = await loadViewerContext(
    brandKey,
    undefined,
    priceYear,
    undefined,
    brandKey === "mooyah" ? { kind: "current", date: asOf } : undefined,
  );
  return summarizeCatalogPrices({ context, roster }, locationId, priceYear);
}

export function summarizeCatalogPrices(
  { context, roster }: Awaited<ReturnType<typeof loadViewerContext>>,
  locationId?: string,
  priceYear?: CatalogPriceYear,
) {
  const costs = new Map<
    string,
    NonNullable<ReturnType<typeof latestCatalogCost>>
  >();
  const componentCounts = new Map<string, number>();
  const selectedLocationId = roster
    ? roster.resolve(locationId)
    : (locationId ?? null);
  if (!context)
    return {
      costs,
      componentCounts,
      costLocations: roster?.costLocations ?? [],
      selectedLocationId,
      priceYear: priceYear ?? null,
      asOf: null,
      sourceStart: null,
      sourceEnd: null,
    };
  for (const recipe of context.rows) {
    componentCounts.set(recipe.id, recipe.components.length);
    const history = currentRecipeSummary(
      context,
      recipe.id,
      selectedLocationId,
      priceYear,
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
    asOf: context.throughDate ?? null,
    sourceStart: context.priceSource?.start ?? null,
    sourceEnd: context.priceSource?.end ?? null,
    costLocations:
      roster?.costLocations ??
      stores.map((locationId) => ({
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
  asOf?: string,
) {
  const { context, roster } = await loadViewerContext(
    brandKey,
    undefined,
    undefined,
    undefined,
    asOf ? { kind: "current", date: asOf } : undefined,
  );
  const prices = new Map<
    string,
    {
      complete: boolean;
      total: number | null;
      knownSubtotal: number | null;
      componentCosts: ReturnType<
        typeof currentRecipeSummary
      >["histories"][number]["summary"]["componentCosts"];
      assumptions: string[];
      opsConfirmations: string[];
    }
  >();
  if (context)
    for (const recipeId of new Set(recipeIds)) {
      if (!context.rows.some((recipe) => recipe.id === recipeId)) continue;
      const history = currentRecipeSummary(
        context,
        recipeId,
        roster
          ? roster.resolve(purchasingLocationId)
          : (purchasingLocationId ?? null),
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
    asOf: context?.throughDate ?? null,
    purchaseStart: context?.priceSource?.start ?? null,
    purchaseEnd: context?.priceSource?.end ?? null,
  };
}
