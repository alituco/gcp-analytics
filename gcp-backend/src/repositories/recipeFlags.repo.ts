import { createHash } from "node:crypto";
import { recipeServingGroups } from "../services/recipeCatalog/costing/recipeServingGroups";
import {
  confirmMenuServingInTransaction,
  RecipeVersionError,
} from "../services/recipeCatalog/recipeVersions";
import type { PoolClient } from "pg";
import { pool } from "../config/db";
import {
  collectRecipeFlags,
  workbookLine,
} from "../services/recipeCatalog/costing/recipeFlags";
import { recipePortionChoices } from "../services/recipeCatalog/recipePortions";
import { isPrepBatchReviewUnit } from "../services/recipeCatalog/prepBatchMeasurements";
import { loadRecipePriceContext } from "./recipeCatalogCostHistory.repo";

export async function listRecipeFlags(
  brand: string,
  date: string,
  db: Pick<PoolClient, "query"> = pool,
) {
  const [context, choices] = await Promise.all([
    loadRecipePriceContext(
      brand,
      undefined,
      undefined,
      undefined,
      {
        kind: "measurements",
        date,
      },
      db,
    ),
    recipePortionChoices(db, brand, date),
  ]);
  if (!context) return [];
  return collectRecipeFlags(
    brand,
    date,
    context.savedRows,
    context.rows,
    choices,
    context.purchases,
    context.measurements,
    context.priceSource,
  );
}

type FlagAnswer = {
  id: string;
  questionId: string;
  category: "portion" | "yield" | "unit" | "weight";
  name: string;
  answer: string;
  effectiveDate: string;
  recipeId: string | null;
  ingredientId: string | null;
  componentId: string | null;
  memberIds: string[];
};

