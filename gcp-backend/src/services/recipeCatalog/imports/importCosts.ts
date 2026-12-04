import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import {
  assertCatalogImportEnvironment,
  canonicalJson,
  catalogId,
} from "./importCatalog";

export type CostStatus = "supported" | "draft" | "incomplete";
export type PurchasePeriod = { start: string; end: string };
export type CostLine = {
  ingredientSourceId?: string;
  componentRecipeSourceId?: string;
  componentSourceId?: string;
  sourcePosition?: number | null;
  description: string;
  quantity: string | null;
  unit: string | null;
  unitCost: string | null;
  cost: string | null;
  knownSubtotal?: string | null;
  status: "supported" | "draft" | "missing";
  supplier?: string | null;
  productSkus?: string[];
  productNames?: string[];
  assumptions?: string[];
  issues?: string[];
  sourceRefs: string[];
  evidence?: Record<string, unknown>;
};
export type RecipeCostSnapshot = {
  recipeSourceId: string;
  recipeName?: string;
  recipeType?: "menu" | "prep";
  locationId: string;
  locationName?: string;
  status: CostStatus;
  basis: "menu_definition" | "prep_batch";
  totalCost: string | null;
  knownSubtotal: string | null;
  currency: "USD";
  purchasePeriod?: PurchasePeriod | null;
  assumptions: string[];
  issues?: string[];
  operationsApproval: "Pending";
  sourceRefs?: string[];
  evidence?: Record<string, unknown>;
  lines: CostLine[];
};
export type CostArtifact = {
  brandKey: "mooyah";
  calculationVersion: string;
  purchasePeriod: PurchasePeriod | null;
  operationsApproval?: "Pending";
  evidence?: Record<string, unknown>;
  sourceFiles: { filename: string; sha256: string }[];
  recipes: RecipeCostSnapshot[];
};
export type InspectedCosts = {
  artifact: CostArtifact;
  artifactSha256: string;
  contentSha256: string;
};
export type CostImportResult = {
  status: "validated" | "loaded" | "already_loaded";
  brandKey: "mooyah";
  runId: string;
  artifactSha256: string;
  contentSha256: string;
  recipes: number;
  locations: number;
  estimates: number;
  lines: number;
  supported: number;
  draft: number;
  incomplete: number;
};

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function fields(
  value: Record<string, unknown>,
  accepted: string[],
  label: string,
) {
  for (const key of Object.keys(value))
    if (!accepted.includes(key))
      throw new Error(`${label}: unsupported field ${key}`);
}
function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim() !== value)
    throw new Error(`${label} must be a non-empty unpadded string`);
  return value;
}
function strings(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((item) => text(item, label));
}
function decimal(value: unknown, label: string, scale = 6): string | null {
  if (value === null) return null;
  const result = text(value, label);
  if (!new RegExp(`^\\d+(?:\\.\\d{1,${scale}})?$`).test(result))
    throw new Error(
      `${label} must be a non-negative decimal string with at most ${scale} decimal places`,
    );
  if (result.split(".")[0]!.length > 14)
    throw new Error(`${label} exceeds numeric storage precision`);
  return result;
}
function fixed(value: string): bigint {
  const [integer, fraction = ""] = value.split(".");
  return BigInt(integer!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}
function period(value: unknown, label: string): PurchasePeriod | null {
  if (value === null || value === undefined) return null;
  const row = object(value, label);
  fields(row, ["start", "end"], label);
  const start = text(row.start, `${label} start`),
    end = text(row.end, `${label} end`);
  for (const date of [start, end]) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
    )
      throw new Error(`${label} must contain valid ISO dates`);
  }
  if (start > end) throw new Error(`${label} starts after it ends`);
  return { start, end };
}

