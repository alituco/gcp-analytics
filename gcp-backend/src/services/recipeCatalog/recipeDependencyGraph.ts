import type { PoolClient } from "pg";
import { fountainDrinkDependencySourcePairs } from "./rules/drinks/fountainDrinkContentLinks";
import { tractorPolicyDependencySourcePairs } from "./rules/drinks/sharedTractorPolicy";
const brand = "mooyah";
type Query = Pick<PoolClient, "query">;
const policyEdges = [
  ...fountainDrinkDependencySourcePairs(brand).map(([parent, child]) => ({
    parent,
    child,
  })),
  ...tractorPolicyDependencySourcePairs(brand).map((p) => ({
    parent: p.parentSourceId,
    child: p.childSourceId,
  })),
];

const datedEdges = `active AS MATERIALIZED (
       SELECT b.d, v.* FROM boundary b CROSS JOIN LATERAL recipe_catalog.effective_recipe_versions($1,b.d) v
     ), policies AS (
       SELECT pm.recipe_id AS parent, cm.recipe_id AS child
       FROM jsonb_to_recordset($2::jsonb) p(parent text,child text)
       JOIN recipe_catalog.source_mappings pm ON pm.brand_key=$1 AND pm.source_system='mooyah_workbook'
         AND pm.entity_kind='recipe' AND pm.external_id=p.parent
       JOIN recipe_catalog.source_mappings cm ON cm.brand_key=$1 AND cm.source_system=pm.source_system
         AND cm.entity_kind='recipe' AND cm.external_id=p.child
     ), edges(d,parent,child) AS (
       SELECT b.d,p.parent,p.child FROM boundary b CROSS JOIN policies p
       UNION ALL
       SELECT v.d,v.recipe_id,p.child FROM active v
       JOIN recipe_catalog.recipes r ON r.id=v.recipe_id AND r.brand_key=$1
       JOIN policies p ON p.parent::text=r.source_data->>'sourceRecipeId'
       UNION ALL
       SELECT v.d,v.recipe_id,l.sub_recipe_id FROM active v
       JOIN recipe_catalog.recipe_version_lines l ON l.version_id=v.id WHERE l.sub_recipe_id IS NOT NULL
       UNION ALL
       SELECT b.d,r.id,l.sub_recipe_id FROM boundary b CROSS JOIN recipe_catalog.recipes r
       JOIN recipe_catalog.imports imp ON imp.id=r.source_import_id AND imp.source_system <> 'dashboard_editor'
       JOIN recipe_catalog.recipe_components l ON l.recipe_id=r.id AND l.brand_key=r.brand_key
       WHERE r.brand_key=$1 AND l.retired_at IS NULL AND l.sub_recipe_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM active v WHERE v.d=b.d AND v.recipe_id=r.id)
     )`;

// Each intervening version boundary can change the transitive parents of this prep.
// Evaluate the reverse graph at each boundary until this recipe's next scheduled version.
export async function affectedRecipes(
  db: Query,
  recipeId: string,
  date: string,
) {
  // Changing a component may disable or re-enable a reviewed drink costing rule.
  // Include that dependency even when its inferred cost line is currently suppressed.
  const { rows } = await db.query<{ recipeId: string; name: string }>(
    `WITH RECURSIVE boundary(d) AS (
       SELECT $4::date UNION
       SELECT v.effective_date FROM recipe_catalog.recipe_versions v WHERE v.brand_key=$1
         AND v.effective_date > $4::date AND v.effective_date < COALESCE((
           SELECT min(effective_date) FROM recipe_catalog.recipe_versions
            WHERE brand_key=$1 AND recipe_id=$3 AND effective_date > $4::date),'infinity'::date)
     ), ${datedEdges}, parents(d,id) AS (
       SELECT d,$3::uuid FROM boundary UNION
       SELECT e.d,e.parent FROM parents p JOIN edges e ON e.d=p.d AND e.child=p.id
     ) SELECT DISTINCT ON (p.id) p.id AS "recipeId", COALESCE(v.name,r.name) AS name
        FROM parents p JOIN recipe_catalog.recipes r ON r.id=p.id
        JOIN recipe_catalog.imports imp ON imp.id=r.source_import_id
        LEFT JOIN active v ON v.recipe_id=p.id AND v.d=p.d
        WHERE p.id <> $3 AND (v.id IS NOT NULL OR (imp.status='active' AND imp.source_system<>'dashboard_editor'))
        ORDER BY p.id,p.d`,
    [brand, JSON.stringify(policyEdges), recipeId, date],
  );
  return rows.sort(
    (a, b) =>
      a.name.localeCompare(b.name) || a.recipeId.localeCompare(b.recipeId),
  );
}

/** The importer already validates the new workbook alone. Check the combined
 * graph before commit because a workbook change can close a cycle through a
 * saved definition, including one scheduled for the future. */
export async function assertReimportAcyclic(db: Query) {
  const catalog = await db.query(
    "SELECT to_regclass('recipe_catalog.recipe_versions') AS versions",
  );
  if (!catalog.rows[0]?.versions) return;
  const { rows } = await db.query(
    `WITH RECURSIVE boundary(d) AS (
    SELECT DISTINCT effective_date FROM recipe_catalog.recipe_versions WHERE brand_key=$1
  ), ${datedEdges}, walk(d,root,id) AS (
    SELECT a.d,a.recipe_id,e.child FROM active a JOIN edges e ON e.d=a.d AND e.parent=a.recipe_id
    UNION
    SELECT w.d,w.root,e.child FROM walk w JOIN edges e ON e.d=w.d AND e.parent=w.id
  ) SELECT r.name FROM walk w JOIN recipe_catalog.recipes r ON r.id=w.root AND r.brand_key=$1
    WHERE w.root=w.id LIMIT 1`,
    [brand, JSON.stringify(policyEdges)],
  );
  if (rows.length)
    throw new Error(
      `Workbook would introduce a cycle through saved recipe "${rows[0].name}"`,
    );
}