// Reading recorded measurements is independent of the open queue. A version can
// carry an answer forward unchanged; include the version that actually recorded it.
export async function listFlagAnswers(
  brand: string,
  through: string | null = null,
) {
  const { rows } = await pool.query<FlagAnswer>(
    `WITH answers AS (
       SELECT 'ingredient:' || m.sequence AS id, 'weight' AS category, i.name,
         trim_scale(m.weight_oz)::text || ' oz per ' || CASE m.purchase_unit WHEN 'fl_oz' THEN 'fl oz' ELSE 'item' END
           || ' · ' || p.name || ' (' || p.supplier || ' ' || p.sku || ')' AS answer,
         m.effective_date, NULL::uuid AS recipe_id, m.ingredient_id,
         NULL::uuid AS component_id, ARRAY[]::text[] AS member_ids,
         'product_measurement:' || m.ingredient_id || ':' || m.product_id || ':' || m.purchase_unit AS question_id, m.recorded_at
       FROM recipe_catalog.ingredient_measurements m
       JOIN recipe_catalog.ingredients i ON (i.brand_key,i.id)=(m.brand_key,m.ingredient_id)
       JOIN recipe_catalog.products p ON (p.brand_key,p.id)=(m.brand_key,m.product_id)
       WHERE m.brand_key=$1
       UNION ALL
       SELECT 'conversion:' || c.ingredient_id || ':' || c.source_unit || ':' || c.review_kind || ':' || c.effective_date || ':' || c.review_revision,
         CASE WHEN c.source_unit='ea' AND c.purchase_unit='oz' THEN 'weight' ELSE 'unit' END, i.name,
         trim_scale(c.quantity)::text || ' ' || c.purchase_unit || ' per workbook ' || c.source_unit,
         c.effective_date,NULL,c.ingredient_id,NULL,ARRAY(SELECT jsonb_object_keys(c.reviewed_members)),
         CASE WHEN EXISTS (SELECT 1 FROM jsonb_each(c.reviewed_members) m WHERE m.value->>'rule'='workbook-ounce-basis/v1')
           THEN 'workbook_oz:' || c.ingredient_id ELSE
           (CASE WHEN c.review_kind='workbook_unit' THEN 'workbook_unit:' ELSE 'portion_group:' END) ||
           c.ingredient_id || ':' || c.source_unit || ':' || c.purchase_unit END, c.recorded_at
       FROM recipe_catalog.recipe_unit_conversions c
       JOIN recipe_catalog.ingredients i ON (i.brand_key,i.id)=(c.brand_key,c.ingredient_id)
       WHERE c.brand_key=$1
       UNION ALL
       SELECT 'batch:' || m.prep_id || ':' || m.effective_date || ':' || m.review_revision,'portion',r.name,
         trim_scale(m.quantity)::text || ' ' || m.unit || ' per workbook Batch',
         m.effective_date,m.prep_id,NULL,NULL,ARRAY(SELECT jsonb_object_keys(m.reviewed_members)), 'prep_batch:' || m.prep_id, m.recorded_at
       FROM recipe_catalog.prep_batch_measurements m
       JOIN recipe_catalog.recipes r ON (r.brand_key,r.id)=(m.brand_key,m.prep_id)
       WHERE m.brand_key=$1
       UNION ALL
       SELECT 'portion:' || l.id, CASE WHEN l.purchase_quantity IS NOT NULL THEN 'unit' ELSE 'portion' END,COALESCE(i.name,r.name),
         trim_scale(COALESCE(l.purchase_quantity,l.quantity))::text || ' ' || COALESCE(l.purchase_unit,l.unit) || ' in ' || v.name,
         v.effective_date,v.recipe_id,COALESCE(l.purchase_ingredient_id,l.ingredient_id),l.source_component_id,
         CASE WHEN l.sub_recipe_id IS NULL THEN ARRAY[]::text[] ELSE ARRAY[l.sub_recipe_id::text] END,
         'portion:' || v.recipe_id || ':' || COALESCE(l.source_component_id,l.id), v.recorded_at
       FROM recipe_catalog.recipe_version_lines l
       JOIN recipe_catalog.recipe_versions v ON (v.brand_key,v.id)=(l.brand_key,l.version_id)
       LEFT JOIN recipe_catalog.ingredients i ON (i.brand_key,i.id)=(l.brand_key,COALESCE(l.purchase_ingredient_id,l.ingredient_id))
       LEFT JOIN recipe_catalog.recipes r ON (r.brand_key,r.id)=(l.brand_key,l.sub_recipe_id)
       WHERE l.brand_key=$1 AND l.portion_confirmed_version_id=l.version_id
       UNION ALL
       SELECT 'yield:' || v.id,'yield',v.name,
         trim_scale(COALESCE(v.batch_yield_oz,v.batch_yield_fl_oz))::text ||
           CASE WHEN v.batch_yield_oz IS NULL THEN ' fl oz per batch' ELSE ' oz per batch' END,
         v.effective_date,v.recipe_id,NULL,NULL,ARRAY[]::text[], 'prep_yield:' || v.recipe_id, v.recorded_at
       FROM recipe_catalog.recipe_versions v
       LEFT JOIN recipe_catalog.recipe_versions prior ON (prior.brand_key,prior.id)=(v.brand_key,v.replaced_version_id)
       WHERE v.brand_key=$1 AND NOT v.is_baseline AND v.kind='prep'
         AND COALESCE(v.batch_yield_oz,v.batch_yield_fl_oz) IS NOT NULL
         AND (v.batch_yield_oz,v.batch_yield_fl_oz) IS DISTINCT FROM (prior.batch_yield_oz,prior.batch_yield_fl_oz)
     )
     SELECT id,question_id AS "questionId",category,name,answer,to_char(effective_date,'YYYY-MM-DD') AS "effectiveDate",
       recipe_id AS "recipeId",ingredient_id AS "ingredientId",component_id AS "componentId",member_ids AS "memberIds"
     FROM answers WHERE answer IS NOT NULL AND ($2::date IS NULL OR effective_date <= $2::date) ORDER BY effective_date DESC,recorded_at DESC,name,id`,
    [brand, through],
  );
  return rows;
}