export function validateCosts(value: unknown): CostArtifact {
  const artifact = object(value, "Cost artifact");
  fields(
    artifact,
    [
      "brandKey",
      "calculationVersion",
      "purchasePeriod",
      "sourceFiles",
      "recipes",
      "operationsApproval",
      "evidence",
    ],
    "Cost artifact",
  );
  if (artifact.brandKey !== "mooyah")
    throw new Error("Cost imports accept Mooyah only");
  const calculationVersion = text(
    artifact.calculationVersion,
    "Calculation version",
  );
  if (
    artifact.operationsApproval !== undefined &&
    artifact.operationsApproval !== "Pending"
  )
    throw new Error("Operations approval must remain Pending");
  if (artifact.evidence !== undefined)
    object(artifact.evidence, "Artifact evidence");
  if (!Array.isArray(artifact.sourceFiles) || !artifact.sourceFiles.length)
    throw new Error("Costs require hashed source files");
  const filenames = new Set<string>();
  const sourceFiles = artifact.sourceFiles.map((raw) => {
    const row = object(raw, "Source file");
    fields(row, ["filename", "sha256"], "Source file");
    const filename = text(row.filename, "Source filename"),
      sha256 = text(row.sha256, "Source SHA-256");
    if (!/^[0-9a-f]{64}$/.test(sha256))
      throw new Error("Source hash must be SHA-256");
    if (filenames.has(filename))
      throw new Error(`Duplicate source file ${filename}`);
    filenames.add(filename);
    return { filename, sha256 };
  });
  const refs = (raw: unknown, label: string): string[] => {
    const values = strings(raw, label);
    if (!values.length) throw new Error(`${label} cannot be empty`);
    for (const ref of values)
      if (
        ![...filenames].some(
          (file) =>
            ref === file ||
            ref.startsWith(`${file}:`) ||
            ref.startsWith(`${file}#`),
        )
      )
        throw new Error(`Source reference has no hashed source file: ${ref}`);
    return values;
  };
  if (!Array.isArray(artifact.recipes) || !artifact.recipes.length)
    throw new Error("Costs require recipe snapshots");
  const keys = new Set<string>();
  const locationNames = new Map<string, string>();
  const recipes = artifact.recipes.map((raw): RecipeCostSnapshot => {
    const row = object(raw, "Recipe cost");
    fields(
      row,
      [
        "recipeSourceId",
        "recipeName",
        "recipeType",
        "locationId",
        "locationName",
        "status",
        "basis",
        "totalCost",
        "knownSubtotal",
        "currency",
        "purchasePeriod",
        "assumptions",
        "issues",
        "operationsApproval",
        "sourceRefs",
        "evidence",
        "lines",
      ],
      "Recipe cost",
    );
    const recipeSourceId = text(row.recipeSourceId, "Recipe source ID"),
      locationId = text(row.locationId, "Location ID");
    const locationName =
      row.locationName === undefined
        ? `Store ${locationId}`
        : text(row.locationName, "Location name");
    const key = JSON.stringify([recipeSourceId, locationId]);
    if (keys.has(key))
      throw new Error(`Duplicate recipe/location snapshot ${key}`);
    keys.add(key);
    if (
      locationNames.has(locationId) &&
      locationNames.get(locationId) !== locationName
    )
      throw new Error(`Conflicting name for location ${locationId}`);
    locationNames.set(locationId, locationName);
    if (!["supported", "draft", "incomplete"].includes(String(row.status)))
      throw new Error("Unknown cost status");
    if (!["menu_definition", "prep_batch"].includes(String(row.basis)))
      throw new Error("Unknown cost basis");
    if (row.currency !== "USD")
      throw new Error("Only USD recipe estimates are supported");
    if (row.operationsApproval !== "Pending")
      throw new Error("Local estimates must remain Operations Pending");
    const totalCost = decimal(row.totalCost, "Total cost"),
      knownSubtotal = decimal(row.knownSubtotal, "Known subtotal");
    if ((row.status === "incomplete") !== (totalCost === null))
      throw new Error(
        "Incomplete totals must be null; complete estimates need a total",
      );
    if (!Array.isArray(row.lines) || !row.lines.length)
      throw new Error("Recipe estimates need input lines");
    const lines = row.lines.map((rawLine): CostLine => {
      const line = object(rawLine, "Cost line");
      fields(
        line,
        [
          "ingredientSourceId",
          "componentRecipeSourceId",
          "componentSourceId",
          "sourcePosition",
          "description",
          "quantity",
          "unit",
          "unitCost",
          "cost",
          "knownSubtotal",
          "status",
          "supplier",
          "productSkus",
          "productNames",
          "assumptions",
          "issues",
          "sourceRefs",
          "evidence",
        ],
        "Cost line",
      );
      for (const name of [
        "ingredientSourceId",
        "componentRecipeSourceId",
        "componentSourceId",
      ] as const)
        if (line[name] !== undefined) text(line[name], name);
      if (
        line.ingredientSourceId !== undefined &&
        line.componentRecipeSourceId !== undefined
      )
        throw new Error(
          "Cost line cannot identify both an ingredient and a prep recipe",
        );
      if (
        line.sourcePosition !== undefined &&
        line.sourcePosition !== null &&
        (!Number.isInteger(line.sourcePosition) ||
          Number(line.sourcePosition) < 1)
      )
        throw new Error("Source position must be positive");
      const cost = decimal(line.cost, "Line cost");
      if (!["supported", "draft", "missing"].includes(String(line.status)))
        throw new Error("Unknown cost line status");
      if ((line.status === "missing") !== (cost === null))
        throw new Error(
          "Missing line costs must be null; known line costs must be present",
        );
      if (row.status !== "incomplete" && cost === null)
        throw new Error("Complete estimate contains a missing input cost");
      if (row.status === "supported" && line.status !== "supported")
        throw new Error("Supported estimate contains an unresolved input");
      if (
        line.knownSubtotal !== undefined &&
        cost !== null &&
        decimal(line.knownSubtotal, "Line known subtotal") !== null &&
        fixed(decimal(line.knownSubtotal, "Line known subtotal")!) !==
          fixed(cost)
      )
        throw new Error("Known line subtotal contradicts its complete cost");
      const result: CostLine = {
        ...(line as CostLine),
        description: text(line.description, "Line description"),
        quantity: decimal(line.quantity, "Quantity", 18),
        unit: line.unit === null ? null : text(line.unit, "Unit"),
        unitCost: decimal(line.unitCost, "Unit cost", 18),
        cost,
        ...(line.knownSubtotal === undefined
          ? {}
          : {
              knownSubtotal: decimal(line.knownSubtotal, "Line known subtotal"),
            }),
        status: line.status as CostLine["status"],
        sourceRefs: refs(line.sourceRefs, "Line source references"),
      };
      if (line.supplier !== undefined && line.supplier !== null)
        text(line.supplier, "Supplier");
      for (const key of [
        "productSkus",
        "productNames",
        "assumptions",
        "issues",
      ] as const)
        if (line[key] !== undefined) strings(line[key], key);
      if (line.evidence !== undefined) object(line.evidence, "Line evidence");
      return result;
    });
    const known = lines.filter(
      (line) => (line.cost ?? line.knownSubtotal ?? null) !== null,
    );
    const sum = known.reduce(
      (value, line) => value + fixed((line.cost ?? line.knownSubtotal)!),
      0n,
    );
    const tolerance = BigInt(lines.length + 1); // At most one millionth rounding per source line.
    for (const [label, amount] of [
      ["Known subtotal", knownSubtotal],
      ["Total cost", totalCost],
    ] as const) {
      if (amount === null) {
        if (label === "Known subtotal" && known.length)
          throw new Error(
            "Known subtotal cannot be null when input costs are available",
          );
        continue;
      }
      const difference = fixed(amount) - sum;
      if (difference > tolerance || difference < -tolerance)
        throw new Error(`${label} does not equal its input costs`);
    }
    if (!known.length && knownSubtotal !== null)
      throw new Error("Unknown subtotal must remain null, not zero");
    if (row.recipeName !== undefined) text(row.recipeName, "Recipe name");
    if (
      row.recipeType !== undefined &&
      row.recipeType !== "menu" &&
      row.recipeType !== "prep"
    )
      throw new Error("Invalid recipe type");
    if (row.evidence !== undefined) object(row.evidence, "Cost evidence");
    return {
      ...(row as RecipeCostSnapshot),
      recipeSourceId,
      locationId,
      locationName,
      status: row.status as CostStatus,
      basis: row.basis as RecipeCostSnapshot["basis"],
      totalCost,
      knownSubtotal,
      currency: "USD",
      purchasePeriod: period(row.purchasePeriod, "Recipe purchase period"),
      assumptions: strings(row.assumptions, "Assumptions"),
      issues: row.issues === undefined ? [] : strings(row.issues, "Issues"),
      operationsApproval: "Pending",
      lines,
      ...(row.sourceRefs === undefined
        ? {}
        : { sourceRefs: refs(row.sourceRefs, "Recipe source references") }),
    };
  });
  return {
    brandKey: "mooyah",
    calculationVersion,
    purchasePeriod: period(artifact.purchasePeriod, "Purchase period"),
    sourceFiles,
    recipes,
    ...(artifact.operationsApproval === undefined
      ? {}
      : { operationsApproval: "Pending" }),
    ...(artifact.evidence === undefined
      ? {}
      : { evidence: artifact.evidence as Record<string, unknown> }),
  };
}

