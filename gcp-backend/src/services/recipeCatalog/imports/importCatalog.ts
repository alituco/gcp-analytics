import { createHash } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { assertReimportAcyclic } from "../recipeDependencyGraph";
import { sourceNumeric } from "./importSources";
import type {
  CatalogImportResult,
  CatalogKind,
  CatalogSnapshot,
} from "./importTypes";

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(",")}}`;
}

/** Deterministic UUIDv8; external identifiers remain in the typed crosswalk. */
export function catalogId(...parts: string[]): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["dashboard360:recipe_catalog:v1", ...parts]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function assertCatalogImportEnvironment(
  environment: NodeJS.ProcessEnv,
): void {
  if (environment.APP_ENV !== "staging") {
    throw new Error("Recipe catalog writes require explicit APP_ENV=staging");
  }
  if (/^(true|1|yes|on)$/i.test(environment.APP_PRODUCTION ?? "")) {
    throw new Error(
      "Recipe catalog writes cannot run with APP_PRODUCTION enabled",
    );
  }
  for (const key of ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"]) {
    if (!environment[key]?.trim()) {
      throw new Error(`Recipe catalog staging connection requires ${key}`);
    }
  }
}

export function validateCatalog(
  snapshot: CatalogSnapshot,
): CatalogImportResult {
  if (!/^[a-z][a-z0-9_]*$/.test(snapshot.brandKey)) {
    throw new Error("Invalid catalog brand key");
  }
  if (!snapshot.sourceSystem.trim() || snapshot.recipes.length === 0) {
    throw new Error("Catalog requires a source system and recipes");
  }
  const keys = new Set<string>();
  for (const [kind, values] of [
    ["recipe", snapshot.recipes],
    ["ingredient", snapshot.ingredients],
    ["component", snapshot.components],
  ] as const) {
    for (const record of values) {
      if (!record.externalId.trim()) throw new Error("Empty source identifier");
      const key = `${kind}:${record.externalId}`;
      if (keys.has(key)) throw new Error(`Duplicate source entity ${key}`);
      keys.add(key);
    }
  }
  for (const entity of [...snapshot.recipes, ...snapshot.ingredients]) {
    if (!entity.name.trim()) throw new Error("Empty source entity name");
  }
  const edges = new Map<string, string[]>();
  for (const recipe of snapshot.recipes) edges.set(recipe.externalId, []);
  for (const component of snapshot.components) {
    if (!edges.has(component.recipeExternalId)) {
      throw new Error(`Missing owner recipe ${component.recipeExternalId}`);
    }
    if (!keys.has(`${component.targetKind}:${component.targetExternalId}`)) {
      throw new Error(
        `Missing ${component.targetKind} ${component.targetExternalId}`,
      );
    }
    if (
      !Number.isInteger(component.position) ||
      component.position < 1 ||
      !Number.isInteger(component.sourceOrdinal) ||
      component.sourceOrdinal < 1
    ) {
      throw new Error("Component positions must be positive source ordinals");
    }
    if (component.quantity !== null) sourceNumeric(component.quantity);
    if (component.targetKind === "recipe") {
      edges.get(component.recipeExternalId)!.push(component.targetExternalId);
    }
  }
  const done = new Set<string>();
  const pending = new Set<string>();
  const visit = (key: string): void => {
    if (pending.has(key)) throw new Error(`Recipe cycle involving ${key}`);
    if (done.has(key)) return;
    pending.add(key);
    for (const child of edges.get(key) ?? []) visit(child);
    pending.delete(key);
    done.add(key);
  };
  for (const key of edges.keys()) visit(key);
  const contentSha256 = createHash("sha256")
    .update(canonicalJson(snapshot))
    .digest("hex");
  return {
    brandKey: snapshot.brandKey,
    sourceSystem: snapshot.sourceSystem,
    importId: catalogId(
      snapshot.brandKey,
      snapshot.sourceSystem,
      "import",
      contentSha256,
    ),
    contentSha256,
    recipes: snapshot.recipes.length,
    menuRecipes: snapshot.recipes.filter((recipe) => recipe.kind === "menu")
      .length,
    prepRecipes: snapshot.recipes.filter((recipe) => recipe.kind === "prep")
      .length,
    ingredients: snapshot.ingredients.length,
    components: snapshot.components.length,
    status: "validated",
  };
}

type ExistingMapping = {
  id: string;
  entity_kind: CatalogKind;
  external_id: string;
  recipe_id: string | null;
  ingredient_id: string | null;
  component_id: string | null;
};

async function upsertRows(
  client: Pick<PoolClient, "query">,
  table: "recipes" | "ingredients" | "recipe_components" | "source_mappings",
  columns: ReadonlyArray<readonly [string, string]>,
  rows: Record<string, unknown>[],
): Promise<void> {
  const names = columns.map(([name]) => name).join(", ");
  const definition = columns
    .map(([name, type]) => `${name} ${type}`)
    .join(", ");
  const update = columns
    .filter(([name]) => !["id", "brand_key"].includes(name))
    .map(([name]) => `${name} = EXCLUDED.${name}`)
    .join(", ");
  for (let offset = 0; offset < rows.length; offset += 400) {
    const batch = rows.slice(offset, offset + 400);
    const result = await client.query(
      `INSERT INTO recipe_catalog.${table} AS existing (${names})
       SELECT ${names} FROM jsonb_to_recordset($1::jsonb) AS incoming(${definition})
       ON CONFLICT (id) DO UPDATE SET ${update}, updated_at = now()
       WHERE existing.brand_key = EXCLUDED.brand_key`,
      [JSON.stringify(batch)],
    );
    if (result.rowCount !== batch.length) {
      throw new Error(`Catalog ${table} write count mismatch`);
    }
  }
}

/** All source data must be validated before beginning this atomic write. */
export async function importCatalog(
  pool: Pick<Pool, "connect">,
  snapshot: CatalogSnapshot,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<CatalogImportResult> {
  const inspection = validateCatalog(snapshot);
  assertCatalogImportEnvironment(environment);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `recipe_catalog:${snapshot.brandKey}:${snapshot.sourceSystem}`,
    ]);
    const prior = await client.query(
      `SELECT id, status, counts FROM recipe_catalog.imports
       WHERE brand_key = $1 AND source_system = $2 AND content_sha256 = $3`,
      [snapshot.brandKey, snapshot.sourceSystem, inspection.contentSha256],
    );
    if (prior.rows.length > 0) {
      if (prior.rows[0].status !== "active") {
        throw new Error("A superseded source cannot be reactivated implicitly");
      }
      const actual = await client.query(
        `SELECT entity_kind, count(*)::integer AS count FROM recipe_catalog.source_mappings
         WHERE brand_key = $1 AND source_system = $2 AND last_import_id = $3
         GROUP BY entity_kind`,
        [snapshot.brandKey, snapshot.sourceSystem, inspection.importId],
      );
      const counts = Object.fromEntries(
        actual.rows.map((row) => [row.entity_kind, Number(row.count)]),
      );
      if (
        counts.recipe !== inspection.recipes ||
        (counts.ingredient ?? 0) !== inspection.ingredients ||
        (counts.component ?? 0) !== inspection.components
      ) {
        throw new Error(
          "Existing source import crosswalk counts are incomplete",
        );
      }
      await client.query("COMMIT");
      return { ...inspection, status: "already_loaded" };
    }
    const existing = await client.query<ExistingMapping>(
      `SELECT id, entity_kind, external_id, recipe_id, ingredient_id, component_id
       FROM recipe_catalog.source_mappings WHERE brand_key = $1 AND source_system = $2`,
      [snapshot.brandKey, snapshot.sourceSystem],
    );
    const mapped = new Map(
      existing.rows.map((row) => [
        `${row.entity_kind}:${row.external_id}`,
        row,
      ]),
    );
    const entityId = (kind: CatalogKind, externalId: string): string => {
      const source = mapped.get(`${kind}:${externalId}`);
      if (source) {
        const target =
          kind === "recipe"
            ? source.recipe_id
            : kind === "ingredient"
              ? source.ingredient_id
              : source.component_id;
        if (!target) throw new Error("Typed source mapping has no target");
        return target;
      }
      return catalogId(
        snapshot.brandKey,
        snapshot.sourceSystem,
        kind,
        externalId,
      );
    };
    await client.query(
      `INSERT INTO recipe_catalog.imports
       (id, brand_key, source_system, content_sha256, status, source_files, source_snapshot, counts)
       VALUES ($1, $2, $3, $4, 'loading', $5::jsonb, $6::jsonb, $7::jsonb)`,
      [
        inspection.importId,
        snapshot.brandKey,
        snapshot.sourceSystem,
        inspection.contentSha256,
        JSON.stringify(snapshot.sourceFiles),
        JSON.stringify(snapshot),
        JSON.stringify(inspection),
      ],
    );
    const common = {
      brand_key: snapshot.brandKey,
      source_import_id: inspection.importId,
    };
    const recipes = snapshot.recipes.map((record) => ({
      ...common,
      id: entityId("recipe", record.externalId),
      kind: record.kind,
      name: record.name,
      category: record.category,
      description: record.description,
      source_data: record.sourceData,
    }));
    const ingredients = snapshot.ingredients.map((record) => ({
      ...common,
      id: entityId("ingredient", record.externalId),
      name: record.name,
      category: record.category,
      base_unit: record.baseUnit,
      source_data: record.sourceData,
    }));
    const components = snapshot.components.map((record) => ({
      ...common,
      id: entityId("component", record.externalId),
      recipe_id: entityId("recipe", record.recipeExternalId),
      position: record.position,
      source_ordinal: record.sourceOrdinal,
      ingredient_id:
        record.targetKind === "ingredient"
          ? entityId("ingredient", record.targetExternalId)
          : null,
      sub_recipe_id:
        record.targetKind === "recipe"
          ? entityId("recipe", record.targetExternalId)
          : null,
      quantity: record.quantity,
      quantity_raw: record.quantityRaw,
      unit_raw: record.unitRaw,
      source_data: record.sourceData,
      retired_at: null,
    }));
    await upsertRows(
      client,
      "recipes",
      [
        ["id", "uuid"],
        ["brand_key", "text"],
        ["kind", "text"],
        ["name", "text"],
        ["category", "text"],
        ["description", "text"],
        ["source_import_id", "uuid"],
        ["source_data", "jsonb"],
      ],
      recipes,
    );
    await upsertRows(
      client,
      "ingredients",
      [
        ["id", "uuid"],
        ["brand_key", "text"],
        ["name", "text"],
        ["category", "text"],
        ["base_unit", "text"],
        ["source_import_id", "uuid"],
        ["source_data", "jsonb"],
      ],
      ingredients,
    );
    await upsertRows(
      client,
      "recipe_components",
      [
        ["id", "uuid"],
        ["brand_key", "text"],
        ["recipe_id", "uuid"],
        ["position", "integer"],
        ["source_ordinal", "integer"],
        ["ingredient_id", "uuid"],
        ["sub_recipe_id", "uuid"],
        ["quantity", "numeric"],
        ["quantity_raw", "text"],
        ["unit_raw", "text"],
        ["source_import_id", "uuid"],
        ["source_data", "jsonb"],
        ["retired_at", "timestamptz"],
      ],
      components,
    );
    const mappings: Record<string, unknown>[] = [];
    for (const [kind, values] of [
      ["recipe", snapshot.recipes],
      ["ingredient", snapshot.ingredients],
      ["component", snapshot.components],
    ] as const) {
      for (const record of values) {
        const source = mapped.get(`${kind}:${record.externalId}`);
        mappings.push({
          id:
            source?.id ??
            catalogId(
              snapshot.brandKey,
              snapshot.sourceSystem,
              "mapping",
              kind,
              record.externalId,
            ),
          brand_key: snapshot.brandKey,
          source_system: snapshot.sourceSystem,
          entity_kind: kind,
          external_id: record.externalId,
          recipe_id:
            kind === "recipe" ? entityId(kind, record.externalId) : null,
          ingredient_id:
            kind === "ingredient" ? entityId(kind, record.externalId) : null,
          component_id:
            kind === "component" ? entityId(kind, record.externalId) : null,
          last_import_id: inspection.importId,
          source_data: record.sourceData,
        });
      }
    }
    await upsertRows(
      client,
      "source_mappings",
      [
        ["id", "uuid"],
        ["brand_key", "text"],
        ["source_system", "text"],
        ["entity_kind", "text"],
        ["external_id", "text"],
        ["recipe_id", "uuid"],
        ["ingredient_id", "uuid"],
        ["component_id", "uuid"],
        ["last_import_id", "uuid"],
        ["source_data", "jsonb"],
      ],
      mappings,
    );
    // Replace component membership only inside recipes present in this source.
    // Unrelated brands, source systems and absent recipe definitions are untouched.
    await client.query(
      `UPDATE recipe_catalog.recipe_components component
       SET retired_at = now(), updated_at = now()
       WHERE component.brand_key = $1 AND component.recipe_id = ANY($3::uuid[])
       AND component.id <> ALL($4::uuid[]) AND component.retired_at IS NULL
       AND EXISTS (SELECT 1 FROM recipe_catalog.source_mappings mapping
         WHERE mapping.brand_key = $1 AND mapping.source_system = $2
           AND mapping.entity_kind = 'component' AND mapping.component_id = component.id)`,
      [
        snapshot.brandKey,
        snapshot.sourceSystem,
        recipes.map((row) => row.id),
        components.map((row) => row.id),
      ],
    );
    const reconciled = await client.query(
      `SELECT entity_kind, count(*)::integer AS count FROM recipe_catalog.source_mappings
       WHERE brand_key = $1 AND source_system = $2 AND last_import_id = $3
       GROUP BY entity_kind`,
      [snapshot.brandKey, snapshot.sourceSystem, inspection.importId],
    );
    const counts = Object.fromEntries(
      reconciled.rows.map((row) => [row.entity_kind, Number(row.count)]),
    );
    if (
      counts.recipe !== recipes.length ||
      (counts.ingredient ?? 0) !== ingredients.length ||
      (counts.component ?? 0) !== components.length
    ) {
      throw new Error("Catalog crosswalk reconciliation failed");
    }
    await client.query(
      `UPDATE recipe_catalog.imports SET status = 'superseded'
       WHERE brand_key = $1 AND source_system = $2 AND status = 'active'`,
      [snapshot.brandKey, snapshot.sourceSystem],
    );
    await client.query(
      `UPDATE recipe_catalog.imports SET status = 'active', completed_at = now()
       WHERE id = $1 AND brand_key = $2 AND status = 'loading'`,
      [inspection.importId, snapshot.brandKey],
    );
    if (
      snapshot.brandKey === "mooyah" &&
      snapshot.sourceSystem === "mooyah_workbook"
    )
      await assertReimportAcyclic(client);
    await client.query("COMMIT");
    return { ...inspection, status: "loaded" };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