export async function saveRecipePortionGroup(
  flagId: string,
  date: string,
  expectedRevision: string,
  quantity: number,
  actorId: number,
  prepUnit?: "fl oz" | "oz",
  workbookReview?: "measurement",
) {
  const batch = flagId.startsWith("prep_batch:");
  const ounce = flagId.startsWith("workbook_oz:");
  const label = flagId.startsWith("workbook_unit:") || ounce;
  if (workbookReview && (!label || ounce))
    throw new RecipeVersionError(400, "Reopen the workbook unit review.");
  const confirmLabel = label && !workbookReview;
  if (confirmLabel && quantity !== 1)
    throw new RecipeVersionError(400, "Confirm the workbook unit as shown.");
  if ((batch || ounce) && !isPrepBatchReviewUnit(prepUnit)) {
    throw new RecipeVersionError(
      400,
      "Measure one workbook Batch in oz or fl oz.",
    );
  }
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new RecipeVersionError(
      400,
      "Enter a positive measurement for one unit.",
    );
  }
  const brand = "mooyah";
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // The same lock serializes source imports and recipe edits. Rebuild the group's
    // membership, purchase dimension and revisions under the lock before approving it.
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `recipe_catalog:${brand}:mooyah_workbook`,
    ]);
    const [, target, from, to] = flagId.split(":");
    const sourceUnit = ounce ? "oz" : from;
    const purchaseUnit = ounce ? prepUnit : to;
    const values = batch
      ? [brand, target, date, expectedRevision, quantity, prepUnit]
      : [
          brand,
          target,
          sourceUnit,
          date,
          expectedRevision,
          quantity,
          purchaseUnit,
          confirmLabel ? "workbook_unit" : "measurement",
        ];
    const {
      rows: [prior],
    } = await db.query<{ same: boolean }>(
      batch
        ? `SELECT quantity=$5 AND unit=$6 AS same
           FROM recipe_catalog.prep_batch_measurements
           WHERE brand_key=$1 AND prep_id=$2 AND effective_date=$3::date AND review_revision=$4`
        : `SELECT review_revision=$5 AND quantity=$6 AND purchase_unit=$7 AS same
           FROM recipe_catalog.recipe_unit_conversions WHERE brand_key=$1 AND ingredient_id=$2
             AND source_unit=$3 AND effective_date=$4::date AND review_kind=$8 AND review_revision=$5`,
      values,
    );
    if (prior?.same) {
      await db.query("COMMIT");
      return { saved: true };
    }
    if (!prior) {
      const flags = await listRecipeFlags(brand, date, db);
      const group = flags.find(
        (flag) => flag.id === flagId && flag.portionGroup,
      );
      const allowed =
        (!batch && !ounce) ||
        (prepUnit != null && group?.allowedUnits.includes(prepUnit));
      if (group && allowed && group.expectedRevision === expectedRevision) {
        if (
          workbookReview === "measurement" &&
          group.portionGroup!.members.some((member) => {
            const amount = member.sourceQuantity * quantity;
            return !Number.isFinite(amount) || amount <= 0;
          })
        ) {
          throw new RecipeVersionError(
            400,
            "Enter a valid measured amount for these recipes.",
          );
        }
        await db.query(
          batch
            ? `INSERT INTO recipe_catalog.prep_batch_measurements
                 (brand_key,prep_id,effective_date,review_revision,quantity,unit,recorded_by,reviewed_members)
               VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8::jsonb)`
            : `INSERT INTO recipe_catalog.recipe_unit_conversions
                 (brand_key,ingredient_id,source_unit,effective_date,review_revision,quantity,purchase_unit,review_kind,recorded_by,reviewed_members)
               VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10::jsonb)`,
          [
            ...values,
            actorId,
            JSON.stringify(
              Object.fromEntries(
                // Nested uses inherit this measurement through their prep. Keeping
                // only direct members prevents an edited parent row inheriting it by ID.
                group
                  .portionGroup!.members.filter((m) => !m.viaPrep)
                  .map((m) => [
                    m.flagId,
                    {
                      sourceQuantity: m.sourceQuantity,
                      ...(m.batchBasis && { basis: m.batchBasis }),
                      ...(m.unitRule && { rule: m.unitRule }),
                    },
                  ]),
              ),
            ),
          ],
        );
        await db.query("COMMIT");
        return { saved: true };
      }
    }
    throw new RecipeVersionError(
      409,
      "The affected recipes or their measurements changed. Refresh the flags before saving.",
    );
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export type SaveServingGroup = {
  groupId: string;
  expectedRevision: string;
  memberIds: string[];
  quantity: number;
  unit: "fl oz" | "oz" | "lb";
  effectiveDate: string;
  requestId: string;
};