export async function inspectCostsFile(
  filePath: string,
): Promise<InspectedCosts> {
  const bytes = await readFile(filePath),
    artifact = validateCosts(JSON.parse(bytes.toString("utf8")));
  const projectRoot = path.resolve(__dirname, "../../../../..");
  for (const source of artifact.sourceFiles) {
    const filename = path.resolve(projectRoot, source.filename);
    if (
      path.isAbsolute(source.filename) ||
      !filename.startsWith(projectRoot + path.sep)
    )
      throw new Error("Cost source files must be inside the project");
    const actual = createHash("sha256")
      .update(await readFile(filename))
      .digest("hex");
    if (actual !== source.sha256)
      throw new Error(`Cost source file hash changed: ${source.filename}`);
  }
  return {
    artifact,
    artifactSha256: createHash("sha256").update(bytes).digest("hex"),
    contentSha256: createHash("sha256")
      .update(canonicalJson(artifact))
      .digest("hex"),
  };
}

type Mapping = {
  entity_kind: "recipe" | "ingredient" | "component";
  external_id: string;
  recipe_id: string | null;
  ingredient_id: string | null;
  component_id: string | null;
  kind?: string;
  owner_recipe_id?: string | null;
  target_ingredient_id?: string | null;
  target_recipe_id?: string | null;
  position?: number | null;
};
export async function importCosts(
  pool: Pick<Pool, "connect">,
  inspected: InspectedCosts,
  options: { apply: boolean; environment?: NodeJS.ProcessEnv },
): Promise<CostImportResult> {
  const artifact = validateCosts(inspected.artifact);
  if (
    !/^[0-9a-f]{64}$/.test(inspected.artifactSha256) ||
    inspected.contentSha256 !==
      createHash("sha256").update(canonicalJson(artifact)).digest("hex")
  )
    throw new Error("Cost artifact fingerprint does not match its content");
  assertCatalogImportEnvironment(options.environment ?? process.env);
  const runId = catalogId("mooyah", "cost_run", inspected.contentSha256);
  const summary: CostImportResult = {
    status: "validated",
    brandKey: "mooyah",
    runId,
    artifactSha256: inspected.artifactSha256,
    contentSha256: inspected.contentSha256,
    recipes: new Set(artifact.recipes.map((row) => row.recipeSourceId)).size,
    locations: new Set(artifact.recipes.map((row) => row.locationId)).size,
    estimates: artifact.recipes.length,
    lines: artifact.recipes.reduce((sum, row) => sum + row.lines.length, 0),
    supported: artifact.recipes.filter((row) => row.status === "supported")
      .length,
    draft: artifact.recipes.filter((row) => row.status === "draft").length,
    incomplete: artifact.recipes.filter((row) => row.status === "incomplete")
      .length,
  };
  const client = await pool.connect();
  try {
    await client.query(
      options.apply
        ? "BEGIN"
        : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    if (options.apply)
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        "recipe_catalog:mooyah:costs",
      ]);
    const definitions = await client.query<{
      id: string;
      source_files: { filename: string; sha256: string }[];
    }>(
      "SELECT id, source_files FROM recipe_catalog.imports WHERE brand_key = 'mooyah' AND source_system = 'mooyah_workbook' AND status = 'active'",
    );
    const definition = definitions.rows[0];
    if (!definition || definitions.rows.length !== 1)
      throw new Error(
        "Costs require exactly one active Mooyah definition import",
      );
    for (const file of definition.source_files) {
      if (!artifact.sourceFiles.some((source) => source.sha256 === file.sha256))
        throw new Error(
          `Cost artifact does not match active definition source ${file.filename.split(/[\\/]/).pop()}`,
        );
    }
    const existing = await client.query<{
      id: string;
      definition_import_id: string;
    }>(
      "SELECT id,definition_import_id FROM recipe_catalog.cost_runs WHERE brand_key = 'mooyah' AND content_sha256 = $1",
      [inspected.contentSha256],
    );
    if (existing.rows.length) {
      if (existing.rows[0]!.definition_import_id !== definition.id)
        throw new Error(
          "Existing cost run belongs to another definition import; export a new calculation version",
        );
      await client.query("COMMIT");
      return {
        ...summary,
        status: options.apply ? "already_loaded" : "validated",
      };
    }
    const mappingRows = await client.query<Mapping>(
      `SELECT mapping.entity_kind, mapping.external_id, mapping.recipe_id, mapping.ingredient_id, mapping.component_id,
              recipe.kind, component.recipe_id AS owner_recipe_id,component.ingredient_id AS target_ingredient_id,
              component.sub_recipe_id AS target_recipe_id,component.position
       FROM recipe_catalog.source_mappings mapping
       JOIN recipe_catalog.imports imported ON imported.id = mapping.last_import_id AND imported.brand_key = mapping.brand_key
       LEFT JOIN recipe_catalog.recipes recipe ON recipe.id = mapping.recipe_id AND recipe.brand_key = mapping.brand_key
       LEFT JOIN recipe_catalog.recipe_components component ON component.id = mapping.component_id AND component.brand_key = mapping.brand_key
       WHERE mapping.brand_key = 'mooyah' AND mapping.source_system = 'mooyah_workbook' AND imported.status = 'active'`,
    );
    const mappings = new Map(
      mappingRows.rows.map((row) => [
        `${row.entity_kind}:${row.external_id}`,
        row,
      ]),
    );
    const resolve = (kind: Mapping["entity_kind"], id: string | undefined) => {
      if (id === undefined) return null;
      const row = mappings.get(`${kind}:${id}`);
      if (!row)
        throw new Error(`Missing active Mooyah ${kind} source mapping ${id}`);
      return row;
    };
    const products = await client.query<{
      id: string;
      supplier: string;
      sku: string;
    }>(
      "SELECT id, supplier, sku FROM recipe_catalog.products WHERE brand_key = 'mooyah'",
    );
    const productIds = new Map(
      products.rows.map((row) => [
        JSON.stringify([row.supplier, row.sku]),
        row.id,
      ]),
    );
    const componentRows = await client.query<{
      id: string;
      recipe_id: string;
      position: number;
      ingredient_id: string | null;
      sub_recipe_id: string | null;
    }>(
      "SELECT id,recipe_id,position,ingredient_id,sub_recipe_id FROM recipe_catalog.recipe_components WHERE brand_key = 'mooyah' AND source_import_id = $1 AND retired_at IS NULL",
      [definition.id],
    );
    const directComponents = new Map(
      componentRows.rows.map((component) => [
        JSON.stringify([
          component.recipe_id,
          component.position,
          component.ingredient_id,
          component.sub_recipe_id,
        ]),
        component.id,
      ]),
    );
    const costs: Record<string, unknown>[] = [],
      lines: Record<string, unknown>[] = [];
    for (const row of artifact.recipes) {
      const recipe = resolve("recipe", row.recipeSourceId)!;
      if ((recipe.kind === "prep") !== (row.basis === "prep_batch"))
        throw new Error(
          `Cost basis does not match recipe ${row.recipeSourceId}`,
        );
      const id = catalogId(
        "mooyah",
        "recipe_cost",
        runId,
        recipe.recipe_id!,
        row.locationId,
      );
      costs.push({
        id,
        run_id: runId,
        recipe_id: recipe.recipe_id,
        location_id: row.locationId,
        location_name: row.locationName,
        status: row.status,
        basis: row.basis,
        currency: row.currency,
        total_cost: row.totalCost,
        known_subtotal: row.knownSubtotal,
        purchase_start: row.purchasePeriod?.start ?? null,
        purchase_end: row.purchasePeriod?.end ?? null,
        assumptions: row.assumptions,
        issues: row.issues ?? [],
        operations_approval: row.operationsApproval,
        source_data: { ...row, lines: undefined },
      });
      for (const [index, line] of row.lines.entries()) {
        const ingredient = resolve("ingredient", line.ingredientSourceId),
          child = resolve("recipe", line.componentRecipeSourceId),
          component = resolve("component", line.componentSourceId);
        if (component && component.owner_recipe_id !== recipe.recipe_id)
          throw new Error(
            `Cost component is not owned by recipe ${row.recipeSourceId}`,
          );
        if (
          component &&
          (component.target_ingredient_id !==
            (ingredient?.ingredient_id ?? null) ||
            component.target_recipe_id !== (child?.recipe_id ?? null) ||
            (line.sourcePosition && component.position !== line.sourcePosition))
        )
          throw new Error(
            `Cost component target does not match recipe input ${row.recipeSourceId}`,
          );
        const componentId =
          component?.component_id ??
          (line.sourcePosition && (ingredient || child)
            ? (directComponents.get(
                JSON.stringify([
                  recipe.recipe_id,
                  line.sourcePosition,
                  ingredient?.ingredient_id ?? null,
                  child?.recipe_id ?? null,
                ]),
              ) ?? null)
            : null);
        if (line.sourcePosition && (ingredient || child) && !componentId)
          throw new Error(
            `Cost input position/identity does not match active recipe ${row.recipeSourceId}:${line.sourcePosition}`,
          );
        const skus = line.productSkus ?? [];
        const productId =
          line.supplier && skus.length === 1
            ? (productIds.get(JSON.stringify([line.supplier, skus[0]])) ?? null)
            : null;
        lines.push({
          id: catalogId("mooyah", "cost_line", id, String(index + 1)),
          recipe_cost_id: id,
          position: index + 1,
          source_position: line.sourcePosition ?? null,
          component_id: componentId,
          ingredient_id: ingredient?.ingredient_id ?? null,
          component_recipe_id: child?.recipe_id ?? null,
          product_id: productId,
          description: line.description,
          quantity: line.quantity,
          unit: line.unit,
          unit_cost: line.unitCost,
          cost: line.cost,
          known_subtotal: line.knownSubtotal ?? line.cost,
          status: line.status,
          supplier: line.supplier ?? null,
          product_skus: skus,
          source_data: line,
        });
      }
    }
    if (!options.apply) {
      await client.query("COMMIT");
      return summary;
    }
    await client.query(
      `INSERT INTO recipe_catalog.cost_runs (id,brand_key,definition_import_id,content_sha256,artifact_sha256,calculation_version,purchase_start,purchase_end,source_files,source_snapshot)
       VALUES ($1,'mooyah',$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)`,
      [
        runId,
        definition.id,
        inspected.contentSha256,
        inspected.artifactSha256,
        artifact.calculationVersion,
        artifact.purchasePeriod?.start ?? null,
        artifact.purchasePeriod?.end ?? null,
        JSON.stringify(artifact.sourceFiles),
        JSON.stringify(artifact),
      ],
    );
    await writeRows(
      client,
      "recipe_costs",
      costs,
      "id uuid,run_id uuid,recipe_id uuid,location_id text,location_name text,status text,basis text,currency text,total_cost numeric,known_subtotal numeric,purchase_start date,purchase_end date,assumptions jsonb,issues jsonb,operations_approval text,source_data jsonb",
    );
    await writeRows(
      client,
      "recipe_cost_lines",
      lines,
      "id uuid,recipe_cost_id uuid,position integer,source_position integer,component_id uuid,ingredient_id uuid,component_recipe_id uuid,product_id uuid,description text,quantity numeric,unit text,unit_cost numeric,cost numeric,known_subtotal numeric,status text,supplier text,product_skus jsonb,source_data jsonb",
    );
    await client.query("COMMIT");
    return { ...summary, status: "loaded" };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
async function writeRows(
  client: Pick<PoolClient, "query">,
  table: "recipe_costs" | "recipe_cost_lines",
  rows: Record<string, unknown>[],
  definition: string,
) {
  const columns = definition
    .split(",")
    .map((field) => field.trim().split(" ")[0])
    .join(",");
  for (let offset = 0; offset < rows.length; offset += 400) {
    const batch = rows.slice(offset, offset + 400);
    const result = await client.query(
      `INSERT INTO recipe_catalog.${table} (brand_key,${columns}) SELECT 'mooyah',${columns} FROM jsonb_to_recordset($1::jsonb) AS incoming(${definition})`,
      [JSON.stringify(batch)],
    );
    if (result.rowCount !== batch.length)
      throw new Error(`${table} write count mismatch`);
  }
}
