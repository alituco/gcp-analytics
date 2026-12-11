import type { PoolClient } from "pg";
import {
  prepFormulationKey,
  resolvedBatchYield,
  type BatchYield,
} from "./costing/prepYieldTimeline";
import { physicalQuantity } from "./costing/recipeCostHistory";
import { workbookPrepYieldUnit } from "./rules/recipes/prepMeasurementUnit";
import { workbookPrepVolumeYield } from "./rules/recipes/workbookPrepVolumeYield";

type PortionUnit = "ea" | "fl oz" | null;
export type MeasuredPortionUnit = "ea" | "fl oz" | "oz" | "lb";

export function portionReviewUnits(
  fixed: PortionUnit | undefined,
  suggestedUnit?: string | null,
  weightYield = false,
): MeasuredPortionUnit[] {
  if (fixed) return [fixed];
  if (weightYield) return ["oz", "lb"];
  return physicalQuantity(1, suggestedUnit ?? null)?.unit === "fl oz"
    ? ["fl oz", "oz", "lb"]
    : ["oz", "lb", "fl oz"];
}

type IngredientRow = {
  id: string;
  name: string;
  sourceSystem: string;
  baseUnit: string | null;
  category: string | null;
  recipeUnits: (string | null)[];
};
type PrepInput = Parameters<typeof prepFormulationKey>[1][number] &
  Parameters<typeof workbookPrepVolumeYield>[1][number];
type PrepVersion = BatchYield & {
  effectiveDate: string;
  sequence: number;
  kind: string;
  inputs: PrepInput[];
};
type PrepRow = {
  id: string;
  name: string;
  sourceId: string | null;
  workbookInputs: PrepInput[];
  versions: PrepVersion[];
};

function ingredientPortionUnit(ingredient: IngredientRow): PortionUnit {
  const each = (unit: string | null) =>
    physicalQuantity(1, unit)?.unit === "each";
  if (
    ingredient.sourceSystem === "mooyah_workbook" &&
    each(ingredient.baseUnit) &&
    ingredient.recipeUnits.every(each)
  )
    return "ea";
  const volume = (unit: string | null) =>
    physicalQuantity(1, unit)?.unit === "fl oz";
  // Use actual recipe portions first. Ketchup, for example, uses a weight
  // inventory unit but every workbook recipe portions it in fluid ounces.
  if (ingredient.recipeUnits.length)
    return ingredient.recipeUnits.every(volume) ? "fl oz" : null;
  // For unused catalog items, a volume base in a food category is evidence.
  // Beverage cups, bottled retail drinks, and cleaning supplies also appear in this catalog.
  if (
    ingredient.category &&
    [
      "BEVERAGE",
      "DAIRY",
      "FOOD - OTHER",
      "OILS & SHORTENING",
      "PRODUCE",
    ].includes(ingredient.category) &&
    volume(ingredient.baseUnit)
  )
    return "fl oz";
  return null;
}