export async function saveRecipeServingGroup(
  input: SaveServingGroup,
  actorId: number,
) {
  const memberIds = [...input.memberIds].sort();
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify([
        "serving-group",
        input.groupId,
        input.expectedRevision,
        input.effectiveDate,
        input.quantity,
        input.unit,
        memberIds,
      ]),
    )
    .digest("hex");
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      "recipe_catalog:mooyah:mooyah_workbook",
    ]);
    const {
      rows: [previous],
    } = await db.query<{ hash: string }>(
      "SELECT request_hash AS hash FROM recipe_catalog.recipe_versions WHERE recorded_by=$1 AND request_id=$2",
      [actorId, input.requestId],
    );
    if (previous) {
      if (previous.hash !== requestHash)
        throw new RecipeVersionError(
          409,
          "Start a new save after changing the selected recipes or measurement.",
        );
    } else {
      const flags = await listRecipeFlags("mooyah", input.effectiveDate, db);
      const group = recipeServingGroups(flags, input.effectiveDate).find(
        (g) => g.id === input.groupId,
      );
      if (
        !group ||
        group.expectedRevision !== input.expectedRevision ||
        !memberIds.length ||
        new Set(memberIds).size !== memberIds.length ||
        memberIds.some((id) => !group.memberIds.includes(id))
      ) {
        throw new RecipeVersionError(
          409,
          "The matching recipes changed. Refresh the flags before saving.",
        );
      }
      const byId = new Map(flags.map((flag) => [flag.id, flag]));
      for (const memberId of memberIds) {
        const flag = byId.get(memberId)!;
        if (
          !flag.allowedUnits.includes(input.unit) ||
          !flag.position ||
          !flag.componentId ||
          !flag.subRecipeId
        )
          throw new RecipeVersionError(
            409,
            "The measurement unit changed. Refresh the flags before saving.",
          );
        const quantity = group.perWorkbookUnit
          ? input.quantity * Number(flag.workbookLine?.quantity)
          : input.quantity;
        if (!Number.isFinite(quantity) || quantity <= 0)
          throw new RecipeVersionError(
            400,
            "Enter a valid measurement for this workbook unit.",
          );
        // One request receipt covers the entire atomic group.
        const first = memberId === memberIds[0];
        await confirmMenuServingInTransaction(
          db,
          {
            recipeId: flag.recipeId,
            position: flag.position,
            componentId: flag.componentId,
            subRecipeId: flag.subRecipeId,
            allowedUnits: flag.allowedUnits,
            expectedRevision: flag.expectedRevision,
          },
          input.effectiveDate,
          quantity,
          input.unit,
          actorId,
          first ? input.requestId : null,
          first ? requestHash : null,
        );
      }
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

type WorkbookRow = ReturnType<typeof workbookLine> & {
  id: string | null;
  kind: "ingredient" | "prep" | "menu" | "recipe";
};

export async function getRecipeWorkbook(brand: string, recipeId: string) {
  // Follow source IDs inside this import so edits and calculated dependencies
  // cannot change the displayed worksheet. UNION visits each definition once.
  const { rows } = await pool.query<{
    recipeId: string;
    name: string;
    childId: string | null;
    kind: WorkbookRow["kind"];
    workbookRecord: Record<string, string>;
    workbookFile: string;
    workbookSha256: string | null;
  }>(
    `WITH RECURSIVE workbook AS (
       SELECT m.external_id AS root_id,
         i.source_snapshot->'metadata'->'sourceRecipeRows' AS records,
         r.source_data->>'filename' AS filename, f->>'sha256' AS sha256
       FROM recipe_catalog.recipes r
       JOIN recipe_catalog.imports i ON i.brand_key=r.brand_key AND i.id=r.source_import_id
       JOIN recipe_catalog.source_mappings m ON m.brand_key=r.brand_key AND m.recipe_id=r.id
         AND m.entity_kind='recipe' AND m.source_system=i.source_system
       LEFT JOIN LATERAL jsonb_array_elements(i.source_files) f
         ON f->>'filename'=r.source_data->>'filename' AND f->>'sheet'=r.source_data->>'sheet'
       WHERE r.brand_key=$1 AND r.id=$2 AND i.source_system='mooyah_workbook'
     ), sheet AS MATERIALIZED (
       SELECT record, ordinal, record->>'Master ID' AS master_id,
         record->>'Child ID' AS child_id, record->>'Item Type' AS child_type
       FROM workbook, jsonb_array_elements(records) WITH ORDINALITY AS row_data(record,ordinal)
     ), reachable(source_id) AS (
       SELECT root_id FROM workbook
       UNION
       SELECT s.child_id FROM reachable parent JOIN sheet s ON s.master_id=parent.source_id
       WHERE s.child_type IN ('PREP','MENUITEM')
     )
     SELECT owner.recipe_id AS "recipeId", s.record->>'Master Item Name' AS name,
       COALESCE(child.ingredient_id,child.recipe_id) AS "childId",
       CASE s.child_type WHEN 'INGR' THEN 'ingredient' WHEN 'PREP' THEN 'prep'
         WHEN 'MENUITEM' THEN 'menu' ELSE 'recipe' END AS kind,
       s.record AS "workbookRecord", w.filename AS "workbookFile", w.sha256 AS "workbookSha256"
     FROM reachable parent JOIN sheet s ON s.master_id=parent.source_id
     JOIN recipe_catalog.source_mappings owner ON owner.brand_key=$1
       AND owner.source_system='mooyah_workbook' AND owner.entity_kind='recipe' AND owner.external_id=s.master_id
     LEFT JOIN recipe_catalog.source_mappings child ON child.brand_key=owner.brand_key
       AND child.source_system=owner.source_system AND child.external_id=s.child_id
       AND child.entity_kind=CASE WHEN s.child_type='INGR' THEN 'ingredient' ELSE 'recipe' END
     CROSS JOIN workbook w ORDER BY s.ordinal`,
    [brand, recipeId],
  );
  const recipes = new Map<
    string,
    { id: string; name: string; rows: WorkbookRow[] }
  >();
  for (const row of rows) {
    let recipe = recipes.get(row.recipeId);
    if (!recipe) {
      recipe = { id: row.recipeId, name: row.name, rows: [] };
      recipes.set(recipe.id, recipe);
    }
    recipe.rows.push({
      ...workbookLine(row, row),
      id: row.childId,
      kind: row.kind,
    });
  }
  const root = recipes.get(recipeId.toLowerCase());
  if (!root) return null;
  recipes.delete(root.id);
  return { rows: root.rows, preps: [...recipes.values()] };
}
