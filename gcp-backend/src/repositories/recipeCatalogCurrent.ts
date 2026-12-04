import type { CatalogPriceYear } from "../services/recipeCatalog/costing/recipeCostHistory";

export const catalogBusinessDateSql =
  "(CURRENT_TIMESTAMP AT TIME ZONE 'America/Chicago')::date";

/** The imported rows are the current definition until the first dated edit. */
export function currentRecipesSql(
  priceYear?: CatalogPriceYear,
  dateParameter?: 2 | 3,
) {
  const cutoff =
    priceYear === 2025
      ? "DATE '2025-12-31'"
      : priceYear === 2026
        ? "DATE '2026-12-31'"
        : null;
  const asOf = dateParameter
    ? `$${dateParameter}::date`
    : cutoff
      ? `LEAST(${catalogBusinessDateSql}, ${cutoff})`
      : catalogBusinessDateSql;
  return `
  WITH versions AS (
    SELECT * FROM recipe_catalog.effective_recipe_versions($1, ${asOf})
  ), catalog_entries AS (
    SELECT r.id, r.brand_key, r.category, r.source_data, imported.source_system,
      imported.completed_at, imported.source_files, mapping.external_id AS source_id,
      COALESCE(v.name, scheduled.name, r.name) AS name,
      COALESCE(v.kind, scheduled.kind, r.kind) AS kind, v.batch_yield_oz, v.batch_yield_fl_oz,
      COALESCE(v.id, scheduled.id) AS version_id, scheduled.effective_date AS scheduled_date
    FROM recipe_catalog.recipes r
    JOIN recipe_catalog.imports imported ON imported.brand_key = r.brand_key AND imported.id = r.source_import_id
    JOIN recipe_catalog.source_mappings mapping ON mapping.brand_key = r.brand_key
      AND mapping.recipe_id = r.id AND mapping.entity_kind = 'recipe' AND mapping.source_system = imported.source_system
    LEFT JOIN versions v ON v.recipe_id = r.id
    LEFT JOIN LATERAL (
      SELECT f.name, f.kind, f.id, f.effective_date FROM recipe_catalog.recipe_versions f
      WHERE imported.source_system = 'dashboard_editor' AND v.id IS NULL
        AND f.brand_key = r.brand_key AND f.recipe_id = r.id
      ORDER BY f.effective_date, f.sequence DESC LIMIT 1
    ) scheduled ON true
    WHERE r.brand_key = $1 AND (imported.status = 'active' OR v.id IS NOT NULL)
      AND (imported.source_system <> 'dashboard_editor' OR COALESCE(v.id, scheduled.id) IS NOT NULL)
  )`;
}

export const currentRecipeLinesSql = `
  , catalog_lines AS (
    SELECT c.id, c.recipe_id, c.position, c.source_ordinal, c.quantity_raw, c.unit_raw,
      c.ingredient_id, c.sub_recipe_id, false AS weight_changed
    FROM recipe_catalog.recipe_components c
    JOIN catalog_entries r ON r.id = c.recipe_id AND r.version_id IS NULL
    WHERE c.brand_key = $1 AND c.retired_at IS NULL
    UNION ALL
    SELECT COALESCE(line.source_component_id,line.id),r.id,line.position,line.position,
      COALESCE(line.quantity_raw,line.quantity::text),line.unit,line.ingredient_id,line.sub_recipe_id,
      (source.quantity IS DISTINCT FROM line.quantity OR source.unit_raw IS DISTINCT FROM line.unit
       OR line.portion_confirmed_version_id IS NOT NULL)
    FROM catalog_entries r JOIN recipe_catalog.recipe_version_lines line ON line.version_id = r.version_id
    LEFT JOIN recipe_catalog.recipe_components source ON source.id = line.source_component_id
  )`;