/** Choices and writes resolve the same catalog evidence on the recipe's effective date. */
export async function recipePortionChoices(
  db: Pick<PoolClient, "query">,
  brand: string,
  date: string,
  targets?: { ingredients: string[]; recipes: string[] },
) {
  const {
    rows: [result],
  } = await db.query<{
    ingredients: IngredientRow[];
    preps: PrepRow[];
    menuItems: { id: string; name: string }[];
  }>(
    `WITH versions AS (SELECT * FROM recipe_catalog.effective_recipe_versions($1,$2::date)),
       recipe_units AS (
         SELECT c.ingredient_id,array_agg(DISTINCT c.unit_raw) AS units
         FROM recipe_catalog.recipe_components c JOIN recipe_catalog.imports imp ON imp.id=c.source_import_id
         WHERE c.brand_key=$1 AND c.retired_at IS NULL AND c.ingredient_id IS NOT NULL
           AND imp.source_system='mooyah_workbook' AND imp.status='active'
           AND ($3::uuid[] IS NULL OR c.ingredient_id=ANY($3)) GROUP BY c.ingredient_id
       ), ingredients AS (
         SELECT i.id,i.name,imp.source_system AS "sourceSystem",i.category,i.base_unit AS "baseUnit",
                COALESCE(u.units,'{}') AS "recipeUnits"
         FROM recipe_catalog.ingredients i JOIN recipe_catalog.imports imp ON imp.id=i.source_import_id
         LEFT JOIN recipe_units u ON u.ingredient_id=i.id
         WHERE i.brand_key=$1 AND imp.status='active' AND ($3::uuid[] IS NULL OR i.id=ANY($3))
       ), menu_items AS (
         SELECT r.id,COALESCE(v.name,r.name) AS name
         FROM recipe_catalog.recipes r JOIN recipe_catalog.imports imp ON imp.id=r.source_import_id
         LEFT JOIN versions v ON v.recipe_id=r.id
         WHERE r.brand_key=$1 AND COALESCE(v.kind,r.kind)='menu' AND ($4::uuid[] IS NULL OR r.id=ANY($4))
           AND (v.id IS NOT NULL OR (imp.status='active' AND imp.source_system<>'dashboard_editor'))
       ), preps AS (
         SELECT r.id,COALESCE(v.name,r.name) AS name,rm.external_id AS "sourceId",
                COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'ingredientId',c.ingredient_id,'subRecipeId',c.sub_recipe_id,'ingredientSourceId',im.external_id,
                    'quantity',COALESCE(c.quantity::text,c.quantity_raw),'unit',c.unit_raw))
                  FROM recipe_catalog.recipe_components c
                  LEFT JOIN recipe_catalog.source_mappings im ON im.brand_key=c.brand_key AND im.ingredient_id=c.ingredient_id
                    AND im.entity_kind='ingredient' AND im.source_system='mooyah_workbook'
                  WHERE v.id IS NULL AND c.brand_key=r.brand_key AND c.recipe_id=r.id AND c.retired_at IS NULL),'[]') AS "workbookInputs",
                COALESCE((SELECT jsonb_agg(jsonb_build_object(
                    'sequence',rev.sequence,'effectiveDate',rev.effective_date::text,'kind',rev.kind,
                    'batchYieldOz',rev.batch_yield_oz,'batchYieldFlOz',rev.batch_yield_fl_oz,'alternativeIngredientId',rev.alternative_ingredient_id,
                    'inputs',COALESCE((SELECT jsonb_agg(jsonb_build_object('ingredientId',vl.ingredient_id,
                          'subRecipeId',vl.sub_recipe_id,'ingredientSourceId',im.external_id,
                          'quantity',COALESCE(vl.quantity::text,vl.quantity_raw),'unit',vl.unit,
                          'purchasePortion', CASE WHEN vl.purchase_ingredient_id IS NOT NULL THEN jsonb_build_object(
                             'ingredientId',vl.purchase_ingredient_id,'quantity',vl.purchase_quantity,'unit',vl.purchase_unit) END))
                       FROM recipe_catalog.recipe_version_lines vl
                       LEFT JOIN recipe_catalog.source_mappings im ON im.brand_key=vl.brand_key AND im.ingredient_id=vl.ingredient_id
                         AND im.entity_kind='ingredient' AND im.source_system='mooyah_workbook'
                       WHERE vl.version_id=rev.id),'[]'))
                    ORDER BY rev.effective_date DESC,rev.sequence DESC)
                  FROM recipe_catalog.recipe_versions rev
                  WHERE rev.brand_key=r.brand_key AND rev.recipe_id=r.id),'[]') AS versions
         FROM recipe_catalog.recipes r JOIN recipe_catalog.imports imp ON imp.id=r.source_import_id
         LEFT JOIN versions v ON v.recipe_id=r.id
         LEFT JOIN recipe_catalog.source_mappings rm ON rm.brand_key=r.brand_key AND rm.entity_kind='recipe'
           AND rm.source_system='mooyah_workbook' AND rm.recipe_id::text=COALESCE(r.source_data->>'sourceRecipeId',r.id::text)
         WHERE r.brand_key=$1 AND COALESCE(v.kind,r.kind)='prep' AND ($4::uuid[] IS NULL OR r.id=ANY($4))
           AND (v.id IS NOT NULL OR (imp.status='active' AND imp.source_system<>'dashboard_editor'))
       )
     SELECT COALESCE((SELECT jsonb_agg(i ORDER BY i.name,i.id) FROM ingredients i),'[]') AS ingredients,
            COALESCE((SELECT jsonb_agg(p ORDER BY p.name,p.id) FROM preps p),'[]') AS preps,
            COALESCE((SELECT jsonb_agg(m ORDER BY m.name,m.id) FROM menu_items m),'[]') AS "menuItems"`,
    [brand, date, targets?.ingredients ?? null, targets?.recipes ?? null],
  );
  return {
    ingredients: result.ingredients.map((row) => ({
      id: row.id,
      name: row.name,
      portionUnit: ingredientPortionUnit(row),
    })),
    menuItems: result.menuItems.map((row) => ({
      ...row,
      portionUnit: "ea" as const,
    })),
    preps: result.preps.map((row) => {
      let timeline = row.versions;
      let selected = timeline.find((v) => v.effectiveDate <= date);
      if (!selected) {
        selected = {
          effectiveDate: "-infinity",
          sequence: -Infinity,
          kind: "prep",
          inputs: row.workbookInputs,
          batchYieldOz: null,
          batchYieldFlOz: null,
        };
        timeline = [...timeline, selected];
      }
      const measured =
        brand === "mooyah"
          ? resolvedBatchYield(
              timeline,
              selected,
              (v) => v.effectiveDate,
              (v) => v,
              (v) => prepFormulationKey(v.kind, v.inputs),
              (v) => v.sequence,
            )
          : selected;
      const preferredUnit = workbookPrepYieldUnit(brand, row.sourceId);
      const yieldUnit = measured.batchYieldOz == null ? preferredUnit : null;
      const batchVolumeFlOz =
        measured.batchYieldFlOz ??
        (measured.batchYieldOz === null
          ? (workbookPrepVolumeYield(row.sourceId, selected.inputs)?.flOz ??
            null)
          : null);
      return {
        id: row.id,
        name: row.name,
        portionUnit: yieldUnit ?? (batchVolumeFlOz ? ("fl oz" as const) : null),
        ...(yieldUnit && { yieldUnit }),
        batchVolumeFlOz,
        ...(measured.batchYieldOz != null
          ? { batchWeightOz: measured.batchYieldOz }
          : {}),
      };
    }),
  };
}
